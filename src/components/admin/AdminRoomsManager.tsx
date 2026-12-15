import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  Bot,
  Check,
  Clock,
  ExternalLink,
  FileText,
  ImagePlus,
  Lock,
  MessageSquare,
  Plus,
  Radio,
  Settings,
  Shield,
  Trash2,
  Unlock,
  UserMinus,
  UserPlus,
  Users,
  Volume2,
  VolumeX,
  XCircle,
  Zap,
} from 'lucide-react';
import { collection, doc, limit, onSnapshot, query, serverTimestamp, updateDoc, where } from 'firebase/firestore';
import { Link } from 'react-router-dom';
import { UserAvatar } from '../Avatar';
import { useToast } from '../Toast';
import { useAuth } from '../../hooks/useAuth';
import { useMarketPrices } from '../../hooks/useMarketPrices';
import { manageCommunity } from '../../lib/actions/adminActions';
import {
  addMemberToCommunity,
  adminBotAction,
  adminClearChat,
  adminDropSignal,
  adminMemberAction,
  adminToggleLock,
  ensureRoom as ensureRoomDoc,
  removeCommunityBot,
  reviewCommunityJoinRequest,
  saveCommunityRules,
  saveCommunityScreenshotProfitRange,
  setCommunityBotSettings,
  syncCommunityBots,
} from '../../lib/actions/communityActions';
import { BOT_CHAT_STYLES } from '../../lib/botContent';
import { COMMUNITY_CATEGORIES, COMMUNITY_CATALOG } from '../../lib/communityCatalog';
import { getCommunityCounts } from '../../lib/communityCounts';
import { db } from '../../lib/firebase';
import { handleFirestoreError, OperationType } from '../../lib/firestoreErrors';
import { formatDateTime, formatUsd } from '../../lib/format';
import { computeRequiredBalanceUsd } from '../../lib/signalScenario';
import type { BotChatStyle, CommunityMember, CommunityState } from '../../types';

interface AdminRoomsManagerProps {
  isSiteAdmin: boolean;
  managedCommunityIds: string[];
  liveRooms: Record<string, CommunityState>;
  verifiedPendingRooms?: Array<{ id: string; name: string; count: number }>;
  onVerifiedPendingSync?: (communityId: string, count: number, roomName?: string) => void;
}

function getTimestampMillis(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'number') return ts;
  if (typeof ts === 'object' && ts !== null && 'toMillis' in ts) {
    const fn = (ts as { toMillis?: () => number }).toMillis;
    if (typeof fn === 'function') return fn.call(ts);
  }
  return 0;
}

