import {
  Timestamp,
  addDoc,
  collection,
  doc,
  getDoc,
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
  buildCongratsReplyPool,
  buildProfitScreenshotCaption,
  makeDefaultScreenshotDataUrl,
  pickNonRepeatingLines,
  TOPIC_LINES,
} from '../botContent';
import { getSeededCommunityCounts } from '../communityCounts';
import { db } from '../firebase';
import {
  asActionError,
  createNotification,
  normalizePlatformSettings,
  pushAdminFeed,
  pushAuditLog,
  requireAuthUser,
  safeNum,
  sanitizeId,
  sanitizeText,
} from './common';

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
    await setDoc(roomRef, {
      id: communityId,
      name: sanitizeText(params.name, 80, communityId),
      coin: sanitizeText(params.coin, 24, 'BTC'),
      category: sanitizeText(params.category, 32, 'Majors'),
      badgeColor: sanitizeText(params.badgeColor, 20, '#AB9FF2'),
      description: sanitizeText(params.description, 240, ''),
      locked: false,
      memberBase: seed.memberBase,
      onlineBase: seed.onlineBase,
      botCount: 24,
      activityLevel: 'medium',
      rules:
        '1. Be respectful to all traders.\n2. Manage your own risk and verify entries.\n3. No spam, external referral links, or unsolicited DMs.',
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

    const now = Date.now();
    const acquired = await runTransaction(db, async (tx) => {
      const roomSnap = await tx.get(roomRef);
      if (!roomSnap.exists()) return false;
      const room = roomSnap.data();
      if (room.locked) return false;
      if (Number(room.leaseUntil || 0) >= now && room.leaseHolder !== user.uid) return false;
      tx.update(roomRef, {
        leaseHolder: user.uid,
        leaseUntil: now + 40_000,
        updatedAt: serverTimestamp(),
      });
      return true;
    });

    if (!acquired) return { scheduled: 0 };

    const recentSnap = await getDocs(
      query(
        collection(db, 'communities_state', communityId, 'messages'),
        where('cancelled', '==', false),
        orderBy('createdAt', 'desc'),
        limit(30)
      )
    );

    const futureBots = recentSnap.docs.filter(
      (d) => Boolean(d.data().isBot) && Number(d.data().visibleAt || 0) > now
    );
    if (futureBots.length >= 2) return { scheduled: 0 };

    const recentTexts = new Set(recentSnap.docs.map((d) => String(d.data().text || '')));
    const lines = pickNonRepeatingLines(TOPIC_LINES.priceTalk, 4, recentTexts, {
      coin,
      price: livePrice,
    });
    const bots = [...BOT_PERSONAS].sort(() => Math.random() - 0.5).slice(0, lines.length);

    const batch = writeBatch(db);
    let offset = 2500;
    for (let i = 0; i < lines.length; i++) {
      offset += 5000 + Math.floor(Math.random() * 6500);
      const bot = bots[i];
      batch.set(doc(collection(db, 'communities_state', communityId, 'messages')), {
        authorId: bot.id,
        authorUsername: bot.username,
        authorAvatar: '',
        isAdmin: false,
        isBot: true,
        text: lines[i],
        visibleAt: now + offset,
        cancelled: false,
        createdAt: serverTimestamp(),
      });
    }
    await batch.commit();
    return { scheduled: lines.length };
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
        recentMessages: params.recentMessages,
      },
      { includeRequestId: false, retries: 0 }
    );

    if (!resp.ok || resp.skipped || !resp.text || !resp.personaId || !resp.personaUsername) {
      return;
    }

    const roomRef = doc(db, 'communities_state', communityId);
    const now = Date.now();
    // Acquire brief lease for write authorization if room is open (admins also pass rules directly)
    const canPost = await runTransaction(db, async (tx) => {
      const rSnap = await tx.get(roomRef);
      if (!rSnap.exists() || rSnap.data().locked) return false;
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

    const roomSnap = await getDoc(roomRef);
    if (roomSnap.exists()) {
      await updateDoc(roomRef, { locked, updatedAt: serverTimestamp() });
    } else {
      await setDoc(roomRef, { id: communityId, locked, updatedAt: serverTimestamp() }, { merge: true });
    }

    let cancelledCount = 0;
    if (locked) {
      cancelledCount = await cancelPendingBotMessages(communityId);
    }

    await Promise.all([
      pushAdminFeed({
        category: 'community_lock',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} ${locked ? 'locked' : 'opened'} community ${communityId}${cancelledCount ? ` (${cancelledCount} scheduled bots cancelled)` : ''}`,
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
    batch.set(roomRef, { pinnedMessage: null, updatedAt: serverTimestamp() }, { merge: true });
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
    const roomRef = doc(db, 'communities_state', communityId);
    const msgSnap = await getDoc(doc(db, 'communities_state', communityId, 'messages', messageId));
    if (!msgSnap.exists()) throw new Error('Message not found.');
    const m = msgSnap.data();
    await setDoc(
      roomRef,
      {
        pinnedMessage: {
          id: messageId,
          authorUsername: String(m.authorUsername || 'Admin'),
          text: String(m.text || '').slice(0, 200),
        },
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (err) {
    throw asActionError(err);
  }
}

export async function adminUnpinMessage(communityIdRaw: string): Promise<void> {
  try {
    requireAuthUser();
    const communityId = sanitizeId(communityIdRaw, 'community');
    await setDoc(
      doc(db, 'communities_state', communityId),
      { pinnedMessage: null, updatedAt: serverTimestamp() },
      { merge: true }
    );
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
      getDoc(roomRef),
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
      let uploadedImages: string[] = [];
      try {
        const shotsSnap = await getDocs(query(collection(db, 'screenshots'), limit(30)));
        uploadedImages = shotsSnap.docs.map((d) => String(d.data().imageData || '')).filter(Boolean);
      } catch {
        // Fallback smoothly to generated profit cards
      }

      const totalToSchedule =
        params.botAction === 'drop_screenshot' ? Math.min(count, 20) : Math.min(count, 40);
      const chatterPool = pickNonRepeatingLines(
        [...TOPIC_LINES.priceTalk, ...TOPIC_LINES.reactions],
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
          const profitUsd = 10_400 + Math.floor(Math.random() * 24_500);
          const leverage = [20, 25, 30, 50][i % 4];
          const side = i % 5 === 0 ? 'SHORT' : 'LONG';
          const roiPct = (140 + Math.floor(Math.random() * 280)).toFixed(1);
          const customImg =
            uploadedImages.length > 0 && i % 2 === 0
              ? uploadedImages[(i / 2) % uploadedImages.length]
              : undefined;
          const cardUrl =
            customImg ||
            makeDefaultScreenshotDataUrl(
              `${coin} Signal Execution`,
              coin,
              `+$${profitUsd.toLocaleString('en-US')}`,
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
    if (!roomSnap.data()?.locked) {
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

    const adminSnap = await getDoc(doc(db, 'users', user.uid));
    const adminUsername = String(adminSnap.data()?.username || 'Admin');
    const roomRef = doc(db, 'communities_state', communityId);
    const targetUserRef = doc(db, 'users', targetUid);
    const roomMemRef = doc(db, 'communities_state', communityId, 'members', targetUid);
    const userMemRef = doc(db, 'users', targetUid, 'memberships', communityId);

    let targetUsername = 'Trader';
    let roomName = communityId;

    await runTransaction(db, async (tx) => {
      const [roomSnap, targetUserSnap, roomMemSnap] = await Promise.all([
        tx.get(roomRef),
        tx.get(targetUserRef),
        tx.get(roomMemRef),
      ]);
      if (!targetUserSnap.exists()) throw new Error('Member account not found.');
      targetUsername = String(targetUserSnap.data().username || 'Trader');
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
        if (roomSnap.exists() && roomMemSnap.exists() && roomMemSnap.data().status === 'approved') {
          tx.update(roomRef, { memberBase: increment(-1), updatedAt: serverTimestamp() });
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
