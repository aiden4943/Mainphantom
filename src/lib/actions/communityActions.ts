import {
  Timestamp,
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { callApi } from '../apiClient';
import { computeRequiredBalanceUsd } from '../signalScenario';
import {
  BOT_PERSONAS,
  buildBotConversationBatch,
  buildCongratsReplyPool,
  buildProfitScreenshotCaption,
  makeDefaultScreenshotDataUrl,
  pickNonRepeatingLines,
  STYLE_TOPIC_POOLS,
  TOPIC_LINES,
} from '../botContent';
import { findCatalogCommunity } from '../communityCatalog';
import { getSeededCommunityCounts } from '../communityCounts';
import { db } from '../firebase';
import type { BotChatStyle, CommunityRuleItem, CommunitySystemEvent } from '../../types';
import {
  asActionError,
  createNotification,
  isOwnerEmail,
  normalizePlatformSettings,
  pushAdminFeed,
  pushAuditLog,
  requireAuthUser,
  safeNum,
  sanitizeId,
  sanitizeText,
} from './common';

async function emitSystemMessage(params: {
  communityId: string;
  actorUid: string;
  systemEvent: CommunitySystemEvent;
  text: string;
  targetUid?: string;
  targetUsername?: string;
  deterministicId?: string;
}): Promise<void> {
  const payload = {
    authorId: params.actorUid,
    authorUsername: 'System',
    authorAvatar: '',
    isAdmin: false,
    isBot: false,
    isSystem: true,
    systemEvent: params.systemEvent,
    ...(params.targetUid ? { targetUid: params.targetUid } : {}),
    ...(params.targetUsername ? { targetUsername: params.targetUsername } : {}),
    text: sanitizeText(params.text, 500),
    visibleAt: Date.now(),
    cancelled: false,
    createdAt: serverTimestamp(),
  };

  if (params.deterministicId) {
    const ref = doc(db, 'communities_state', params.communityId, 'messages', params.deterministicId);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, payload);
    }
  } else {
    await addDoc(collection(db, 'communities_state', params.communityId, 'messages'), payload);
  }
}

async function cancelPendingBotMessages(communityId: string): Promise<number> {
  const now = Date.now();
  const snap = await getDocs(
    query(
      collection(db, 'communities_state', communityId, 'messages'),
      where('cancelled', '==', false),
      orderBy('createdAt', 'desc'),
      limit(200)
    )
  );

  const toCancel = snap.docs.filter((d) => {
    const data = d.data();
    return Boolean(data.isBot) && Number(data.visibleAt || 0) > now;
  });
  if (toCancel.length === 0) return 0;

  const batch = writeBatch(db);
  for (const d of toCancel) {
    batch.update(d.ref, { cancelled: true });
  }
  await batch.commit();
  return toCancel.length;
}

async function getRecentRoomTexts(communityId: string): Promise<Set<string>> {
  const snap = await getDocs(
    query(
      collection(db, 'communities_state', communityId, 'messages'),
      where('cancelled', '==', false),
      orderBy('createdAt', 'desc'),
      limit(40)
    )
  );
  return new Set(snap.docs.map((d) => String(d.data().text || '')));
}