export const AdminRoomsManager: React.FC<AdminRoomsManagerProps> = ({
  isSiteAdmin,
  managedCommunityIds,
  liveRooms,
  verifiedPendingRooms = [],
  onVerifiedPendingSync,
}) => {
  const { settings } = useAuth();
  const { coins, getPrice } = useMarketPrices();
  const { showToast } = useToast();

  const availableRooms = useMemo(() => {
    const mergedMap = new Map<
      string,
      { id: string; name: string; coin: string; category: string; badgeColor: string; description: string }
    >();
    for (const c of COMMUNITY_CATALOG) {
      mergedMap.set(c.id, c);
    }
    for (const r of Object.values(liveRooms)) {
      const prev = mergedMap.get(r.id);
      mergedMap.set(r.id, {
        id: r.id,
        name: r.name || prev?.name || r.id,
        coin: r.coin || prev?.coin || 'BTC',
        category: r.category || prev?.category || 'Majors',
        badgeColor: r.badgeColor || prev?.badgeColor || '#AB9FF2',
        description: r.description || prev?.description || '',
      });
    }
    const all = Array.from(mergedMap.values());
    if (isSiteAdmin) return all;
    const allowed = new Set(managedCommunityIds);
    return all.filter((r) => allowed.has(r.id));
  }, [liveRooms, isSiteAdmin, managedCommunityIds]);

  const [roomSearch, setRoomSearch] = useState('');
  const [selectedRoomId, setSelectedRoomId] = useState<string>('');
  const [roomSection, setRoomSection] = useState<'members' | 'requests' | 'settings'>('members');
  const [members, setMembers] = useState<CommunityMember[]>([]);
  const [pendingMembers, setPendingMembers] = useState<CommunityMember[]>([]);
  const [pendingLoadedRoomId, setPendingLoadedRoomId] = useState<string>('');
  const [reviewingUid, setReviewingUid] = useState<string | null>(null);
  const [memberSearch, setMemberSearch] = useState('');
  const [newBotUsername, setNewBotUsername] = useState('');
  const [newBotStyle, setNewBotStyle] = useState<'veteran' | 'cautious' | 'hype' | 'newbie' | 'skeptic'>('veteran');
  const [rulesDraft, setRulesDraft] = useState<Array<{ id: string; title: string; body: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [welcomeTarget, setWelcomeTarget] = useState('');
  const [profitMinInput, setProfitMinInput] = useState('');
  const [profitMaxInput, setProfitMaxInput] = useState('');

  // Drop signal state
  const [sigPair, setSigPair] = useState('BTC/USDT');
  const [sigCoinId, setSigCoinId] = useState('BTCUSDT');
  const [sigDirection, setSigDirection] = useState<'buy' | 'sell'>('buy');
  const [sigEntry, setSigEntry] = useState('');
  const [sigTp, setSigTp] = useState('');
  const [sigSl, setSigSl] = useState('');
  const [sigLev, setSigLev] = useState('20');
  const [sigDuration, setSigDuration] = useState('15');
  const [sigUnits, setSigUnits] = useState('1');
  const [sigOutcome, setSigOutcome] = useState<'profit' | 'loss'>('profit');
  const [sigScenarioPct, setSigScenarioPct] = useState('25');
  const [sigNote, setSigNote] = useState('');
  const [targetProfitUsd, setTargetProfitUsd] = useState('');
  const [targetStakeUsd, setTargetStakeUsd] = useState('100');
  const [sigFormError, setSigFormError] = useState('');

  // Create / edit community form (Site Admin only)
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newRoomId, setNewRoomId] = useState('');
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomCoin, setNewRoomCoin] = useState('BTC');
  const [newRoomCat, setNewRoomCat] = useState('Majors');
  const [newRoomDesc, setNewRoomDesc] = useState('');
  const [newRoomBotCount, setNewRoomBotCount] = useState('25');

  useEffect(() => {
    if (!selectedRoomId && availableRooms.length > 0) {
      setSelectedRoomId(availableRooms[0].id);
    }
  }, [availableRooms, selectedRoomId]);

  const selectedRoomMeta = useMemo(
    () => availableRooms.find((r) => r.id === selectedRoomId) || null,
    [availableRooms, selectedRoomId]
  );
  const [selectedLiveRoomState, setSelectedLiveRoomState] = useState<CommunityState | undefined>(undefined);
  const selectedRoomState = selectedLiveRoomState || (selectedRoomId ? liveRooms[selectedRoomId] : undefined);

  useEffect(() => {
    if (!selectedRoomId) {
      setSelectedLiveRoomState(undefined);
      return;
    }
    const unsubRoom = onSnapshot(
      doc(db, 'communities_state', selectedRoomId),
      (snap) => {
        if (snap.exists()) {
          setSelectedLiveRoomState({ id: snap.id, ...(snap.data() as Omit<CommunityState, 'id'>) });
        } else {
          setSelectedLiveRoomState(undefined);
        }
      },
      () => {
        setSelectedLiveRoomState(undefined);
      }
    );
    return unsubRoom;
  }, [selectedRoomId]);

  useEffect(() => {
    if (!selectedRoomId) {
      setMembers([]);
      setPendingMembers([]);
      setPendingLoadedRoomId('');
      return;
    }
    const unsubRoster = onSnapshot(
      query(
        collection(db, 'communities_state', selectedRoomId, 'members'),
        where('status', 'in', ['approved', 'muted']),
        limit(200)
      ),
      (snap) => {
        setMembers(snap.docs.map((d) => d.data() as CommunityMember));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `communities_state/${selectedRoomId}/members`)
    );
    const unsubPending = onSnapshot(
      query(
        collection(db, 'communities_state', selectedRoomId, 'members'),
        where('status', '==', 'pending'),
        limit(100)
      ),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as CommunityMember);
        list.sort(
          (a, b) =>
            getTimestampMillis(a.joinedAt || a.updatedAt) -
            getTimestampMillis(b.joinedAt || b.updatedAt)
        );
        setPendingMembers(list);
        setPendingLoadedRoomId(selectedRoomId);
        onVerifiedPendingSync?.(selectedRoomId, list.length, selectedRoomMeta?.name);
      },
      (err) =>
        handleFirestoreError(
          err,
          OperationType.LIST,
          `communities_state/${selectedRoomId}/members/pending`
        )
    );
    return () => {
      unsubRoster();
      unsubPending();
    };
  }, [selectedRoomId, selectedRoomMeta?.name, onVerifiedPendingSync]);

  useEffect(() => {
    if (!selectedRoomId || pendingLoadedRoomId !== selectedRoomId || !selectedRoomState) return;
    if (Number(selectedRoomState.pendingJoinCount || 0) !== pendingMembers.length) {
      void updateDoc(doc(db, 'communities_state', selectedRoomId), {
        pendingJoinCount: pendingMembers.length,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }
  }, [selectedRoomId, pendingLoadedRoomId, selectedRoomState, pendingMembers.length]);

  useEffect(() => {
    if (Array.isArray(selectedRoomState?.rulesList) && selectedRoomState.rulesList.length > 0) {
      setRulesDraft(
        selectedRoomState.rulesList.map((r) => ({ id: r.id, title: r.title, body: r.body }))
      );
      return;
    }
    const raw =
      selectedRoomState?.rules ||
      '1. Respect every trader — Keep discussions constructive across all sessions.\n2. Manage your own risk — Verify entries, leverage, and stop-loss levels before trading.\n3. Zero spam or phishing — No external referral links, impersonation, or unsolicited DMs.';
    setRulesDraft(
      raw
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line, idx) => {
          const cleaned = line.replace(/^\d+\.\s*/, '');
          const parts = cleaned.split(/\s+[—-]\s+/);
          return {
            id: `rule_${idx + 1}`,
            title: parts[0] || `Rule ${idx + 1}`,
            body: parts.slice(1).join(' — '),
          };
        })
    );
  }, [selectedRoomId, selectedRoomState?.rulesList, selectedRoomState?.rules]);

  useEffect(() => {
    const minVal = selectedRoomState?.screenshotProfitMin;
    const maxVal = selectedRoomState?.screenshotProfitMax;
    setProfitMinInput(
      typeof minVal === 'number' && Number.isFinite(minVal) ? String(minVal) : ''
    );
    setProfitMaxInput(
      typeof maxVal === 'number' && Number.isFinite(maxVal) ? String(maxVal) : ''
    );
  }, [
    selectedRoomId,
    selectedRoomState?.screenshotProfitMin,
    selectedRoomState?.screenshotProfitMax,
  ]);

  const filteredRooms = useMemo(() => {
    const q = roomSearch.trim().toLowerCase();
    const list = q
      ? availableRooms.filter(
          (r) =>
            r.name.toLowerCase().includes(q) ||
            r.coin.toLowerCase().includes(q) ||
            r.id.toLowerCase().includes(q)
        )
      : availableRooms;
    return list.slice(0, 60);
  }, [availableRooms, roomSearch]);

  const activeMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase().replace(/^@/, '');
    return members
      .filter((m) => {
        if (m.status !== 'approved' && m.status !== 'muted') return false;
        if (!q) return true;
        return (
          m.username.toLowerCase().includes(q) ||
          String(m.displayName || '').toLowerCase().includes(q) ||
          m.uid.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (a.role === 'admin' && b.role !== 'admin') return -1;
        if (a.role !== 'admin' && b.role === 'admin') return 1;
        return a.username.localeCompare(b.username);
      });
  }, [members, memberSearch]);

  const roomCounts = selectedRoomMeta
    ? getCommunityCounts(selectedRoomMeta.id, selectedRoomState)
    : { membersCount: 0, onlineCount: 0 };

  const pendingRoomsDisplay = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const room of verifiedPendingRooms) {
      if (!isSiteAdmin && !managedCommunityIds.includes(room.id)) continue;
      if (room.count <= 0) continue;
      const meta = availableRooms.find((r) => r.id === room.id);
      map.set(room.id, {
        id: room.id,
        name: meta?.name || room.name || room.id,
        count: room.count,
      });
    }
    if (selectedRoomId && pendingLoadedRoomId === selectedRoomId) {
      if (pendingMembers.length > 0) {
        const meta = availableRooms.find((r) => r.id === selectedRoomId);
        map.set(selectedRoomId, {
          id: selectedRoomId,
          name: meta?.name || selectedRoomState?.name || selectedRoomId,
          count: pendingMembers.length,
        });
      } else {
        map.delete(selectedRoomId);
      }
    }
    return Array.from(map.values());
  }, [
    verifiedPendingRooms,
    availableRooms,
    isSiteAdmin,
    managedCommunityIds,
    selectedRoomId,
    pendingLoadedRoomId,
    selectedRoomState?.name,
    pendingMembers.length,
  ]);

  const ensureRoom = async () => {
    if (!selectedRoomMeta) return;
    await ensureRoomDoc({
      communityId: selectedRoomMeta.id,
      name: selectedRoomMeta.name,
      coin: selectedRoomMeta.coin,
      category: selectedRoomMeta.category,
      description: selectedRoomMeta.description,
      badgeColor: selectedRoomMeta.badgeColor,
    });
  };

  const handleToggleLock = async () => {
    if (!selectedRoomMeta) return;
    setBusy(true);
    try {
      await ensureRoom();
      const nextLocked = !(selectedRoomState?.locked ?? false);
      const res = await adminToggleLock(selectedRoomMeta.id, nextLocked);
      showToast(
        nextLocked
          ? `Room locked${res.cancelledCount ? ` (${res.cancelledCount} queued messages cancelled)` : ''}.`
          : 'Room opened.',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to toggle room lock.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleClearChat = async () => {
    if (!selectedRoomMeta) return;
    if (!confirmClear) {
      setConfirmClear(true);
      setTimeout(() => setConfirmClear(false), 4000);
      return;
    }
    setBusy(true);
    setConfirmClear(false);
    try {
      await adminClearChat(selectedRoomMeta.id);
      showToast('Chat messages cleared.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to clear chat.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleBots = async () => {
    if (!selectedRoomMeta) return;
    setBusy(true);
    try {
      await ensureRoom();
      const nextEnabled = selectedRoomState?.botsEnabled === false;
      const res = await setCommunityBotSettings({
        communityId: selectedRoomMeta.id,
        botsEnabled: nextEnabled,
      });
      showToast(
        nextEnabled
          ? `Bot chatting turned ON for ${selectedRoomMeta.name}.`
          : `Bot chatting turned OFF${res.cancelledCount ? ` (${res.cancelledCount} queued messages cancelled)` : ''}.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update bot status.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleChangeBotStyle = async (style: BotChatStyle) => {
    if (!selectedRoomMeta) return;
    setBusy(true);
    try {
      await ensureRoom();
      await setCommunityBotSettings({
        communityId: selectedRoomMeta.id,
        botChatStyle: style,
      });
      const label = BOT_CHAT_STYLES.find((s) => s.id === style)?.label || style;
      showToast(`Bot conversation style set to ${label}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update conversation style.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleBotAction = async (
    botAction: 'say_active' | 'congratulate' | 'welcome_user' | 'drop_screenshot' | 'drop_all',
    count = 10,
    targetUsername?: string
  ) => {
    if (!selectedRoomMeta) return;
    setBusy(true);
    try {
      await ensureRoom();
      const coinPrice = getPrice(`${selectedRoomMeta.coin}USDT`) || getPrice(selectedRoomMeta.coin) || 0;
      await adminBotAction({
        communityId: selectedRoomMeta.id,
        botAction,
        coin: selectedRoomMeta.coin,
        livePrice: coinPrice ? `$${coinPrice.toFixed(2)}` : 'current levels',
        count,
        targetUsername,
        profitMin: selectedRoomState?.screenshotProfitMin ?? null,
        profitMax: selectedRoomState?.screenshotProfitMax ?? null,
      });
      if (botAction === 'welcome_user') setWelcomeTarget('');
      showToast(`Triggered ${botAction.replace('_', ' ')} in ${selectedRoomMeta.name}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Action failed.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveProfitRange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoomMeta) return;
    const minNum = Number(profitMinInput);
    const maxNum = Number(profitMaxInput);
    if (
      profitMinInput.trim() === '' ||
      profitMaxInput.trim() === '' ||
      !Number.isFinite(minNum) ||
      !Number.isFinite(maxNum) ||
      minNum < 1 ||
      maxNum > 10_000_000
    ) {
      showToast('Enter valid Min and Max profit amounts between $1 and $10,000,000.', 'error');
      return;
    }
    if (minNum > maxNum) {
      showToast('Min profit cannot be greater than Max profit.', 'error');
      return;
    }

    setBusy(true);
    try {
      const saved = await saveCommunityScreenshotProfitRange({
        communityId: selectedRoomMeta.id,
        minProfitUsd: minNum,
        maxProfitUsd: maxNum,
        name: selectedRoomMeta.name,
        coin: selectedRoomMeta.coin,
        category: selectedRoomMeta.category,
        description: selectedRoomMeta.description,
        badgeColor: selectedRoomMeta.badgeColor,
      });
      showToast(
        `PnL card profit limit for ${selectedRoomMeta.name} set to ${formatUsd(saved.screenshotProfitMin ?? minNum)} – ${formatUsd(saved.screenshotProfitMax ?? maxNum)}.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save PnL profit limit.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleResetProfitRange = async () => {
    if (!selectedRoomMeta) return;
    setBusy(true);
    try {
      await saveCommunityScreenshotProfitRange({
        communityId: selectedRoomMeta.id,
        minProfitUsd: null,
        maxProfitUsd: null,
        name: selectedRoomMeta.name,
        coin: selectedRoomMeta.coin,
        category: selectedRoomMeta.category,
        description: selectedRoomMeta.description,
        badgeColor: selectedRoomMeta.badgeColor,
      });
      setProfitMinInput('');
      setProfitMaxInput('');
      showToast(`PnL card profit limit for ${selectedRoomMeta.name} reset to default.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to reset PnL profit limit.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleMemberAction = async (
    targetUid: string,
    memberAction: 'kick' | 'mute' | 'unmute' | 'promote' | 'demote'
  ) => {
    if (!selectedRoomMeta) return;
    setBusy(true);
    try {
      await adminMemberAction({
        communityId: selectedRoomMeta.id,
        targetUid,
        memberAction,
      });
      showToast(`Member action (${memberAction}) completed.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update member.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleReviewJoinRequest = async (
    targetUid: string,
    decision: 'approved' | 'rejected'
  ) => {
    if (!selectedRoomMeta) return;
    setReviewingUid(targetUid);
    try {
      await ensureRoom();
      await reviewCommunityJoinRequest({
        communityId: selectedRoomMeta.id,
        targetUid,
        decision,
      });
      showToast(
        decision === 'approved'
          ? `Accepted join request for ${selectedRoomMeta.name}.`
          : `Rejected join request for ${selectedRoomMeta.name}.`,
        decision === 'approved' ? 'success' : 'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to review join request.', 'error');
    } finally {
      setReviewingUid(null);
    }
  };

  const handleDropSignal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoomMeta) return;
    setSigFormError('');

    const entry = Number(sigEntry);
    const tp = Number(sigTp);
    const sl = Number(sigSl);
    if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(tp) || tp <= 0 || !Number.isFinite(sl) || sl <= 0) {
      const msg = 'Enter valid positive Entry, Target, and Stop prices.';
      setSigFormError(msg);
      showToast(msg, 'error');
      return;
    }
    if (sigDirection === 'buy' && (sl >= entry || tp <= entry)) {
      const msg = 'For Buy / Long, Stop must be below Entry and Target must be above Entry.';
      setSigFormError(msg);
      showToast(msg, 'error');
      return;
    }
    if (sigDirection === 'sell' && (sl <= entry || tp >= entry)) {
      const msg = 'For Sell / Short, Stop must be above Entry and Target must be below Entry.';
      setSigFormError(msg);
      showToast(msg, 'error');
      return;
    }

    const unitsNum = Number(sigUnits);
    if (sigUnits.trim() === '' || !Number.isFinite(unitsNum) || unitsNum <= 0) {
      const msg = 'Enter required units';
      setSigFormError(msg);
      showToast(msg, 'error');
      return;
    }

    const minPct = settings.minResultPct;
    const maxPct = sigOutcome === 'loss' ? settings.maxLossPct : settings.maxProfitPct;
    const pctNum = Number(sigScenarioPct);
    if (sigScenarioPct.trim() === '' || !Number.isFinite(pctNum) || pctNum < minPct || pctNum > maxPct) {
      const msg = `Result % must be between ${minPct}% and ${maxPct}%.`;
      setSigFormError(msg);
      showToast(msg, 'error');
      return;
    }

    setBusy(true);
    try {
      await ensureRoom();
      await adminDropSignal({
        communityId: selectedRoomMeta.id,
        communityName: selectedRoomMeta.name,
        pair: sigPair,
        coinId: sigCoinId,
        direction: sigDirection,
        entry,
        takeProfit: tp,
        stopLoss: sl,
        leverage: Number(sigLev || 10),
        durationMinutes: Number(sigDuration || 15),
        requiredUnits: unitsNum,
        scenarioOutcome: sigOutcome,
        scenarioPct: pctNum,
        note: sigNote.trim(),
      });
      setSigNote('');
      setSigFormError('');
      showToast(`Timed signal posted in ${selectedRoomMeta.name}.`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to drop signal.';
      setSigFormError(msg);
      showToast(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCommunity = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = newRoomId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-');
    if (id.length < 3 || newRoomName.trim().length < 3) {
      showToast('Provide a valid room ID and name.', 'error');
      return;
    }
    setBusy(true);
    try {
      await manageCommunity({
        op: 'upsert',
        communityId: id,
        name: newRoomName.trim(),
        coin: newRoomCoin.trim().toUpperCase() || 'BTC',
        category: newRoomCat,
        description: newRoomDesc.trim(),
        botCount: Number(newRoomBotCount || 25),
      });
      setSelectedRoomId(id);
      setShowCreateForm(false);
      setNewRoomId('');
      setNewRoomName('');
      setNewRoomDesc('');
      showToast('Community saved.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create community.', 'error');
    } finally {
      setBusy(false);
    }
  };

  if (availableRooms.length === 0) {
    return (
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-8 text-center text-sm text-zinc-400">
        No assigned communities found for this account.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Room Selector & Create Toggle */}
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold">Community Controls &amp; Signals</h2>
            <p className="text-xs text-zinc-400">
              Select a desk to lock/open chat, moderate members, run activity, or drop trading signals.
            </p>
          </div>
          {isSiteAdmin && (
            <button
              type="button"
              onClick={() => setShowCreateForm((v) => !v)}
              className="min-h-[40px] px-3.5 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>{showCreateForm ? 'Close Form' : 'New Community'}</span>
            </button>
          )}
        </div>

        {showCreateForm && isSiteAdmin && (
          <form
            onSubmit={(e) => void handleCreateCommunity(e)}
            className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 grid grid-cols-1 sm:grid-cols-3 gap-3"
          >
            <input
              type="text"
              required
              value={newRoomId}
              onChange={(e) => setNewRoomId(e.target.value)}
              placeholder="Room slug (e.g. gold-london-vip)"
              className="min-h-[42px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm text-white"
            />
            <input
              type="text"
              required
              value={newRoomName}
              onChange={(e) => setNewRoomName(e.target.value)}
              placeholder="Room Name"
              className="min-h-[42px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm text-white"
            />
            <input
              type="text"
              value={newRoomCoin}
              onChange={(e) => setNewRoomCoin(e.target.value)}
              placeholder="Coin (BTC, XAU...)"
              className="min-h-[42px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm text-white"
            />
            <select
              value={newRoomCat}
              onChange={(e) => setNewRoomCat(e.target.value)}
              className="min-h-[42px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm text-white"
            >
              {COMMUNITY_CATEGORIES.filter((c) => c !== 'All' && c !== 'Joined').map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              type="number"
              min={0}
              max={200}
              value={newRoomBotCount}
              onChange={(e) => setNewRoomBotCount(e.target.value)}
              placeholder="Active desk size"
              className="min-h-[42px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm text-white"
            />
            <input
              type="text"
              value={newRoomDesc}
              onChange={(e) => setNewRoomDesc(e.target.value)}
              placeholder="Short description"
              className="min-h-[42px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm text-white sm:col-span-2"
            />
            <button
              type="submit"
              disabled={busy}
              className="min-h-[42px] rounded-xl bg-[#22C55E] text-[#0B0B0F] font-bold text-xs"
            >
              Save Community
            </button>
          </form>
        )}

        {pendingRoomsDisplay.length > 0 && (
          <div className="rounded-2xl bg-amber-500/10 border border-amber-500/30 p-3 space-y-2">
            <div className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              <span>Communities With Pending Join Requests ({pendingRoomsDisplay.length})</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {pendingRoomsDisplay.map((room) => {
                const active = selectedRoomId === room.id;
                return (
                  <button
                    key={room.id}
                    type="button"
                    onClick={() => {
                      setSelectedRoomId(room.id);
                      setRoomSection('requests');
                    }}
                    className={`min-h-[32px] px-3 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                      active
                        ? 'bg-amber-400 text-[#0B0B0F]'
                        : 'bg-[#14141B] border border-amber-500/35 text-amber-200 hover:border-amber-400'
                    }`}
                  >
                    <span>{room.name}</span>
                    <span
                      className={`font-mono-tabular px-1.5 py-0.5 rounded text-[10px] font-bold ${
                        active ? 'bg-[#0B0B0F]/20 text-[#0B0B0F]' : 'bg-amber-500/20 text-amber-300'
                      }`}
                    >
                      {room.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input
            type="search"
            value={roomSearch}
            onChange={(e) => setRoomSearch(e.target.value)}
            placeholder="Filter communities by name or coin..."
            className="min-h-[44px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-base sm:text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
          />
          <select
            value={selectedRoomId}
            onChange={(e) => setSelectedRoomId(e.target.value)}
            className="min-h-[44px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-base sm:text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
          >
            {filteredRooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} ({r.coin})
              </option>
            ))}
          </select>
        </div>

        {selectedRoomMeta && (
          <div className="pt-2 border-t border-[#23232F] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setRoomSection('members')}
                className={`min-h-[40px] px-4 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors ${
                  roomSection === 'members'
                    ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                    : 'bg-[#1C1C26] border border-[#2C2C3D] text-zinc-200 hover:border-[#AB9FF2]/60'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span>Members</span>
                <span
                  className={`font-mono-tabular px-1.5 py-0.5 rounded text-[10px] ${
                    roomSection === 'members'
                      ? 'bg-[#0B0B0F]/15 text-[#0B0B0F]'
                      : 'bg-[#14141B] text-zinc-400'
                  }`}
                >
                  {members.filter((m) => m.status === 'approved' || m.status === 'muted').length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setRoomSection('requests')}
                className={`min-h-[40px] px-4 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors ${
                  roomSection === 'requests'
                    ? 'bg-amber-400 text-[#0B0B0F]'
                    : pendingMembers.length > 0
                      ? 'bg-amber-500/15 border border-amber-500/40 text-amber-200 hover:border-amber-400'
                      : 'bg-[#1C1C26] border border-[#2C2C3D] text-zinc-200 hover:border-[#AB9FF2]/60'
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                <span>Join Requests</span>
                <span
                  className={`font-mono-tabular px-1.5 py-0.5 rounded text-[10px] ${
                    roomSection === 'requests'
                      ? 'bg-[#0B0B0F]/20 text-[#0B0B0F]'
                      : pendingMembers.length > 0
                        ? 'bg-amber-500/25 text-amber-200'
                        : 'bg-[#14141B] text-zinc-400'
                  }`}
                >
                  {pendingMembers.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setRoomSection('settings')}
                className={`min-h-[40px] px-4 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors ${
                  roomSection === 'settings'
                    ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                    : 'bg-[#1C1C26] border border-[#2C2C3D] text-zinc-200 hover:border-[#AB9FF2]/60'
                }`}
              >
                <Settings className="w-3.5 h-3.5" />
                <span>Settings</span>
              </button>
            </div>

            <Link
              to={`/communities/${selectedRoomMeta.id}`}
              className="min-h-[40px] px-3.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-semibold text-zinc-200 flex items-center gap-1.5"
            >
              <span>Open Room</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </div>
        )}
      </div>

      {selectedRoomMeta && roomSection === 'settings' && (
        <div className="space-y-6">
          {/* Room Settings & Quick Controls */}
          <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Settings className="w-4 h-4 text-[#AB9FF2]" />
                <h3 className="font-semibold text-sm">
                  Community Settings &amp; Controls — {selectedRoomMeta.name}
                </h3>
              </div>
              <span className="text-xs text-zinc-400 font-mono-tabular">
                {selectedRoomState?.locked ? 'Locked' : 'Open'} ·{' '}
                {selectedRoomState?.botsEnabled === false ? 'Bots OFF' : 'Bots ON'} ·{' '}
                {roomCounts.membersCount} total members
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleToggleLock()}
                className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 ${
                  selectedRoomState?.locked
                    ? 'bg-[#22C55E] text-[#0B0B0F]'
                    : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                }`}
              >
                {selectedRoomState?.locked ? (
                  <>
                    <Unlock className="w-3.5 h-3.5" />
                    <span>Open Group</span>
                  </>
                ) : (
                  <>
                    <Lock className="w-3.5 h-3.5" />
                    <span>Lock Group</span>
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleToggleBots()}
                className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 ${
                  selectedRoomState?.botsEnabled === false
                    ? 'bg-zinc-800 border border-zinc-700 text-zinc-300'
                    : 'bg-[#22C55E]/15 text-[#4ADE80] border border-[#22C55E]/35'
                }`}
              >
                <Bot className="w-3.5 h-3.5" />
                <span>{selectedRoomState?.botsEnabled === false ? 'Bots: OFF (Turn ON)' : 'Bots: ON (Turn OFF)'}</span>
              </button>

              <button
                type="button"
                disabled={busy || selectedRoomState?.botsEnabled === false}
                onClick={() => void handleBotAction('say_active')}
                className="min-h-[40px] px-3.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40"
              >
                <MessageSquare className="w-3.5 h-3.5 text-[#AB9FF2]" />
                <span>Say Active</span>
              </button>

              <button
                type="button"
                disabled={busy || selectedRoomState?.botsEnabled === false}
                onClick={() => void handleBotAction('congratulate')}
                className="min-h-[40px] px-3.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40"
              >
                <Award className="w-3.5 h-3.5 text-[#AB9FF2]" />
                <span>Congratulate</span>
              </button>

              <button
                type="button"
                disabled={busy || selectedRoomState?.botsEnabled === false}
                onClick={() => void handleBotAction('drop_screenshot', 20)}
                className="min-h-[40px] px-3.5 rounded-xl bg-[#22C55E]/15 text-[#22C55E] border border-[#22C55E]/30 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40"
              >
                <ImagePlus className="w-3.5 h-3.5" />
                <span>Drop Screenshot (20)</span>
              </button>

              <button
                type="button"
                disabled={busy || selectedRoomState?.botsEnabled === false}
                onClick={() => void handleBotAction('drop_all', 40)}
                className="min-h-[40px] px-3.5 rounded-xl bg-[#22C55E]/15 text-[#22C55E] border border-[#22C55E]/30 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>Drop All (40)</span>
              </button>

              <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
                <input
                  type="text"
                  value={welcomeTarget}
                  onChange={(e) => setWelcomeTarget(e.target.value)}
                  placeholder="@username to welcome"
                  className="min-h-[40px] flex-1 sm:flex-initial w-full sm:w-44 min-w-0 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-xs text-white focus:outline-none focus:border-[#AB9FF2]"
                />
                <button
                  type="button"
                  disabled={busy || selectedRoomState?.botsEnabled === false || !welcomeTarget.trim().replace(/^@/, '')}
                  onClick={() =>
                    void handleBotAction('welcome_user', 6, welcomeTarget.trim().replace(/^@/, ''))
                  }
                  className="min-h-[40px] px-3 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold flex items-center gap-1 disabled:opacity-40 shrink-0"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Welcome</span>
                </button>
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleClearChat()}
                className="min-h-[40px] px-3.5 rounded-xl bg-red-500/15 text-red-400 border border-red-500/30 text-xs font-semibold flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{confirmClear ? 'Tap again to confirm clear' : 'Clear Chat'}</span>
              </button>
            </div>

            <div className="pt-3 border-t border-[#23232F] grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
              <div>
                <h4 className="text-xs font-semibold text-white">Bot Conversation Style</h4>
                <p className="text-[11px] text-zinc-400">
                  {BOT_CHAT_STYLES.find(
                    (s) => s.id === (selectedRoomState?.botChatStyle || 'casual_friendly')
                  )?.description}
                </p>
              </div>
              <select
                value={selectedRoomState?.botChatStyle || 'casual_friendly'}
                disabled={busy}
                onChange={(e) => void handleChangeBotStyle(e.target.value as BotChatStyle)}
                className="min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-xs text-white focus:outline-none focus:border-[#AB9FF2]"
              >
                {BOT_CHAT_STYLES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>

            <form
              noValidate
              onSubmit={(e) => void handleSaveProfitRange(e)}
              className="mt-2 pt-3 border-t border-[#23232F] space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-semibold text-white">
                    Auto-Generated PnL Card Profit Limit ({selectedRoomMeta.coin})
                  </h4>
                  <p className="text-[11px] text-zinc-400">
                    Random digits between Min and Max USD will appear on auto-generated PnL cards in {selectedRoomMeta.name}. Each group has its own range.
                  </p>
                </div>
                <span className="text-[11px] font-mono-tabular px-2.5 py-1 rounded-lg bg-[#1C1C26] border border-[#2C2C3D] text-[#AB9FF2]">
                  {typeof selectedRoomState?.screenshotProfitMin === 'number' &&
                  typeof selectedRoomState?.screenshotProfitMax === 'number'
                    ? `Active: ${formatUsd(selectedRoomState.screenshotProfitMin)} – ${formatUsd(selectedRoomState.screenshotProfitMax)}`
                    : 'Default: $10,400 – $34,899'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end">
                <div>
                  <label className="text-[10px] text-zinc-400 block mb-1">Min Profit ($)</label>
                  <input
                    type="number"
                    step="any"
                    min={1}
                    max={10000000}
                    value={profitMinInput}
                    onChange={(e) => setProfitMinInput(e.target.value)}
                    placeholder="e.g. 600"
                    className="w-full min-h-[38px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-xs font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-zinc-400 block mb-1">Max Profit ($)</label>
                  <input
                    type="number"
                    step="any"
                    min={1}
                    max={10000000}
                    value={profitMaxInput}
                    onChange={(e) => setProfitMaxInput(e.target.value)}
                    placeholder="e.g. 1000"
                    className="w-full min-h-[38px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-xs font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-[38px] px-3.5 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold disabled:opacity-40"
                >
                  Save Profit Limit
                </button>
                {typeof selectedRoomState?.screenshotProfitMin === 'number' &&
                  typeof selectedRoomState?.screenshotProfitMax === 'number' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleResetProfitRange()}
                      className="min-h-[38px] px-3.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-zinc-300 hover:border-[#AB9FF2]/60 disabled:opacity-40"
                    >
                      Reset Default
                    </button>
                  )}
              </div>
            </form>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Drop Signal Form */}
        <form
          noValidate
          onSubmit={(e) => void handleDropSignal(e)}
          className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-sm">
              <Radio className="w-4 h-4 text-[#22C55E]" />
              <h3>Drop Signal in {selectedRoomMeta?.name}</h3>
            </div>
            <span className="text-[10px] font-semibold text-[#AB9FF2] uppercase tracking-wider">
              Timed Signal
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <select
              value={sigCoinId}
              onChange={(e) => {
                const c = coins.find((item) => item.id === e.target.value);
                setSigCoinId(e.target.value);
                if (c) {
                  setSigPair(c.symbol);
                  const live = getPrice(c.id) || c.basePrice;
                  if (live) {
                    setSigEntry(String(live));
                    setSigTp(String(Number((live * 1.03).toFixed(c.decimals))));
                    setSigSl(String(Number((live * 0.985).toFixed(c.decimals))));
                  }
                }
              }}
              className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white"
            >
              {coins.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.symbol}
                </option>
              ))}
            </select>

            <select
              value={sigDirection}
              onChange={(e) => setSigDirection(e.target.value === 'sell' ? 'sell' : 'buy')}
              className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white"
            >
              <option value="buy">BUY / LONG</option>
              <option value="sell">SELL / SHORT</option>
            </select>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <input
              type="number"
              step="any"
              required
              value={sigEntry}
              onChange={(e) => setSigEntry(e.target.value)}
              placeholder="Entry"
              className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
            />
            <input
              type="number"
              step="any"
              required
              value={sigTp}
              onChange={(e) => setSigTp(e.target.value)}
              placeholder="Target"
              className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
            />
            <input
              type="number"
              step="any"
              required
              value={sigSl}
              onChange={(e) => setSigSl(e.target.value)}
              placeholder="Stop"
              className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
            />
            <input
              type="number"
              min={1}
              max={200}
              value={sigLev}
              onChange={(e) => setSigLev(e.target.value)}
              placeholder="Lev x"
              className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Countdown Duration (mins)</span>
              <span className="font-mono-tabular text-[#AB9FF2] font-semibold">
                {Number(sigDuration || 0)}m
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(settings.defaultSignalDurations || [5, 15, 30, 60]).map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => setSigDuration(String(mins))}
                  className={`min-h-[34px] px-3 rounded-xl text-xs font-mono-tabular font-semibold ${
                    Number(sigDuration) === mins
                      ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                      : 'bg-[#1C1C26] text-zinc-300 border border-[#2C2C3D]'
                  }`}
                >
                  {mins}m
                </button>
              ))}
              <div className="flex items-center gap-1.5">
                <label htmlFor="admin-custom-duration" className="text-[11px] text-zinc-400 whitespace-nowrap">
                  Custom (min)
                </label>
                <input
                  id="admin-custom-duration"
                  type="number"
                  min={1}
                  max={1440}
                  required
                  value={sigDuration}
                  onChange={(e) => setSigDuration(e.target.value)}
                  className="w-20 min-h-[34px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-2.5 text-xs font-mono-tabular text-white"
                />
              </div>
            </div>
          </div>

          {(() => {
            const minPct = settings.minResultPct;
            const maxPct = sigOutcome === 'loss' ? settings.maxLossPct : settings.maxProfitPct;
            const unitsNum = Number(sigUnits);
            const entryNum = Number(sigEntry);
            const pctNum = Number(sigScenarioPct);
            const stakeUsd =
              Number.isFinite(unitsNum) && unitsNum > 0 && Number.isFinite(entryNum) && entryNum > 0
                ? computeRequiredBalanceUsd(unitsNum, entryNum)
                : 0;
            const effectivePct =
              Number.isFinite(pctNum) && pctNum > 0
                ? sigOutcome === 'loss'
                  ? Math.min(100, pctNum)
                  : pctNum
                : 0;
            const deltaUsd = Number(((stakeUsd * effectivePct) / 100).toFixed(2));
            const finalPayout =
              sigOutcome === 'profit'
                ? Number((stakeUsd + deltaUsd).toFixed(2))
                : Number(Math.max(0, stakeUsd - deltaUsd).toFixed(2));

            const desiredProfitNum = Number(targetProfitUsd);
            const targetStakeNum = Number(targetStakeUsd);
            const pctNeeded =
              Number.isFinite(desiredProfitNum) &&
              desiredProfitNum > 0 &&
              Number.isFinite(targetStakeNum) &&
              targetStakeNum > 0
                ? Number(((desiredProfitNum / targetStakeNum) * 100).toFixed(2))
                : null;
            const helperExceedsLimit =
              pctNeeded !== null &&
              (pctNeeded > settings.maxProfitPct || pctNeeded < settings.minResultPct);

            return (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="text-[10px] text-zinc-400 block mb-1">Required Units</label>
                    <input
                      type="number"
                      step="any"
                      value={sigUnits}
                      onChange={(e) => setSigUnits(e.target.value)}
                      placeholder="Enter units"
                      className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-zinc-400 block mb-1">Scenario Result</label>
                    <select
                      value={sigOutcome}
                      onChange={(e) => setSigOutcome(e.target.value === 'loss' ? 'loss' : 'profit')}
                      className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white"
                    >
                      <option value="profit">Profit (+)</option>
                      <option value="loss">Loss (−)</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] text-zinc-400 block mb-1">
                      Result % ({minPct} to {maxPct})
                    </label>
                    <input
                      type="number"
                      step="any"
                      value={sigScenarioPct}
                      onChange={(e) => setSigScenarioPct(e.target.value)}
                      className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                    />
                  </div>
                </div>

                {/* Required Main Balance + Live Payout Preview */}
                <div className="rounded-xl bg-[#0E0E14] border border-[#23232F] p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">Required Main Balance</span>
                    <span className="font-mono-tabular font-bold text-white">
                      {formatUsd(stakeUsd)}
                    </span>
                  </div>
                  <div className="pt-2 border-t border-[#23232F] space-y-1 text-[11px] font-mono-tabular">
                    <div className="flex items-center justify-between">
                      <span className="text-zinc-400">Stake (Units × Entry)</span>
                      <span className="text-zinc-200">{formatUsd(stakeUsd)}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-zinc-400">
                        {sigOutcome === 'profit' ? 'Profit' : 'Loss'} (Stake × {effectivePct}%)
                      </span>
                      <span
                        className={`font-bold ${
                          sigOutcome === 'profit' ? 'text-[#22C55E]' : 'text-[#EF4444]'
                        }`}
                      >
                        {sigOutcome === 'profit' ? '+' : '-'}
                        {formatUsd(deltaUsd)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-zinc-400">Final payout</span>
                      <span className="font-bold text-white">{formatUsd(finalPayout)}</span>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-[#23232F]">
                    <div className="grid grid-cols-3 text-[10px] text-zinc-500 pb-1">
                      <span>Stake</span>
                      <span className="text-right">
                        {sigOutcome === 'profit' ? 'Profit' : 'Loss'}
                      </span>
                      <span className="text-right">Final payout</span>
                    </div>
                    {[100, 500, 1000, 5000].map((sample) => {
                      const d = Number(((sample * effectivePct) / 100).toFixed(2));
                      const p =
                        sigOutcome === 'profit'
                          ? Number((sample + d).toFixed(2))
                          : Number(Math.max(0, sample - d).toFixed(2));
                      return (
                        <div
                          key={sample}
                          className="grid grid-cols-3 text-[11px] font-mono-tabular py-0.5"
                        >
                          <span className="text-zinc-300">{formatUsd(sample)}</span>
                          <span
                            className={`text-right font-semibold ${
                              sigOutcome === 'profit' ? 'text-[#22C55E]' : 'text-[#EF4444]'
                            }`}
                          >
                            {sigOutcome === 'profit' ? '+' : '-'}
                            {formatUsd(d)}
                          </span>
                          <span className="text-right text-white font-semibold">{formatUsd(p)}</span>
                        </div>
                      );
                    })}
                    <div className="text-[10px] text-zinc-500 pt-1">
                      Leverage does not change the result (applies to stake only).
                    </div>
                  </div>
                </div>

                {/* Target Profit Helper */}
                <div className="rounded-xl bg-[#0E0E14] border border-[#23232F] p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-zinc-300">Target profit</span>
                    {pctNeeded !== null && (
                      <span className="font-mono-tabular text-[#AB9FF2] font-bold">
                        {pctNeeded}% needed
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-2 items-end">
                    <div>
                      <label className="text-[10px] text-zinc-400 block mb-1">
                        Desired profit ($)
                      </label>
                      <input
                        type="number"
                        step="any"
                        min={0}
                        value={targetProfitUsd}
                        onChange={(e) => setTargetProfitUsd(e.target.value)}
                        placeholder="e.g. 250"
                        className="w-full min-h-[36px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-2.5 text-xs font-mono-tabular text-white"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-zinc-400 block mb-1">Stake ($)</label>
                      <input
                        type="number"
                        step="any"
                        min={0}
                        value={targetStakeUsd}
                        onChange={(e) => setTargetStakeUsd(e.target.value)}
                        placeholder="100"
                        className="w-full min-h-[36px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-2.5 text-xs font-mono-tabular text-white"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={pctNeeded === null}
                      onClick={() => {
                        if (pctNeeded === null) return;
                        setSigOutcome('profit');
                        setSigScenarioPct(String(pctNeeded));
                      }}
                      className="min-h-[36px] rounded-xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-xs disabled:opacity-40"
                    >
                      Apply
                    </button>
                  </div>
                  {helperExceedsLimit && (
                    <div className="text-[11px] text-amber-300">
                      Warning: {pctNeeded}% is outside current profit limit ({settings.minResultPct}% to{' '}
                      {settings.maxProfitPct}%).
                    </div>
                  )}
                </div>
              </>
            );
          })()}

          <input
            type="text"
            value={sigNote}
            onChange={(e) => setSigNote(e.target.value)}
            placeholder="Optional setup note (e.g. Sweep of London low + volume reclaim)"
            className="w-full min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white"
          />

          {sigFormError && (
            <div className="rounded-xl bg-red-500/15 border border-red-500/35 px-3 py-2 text-xs text-red-300">
              {sigFormError}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full min-h-[44px] rounded-2xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-sm"
          >
            Broadcast Timed Signal to Room
          </button>
        </form>

        {/* Community Members, Bots & Rules Moderation */}
        <div className="space-y-6">
          {/* Structured Community Rules Card */}
          <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-[#AB9FF2]" />
                <h3 className="font-semibold text-sm">Community Rules ({rulesDraft.length})</h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setRulesDraft((prev) => [
                      ...prev,
                      { id: `rule_${Date.now()}_${prev.length}`, title: '', body: '' },
                    ])
                  }
                  className="min-h-[34px] px-3 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-[#AB9FF2] flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Rule</span>
                </button>
                <button
                  type="button"
                  disabled={busy || !selectedRoomMeta}
                  onClick={async () => {
                    if (!selectedRoomMeta) return;
                    setBusy(true);
                    try {
                      await ensureRoom();
                      await saveCommunityRules({
                        communityId: selectedRoomMeta.id,
                        rulesList: rulesDraft,
                      });
                      showToast('Community rules saved permanently.', 'success');
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : 'Unable to save rules.', 'error');
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="min-h-[34px] px-3.5 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold"
                >
                  Save Rules
                </button>
              </div>
            </div>

            <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
              {rulesDraft.map((rule, idx) => (
                <div key={rule.id} className="rounded-2xl bg-[#1C1C26] p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-[#AB9FF2]">Rule #{idx + 1}</span>
                    <button
                      type="button"
                      onClick={() => setRulesDraft((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1 rounded-lg bg-red-500/15 text-red-400"
                      aria-label="Delete rule"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <input
                    type="text"
                    value={rule.title}
                    onChange={(e) =>
                      setRulesDraft((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, title: e.target.value } : item))
                      )
                    }
                    placeholder="Rule title"
                    className="w-full min-h-[36px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-2.5 text-xs text-white"
                  />
                  <input
                    type="text"
                    value={rule.body}
                    onChange={(e) =>
                      setRulesDraft((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, body: e.target.value } : item))
                      )
                    }
                    placeholder="Rule description"
                    className="w-full min-h-[34px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-2.5 text-xs text-zinc-300"
                  />
                </div>
              ))}
            </div>
          </div>
          </div>
        </div>
      </div>
      )}

      {selectedRoomMeta && roomSection === 'requests' && (
        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-amber-400" />
                <h3 className="font-semibold text-sm">
                  Join Requests — {selectedRoomMeta.name} ({pendingMembers.length})
                </h3>
              </div>
              <p className="text-xs text-zinc-400 mt-0.5">
                Traders waiting for approval to join this community. Pending users are kept separate from approved members until accepted.
              </p>
            </div>
            {pendingMembers.length > 0 && (
              <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-300 text-xs font-bold">
                {pendingMembers.length} Pending
              </span>
            )}
          </div>

          {pendingMembers.length === 0 ? (
            <div className="rounded-2xl bg-[#1C1C26]/50 border border-[#23232F] py-8 px-4 text-center text-xs text-zinc-400">
              No pending join requests for {selectedRoomMeta.name}.
            </div>
          ) : (
            <div className="space-y-2.5">
              {pendingMembers.map((req) => (
                <div
                  key={req.uid}
                  className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <UserAvatar src={req.avatar} name={req.username} size="sm" color="#F59E0B" />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-white truncate">
                        @{req.username}
                      </div>
                      <div className="text-xs text-zinc-400">
                        Requested {formatDateTime(req.joinedAt || req.updatedAt)}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={reviewingUid === req.uid || busy}
                      onClick={() => void handleReviewJoinRequest(req.uid, 'approved')}
                      className="min-h-[38px] px-4 rounded-xl bg-[#22C55E] hover:bg-[#16A34A] text-[#0B0B0F] text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Accept</span>
                    </button>
                    <button
                      type="button"
                      disabled={reviewingUid === req.uid || busy}
                      onClick={() => void handleReviewJoinRequest(req.uid, 'rejected')}
                      className="min-h-[38px] px-4 rounded-xl bg-red-500/15 hover:bg-red-500/25 text-red-300 border border-red-500/30 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>Reject</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {selectedRoomMeta && roomSection === 'members' && (
        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-semibold text-sm">
                  Community Members ({roomCounts.membersCount} total)
                </h3>
                <p className="text-[11px] text-zinc-400 font-mono-tabular">
                  {members.filter((m) => m.status === 'approved' || m.status === 'muted').length} members in roster
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
                placeholder="Search @username..."
                className="flex-1 min-w-[160px] min-h-[36px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-xs text-white"
              />
              <button
                type="button"
                disabled={busy || !selectedRoomMeta}
                onClick={async () => {
                  if (!selectedRoomMeta) return;
                  setBusy(true);
                  try {
                    await ensureRoom();
                    const res = await syncCommunityBots({ communityId: selectedRoomMeta.id, count: 12 });
                    showToast(`Synced ${res.added} members (${res.totalBots} in roster).`, 'success');
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : 'Unable to sync members.', 'error');
                  } finally {
                    setBusy(false);
                  }
                }}
                className="min-h-[36px] px-3 rounded-xl bg-[#AB9FF2]/15 text-[#AB9FF2] text-xs font-bold"
              >
                Sync Roster Members
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  type="text"
                  value={newBotUsername}
                  onChange={(e) => setNewBotUsername(e.target.value)}
                  placeholder="Add user or member @username"
                  className="flex-1 min-w-[140px] min-h-[36px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-xs text-white"
                />
                <select
                  value={newBotStyle}
                  onChange={(e) =>
                    setNewBotStyle(
                      e.target.value as 'veteran' | 'cautious' | 'hype' | 'newbie' | 'skeptic'
                    )
                  }
                  className="min-h-[36px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-2.5 text-xs text-white"
                >
                  <option value="veteran">Veteran</option>
                  <option value="cautious">Cautious</option>
                  <option value="hype">Hype</option>
                  <option value="newbie">Newbie</option>
                  <option value="skeptic">Skeptic</option>
                </select>
                <button
                  type="button"
                  disabled={busy || !selectedRoomMeta || !newBotUsername.trim()}
                  onClick={async () => {
                    if (!selectedRoomMeta || !newBotUsername.trim()) return;
                    setBusy(true);
                    try {
                      await ensureRoom();
                      const res = await addMemberToCommunity({
                        communityId: selectedRoomMeta.id,
                        username: newBotUsername.trim(),
                        style: newBotStyle,
                      });
                      setNewBotUsername('');
                      if (res.autoApprovedPending) {
                        showToast(
                          `Accepted @${res.username}'s pending join request and added to ${selectedRoomMeta.name}.`,
                          'success'
                        );
                      } else if (!res.isBot) {
                        showToast(
                          `Added @${res.username} directly to ${selectedRoomMeta.name} (no join request needed).`,
                          'success'
                        );
                      } else {
                        showToast(`Added @${res.username}.`, 'success');
                      }
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : 'Unable to add member.', 'error');
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="min-h-[36px] px-3 rounded-xl bg-[#22C55E] text-[#0B0B0F] text-xs font-bold disabled:opacity-40"
                >
                  Add Member
                </button>
              </div>
              <p className="text-[11px] text-zinc-400">
                Existing users are approved immediately without needing a join request; pending requests are auto-accepted.
              </p>
            </div>

            <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
              {activeMembers.length === 0 ? (
                <div className="text-xs text-zinc-400 py-8 text-center">
                  No active members match this search.
                </div>
              ) : (
                activeMembers.map((m) => (
                  <div
                    key={m.uid}
                    className="rounded-2xl bg-[#1C1C26] px-3 py-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <UserAvatar src={m.avatar} name={m.username} size="sm" color="#AB9FF2" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate flex items-center gap-1.5">
                          <span>@{m.username}</span>
                          {m.role === 'admin' && (
                            <span className="px-1.5 py-0.5 rounded bg-[#22C55E]/15 text-[#4ADE80] text-[10px] font-bold">
                              Community Admin
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-zinc-400 capitalize">
                          {m.status === 'muted' ? 'Muted' : 'Member'}
                          {m.joinedAt ? ` · Joined ${formatDateTime(m.joinedAt)}` : ''}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {m.isBot ? (
                        <button
                          type="button"
                          disabled={busy || !selectedRoomMeta}
                          onClick={async () => {
                            if (!selectedRoomMeta) return;
                            setBusy(true);
                            try {
                              await removeCommunityBot({
                                communityId: selectedRoomMeta.id,
                                botId: m.uid,
                              });
                              showToast(`Removed @${m.username}.`, 'success');
                            } catch (err) {
                              showToast(err instanceof Error ? err.message : 'Unable to remove member.', 'error');
                            } finally {
                              setBusy(false);
                            }
                          }}
                          className="min-h-[32px] px-2.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 text-[11px] font-semibold"
                        >
                          Remove
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void handleMemberAction(m.uid, m.status === 'muted' ? 'unmute' : 'mute')
                            }
                            title={m.status === 'muted' ? 'Unmute member' : 'Mute member'}
                            className="min-h-[34px] min-w-[34px] rounded-lg bg-[#14141B] hover:bg-[#23232F] flex items-center justify-center text-zinc-300"
                          >
                            {m.status === 'muted' ? (
                              <Volume2 className="w-3.5 h-3.5 text-[#22C55E]" />
                            ) : (
                              <VolumeX className="w-3.5 h-3.5 text-amber-400" />
                            )}
                          </button>

                          {isSiteAdmin && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void handleMemberAction(m.uid, m.role === 'admin' ? 'demote' : 'promote')
                              }
                              title={m.role === 'admin' ? 'Remove Community Admin' : 'Promote to Community Admin'}
                              className="min-h-[34px] min-w-[34px] rounded-lg bg-[#14141B] hover:bg-[#23232F] flex items-center justify-center text-[#AB9FF2]"
                            >
                              <Shield className="w-3.5 h-3.5" />
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleMemberAction(m.uid, 'kick')}
                            title="Kick from community"
                            className="min-h-[34px] min-w-[34px] rounded-lg bg-red-500/10 hover:bg-red-500/20 flex items-center justify-center text-red-400"
                          >
                            <UserMinus className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
        </div>
      )}
    </div>
  );
};