export async function ensureRoom(params: {
  communityId: string;
  name?: string;
  coin?: string;
  category?: string;
  badgeColor?: string;
  description?: string;
}): Promise<void> {
  try {
    requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const roomRef = doc(db, 'communities_state', communityId);
    const snap = await getDoc(roomRef);
    if (snap.exists()) return;

    const seed = getSeededCommunityCounts(communityId);
    const defaultRulesList: CommunityRuleItem[] = [
      { id: 'rule_1', title: 'Respect every trader', body: 'Keep discussions constructive across all sessions.', updatedAtMs: Date.now() },
      { id: 'rule_2', title: 'Manage your own risk', body: 'Verify entries, leverage, and stop-loss levels before trading.', updatedAtMs: Date.now() },
      { id: 'rule_3', title: 'Zero spam or phishing', body: 'No external referral links, impersonation, or unsolicited DMs.', updatedAtMs: Date.now() },
    ];
    const catalog = findCatalogCommunity(communityId);
    await setDoc(roomRef, {
      id: communityId,
      name: sanitizeText(params.name || catalog?.name, 80, communityId),
      coin: sanitizeText(params.coin || catalog?.coin, 24, 'BTC'),
      category: sanitizeText(params.category || catalog?.category, 32, 'Majors'),
      badgeColor: sanitizeText(params.badgeColor || catalog?.badgeColor, 20, '#AB9FF2'),
      description: sanitizeText(params.description || catalog?.description, 240, ''),
      locked: false,
      botsEnabled: true,
      botChatStyle: 'casual_friendly',
      memberBase: seed.memberBase,
      onlineBase: seed.onlineBase,
      botCount: 24,
      activityLevel: 'medium',
      rules:
        '1. Respect every trader — Keep discussions constructive across all sessions.\n2. Manage your own risk — Verify entries, leverage, and stop-loss levels before trading.\n3. Zero spam or phishing — No external referral links, impersonation, or unsolicited DMs.',
      rulesList: defaultRulesList,
      pinnedMessage: null,
      leaseHolder: '',
      leaseUntil: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal
  }
}

export async function setCommunityBotSettings(params: {
  communityId: string;
  botsEnabled?: boolean;
  botChatStyle?: BotChatStyle;
  name?: string;
  coin?: string;
  category?: string;
  badgeColor?: string;
  description?: string;
}): Promise<{ botsEnabled: boolean; botChatStyle: BotChatStyle; cancelledCount: number }> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const validStyles = new Set<BotChatStyle>([
      'casual_friendly',
      'market_analysis',
      'trade_banter',
      'signals_hype',
      'newbie_qa',
    ]);

    await ensureRoom({
      communityId,
      name: params.name,
      coin: params.coin,
      category: params.category,
      badgeColor: params.badgeColor,
      description: params.description,
    });

    const roomRef = doc(db, 'communities_state', communityId);
    const [roomSnap, userSnap] = await Promise.all([
      getDoc(roomRef),
      getDoc(doc(db, 'users', user.uid)),
    ]);
    const actorUsername = String(userSnap.data()?.username || 'Admin');
    const existing = roomSnap.data() || {};

    const nextEnabled =
      typeof params.botsEnabled === 'boolean'
        ? params.botsEnabled
        : existing.botsEnabled !== false;
    const nextStyle: BotChatStyle = validStyles.has(params.botChatStyle as BotChatStyle)
      ? (params.botChatStyle as BotChatStyle)
      : validStyles.has(existing.botChatStyle as BotChatStyle)
        ? (existing.botChatStyle as BotChatStyle)
        : 'casual_friendly';

    await updateDoc(roomRef, {
      botsEnabled: nextEnabled,
      botChatStyle: nextStyle,
      updatedAt: serverTimestamp(),
    });

    let cancelledCount = 0;
    if (!nextEnabled) {
      cancelledCount = await cancelPendingBotMessages(communityId).catch(() => 0);
    }

    await Promise.all([
      pushAuditLog({
        adminUid: user.uid,
        adminUsername: actorUsername,
        action: 'update_community_bot_settings',
        targetId: communityId,
        details: `Bots ${nextEnabled ? 'ON' : 'OFF'}, style=${nextStyle} in ${communityId}`,
      }),
      pushAdminFeed({
        category: 'community',
        actorUid: user.uid,
        actorUsername: actorUsername,
        summary: `@${actorUsername} set bot chat ${nextEnabled ? 'ON' : 'OFF'} (${nextStyle}) in ${communityId}`,
      }),
    ]);

    return { botsEnabled: nextEnabled, botChatStyle: nextStyle, cancelledCount };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function saveCommunityRules(params: {
  communityId: string;
  rulesList: Array<{ id?: string; title: string; body: string }>;
}): Promise<{ rulesList: CommunityRuleItem[]; rulesText: string }> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    await ensureRoom({ communityId });
    const userSnap = await getDoc(doc(db, 'users', user.uid));
    const actorUsername = String(userSnap.data()?.username || 'Admin');

    const now = Date.now();
    const cleaned: CommunityRuleItem[] = params.rulesList
      .slice(0, 30)
      .map((item, idx) => ({
        id: sanitizeId(item.id || `rule_${idx + 1}_${now}`, 'rule'),
        title: sanitizeText(item.title, 80, ''),
        body: sanitizeText(item.body, 280, ''),
        updatedAtMs: now,
      }))
      .filter((r) => r.title.length > 0 || r.body.length > 0);

    const rulesText =
      cleaned.length > 0
        ? cleaned
            .map((r, idx) => `${idx + 1}. ${r.title}${r.body ? ` — ${r.body}` : ''}`)
            .join('\n')
            .slice(0, 3900)
        : 'Follow community guidelines and manage risk responsibly.';

    await updateDoc(doc(db, 'communities_state', communityId), {
      rulesList: cleaned,
      rules: rulesText,
      updatedAt: serverTimestamp(),
    });

    await Promise.all([
      emitSystemMessage({
        communityId,
        actorUid: user.uid,
        systemEvent: 'rules_updated',
        text: `@${actorUsername} updated the community rules (${cleaned.length} rule${cleaned.length === 1 ? '' : 's'})`,
      }),
      pushAuditLog({
        adminUid: user.uid,
        adminUsername: actorUsername,
        action: 'update_community_rules',
        targetId: communityId,
        details: `Saved ${cleaned.length} rules for ${communityId}`,
      }),
    ]);

    return { rulesList: cleaned, rulesText };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function saveCommunityScreenshotProfitRange(params: {
  communityId: string;
  minProfitUsd: number | null;
  maxProfitUsd: number | null;
  name?: string;
  coin?: string;
  category?: string;
  badgeColor?: string;
  description?: string;
}): Promise<{ screenshotProfitMin: number | null; screenshotProfitMax: number | null }> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const userSnap = await getDoc(doc(db, 'users', user.uid));
    const actorUsername = String(userSnap.data()?.username || 'Admin');

    let minVal: number | null = null;
    let maxVal: number | null = null;

    if (params.minProfitUsd !== null || params.maxProfitUsd !== null) {
      if (params.minProfitUsd === null || params.maxProfitUsd === null) {
        throw new Error('Enter both Min and Max profit amounts.');
      }
      minVal = Number(safeNum(params.minProfitUsd, 1, 10_000_000, 'min profit ($)').toFixed(2));
      maxVal = Number(safeNum(params.maxProfitUsd, 1, 10_000_000, 'max profit ($)').toFixed(2));
      if (minVal > maxVal) {
        throw new Error('Min profit cannot exceed Max profit.');
      }
    }

    const roomRef = doc(db, 'communities_state', communityId);
    const existingSnap = await getDocFromServer(roomRef).catch(() => getDoc(roomRef));

    if (!existingSnap.exists()) {
      const catItem = findCatalogCommunity(communityId);
      const seed = getSeededCommunityCounts(communityId);
      const defaultRulesList: CommunityRuleItem[] = [
        { id: 'rule_1', title: 'Respect every trader', body: 'Keep discussions constructive across all sessions.', updatedAtMs: Date.now() },
        { id: 'rule_2', title: 'Manage your own risk', body: 'Verify entries, leverage, and stop-loss levels before trading.', updatedAtMs: Date.now() },
        { id: 'rule_3', title: 'Zero spam or phishing', body: 'No external referral links, impersonation, or unsolicited DMs.', updatedAtMs: Date.now() },
      ];
      await setDoc(roomRef, {
        id: communityId,
        name: sanitizeText(params.name || catItem?.name, 80, communityId),
        coin: sanitizeText(params.coin || catItem?.coin, 24, 'BTC'),
        category: sanitizeText(params.category || catItem?.category, 32, 'Majors'),
        badgeColor: sanitizeText(params.badgeColor || catItem?.badgeColor, 20, '#AB9FF2'),
        description: sanitizeText(params.description || catItem?.description, 240, ''),
        locked: false,
        botsEnabled: true,
        botChatStyle: 'casual_friendly',
        memberBase: seed.memberBase,
        onlineBase: seed.onlineBase,
        botCount: 24,
        activityLevel: 'medium',
        rules:
          '1. Respect every trader — Keep discussions constructive across all sessions.\n2. Manage your own risk — Verify entries, leverage, and stop-loss levels before trading.\n3. Zero spam or phishing — No external referral links, impersonation, or unsolicited DMs.',
        rulesList: defaultRulesList,
        pinnedMessage: null,
        leaseHolder: '',
        leaseUntil: 0,
        screenshotProfitMin: minVal,
        screenshotProfitMax: maxVal,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(roomRef, {
        screenshotProfitMin: minVal,
        screenshotProfitMax: maxVal,
        updatedAt: serverTimestamp(),
      });
    }

    const verifiedSnap = await getDocFromServer(roomRef).catch(() => null);
    if (verifiedSnap?.exists()) {
      const savedData = verifiedSnap.data();
      const savedMin = savedData.screenshotProfitMin ?? null;
      const savedMax = savedData.screenshotProfitMax ?? null;
      if (savedMin !== minVal || savedMax !== maxVal) {
        throw new Error('Profit limit could not be confirmed on the server. Please try again.');
      }
    }

    await pushAuditLog({
      adminUid: user.uid,
      adminUsername: actorUsername,
      action: 'update_screenshot_profit_limit',
      targetId: communityId,
      details:
        minVal !== null && maxVal !== null
          ? `Set auto PnL profit limit for ${communityId} to $${minVal} - $${maxVal}`
          : `Reset auto PnL profit limit for ${communityId} to default`,
    });

    return { screenshotProfitMin: minVal, screenshotProfitMax: maxVal };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function syncCommunityBots(params: {
  communityId: string;
  count?: number;
}): Promise<{ added: number; totalBots: number }> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const targetCount = Math.min(BOT_PERSONAS.length, Math.max(1, Number(params.count || 12)));

    const [roomSnap, existingMembersSnap] = await Promise.all([
      getDoc(doc(db, 'communities_state', communityId)),
      getDocs(query(collection(db, 'communities_state', communityId, 'members'), limit(200))),
    ]);

    const existingIds = new Set(existingMembersSnap.docs.map((d) => d.id));
    const existingBotDocs = existingMembersSnap.docs.filter((d) => Boolean(d.data().isBot));
    const toAdd = BOT_PERSONAS.filter((p) => !existingIds.has(p.id)).slice(
      0,
      Math.max(0, targetCount - existingBotDocs.length)
    );

    if (toAdd.length === 0) {
      return { added: 0, totalBots: existingBotDocs.length };
    }

    const batch = writeBatch(db);
    const now = Date.now();
    for (let i = 0; i < toAdd.length; i++) {
      const bot = toAdd[i];
      batch.set(doc(db, 'communities_state', communityId, 'members', bot.id), {
        uid: bot.id,
        username: bot.username,
        displayName: bot.username,
        avatar: '',
        isBot: true,
        botStyle: bot.style,
        status: 'approved',
        role: 'member',
        joinedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'communities_state', communityId, 'messages', `sys_bot_join_${bot.id}`), {
        authorId: user.uid,
        authorUsername: 'System',
        authorAvatar: '',
        isAdmin: false,
        isBot: false,
        isSystem: true,
        systemEvent: 'bot_join',
        targetUid: bot.id,
        targetUsername: bot.username,
        text: `${bot.username} was added to the group.`,
        visibleAt: now,
        cancelled: false,
        createdAt: serverTimestamp(),
      });
    }

    const totalBots = existingBotDocs.length + toAdd.length;
    if (roomSnap.exists()) {
      batch.update(doc(db, 'communities_state', communityId), {
        botCount: totalBots,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();

    // Also ensure synced accounts exist as users in the main /users directory (site admins only)
    try {
      const [adminDocSnap, userDocSnap] = await Promise.all([
        getDoc(doc(db, 'admins', user.uid)),
        getDoc(doc(db, 'users', user.uid)),
      ]);
      const role = String(userDocSnap.data()?.role || 'user');
      if (isOwnerEmail(user.email) || adminDocSnap.exists() || role === 'admin' || role === 'owner') {
        const userBatch = writeBatch(db);
        let writes = 0;
        for (const bot of toAdd) {
          const uRef = doc(db, 'users', bot.id);
          const uSnap = await getDoc(uRef);
          if (!uSnap.exists()) {
            const seedHash = bot.username.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
            const totalTrades = 8 + (seedHash % 38);
            const winningTrades = Math.max(3, Math.round(totalTrades * 0.65));
            const totalProfit = Number((120 + (seedHash % 24) * 135.4).toFixed(2));
            const bestTrade = Number((45 + (seedHash % 18) * 28.5).toFixed(2));
            userBatch.set(uRef, {
              uid: bot.id,
              username: bot.username,
              displayName: bot.username,
              avatar: '',
              bio: '',
              role: 'user',
              kycStatus: 'approved',
              frozen: false,
              banned: false,
              referralCode: `PT${bot.username.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 6)}${(seedHash % 90) + 10}`,
              referredBy: '',
              watchlist: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD'],
              following: [],
              stats: {
                totalTrades,
                winningTrades,
                totalProfit,
                bestTrade,
              },
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            userBatch.set(doc(db, 'users', bot.id, 'private', 'wallet'), {
              uid: bot.id,
              mainBalance: 0,
              tradeProfitBalance: 0,
              bonusClaimed: false,
              totalDeposited: 0,
              totalWithdrawn: 0,
              updatedAt: serverTimestamp(),
            });
            writes++;
          }
        }
        if (writes > 0) {
          await userBatch.commit();
        }
      }
    } catch {
      // Non-fatal if caller is a room-only admin
    }

    return { added: toAdd.length, totalBots };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function addCommunityBot(params: {
  communityId: string;
  username: string;
  style?: 'cautious' | 'hype' | 'newbie' | 'veteran' | 'skeptic';
}): Promise<{ botId: string; username: string }> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const cleanHandle = sanitizeText(params.username, 32)
      .replace(/^@/, '')
      .replace(/[^a-zA-Z0-9_]/g, '_')
      .toLowerCase();
    if (cleanHandle.length < 2) {
      throw new Error('Enter a valid member username (at least 2 alphanumeric characters).');
    }

    const botId = cleanHandle.startsWith('bot_') ? cleanHandle : `bot_${cleanHandle}`;
    if (botId.length > 64) {
      throw new Error('Username is too long.');
    }

    const botRef = doc(db, 'communities_state', communityId, 'members', botId);
    const roomRef = doc(db, 'communities_state', communityId);
    const joinMsgRef = doc(db, 'communities_state', communityId, 'messages', `sys_bot_join_${botId}`);

    await runTransaction(db, async (tx) => {
      const [botSnap, roomSnap, joinMsgSnap] = await Promise.all([
        tx.get(botRef),
        tx.get(roomRef),
        tx.get(joinMsgRef),
      ]);
      if (botSnap.exists()) {
        throw new Error(`@${cleanHandle} is already a member of this community.`);
      }

      tx.set(botRef, {
        uid: botId,
        username: cleanHandle,
        displayName: cleanHandle,
        avatar: '',
        isBot: true,
        botStyle: params.style || 'veteran',
        status: 'approved',
        role: 'member',
        joinedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (roomSnap.exists()) {
        tx.update(roomRef, {
          memberBase: increment(1),
          botCount: increment(1),
          updatedAt: serverTimestamp(),
        });
      }

      if (!joinMsgSnap.exists()) {
        tx.set(joinMsgRef, {
          authorId: user.uid,
          authorUsername: 'System',
          authorAvatar: '',
          isAdmin: false,
          isBot: false,
          isSystem: true,
          systemEvent: 'bot_join',
          targetUid: botId,
          targetUsername: cleanHandle,
          text: `${cleanHandle} was added to the group.`,
          visibleAt: Date.now(),
          cancelled: false,
          createdAt: serverTimestamp(),
        });
      }
    });

    try {
      const [adminDocSnap, userDocSnap] = await Promise.all([
        getDoc(doc(db, 'admins', user.uid)),
        getDoc(doc(db, 'users', user.uid)),
      ]);
      const role = String(userDocSnap.data()?.role || 'user');
      if (isOwnerEmail(user.email) || adminDocSnap.exists() || role === 'admin' || role === 'owner') {
        const uRef = doc(db, 'users', botId);
        const uSnap = await getDoc(uRef);
        if (!uSnap.exists()) {
          const uBatch = writeBatch(db);
          uBatch.set(uRef, {
            uid: botId,
            username: cleanHandle,
            displayName: cleanHandle,
            avatar: '',
            bio: '',
            role: 'user',
            kycStatus: 'approved',
            frozen: false,
            banned: false,
            referralCode: `PT${cleanHandle.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 6)}10`,
            referredBy: '',
            watchlist: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD'],
            following: [],
            stats: { totalTrades: 12, winningTrades: 8, totalProfit: 420.5, bestTrade: 145.0 },
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          uBatch.set(doc(db, 'users', botId, 'private', 'wallet'), {
            uid: botId,
            mainBalance: 0,
            tradeProfitBalance: 0,
            bonusClaimed: false,
            totalDeposited: 0,
            totalWithdrawn: 0,
            updatedAt: serverTimestamp(),
          });
          await uBatch.commit();
        }
      }
    } catch {
      // Non-fatal if caller is a room-only admin
    }

    return { botId, username: cleanHandle };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function addMemberToCommunity(params: {
  communityId: string;
  username: string;
  style?: 'cautious' | 'hype' | 'newbie' | 'veteran' | 'skeptic';
}): Promise<{
  uid: string;
  username: string;
  isBot: boolean;
  autoApprovedPending: boolean;
}> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const rawInput = sanitizeText(params.username, 64).replace(/^@/, '').trim();
    if (rawInput.length < 2) {
      throw new Error('Enter a valid member @username (at least 2 characters).');
    }
    const lowerInput = rawInput.toLowerCase();

    // Look up whether this matches an existing real platform user first (exact match or case-insensitive scan)
    let matchedUserDoc: { id: string; data: Record<string, unknown> } | null = null;
    try {
      const [exactRawSnap, exactLowerSnap] = await Promise.all([
        getDocs(
          query(
            collection(db, 'users'),
            where('banned', '==', false),
            where('username', '==', rawInput),
            limit(5)
          )
        ),
        rawInput !== lowerInput
          ? getDocs(
              query(
                collection(db, 'users'),
                where('banned', '==', false),
                where('username', '==', lowerInput),
                limit(5)
              )
            )
          : Promise.resolve(null),
      ]);
      const exactDocs = [...exactRawSnap.docs, ...(exactLowerSnap?.docs || [])];
      const realExact = exactDocs.find((d) => !d.id.startsWith('bot_'));
      if (realExact) {
        matchedUserDoc = { id: realExact.id, data: realExact.data() as Record<string, unknown> };
      }

      if (!matchedUserDoc) {
        const usersSnap = await getDocs(
          query(collection(db, 'users'), where('banned', '==', false), limit(500))
        );
        const found = usersSnap.docs.find((d) => {
          if (d.id.startsWith('bot_')) return false;
          const uname = String(d.data().username || '').trim().toLowerCase();
          return uname === lowerInput || d.id === rawInput;
        });
        if (found) {
          matchedUserDoc = { id: found.id, data: found.data() as Record<string, unknown> };
        }
      }
    } catch {
      // Fall back below if user lookup fails
    }

    if (!matchedUserDoc) {
      const botRes = await addCommunityBot({
        communityId,
        username: rawInput,
        style: params.style || 'veteran',
      });
      return {
        uid: botRes.botId,
        username: botRes.username,
        isBot: true,
        autoApprovedPending: false,
      };
    }

    const targetUid = matchedUserDoc.id;
    const [callerSnap, adminRegistrySnap, callerMemSnap] = await Promise.all([
      getDoc(doc(db, 'users', user.uid)),
      getDoc(doc(db, 'admins', user.uid)),
      getDoc(doc(db, 'communities_state', communityId, 'members', user.uid)),
    ]);
    const adminUsername = String(callerSnap.data()?.username || 'Admin');
    const callerRole = String(callerSnap.data()?.role || 'user');
    const isSiteAdmin =
      isOwnerEmail(user.email) ||
      adminRegistrySnap.exists() ||
      callerRole === 'admin' ||
      callerRole === 'owner';
    const isRoomAdminCaller =
      callerMemSnap.exists() &&
      callerMemSnap.data().status === 'approved' &&
      callerMemSnap.data().role === 'admin';

    if (!isSiteAdmin && !isRoomAdminCaller) {
      throw new Error('Only platform admins or community admins can add members manually.');
    }

    const roomRef = doc(db, 'communities_state', communityId);
    const targetUserRef = doc(db, 'users', targetUid);
    const roomMemRef = doc(db, 'communities_state', communityId, 'members', targetUid);
    const userMemRef = doc(db, 'users', targetUid, 'memberships', communityId);
    const joinMsgRef = doc(db, 'communities_state', communityId, 'messages', `sys_join_${targetUid}`);
    const seed = getSeededCommunityCounts(communityId);

    let targetUsername = String(matchedUserDoc.data.username || rawInput);
    let targetDisplayName = String(matchedUserDoc.data.displayName || targetUsername);
    let roomName = communityId;
    let wasPending = false;

    await runTransaction(db, async (tx) => {
      const [roomSnap, targetUserSnap, roomMemSnap, userMemSnap, joinMsgSnap] = await Promise.all([
        tx.get(roomRef),
        tx.get(targetUserRef),
        tx.get(roomMemRef),
        tx.get(userMemRef),
        tx.get(joinMsgRef),
      ]);

      if (!targetUserSnap.exists()) {
        throw new Error('User account not found.');
      }
      if (targetUserSnap.data().banned) {
        throw new Error('Cannot add a banned user account.');
      }

      const curStatus = String(
        roomMemSnap.data()?.status || userMemSnap.data()?.status || ''
      );
      if (curStatus === 'approved' || curStatus === 'muted') {
        throw new Error(`@${targetUsername} is already a member of this community.`);
      }
      wasPending = curStatus === 'pending';

      targetUsername = sanitizeText(targetUserSnap.data().username || targetUsername, 48, 'Trader');
      targetDisplayName = sanitizeText(targetUserSnap.data().displayName || targetUsername, 64, targetUsername);
      roomName = String(roomSnap.data()?.name || findCatalogCommunity(communityId)?.name || communityId);

      if (!roomSnap.exists()) {
        tx.set(roomRef, {
          id: communityId,
          name: roomName,
          locked: false,
          botsEnabled: true,
          botChatStyle: 'casual_friendly',
          memberBase: seed.memberBase + 1,
          onlineBase: seed.onlineBase,
          botCount: 25,
          activityLevel: 'medium',
          rules: 'Respect fellow traders. No spam, phishing links, or unsolicited DMs.',
          pinnedMessage: null,
          pendingJoinCount: 0,
          leaseHolder: '',
          leaseUntil: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        const nextMemberBase = Number(roomSnap.data().memberBase || seed.memberBase) + 1;
        tx.update(roomRef, {
          memberBase: nextMemberBase,
          updatedAt: serverTimestamp(),
        });
      }

      const preservedRole = roomMemSnap.data()?.role === 'admin' ? 'admin' : 'member';

      tx.set(
        roomMemRef,
        {
          uid: targetUid,
          username: targetUsername,
          displayName: targetDisplayName,
          avatar: targetUserSnap.data().avatar || '',
          isBot: false,
          status: 'approved',
          role: preservedRole,
          joinedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      tx.set(
        userMemRef,
        {
          communityId,
          status: 'approved',
          role: preservedRole,
          joinedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      if (!joinMsgSnap.exists()) {
        tx.set(joinMsgRef, {
          authorId: targetUid,
          authorUsername: 'System',
          authorAvatar: '',
          isAdmin: false,
          isBot: false,
          isSystem: true,
          systemEvent: 'member_join',
          targetUid,
          targetUsername,
          text: `${targetDisplayName} joined the group`,
          visibleAt: Date.now(),
          cancelled: false,
          createdAt: serverTimestamp(),
        });
      }
    });

    try {
      const pendingSnap = await getDocs(
        query(
          collection(db, 'communities_state', communityId, 'members'),
          where('status', '==', 'pending'),
          limit(100)
        )
      );
      await updateDoc(roomRef, {
        pendingJoinCount: pendingSnap.size,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal
    }

    await Promise.all([
      createNotification({
        uid: targetUid,
        title: wasPending ? `Approved for ${roomName}` : `Added to ${roomName}`,
        message: wasPending
          ? `Your join request for ${roomName} was accepted automatically. You now have full access to the community.`
          : `An admin added you to ${roomName}. You now have immediate access without needing a join request.`,
        type: 'community_approved',
        communityId,
        link: `/communities/${communityId}`,
      }),
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: wasPending ? 'community_join_approved' : 'community_manual_add',
        targetId: `${communityId}:${targetUid}`,
        details: wasPending
          ? `Auto-accepted @${targetUsername} via manual add in ${roomName}`
          : `Manually added @${targetUsername} to ${roomName}`,
      }),
      pushAdminFeed({
        category: 'community',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: wasPending
          ? `@${adminUsername} approved @${targetUsername}'s join request for ${roomName}`
          : `@${adminUsername} added @${targetUsername} to ${roomName}`,
      }),
    ]);

    return {
      uid: targetUid,
      username: targetUsername,
      isBot: false,
      autoApprovedPending: wasPending,
    };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function removeCommunityBot(params: {
  communityId: string;
  botId: string;
}): Promise<void> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const botId = sanitizeId(params.botId, 'bot');
    if (!botId.startsWith('bot_')) {
      throw new Error('Only roster participant records can be removed with this control.');
    }

    const botRef = doc(db, 'communities_state', communityId, 'members', botId);
    const roomRef = doc(db, 'communities_state', communityId);
    let botUsername = botId;

    await runTransaction(db, async (tx) => {
      const [botSnap, roomSnap] = await Promise.all([tx.get(botRef), tx.get(roomRef)]);
      if (!botSnap.exists()) throw new Error('Member not found.');
      botUsername = String(botSnap.data().username || botId);

      tx.delete(botRef);
      if (roomSnap.exists()) {
        const curBots = Math.max(0, Number(roomSnap.data().botCount || 0) - 1);
        const curMembers = Math.max(1, Number(roomSnap.data().memberBase || 1) - 1);
        tx.update(roomRef, {
          botCount: curBots,
          memberBase: curMembers,
          updatedAt: serverTimestamp(),
        });
      }
    });

    await emitSystemMessage({
      communityId,
      actorUid: user.uid,
      systemEvent: 'member_remove',
      targetUid: botId,
      targetUsername: botUsername,
      text: `${botUsername} left the group.`,
    });
  } catch (err) {
    throw asActionError(err);
  }
}

export async function ambientTopup(params: {
  communityId: string;
  coin: string;
  livePrice: string;
}): Promise<{ scheduled: number }> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const coin = sanitizeText(params.coin, 24, 'BTC');
    const livePrice = sanitizeText(params.livePrice, 32, 'current levels');
    const roomRef = doc(db, 'communities_state', communityId);
    const validStyles = new Set<BotChatStyle>([
      'casual_friendly',
      'market_analysis',
      'trade_banter',
      'signals_hype',
      'newbie_qa',
    ]);

    const now = Date.now();
    const leaseState = await runTransaction(db, async (tx) => {
      const roomSnap = await tx.get(roomRef);
      if (!roomSnap.exists()) return { acquired: false, style: 'casual_friendly' as BotChatStyle };
      const room = roomSnap.data();
      if (room.locked || room.botsEnabled === false) {
        return { acquired: false, style: 'casual_friendly' as BotChatStyle };
      }
      if (Number(room.leaseUntil || 0) >= now && room.leaseHolder !== user.uid) {
        return { acquired: false, style: 'casual_friendly' as BotChatStyle };
      }
      tx.update(roomRef, {
        leaseHolder: user.uid,
        leaseUntil: now + 40_000,
        updatedAt: serverTimestamp(),
      });
      const style: BotChatStyle = validStyles.has(room.botChatStyle as BotChatStyle)
        ? (room.botChatStyle as BotChatStyle)
        : 'casual_friendly';
      return { acquired: true, style };
    });

    if (!leaseState.acquired) return { scheduled: 0 };

    const recentSnap = await getDocs(
      query(
        collection(db, 'communities_state', communityId, 'messages'),
        where('cancelled', '==', false),
        orderBy('createdAt', 'desc'),
        limit(40)
      )
    );

    const futureBots = recentSnap.docs.filter(
      (d) => Boolean(d.data().isBot) && Number(d.data().visibleAt || 0) > now
    );
    if (futureBots.length >= 2) return { scheduled: 0 };

    const recentTexts = new Set(recentSnap.docs.map((d) => String(d.data().text || '')));
    const scheduled = buildBotConversationBatch({
      style: leaseState.style,
      count: 4,
      recentlyUsed: recentTexts,
      coin,
      price: livePrice,
    });

    if (scheduled.length === 0) return { scheduled: 0 };

    const msgsCol = collection(db, 'communities_state', communityId, 'messages');
    const msgRefs = scheduled.map(() => doc(msgsCol));
    const batch = writeBatch(db);
    let offset = 2500;
    for (let i = 0; i < scheduled.length; i++) {
      offset += 5000 + Math.floor(Math.random() * 6500);
      const item = scheduled[i];
      const replyTarget =
        typeof item.replyToIndex === 'number' && scheduled[item.replyToIndex]
          ? {
              id: msgRefs[item.replyToIndex].id,
              authorUsername: scheduled[item.replyToIndex].persona.username,
              text: scheduled[item.replyToIndex].text.slice(0, 140),
            }
          : null;
      batch.set(msgRefs[i], {
        authorId: item.persona.id,
        authorUsername: item.persona.username,
        authorAvatar: '',
        isAdmin: false,
        isBot: true,
        text: item.text,
        ...(replyTarget ? { replyTo: replyTarget } : {}),
        visibleAt: now + offset,
        cancelled: false,
        createdAt: serverTimestamp(),
      });
    }
    await batch.commit();
    return { scheduled: scheduled.length };
  } catch {
    return { scheduled: 0 };
  }
}

export async function triggerAiBotReply(params: {
  communityId: string;
  coin: string;
  livePrice: string;
  userMessage: string;
  senderUsername: string;
  recentMessages: Array<{ authorUsername: string; text: string }>;
}): Promise<void> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const roomRef = doc(db, 'communities_state', communityId);
    const preRoomSnap = await getDoc(roomRef);
    const preRoom = preRoomSnap.data();
    if (!preRoomSnap.exists() || preRoom?.locked || preRoom?.botsEnabled === false) {
      return;
    }

    const validStyles = new Set<BotChatStyle>([
      'casual_friendly',
      'market_analysis',
      'trade_banter',
      'signals_hype',
      'newbie_qa',
    ]);
    const botChatStyle: BotChatStyle = validStyles.has(preRoom?.botChatStyle as BotChatStyle)
      ? (preRoom?.botChatStyle as BotChatStyle)
      : 'casual_friendly';

    const resp = await callApi<{
      ok?: boolean;
      skipped?: boolean;
      text?: string;
      personaId?: string;
      personaUsername?: string;
    }>(
      'bot-reply',
      {
        communityId,
        coin: params.coin,
        livePrice: params.livePrice,
        userMessage: params.userMessage,
        senderUsername: params.senderUsername,
        botChatStyle,
        recentMessages: params.recentMessages,
      },
      { includeRequestId: false, retries: 0 }
    );

    if (!resp.ok || resp.skipped || !resp.text || !resp.personaId || !resp.personaUsername) {
      return;
    }

    const now = Date.now();
    // Acquire brief lease for write authorization if room is open and bots are enabled
    const canPost = await runTransaction(db, async (tx) => {
      const rSnap = await tx.get(roomRef);
      if (!rSnap.exists() || rSnap.data().locked || rSnap.data().botsEnabled === false) {
        return false;
      }
      const r = rSnap.data();
      if (Number(r.leaseUntil || 0) < now || r.leaseHolder === user.uid) {
        tx.update(roomRef, {
          leaseHolder: user.uid,
          leaseUntil: now + 45_000,
          updatedAt: serverTimestamp(),
        });
      }
      return true;
    }).catch(() => true);

    if (!canPost) return;

    await addDoc(collection(db, 'communities_state', communityId, 'messages'), {
      authorId: resp.personaId,
      authorUsername: resp.personaUsername,
      authorAvatar: '',
      isAdmin: false,
      isBot: true,
      text: resp.text,
      visibleAt: Date.now() + 1500 + Math.floor(Math.random() * 2500),
      cancelled: false,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking AI reply helper
  }
}

export async function logCommunityAdminMessage(communityIdRaw: string, text: string): Promise<void> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(communityIdRaw, 'community');
    const uSnap = await getDoc(doc(db, 'users', user.uid));
    const username = String(uSnap.data()?.username || 'Admin');
    await pushAdminFeed({
      category: 'community_admin',
      actorUid: user.uid,
      actorUsername: username,
      summary: `Room admin @${username} in ${communityId}: "${sanitizeText(text, 120, 'Posted a message')}"`,
    });
  } catch {
    // Non-fatal
  }
}

export async function adminToggleLock(
  communityIdRaw: string,
  locked: boolean
): Promise<{ locked: boolean; cancelledCount: number }> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(communityIdRaw, 'community');
    const roomRef = doc(db, 'communities_state', communityId);
    const uSnap = await getDoc(doc(db, 'users', user.uid));
    const adminUsername = String(uSnap.data()?.username || 'Admin');

    await ensureRoom({ communityId });
    await updateDoc(roomRef, { locked, updatedAt: serverTimestamp() });

    let cancelledCount = 0;
    if (locked) {
      cancelledCount = await cancelPendingBotMessages(communityId);
    }

    await Promise.all([
      pushAdminFeed({
        category: 'community_lock',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} ${locked ? 'locked' : 'opened'} community ${communityId}${cancelledCount ? ` (${cancelledCount} scheduled messages cancelled)` : ''}`,
      }),
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: locked ? 'community_lock' : 'community_open',
        targetId: communityId,
        details: `${locked ? 'Locked' : 'Opened'} ${communityId}`,
      }),
    ]);

    return { locked, cancelledCount };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function adminClearChat(communityIdRaw: string): Promise<{ cleared: number }> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(communityIdRaw, 'community');
    await ensureRoom({ communityId });
    const roomRef = doc(db, 'communities_state', communityId);
    const uSnap = await getDoc(doc(db, 'users', user.uid));
    const adminUsername = String(uSnap.data()?.username || 'Admin');

    const snap = await getDocs(
      query(collection(db, 'communities_state', communityId, 'messages'), where('cancelled', '==', false), limit(400))
    );

    const batch = writeBatch(db);
    for (const d of snap.docs) {
      batch.update(d.ref, { cancelled: true });
    }
    batch.update(roomRef, { pinnedMessage: null, updatedAt: serverTimestamp() });
    await batch.commit();

    await Promise.all([
      pushAdminFeed({
        category: 'community_clear',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} cleared chat in ${communityId} (${snap.size} messages)`,
      }),
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: 'community_clear_chat',
        targetId: communityId,
        details: `Cleared ${snap.size} messages in ${communityId}`,
      }),
    ]);

    return { cleared: snap.size };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function adminPinMessage(communityIdRaw: string, messageIdRaw: string): Promise<void> {
  try {
    requireAuthUser();
    const communityId = sanitizeId(communityIdRaw, 'community');
    const messageId = sanitizeId(messageIdRaw, 'message');
    await ensureRoom({ communityId });
    const roomRef = doc(db, 'communities_state', communityId);
    const msgSnap = await getDoc(doc(db, 'communities_state', communityId, 'messages', messageId));
    if (!msgSnap.exists()) throw new Error('Message not found.');
    const m = msgSnap.data();
    const pinPreview =
      String(m.text || '').trim() ||
      (m.videoUrl ? 'Video attachment' : m.imageData ? 'Photo attachment' : 'Pinned message');
    await updateDoc(roomRef, {
      pinnedMessage: {
        id: messageId,
        authorUsername: String(m.authorUsername || 'Admin'),
        text: pinPreview.slice(0, 200),
      },
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    throw asActionError(err);
  }
}

export async function adminUnpinMessage(communityIdRaw: string): Promise<void> {
  try {
    requireAuthUser();
    const communityId = sanitizeId(communityIdRaw, 'community');
    await ensureRoom({ communityId });
    await updateDoc(doc(db, 'communities_state', communityId), {
      pinnedMessage: null,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    throw asActionError(err);
  }
}

async function resolveMessageManagePermission(params: {
  communityId: string;
  uid: string;
  email?: string | null;
  msgData: Record<string, unknown>;
  roomData?: Record<string, unknown>;
}): Promise<{ isManager: boolean; actorUsername: string }> {
  const [userSnap, adminSnap, memberSnap, membershipSnap] = await Promise.all([
    getDoc(doc(db, 'users', params.uid)),
    getDoc(doc(db, 'admins', params.uid)),
    getDoc(doc(db, 'communities_state', params.communityId, 'members', params.uid)),
    getDoc(doc(db, 'users', params.uid, 'memberships', params.communityId)),
  ]);

  const userData = userSnap.data();
  const actorUsername = String(userData?.username || memberSnap.data()?.username || 'User');
  const userRole = String(userData?.role || 'user');
  const isSiteAdmin =
    isOwnerEmail(params.email) ||
    adminSnap.exists() ||
    userRole === 'admin' ||
    userRole === 'owner';

  const memberData = memberSnap.data();
  const userMemData = membershipSnap.data();
  const isRoomAdmin =
    (memberSnap.exists() && memberData?.status === 'approved' && memberData?.role === 'admin') ||
    (membershipSnap.exists() && userMemData?.status === 'approved' && userMemData?.role === 'admin');
  const isApprovedMember =
    (memberSnap.exists() && memberData?.status === 'approved') ||
    (membershipSnap.exists() && userMemData?.status === 'approved');

  if (params.msgData.isSystem) {
    throw new Error('System notices cannot be edited or deleted.');
  }

  if (isSiteAdmin || isRoomAdmin) {
    return { isManager: true, actorUsername };
  }

  const isAuthor = params.msgData.authorId === params.uid && !params.msgData.isBot;
  if (!isAuthor) {
    throw new Error('You can only edit or delete your own messages.');
  }

  if (!isApprovedMember) {
    throw new Error('Only approved community members can edit or delete messages.');
  }

  if (params.roomData?.locked) {
    throw new Error('Group is locked by admin.');
  }

  return { isManager: false, actorUsername };
}

export async function editCommunityMessage(params: {
  communityId: string;
  messageId: string;
  text: string;
}): Promise<{ text: string }> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const messageId = sanitizeId(params.messageId, 'message');
    const cleanText = sanitizeText(params.text, 1000, '');

    const roomRef = doc(db, 'communities_state', communityId);
    const msgRef = doc(db, 'communities_state', communityId, 'messages', messageId);

    const [roomSnap, msgSnap] = await Promise.all([getDoc(roomRef), getDoc(msgRef)]);
    if (!msgSnap.exists()) throw new Error('Message not found.');

    const msgData = msgSnap.data();
    const roomData = roomSnap.data();

    const { isManager, actorUsername } = await resolveMessageManagePermission({
      communityId,
      uid: user.uid,
      email: user.email,
      msgData,
      roomData,
    });

    const hasAttachment =
      Boolean(msgData.imageData) || Boolean(msgData.videoUrl) || Boolean(msgData.signalData);
    if (!cleanText && !hasAttachment) {
      throw new Error('Message text cannot be empty.');
    }

    await updateDoc(msgRef, {
      text: cleanText,
      editedAt: serverTimestamp(),
    });

    if (roomSnap.exists() && roomData?.pinnedMessage?.id === messageId) {
      await updateDoc(roomRef, {
        pinnedMessage: {
          id: messageId,
          authorUsername: String(msgData.authorUsername || 'Admin'),
          text: cleanText.slice(0, 200),
        },
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }

    if (isManager && msgData.authorId !== user.uid) {
      await pushAuditLog({
        adminUid: user.uid,
        adminUsername: actorUsername,
        action: 'community_message_edit',
        targetId: `${communityId}/${messageId}`,
        details: `Edited message by @${String(msgData.authorUsername || 'user')} in ${communityId}`,
      }).catch(() => {});
    }

    return { text: cleanText };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function deleteCommunityMessage(params: {
  communityId: string;
  messageId: string;
}): Promise<void> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const messageId = sanitizeId(params.messageId, 'message');

    const roomRef = doc(db, 'communities_state', communityId);
    const msgRef = doc(db, 'communities_state', communityId, 'messages', messageId);

    const [roomSnap, msgSnap] = await Promise.all([getDoc(roomRef), getDoc(msgRef)]);
    if (!msgSnap.exists()) throw new Error('Message not found.');

    const msgData = msgSnap.data();
    const roomData = roomSnap.data();

    const { isManager, actorUsername } = await resolveMessageManagePermission({
      communityId,
      uid: user.uid,
      email: user.email,
      msgData,
      roomData,
    });

    try {
      await deleteDoc(msgRef);
    } catch (deleteErr) {
      try {
        await updateDoc(msgRef, { cancelled: true });
      } catch {
        throw deleteErr;
      }
    }

    if (roomSnap.exists() && roomData?.pinnedMessage?.id === messageId) {
      await updateDoc(roomRef, {
        pinnedMessage: null,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }

    if (isManager && msgData.authorId !== user.uid) {
      await pushAuditLog({
        adminUid: user.uid,
        adminUsername: actorUsername,
        action: 'community_message_delete',
        targetId: `${communityId}/${messageId}`,
        details: `Deleted message by @${String(msgData.authorUsername || 'user')} in ${communityId}`,
      }).catch(() => {});
    }
  } catch (err) {
    throw asActionError(err);
  }
}

export async function adminBotAction(params: {
  communityId: string;
  botAction: 'post_rules' | 'say_active' | 'welcome_user' | 'congratulate' | 'drop_screenshot' | 'drop_all';
  coin?: string;
  livePrice?: string;
  targetUsername?: string;
  count?: number;
  profitMin?: number | null;
  profitMax?: number | null;
}): Promise<{ scheduled?: number; posted?: number }> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const coin = sanitizeText(params.coin, 24, 'BTC');
    const livePrice = sanitizeText(params.livePrice, 32, 'current levels');
    const targetUser = sanitizeText(params.targetUsername, 48, '').replace(/^@/, '');
    const count = Math.min(200, Math.max(1, Number(params.count || 10)));

    const roomRef = doc(db, 'communities_state', communityId);
    const [roomSnap, userSnap] = await Promise.all([
      getDocFromServer(roomRef).catch(() => getDoc(roomRef)),
      getDoc(doc(db, 'users', user.uid)),
    ]);
    const room = roomSnap.data() || {};
    const adminUsername = String(userSnap.data()?.username || 'Admin');

    if (params.botAction === 'post_rules') {
      const rulesText = String(
        room.rules ||
          'Community Rules:\n1. Respect every member.\n2. Always manage your own leverage & risk.\n3. No spam or external promo links.'
      );
      await addDoc(collection(db, 'communities_state', communityId, 'messages'), {
        authorId: user.uid,
        authorUsername: adminUsername,
        authorAvatar: userSnap.data()?.avatar || '',
        isAdmin: true,
        isBot: false,
        text: rulesText,
        visibleAt: Date.now(),
        cancelled: false,
        createdAt: serverTimestamp(),
      });
      return { posted: 1 };
    }

    if (room.locked) {
      throw new Error('Group is locked. Open the group before triggering community activity.');
    }
    if (room.botsEnabled === false) {
      throw new Error('Bot chatting is currently switched OFF for this community. Turn Bot Chat ON in Community Settings first.');
    }

    const recentTexts = await getRecentRoomTexts(communityId);
    const msgsCol = collection(db, 'communities_state', communityId, 'messages');

    const postAdminTriggerMessage = async (text: string) => {
      await addDoc(msgsCol, {
        authorId: user.uid,
        authorUsername: adminUsername,
        authorAvatar: userSnap.data()?.avatar || '',
        isAdmin: true,
        isBot: false,
        text,
        visibleAt: Date.now(),
        cancelled: false,
        createdAt: serverTimestamp(),
      });
    };

    if (params.botAction === 'say_active') {
      await postAdminTriggerMessage('[ Everyone say active ]');

      const baseNow = Date.now();
      const targetCount = 16;
      const lines = pickNonRepeatingLines(TOPIC_LINES.activeReplies, targetCount, recentTexts, {
        coin,
        price: livePrice,
      });
      const bots = [...BOT_PERSONAS].sort(() => Math.random() - 0.5);
      const batch = writeBatch(db);
      let delay = 1000;
      for (let i = 0; i < lines.length; i++) {
        delay += 1200 + Math.floor(Math.random() * 1900);
        const b = bots[i % bots.length];
        batch.set(doc(msgsCol), {
          authorId: b.id,
          authorUsername: b.username,
          authorAvatar: '',
          isAdmin: false,
          isBot: true,
          text: lines[i],
          visibleAt: baseNow + delay,
          cancelled: false,
          createdAt: serverTimestamp(),
        });
      }
      await batch.commit();
      return { posted: 1, scheduled: lines.length };
    }

    if (params.botAction === 'welcome_user') {
      if (!targetUser) throw new Error('Enter or select a member username to welcome.');
      await postAdminTriggerMessage(`Welcome our new member @${targetUser}!`);

      const baseNow = Date.now();
      const lines = pickNonRepeatingLines(TOPIC_LINES.welcomeLines, 6, recentTexts, {
        coin,
        price: livePrice,
        targetUser,
      });
      const bots = [...BOT_PERSONAS].sort(() => Math.random() - 0.5).slice(0, lines.length);
      const batch = writeBatch(db);
      let delay = 1200;
      for (let i = 0; i < lines.length; i++) {
        delay += 1500 + Math.floor(Math.random() * 2100);
        batch.set(doc(msgsCol), {
          authorId: bots[i].id,
          authorUsername: bots[i].username,
          authorAvatar: '',
          isAdmin: false,
          isBot: true,
          text: lines[i],
          visibleAt: baseNow + delay,
          cancelled: false,
          createdAt: serverTimestamp(),
        });
      }
      await batch.commit();
      return { posted: 1, scheduled: lines.length };
    }

    if (params.botAction === 'congratulate') {
      await postAdminTriggerMessage(
        targetUser
          ? `Congratulations to everyone who took the signal! Big shoutout @${targetUser}!`
          : 'Congratulations to everyone who took the signal!'
      );

      const baseNow = Date.now();
      const replies = buildCongratsReplyPool(coin);
      const batch = writeBatch(db);
      let delay = 1200;
      for (let i = 0; i < replies.length; i++) {
        delay += 1400 + Math.floor(Math.random() * 2200);
        const item = replies[i];
        batch.set(doc(msgsCol), {
          authorId: item.persona.id,
          authorUsername: item.persona.username,
          authorAvatar: '',
          isAdmin: false,
          isBot: true,
          text: item.text,
          visibleAt: baseNow + delay,
          cancelled: false,
          createdAt: serverTimestamp(),
        });
      }
      await batch.commit();
      return { posted: 1, scheduled: replies.length };
    }

    if (params.botAction === 'drop_screenshot' || params.botAction === 'drop_all') {
      const effectiveMinRaw =
        room.screenshotProfitMin !== undefined
          ? room.screenshotProfitMin
          : params.profitMin;
      const effectiveMaxRaw =
        room.screenshotProfitMax !== undefined
          ? room.screenshotProfitMax
          : params.profitMax;
      const rawMinProfit = Number(effectiveMinRaw);
      const rawMaxProfit = Number(effectiveMaxRaw);
      const hasCustomProfitRange =
        effectiveMinRaw !== null &&
        effectiveMinRaw !== undefined &&
        effectiveMaxRaw !== null &&
        effectiveMaxRaw !== undefined &&
        Number.isFinite(rawMinProfit) &&
        Number.isFinite(rawMaxProfit) &&
        rawMinProfit >= 1 &&
        rawMaxProfit >= rawMinProfit;

      let uploadedImages: string[] = [];
      if (!hasCustomProfitRange) {
        try {
          const normalizedRoomCoin = coin.toUpperCase().replace(/[^A-Z0-9]/g, '');
          const shotsSnap = await getDocs(query(collection(db, 'screenshots'), limit(30)));
          uploadedImages = shotsSnap.docs
            .filter((d) => {
              const data = d.data();
              const img = String(data.imageData || '');
              if (!img || img.startsWith('data:image/svg+xml')) return false;
              const shotCoin = String(data.coin || '')
                .trim()
                .toUpperCase()
                .replace(/[^A-Z0-9]/g, '');
              return !shotCoin || shotCoin === normalizedRoomCoin;
            })
            .map((d) => String(d.data().imageData || ''));
        } catch {
          // Fallback smoothly to generated profit cards
        }
      }

      const pickRandomProfitUsd = (): number => {
        if (!hasCustomProfitRange) {
          return 10_400 + Math.floor(Math.random() * 24_500);
        }
        if (Number.isInteger(rawMinProfit) && Number.isInteger(rawMaxProfit)) {
          return rawMinProfit + Math.floor(Math.random() * (rawMaxProfit - rawMinProfit + 1));
        }
        return Number(
          (rawMinProfit + Math.random() * (rawMaxProfit - rawMinProfit)).toFixed(2)
        );
      };

      const uploadedCaptions = [
        `closed cleanly on ${coin} 🔥`,
        `locked in profits on that ${coin} move 🙌`,
        `secured the ${coin} perp setup!!`,
        `nice fill off the ${coin} setup`,
        `clean execution on ${coin}, appreciate the desk!!`,
      ];

      const totalToSchedule =
        params.botAction === 'drop_screenshot' ? Math.min(count, 20) : Math.min(count, 40);
      const activeStyle = (room.botChatStyle as BotChatStyle) || 'casual_friendly';
      const styleLines = STYLE_TOPIC_POOLS[activeStyle] || STYLE_TOPIC_POOLS.casual_friendly;
      const chatterPool = pickNonRepeatingLines(
        [...styleLines, ...TOPIC_LINES.priceTalk, ...TOPIC_LINES.reactions],
        totalToSchedule,
        recentTexts,
        { coin, price: livePrice }
      );
      const bots = [...BOT_PERSONAS].sort(() => Math.random() - 0.5);
      const baseNow = Date.now();
      const batch = writeBatch(db);
      let delay = 1000;

      for (let i = 0; i < totalToSchedule; i++) {
        delay +=
          params.botAction === 'drop_screenshot'
            ? 1800 + Math.floor(Math.random() * 2200)
            : 1500 + Math.floor(Math.random() * 2100);
        const b = bots[i % bots.length];
        const includeImage = params.botAction === 'drop_screenshot' || i % 3 === 0;

        if (includeImage) {
          const customImg =
            uploadedImages.length > 0 && i % 2 === 0
              ? uploadedImages[(i / 2) % uploadedImages.length]
              : undefined;

          if (customImg) {
            batch.set(doc(msgsCol), {
              authorId: b.id,
              authorUsername: b.username,
              authorAvatar: '',
              isAdmin: false,
              isBot: true,
              text: uploadedCaptions[i % uploadedCaptions.length],
              imageData: customImg,
              visibleAt: baseNow + delay,
              cancelled: false,
              createdAt: serverTimestamp(),
            });
          } else {
            const profitUsd = pickRandomProfitUsd();
            const formattedProfit = profitUsd.toLocaleString('en-US', {
              minimumFractionDigits: Number.isInteger(profitUsd) ? 0 : 2,
              maximumFractionDigits: 2,
            });
            const leverage = [20, 25, 30, 50][i % 4];
            const side = i % 5 === 0 ? 'SHORT' : 'LONG';
            const roiPct = (140 + Math.floor(Math.random() * 280)).toFixed(1);
            const cardUrl = makeDefaultScreenshotDataUrl(
              `${coin} Signal Execution`,
              coin,
              `+$${formattedProfit}`,
              side,
              leverage,
              `+${roiPct}%`
            );
            batch.set(doc(msgsCol), {
              authorId: b.id,
              authorUsername: b.username,
              authorAvatar: '',
              isAdmin: false,
              isBot: true,
              text: buildProfitScreenshotCaption(profitUsd, coin),
              imageData: cardUrl,
              visibleAt: baseNow + delay,
              cancelled: false,
              createdAt: serverTimestamp(),
            });
          }
        } else {
          batch.set(doc(msgsCol), {
            authorId: b.id,
            authorUsername: b.username,
            authorAvatar: '',
            isAdmin: false,
            isBot: true,
            text: chatterPool[i % chatterPool.length],
            visibleAt: baseNow + delay,
            cancelled: false,
            createdAt: serverTimestamp(),
          });
        }
      }
      await batch.commit();
      await pushAdminFeed({
        category: 'community',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} triggered ${params.botAction} (${totalToSchedule}) in ${communityId}`,
      });
      return { scheduled: totalToSchedule };
    }

    throw new Error('Unsupported bot action.');
  } catch (err) {
    throw asActionError(err);
  }
}

export async function adminDropSignal(params: {
  communityId: string;
  communityName: string;
  coinId: string;
  pair: string;
  direction: 'buy' | 'sell';
  entry: number;
  takeProfit: number;
  stopLoss: number;
  leverage: number;
  durationMinutes: number;
  requiredUnits: number;
  scenarioOutcome: 'profit' | 'loss';
  scenarioPct: number;
  note?: string;
}): Promise<{ signalId: string }> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const pair = sanitizeText(params.pair, 24, 'BTC/USDT').toUpperCase();
    const coinId = sanitizeId(params.coinId || pair.replace('/', ''), 'coinId');
    const direction = params.direction === 'sell' ? 'sell' : 'buy';
    const entry = safeNum(params.entry, 0.000001, 10000000, 'entry price');
    const takeProfit = safeNum(params.takeProfit, 0.000001, 10000000, 'take profit');
    const stopLoss = safeNum(params.stopLoss, 0.000001, 10000000, 'stop loss');
    if (direction === 'buy' && (stopLoss >= entry || takeProfit <= entry)) {
      throw new Error('For Buy / Long, Stop must be below Entry and Target must be above Entry.');
    }
    if (direction === 'sell' && (stopLoss <= entry || takeProfit >= entry)) {
      throw new Error('For Sell / Short, Stop must be above Entry and Target must be below Entry.');
    }

    const leverage = safeNum(params.leverage || 10, 1, 200, 'leverage');
    const durationMinutes = Math.round(safeNum(params.durationMinutes || 15, 1, 1440, 'duration (minutes)'));
    const rawUnits = Number(params.requiredUnits);
    if (!Number.isFinite(rawUnits) || rawUnits <= 0) {
      throw new Error('Enter required units');
    }
    const requiredUnits = safeNum(rawUnits, 0.0001, 1000000, 'required units');

    const settingsSnap = await getDoc(doc(db, 'settings', 'platform'));
    const settings = normalizePlatformSettings(
      settingsSnap.exists() ? (settingsSnap.data() as Record<string, unknown>) : null
    );
    const scenarioOutcome = params.scenarioOutcome === 'loss' ? 'loss' : 'profit';
    const minPct = settings.minResultPct;
    const maxPct = scenarioOutcome === 'loss' ? settings.maxLossPct : settings.maxProfitPct;
    const scenarioPct = safeNum(params.scenarioPct, minPct, maxPct, 'result %');
    const requiredBalanceUsd = computeRequiredBalanceUsd(requiredUnits, entry);
    if (requiredBalanceUsd < 0.5) {
      throw new Error('Required stake (units × entry price) must be at least $0.50.');
    }

    const note = sanitizeText(params.note, 280, '');
    const communityName = sanitizeText(params.communityName, 80, communityId);

    const roomRef = doc(db, 'communities_state', communityId);
    const userSnap = await getDoc(doc(db, 'users', user.uid));
    const adminUsername = String(userSnap.data()?.username || 'Admin');

    const createdAtMs = Date.now();
    const expiresAtMs = createdAtMs + durationMinutes * 60_000;
    const expiresAt = Timestamp.fromMillis(expiresAtMs);

    const signalRef = doc(collection(db, 'signals'));
    const signalPayload = {
      id: signalRef.id,
      communityId,
      communityName,
      coinId,
      pair,
      direction,
      entry,
      takeProfit,
      stopLoss,
      leverage,
      requiredUnits,
      requiredBalanceUsd,
      durationMinutes,
      scenarioOutcome,
      scenarioPct,
      status: 'active' as const,
      participantsCount: 0,
      createdAtMs,
      expiresAtMs,
      note,
      authorId: user.uid,
      authorUsername: adminUsername,
      active: true,
    };

    const batch = writeBatch(db);
    batch.set(signalRef, {
      ...signalPayload,
      expiresAt,
      createdAt: serverTimestamp(),
    });
    batch.set(doc(collection(db, 'communities_state', communityId, 'messages')), {
      authorId: user.uid,
      authorUsername: adminUsername,
      authorAvatar: userSnap.data()?.avatar || '',
      isAdmin: true,
      isBot: false,
      text: `${direction.toUpperCase()} ${pair} Timed Signal · ${durationMinutes}m · Min Stake $${requiredBalanceUsd.toFixed(2)}`,
      signalData: signalPayload,
      visibleAt: Date.now(),
      cancelled: false,
      createdAt: serverTimestamp(),
    });
    await batch.commit();

    // Notify up to 50 approved members
    const memSnap = await getDocs(
      query(collection(db, 'communities_state', communityId, 'members'), where('status', '==', 'approved'), limit(50))
    );
    if (!memSnap.empty) {
      const notifBatch = writeBatch(db);
      for (const m of memSnap.docs) {
        if (m.id === user.uid) continue;
        notifBatch.set(doc(collection(db, 'notifications')), {
          uid: m.id,
          title: `New ${pair} Signal (${durationMinutes}m)`,
          message: `${direction.toUpperCase()} ${pair} at $${entry} · Stake $${requiredBalanceUsd.toFixed(2)} in ${communityName}.`,
          type: 'signal',
          communityId,
          read: false,
          link: `/trade?signalId=${signalRef.id}`,
          createdAt: serverTimestamp(),
        });
      }
      await notifBatch.commit().catch(() => {});
    }

    const roomSnap = await getDoc(roomRef);
    if (!roomSnap.data()?.locked && roomSnap.data()?.botsEnabled !== false) {
      const coin = pair.split('/')[0];
      const rxLines = pickNonRepeatingLines(TOPIC_LINES.signalReactions, 2, new Set(), {
        coin,
        price: `$${entry}`,
      });
      const bots = [...BOT_PERSONAS].sort(() => Math.random() - 0.5).slice(0, 2);
      const rxBatch = writeBatch(db);
      rxLines.forEach((line, idx) => {
        rxBatch.set(doc(collection(db, 'communities_state', communityId, 'messages')), {
          authorId: bots[idx].id,
          authorUsername: bots[idx].username,
          authorAvatar: '',
          isAdmin: false,
          isBot: true,
          text: line,
          visibleAt: Date.now() + 4000 + idx * 7000,
          cancelled: false,
          createdAt: serverTimestamp(),
        });
      });
      await rxBatch.commit().catch(() => {});
    }

    await pushAdminFeed({
      category: 'signal',
      actorUid: user.uid,
      actorUsername: adminUsername,
      summary: `@${adminUsername} dropped ${direction.toUpperCase()} ${pair} (${durationMinutes}m, ${scenarioOutcome === 'profit' ? '+' : '-'}${scenarioPct}%) in ${communityName}`,
    });

    return { signalId: signalRef.id };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function closeExpiredSignal(signalIdRaw: string): Promise<void> {
  try {
    requireAuthUser();
    const signalId = sanitizeId(signalIdRaw, 'signal');
    const sigRef = doc(db, 'signals', signalId);
    const snap = await getDoc(sigRef);
    if (!snap.exists()) return;
    const data = snap.data();
    if (data.status !== 'active') return;
    const expiresAtMs =
      (data.expiresAt as { toMillis?: () => number } | undefined)?.toMillis?.() ||
      Number(data.expiresAtMs || 0);
    if (Date.now() < expiresAtMs) return;
    await updateDoc(sigRef, {
      status: 'closed',
      active: false,
      closedAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal if already closed concurrently
  }
}

export async function adminMemberAction(params: {
  communityId: string;
  targetUid: string;
  memberAction: 'kick' | 'mute' | 'unmute' | 'promote' | 'demote';
}): Promise<void> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const targetUid = sanitizeId(params.targetUid, 'member');
    const memberAction = params.memberAction;

    const [adminSnap, adminRegistrySnap] = await Promise.all([
      getDoc(doc(db, 'users', user.uid)),
      getDoc(doc(db, 'admins', user.uid)),
    ]);
    const adminUsername = String(adminSnap.data()?.username || 'Admin');
    const callerRole = String(adminSnap.data()?.role || 'user');
    const isSiteAdmin =
      isOwnerEmail(user.email) ||
      adminRegistrySnap.exists() ||
      callerRole === 'admin' ||
      callerRole === 'owner';

    if ((memberAction === 'promote' || memberAction === 'demote') && !isSiteAdmin) {
      throw new Error('Only platform administrators can promote or demote Community Admins.');
    }

    const roomRef = doc(db, 'communities_state', communityId);
    const targetUserRef = doc(db, 'users', targetUid);
    const roomMemRef = doc(db, 'communities_state', communityId, 'members', targetUid);
    const userMemRef = doc(db, 'users', targetUid, 'memberships', communityId);

    let targetUsername = 'Trader';
    let targetDisplayName = 'Trader';
    let roomName = communityId;

    await runTransaction(db, async (tx) => {
      const [roomSnap, targetUserSnap, roomMemSnap] = await Promise.all([
        tx.get(roomRef),
        tx.get(targetUserRef),
        tx.get(roomMemRef),
      ]);
      if (!targetUserSnap.exists()) throw new Error('Member account not found.');
      targetUsername = String(targetUserSnap.data().username || 'Trader');
      targetDisplayName = String(targetUserSnap.data().displayName || targetUsername);
      roomName = String(roomSnap.data()?.name || communityId);

      if (memberAction === 'kick') {
        tx.set(
          roomMemRef,
          {
            uid: targetUid,
            username: targetUsername,
            status: 'kicked',
            role: 'member',
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
        tx.set(
          userMemRef,
          {
            communityId,
            status: 'kicked',
            role: 'member',
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
        if (
          roomSnap.exists() &&
          roomMemSnap.exists() &&
          (roomMemSnap.data().status === 'approved' || roomMemSnap.data().status === 'muted')
        ) {
          tx.update(roomRef, {
            memberBase: Math.max(1, Number(roomSnap.data().memberBase || 1) - 1),
            updatedAt: serverTimestamp(),
          });
        }
        return;
      }

      if (!roomMemSnap.exists() || roomMemSnap.data().status === 'kicked') {
        throw new Error('Only active community members can be updated.');
      }

      if (memberAction === 'mute') {
        tx.update(roomMemRef, { status: 'muted', updatedAt: serverTimestamp() });
        tx.update(userMemRef, { status: 'muted', updatedAt: serverTimestamp() });
      } else if (memberAction === 'unmute') {
        tx.update(roomMemRef, { status: 'approved', updatedAt: serverTimestamp() });
        tx.update(userMemRef, { status: 'approved', updatedAt: serverTimestamp() });
      } else if (memberAction === 'promote') {
        if (roomMemSnap.data().status !== 'approved') {
          throw new Error('Member must be approved before promotion.');
        }
        tx.update(roomMemRef, { role: 'admin', updatedAt: serverTimestamp() });
        tx.update(userMemRef, { role: 'admin', updatedAt: serverTimestamp() });
        if (targetUserSnap.data().role === 'user') {
          tx.update(targetUserRef, { role: 'community_admin', updatedAt: serverTimestamp() });
        }
      } else if (memberAction === 'demote') {
        tx.update(roomMemRef, { role: 'member', updatedAt: serverTimestamp() });
        tx.update(userMemRef, { role: 'member', updatedAt: serverTimestamp() });
      } else {
        throw new Error('Unsupported member action.');
      }
    });

    // If demoted from Community Admin and user has no remaining admin rooms, return role cleanly to 'user'
    if (memberAction === 'demote') {
      const remainingAdminRooms = await getDocs(
        query(collection(db, 'users', targetUid, 'memberships'), where('role', '==', 'admin'), limit(1))
      ).catch(() => null);
      if (remainingAdminRooms && remainingAdminRooms.empty) {
        const refreshedTarget = await getDoc(targetUserRef);
        if (refreshedTarget.exists() && refreshedTarget.data().role === 'community_admin') {
          await updateDoc(targetUserRef, { role: 'user', updatedAt: serverTimestamp() }).catch(() => {});
        }
      }
    }

    // Emit chronological room notice for kicks and admin role updates
    if (memberAction === 'kick') {
      await emitSystemMessage({
        communityId,
        actorUid: user.uid,
        systemEvent: 'member_remove',
        targetUid,
        targetUsername,
        text: `${targetDisplayName} left the group.`,
      }).catch(() => {});
    } else if (memberAction === 'promote') {
      await emitSystemMessage({
        communityId,
        actorUid: user.uid,
        systemEvent: 'admin_updated',
        targetUid,
        targetUsername,
        text: `@${targetUsername} is now a Community Admin.`,
      }).catch(() => {});
    } else if (memberAction === 'demote') {
      await emitSystemMessage({
        communityId,
        actorUid: user.uid,
        systemEvent: 'admin_updated',
        targetUid,
        targetUsername,
        text: `@${targetUsername} is no longer a Community Admin.`,
      }).catch(() => {});
    }

    const notifMessages: Record<string, string> = {
      kick: `You were removed from ${roomName}.`,
      mute: `You were muted in ${roomName}.`,
      unmute: `You were unmuted in ${roomName}.`,
      promote: `You were promoted to Community Admin in ${roomName}.`,
      demote: `Your Community Admin role in ${roomName} was removed.`,
    };

    await Promise.all([
      createNotification({
        uid: targetUid,
        title: memberAction === 'kick' ? 'Removed from Community' : 'Community Role Updated',
        message: notifMessages[memberAction] || 'Your community status changed.',
        type: `community_${memberAction}`,
        communityId,
        link: '/communities',
      }),
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: `community_${memberAction}`,
        targetId: `${communityId}:${targetUid}`,
        details: `${memberAction} @${targetUsername} in ${roomName}`,
      }),
      pushAdminFeed({
        category: 'community_member',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} ${memberAction} @${targetUsername} in ${roomName}`,
      }),
    ]);
  } catch (err) {
    throw asActionError(err);
  }
}

export async function reviewCommunityJoinRequest(params: {
  communityId: string;
  targetUid: string;
  decision: 'approved' | 'rejected';
  adminNote?: string;
}): Promise<{ decision: 'approved' | 'rejected' }> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const targetUid = sanitizeId(params.targetUid, 'member');
    const decision: 'approved' | 'rejected' =
      params.decision === 'approved' ? 'approved' : 'rejected';
    const adminNote = sanitizeText(params.adminNote, 240, '');

    const [callerSnap, adminRegistrySnap, callerMemSnap] = await Promise.all([
      getDoc(doc(db, 'users', user.uid)),
      getDoc(doc(db, 'admins', user.uid)),
      getDoc(doc(db, 'communities_state', communityId, 'members', user.uid)),
    ]);
    const adminUsername = String(callerSnap.data()?.username || 'Admin');
    const callerRole = String(callerSnap.data()?.role || 'user');
    const isSiteAdmin =
      isOwnerEmail(user.email) ||
      adminRegistrySnap.exists() ||
      callerRole === 'admin' ||
      callerRole === 'owner';
    const isRoomAdminCaller =
      callerMemSnap.exists() &&
      callerMemSnap.data().status === 'approved' &&
      callerMemSnap.data().role === 'admin';

    if (!isSiteAdmin && !isRoomAdminCaller) {
      throw new Error('Only platform admins or community admins can review join requests.');
    }

    const roomRef = doc(db, 'communities_state', communityId);
    const targetUserRef = doc(db, 'users', targetUid);
    const roomMemRef = doc(db, 'communities_state', communityId, 'members', targetUid);
    const userMemRef = doc(db, 'users', targetUid, 'memberships', communityId);
    const joinMsgRef = doc(db, 'communities_state', communityId, 'messages', `sys_join_${targetUid}`);
    const seed = getSeededCommunityCounts(communityId);

    let targetUsername = 'Trader';
    let targetDisplayName = 'Trader';
    let roomName = communityId;

    const runReviewTx = async () =>
      runTransaction(db, async (tx) => {
        const [roomSnap, targetUserSnap, roomMemSnap, userMemSnap, joinMsgSnap] = await Promise.all([
          tx.get(roomRef),
          tx.get(targetUserRef),
          tx.get(roomMemRef),
          tx.get(userMemRef),
          tx.get(joinMsgRef),
        ]);

        const curStatus = String(
          roomMemSnap.data()?.status || userMemSnap.data()?.status || ''
        );
        if (curStatus === 'approved') {
          throw new Error('This user is already an approved member.');
        }
        if (curStatus === 'rejected') {
          throw new Error('This join request has already been declined.');
        }
        if (curStatus !== 'pending') {
          throw new Error('No pending join request found for this user.');
        }

        targetUsername = sanitizeText(
          targetUserSnap.data()?.username || roomMemSnap.data()?.username || 'Trader',
          48,
          'Trader'
        );
        targetDisplayName = sanitizeText(
          targetUserSnap.data()?.displayName || roomMemSnap.data()?.displayName || targetUsername,
          64,
          targetUsername
        );
        roomName = String(
          roomSnap.data()?.name || findCatalogCommunity(communityId)?.name || communityId
        );

        let hadRoomPendingCount = false;

        if (!roomSnap.exists()) {
          tx.set(roomRef, {
            id: communityId,
            name: roomName,
            locked: false,
            botsEnabled: true,
            botChatStyle: 'casual_friendly',
            memberBase: seed.memberBase + (decision === 'approved' ? 1 : 0),
            onlineBase: seed.onlineBase,
            botCount: 25,
            activityLevel: 'medium',
            rules: 'Respect fellow traders. No spam, phishing links, or unsolicited DMs.',
            pinnedMessage: null,
            pendingJoinCount: 0,
            leaseHolder: '',
            leaseUntil: 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          const prevPendingCount = Number(roomSnap.data().pendingJoinCount || 0);
          hadRoomPendingCount = prevPendingCount > 0;
          const roomUpdates: Record<string, unknown> = {
            updatedAt: serverTimestamp(),
          };
          if (decision === 'approved') {
            roomUpdates.memberBase = Number(roomSnap.data().memberBase || seed.memberBase) + 1;
          }
          if (hadRoomPendingCount) {
            roomUpdates.pendingJoinCount = Math.max(0, prevPendingCount - 1);
          }
          if (decision === 'approved' || hadRoomPendingCount) {
            tx.update(roomRef, roomUpdates);
          }
        }

        tx.set(
          roomMemRef,
          {
            uid: targetUid,
            username: targetUsername,
            displayName: targetDisplayName,
            avatar: targetUserSnap.data()?.avatar || roomMemSnap.data()?.avatar || '',
            isBot: false,
            status: decision,
            role: 'member',
            ...(decision === 'approved' ? { joinedAt: serverTimestamp() } : {}),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        tx.set(
          userMemRef,
          {
            communityId,
            status: decision,
            role: 'member',
            ...(decision === 'approved' ? { joinedAt: serverTimestamp() } : {}),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        if (decision === 'approved' && !joinMsgSnap.exists()) {
          tx.set(joinMsgRef, {
            authorId: targetUid,
            authorUsername: 'System',
            authorAvatar: '',
            isAdmin: false,
            isBot: false,
            isSystem: true,
            systemEvent: 'member_join',
            targetUid,
            targetUsername,
            text: `${targetDisplayName} joined the group`,
            visibleAt: Date.now(),
            cancelled: false,
            createdAt: serverTimestamp(),
          });
        }

        return hadRoomPendingCount;
      });

    try {
      await runReviewTx();
    } catch (txErr) {
      const errMsg = txErr instanceof Error ? txErr.message.toLowerCase() : String(txErr).toLowerCase();
      const isPermErr =
        errMsg.includes('missing or insufficient permissions') || errMsg.includes('permission-denied');
      if (decision === 'rejected' && isPermErr) {
        // Legacy deployed Firestore rules may not yet include 'rejected' in incoming().status;
        // cleanly remove the pending join records so the user stays outside and can request again.
        const [roomSnap, targetUserSnap, roomMemSnap] = await Promise.all([
          getDoc(roomRef).catch(() => null),
          getDoc(targetUserRef).catch(() => null),
          getDoc(roomMemRef).catch(() => null),
        ]);
        targetUsername = sanitizeText(
          targetUserSnap?.data()?.username || roomMemSnap?.data()?.username || 'Trader',
          48,
          'Trader'
        );
        targetDisplayName = sanitizeText(
          targetUserSnap?.data()?.displayName || roomMemSnap?.data()?.displayName || targetUsername,
          64,
          targetUsername
        );
        roomName = String(
          roomSnap?.data()?.name || findCatalogCommunity(communityId)?.name || communityId
        );
        await Promise.all([deleteDoc(roomMemRef), deleteDoc(userMemRef)]);
      } else {
        throw txErr;
      }
    }

    try {
      const pendingSnap = await getDocs(
        query(
          collection(db, 'communities_state', communityId, 'members'),
          where('status', '==', 'pending'),
          limit(100)
        )
      );
      await updateDoc(roomRef, {
        pendingJoinCount: pendingSnap.size,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal
    }

    await Promise.all([
      createNotification({
        uid: targetUid,
        title:
          decision === 'approved'
            ? `Approved for ${roomName}`
            : `Request Declined for ${roomName}`,
        message:
          decision === 'approved'
            ? `Your join request for ${roomName} was approved. You now have full access to the community.`
            : `Your request to join ${roomName} was declined.${adminNote ? ` Reason: ${adminNote}` : ''}`,
        type: decision === 'approved' ? 'community_approved' : 'community_rejected',
        communityId,
        link: decision === 'approved' ? `/communities/${communityId}` : '/communities',
      }),
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: `community_join_${decision}`,
        targetId: `${communityId}:${targetUid}`,
        details: `${decision} @${targetUsername} join request for ${roomName}${adminNote ? ` — ${adminNote}` : ''}`,
      }),
      pushAdminFeed({
        category: 'community',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} ${decision} @${targetUsername}'s join request for ${roomName}`,
      }),
    ]);

    return { decision };
  } catch (err) {
    throw asActionError(err);
  }
}
