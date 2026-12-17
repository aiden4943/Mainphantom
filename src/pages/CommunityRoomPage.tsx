import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  Bot,
  CandlestickChart,
  Check,
  Clock,
  Copy,
  Edit3,
  FileText,
  Flame,
  ImagePlus,
  Loader2,
  Lock,
  Maximize2,
  Pin,
  Plus,
  Radio,
  Reply,
  Rocket,
  Send,
  Settings,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  ThumbsUp,
  Trash2,
  Unlock,
  Users,
  Video,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';
import {
  addDoc,
  collection,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  startAfter,
  updateDoc,
  where,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { SignalCard } from '../components/SignalCard';
import { CoinBadge, UserAvatar } from '../components/Avatar';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { useMarketPrices } from '../hooks/useMarketPrices';
import {
  addMemberToCommunity,
  adminBotAction,
  adminClearChat,
  adminDropSignal,
  adminMemberAction,
  adminPinMessage,
  adminToggleLock,
  adminUnpinMessage,
  ambientTopup,
  deleteCommunityMessage,
  editCommunityMessage,
  ensureRoom,
  logCommunityAdminMessage,
  removeCommunityBot,
  reviewCommunityJoinRequest,
  saveCommunityRules,
  saveCommunityScreenshotProfitRange,
  setCommunityBotSettings,
  syncCommunityBots,
  triggerAiBotReply,
} from '../lib/actions/communityActions';
import { requestCommunityJoin } from '../lib/actions/kycSupportActions';
import { BOT_CHAT_STYLES, BOT_PERSONAS } from '../lib/botContent';
import { findCatalogCommunity } from '../lib/communityCatalog';
import { getCommunityCounts } from '../lib/communityCounts';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatClockTime, formatDateTime, formatPrice, formatUsd, toMillis } from '../lib/format';
import { prepareCommunityMedia } from '../lib/mediaUpload';
import { computeRequiredBalanceUsd } from '../lib/signalScenario';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import type {
  BotChatStyle,
  CommunityMember,
  CommunityMessage,
  CommunityRuleItem,
  CommunityState,
  PositionRecord,
  SignalData,
  SignalParticipant,
} from '../types';

const REACTION_OPTIONS = [
  { key: 'fire', legacy: '🔥', icon: Flame, label: 'Fire' },
  { key: 'rocket', legacy: '🚀', icon: Rocket, label: 'Rocket' },
  { key: 'up', legacy: '👍', icon: ThumbsUp, label: 'Upvote' },
] as const;

function normalizePlayableVideoSrc(src: string): string {
  return src.replace(/^data:(video\/[^;,]+);codecs=[^;]+;base64,/i, 'data:$1;base64,');
}

function getMessageOrderMs(msg: CommunityMessage): number {
  if (msg.isBot) {
    return Number(msg.visibleAt || (msg.createdAt ? toMillis(msg.createdAt) : 0));
  }
  if (msg.optimistic) {
    return Number(msg.visibleAt || Date.now());
  }
  return msg.createdAt ? toMillis(msg.createdAt) : Number(msg.visibleAt || 0);
}

function renderMessageText(text: string): React.ReactNode {
  const parts = text.split(/(@[a-zA-Z0-9_]+)/g);
  return parts.map((part, idx) =>
    part.startsWith('@') && part.length > 1 ? (
      <span key={idx} className="text-[#AB9FF2] font-semibold">
        {part}
      </span>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export const CommunityRoomPage: React.FC = () => {
  const { communityId = 'btc-alpha-desk' } = useParams<{ communityId: string }>();
  const { user, profile, memberships, isSiteAdmin, settings } = useAuth();
  const { coins, getPrice, getTicker } = useMarketPrices();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const catalogItem = useMemo(() => findCatalogCommunity(communityId), [communityId]);

  const [roomState, setRoomState] = useState<CommunityState | null>(null);
  const [myMemberDoc, setMyMemberDoc] = useState<CommunityMember | null>(null);
  const [membersList, setMembersList] = useState<CommunityMember[]>([]);
  const [pendingMembers, setPendingMembers] = useState<CommunityMember[]>([]);
  const [joinSubmitting, setJoinSubmitting] = useState(false);
  const [reviewBusyUid, setReviewBusyUid] = useState<string | null>(null);
  const [liveSignalsMap, setLiveSignalsMap] = useState<Record<string, SignalData>>({});
  const [participantBySignal, setParticipantBySignal] = useState<Record<string, SignalParticipant>>({});
  const [messages, setMessages] = useState<CommunityMessage[]>([]);
  const [olderMessages, setOlderMessages] = useState<CommunityMessage[]>([]);
  const [optimisticMsgs, setOptimisticMsgs] = useState<CommunityMessage[]>([]);
  const [oldestDoc, setOldestDoc] = useState<QueryDocumentSnapshot | null>(null);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [draft, setDraft] = useState('');
  const [pendingMedia, setPendingMedia] = useState<{ kind: 'image' | 'video'; src: string; name?: string } | null>(null);
  const [mediaUploading, setMediaUploading] = useState<number | null>(null);
  const [replyTarget, setReplyTarget] = useState<{ id: string; authorUsername: string; text: string } | null>(null);
  const [showMentions, setShowMentions] = useState(false);

  const [showRulesModal, setShowRulesModal] = useState(false);
  const [editingRules, setEditingRules] = useState(false);
  const [rulesDraft, setRulesDraft] = useState<Array<{ id: string; title: string; body: string }>>([]);
  const [rulesSaving, setRulesSaving] = useState(false);

  const [showMembersModal, setShowMembersModal] = useState(false);
  const [membersModalTab, setMembersModalTab] = useState<'members' | 'requests' | 'settings'>('members');
  const [membersSearch, setMembersSearch] = useState('');
  const [newBotUsername, setNewBotUsername] = useState('');
  const [newBotStyle, setNewBotStyle] = useState<'veteran' | 'cautious' | 'hype' | 'newbie' | 'skeptic'>('veteran');

  const [showSignalModal, setShowSignalModal] = useState(false);
  const [showWelcomeModal, setShowWelcomeModal] = useState(false);
  const [showPnlLimitModal, setShowPnlLimitModal] = useState(false);
  const [pnlMinInput, setPnlMinInput] = useState('');
  const [pnlMaxInput, setPnlMaxInput] = useState('');
  const [showMemberActionModal, setShowMemberActionModal] = useState<'kick' | 'mute' | null>(null);
  const [welcomeSearch, setWelcomeSearch] = useState('');
  const [actionTargetUsername, setActionTargetUsername] = useState('');
  const [mentionIndex, setMentionIndex] = useState(0);

  // Signal modal state
  const [sigCoinId, setSigCoinId] = useState('BTCUSDT');
  const [sigDir, setSigDir] = useState<'buy' | 'sell'>('buy');
  const [sigEntry, setSigEntry] = useState('');
  const [sigTp, setSigTp] = useState('');
  const [sigSl, setSigSl] = useState('');
  const [sigLev, setSigLev] = useState('10');
  const [sigDuration, setSigDuration] = useState('15');
  const [sigUnits, setSigUnits] = useState('1');
  const [sigOutcome, setSigOutcome] = useState<'profit' | 'loss'>('profit');
  const [sigScenarioPct, setSigScenarioPct] = useState('25');
  const [sigNote, setSigNote] = useState('');
  const [targetProfitUsd, setTargetProfitUsd] = useState('');
  const [targetStakeUsd, setTargetStakeUsd] = useState('100');
  const [sigFormError, setSigFormError] = useState('');

  const [adminBusy, setAdminBusy] = useState(false);
  const [actionMenuMsg, setActionMenuMsg] = useState<CommunityMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<CommunityMessage | null>(null);
  const [editMsgDraft, setEditMsgDraft] = useState('');
  const [msgActionBusy, setMsgActionBusy] = useState(false);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [unseenCount, setUnseenCount] = useState(0);
  const [lightboxMedia, setLightboxMedia] = useState<{ kind: 'image' | 'video'; src: string } | null>(null);
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false
  );
  const [mobileViewportStyle, setMobileViewportStyle] = useState<{ height: number; top: number } | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const ensuredRef = useRef<string | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressStartRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTriggeredAtRef = useRef<number>(0);

  const anyRoomModalOpen =
    showRulesModal ||
    showMembersModal ||
    showSignalModal ||
    showWelcomeModal ||
    showPnlLimitModal ||
    Boolean(showMemberActionModal) ||
    Boolean(actionMenuMsg) ||
    Boolean(editingMsg) ||
    Boolean(lightboxMedia);

  useBodyScrollLock(isMobileViewport || anyRoomModalOpen);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncViewport = () => {
      const mobile = window.innerWidth < 1024;
      setIsMobileViewport(mobile);
      if (mobile && window.visualViewport) {
        const vv = window.visualViewport;
        setMobileViewportStyle({
          height: Math.max(240, Math.round(vv.height)),
          top: Math.max(0, Math.round(vv.offsetTop)),
        });
        if (window.scrollY !== 0) {
          window.scrollTo(0, 0);
        }
      } else if (mobile) {
        setMobileViewportStyle({ height: window.innerHeight, top: 0 });
      } else {
        setMobileViewportStyle(null);
      }
    };

    syncViewport();
    window.addEventListener('resize', syncViewport);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', syncViewport);
    vv?.addEventListener('scroll', syncViewport);
    return () => {
      window.removeEventListener('resize', syncViewport);
      vv?.removeEventListener('resize', syncViewport);
      vv?.removeEventListener('scroll', syncViewport);
    };
  }, []);

  const roomName = roomState?.name || catalogItem?.name || communityId;
  const roomCoin = roomState?.coin || catalogItem?.coin || 'BTC';
  const roomColor = roomState?.badgeColor || catalogItem?.badgeColor || '#AB9FF2';
  const roomCategory = roomState?.category || catalogItem?.category || 'Majors';

  const matchedCoin = useMemo(
    () =>
      coins.find((c) => c.id.startsWith(roomCoin) || c.symbol.startsWith(roomCoin)) ||
      coins[0],
    [coins, roomCoin]
  );
  const roomTicker = getTicker(matchedCoin.id);
  const liveCoinPrice = roomTicker?.price ?? matchedCoin.basePrice;
  const liveCoinChange = roomTicker?.change24h ?? matchedCoin.change24h;

  const membershipFromUser = memberships[communityId];
  const effectiveStatus = myMemberDoc?.status || membershipFromUser?.status;
  const isKicked = !isSiteAdmin && effectiveStatus === 'kicked';
  const isMuted = !isSiteAdmin && effectiveStatus === 'muted';
  const isApproved =
    isSiteAdmin || effectiveStatus === 'approved' || effectiveStatus === 'muted';
  const isRoomAdmin =
    isSiteAdmin ||
    (myMemberDoc?.status === 'approved' && myMemberDoc?.role === 'admin') ||
    (membershipFromUser?.status === 'approved' && membershipFromUser?.role === 'admin');
  const isLocked = Boolean(roomState?.locked);
  const isBotsEnabled = roomState?.botsEnabled !== false;
  const activeBotStyle: BotChatStyle = roomState?.botChatStyle || 'casual_friendly';

  // Ensure room document exists & trigger single-lease ambient top-up when approved user opens
  useEffect(() => {
    if (!user || !isApproved || isKicked) return;
    const priceStr = `$${formatPrice(liveCoinPrice, matchedCoin.decimals)}`;
    if (ensuredRef.current !== communityId) {
      ensuredRef.current = communityId;
      void ensureRoom({
        communityId,
        name: roomName,
        coin: roomCoin,
        category: roomCategory,
        badgeColor: roomColor,
        description: catalogItem?.description || '',
      })
        .then(() => {
          if (!isLocked && isBotsEnabled) {
            return ambientTopup({ communityId, coin: roomCoin, livePrice: priceStr });
          }
          return undefined;
        })
        .catch(() => {});
    }

    if (isLocked || !isBotsEnabled) return;
    const ambientTimer = setInterval(() => {
      void ambientTopup({
        communityId,
        coin: roomCoin,
        livePrice: priceStr,
      });
    }, 35_000);
    return () => clearInterval(ambientTimer);
  }, [user, isApproved, isKicked, isLocked, isBotsEnabled, communityId, roomName, roomCoin, roomCategory, roomColor, catalogItem?.description, liveCoinPrice, matchedCoin.decimals]);

  // Subscribe to room state, my membership doc, and active members
  useEffect(() => {
    if (!user) return;

    const unsubRoom = onSnapshot(
      doc(db, 'communities_state', communityId),
      (snap) => {
        if (snap.exists()) {
          setRoomState({ id: snap.id, ...(snap.data() as Omit<CommunityState, 'id'>) });
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `communities_state/${communityId}`)
    );

    const unsubMyMem = onSnapshot(
      doc(db, 'communities_state', communityId, 'members', user.uid),
      (snap) => {
        setMyMemberDoc(snap.exists() ? (snap.data() as CommunityMember) : null);
      },
      (err) => handleFirestoreError(err, OperationType.GET, `communities_state/${communityId}/members/${user.uid}`)
    );

    return () => {
      unsubRoom();
      unsubMyMem();
    };
  }, [user, communityId]);

  // Subscribe to approved members + bots roster for all approved members (supports member drawer & @mention autocomplete)
  useEffect(() => {
    if (!user || !isApproved || isKicked) {
      setMembersList([]);
      return;
    }
    const unsubMembers = onSnapshot(
      query(
        collection(db, 'communities_state', communityId, 'members'),
        where('status', 'in', ['approved', 'muted']),
        limit(200)
      ),
      (snap) => {
        setMembersList(snap.docs.map((d) => d.data() as CommunityMember));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `communities_state/${communityId}/members`)
    );
    return unsubMembers;
  }, [user, communityId, isApproved, isKicked]);

  // Subscribe to pending join requests for Community Admins / Site Admins
  useEffect(() => {
    if (!user || !isRoomAdmin) {
      setPendingMembers([]);
      return;
    }
    const toMs = (ts: unknown): number => {
      if (typeof ts === 'number') return ts;
      if (typeof ts === 'object' && ts !== null && 'toMillis' in ts) {
        const fn = (ts as { toMillis?: () => number }).toMillis;
        if (typeof fn === 'function') return fn.call(ts);
      }
      return 0;
    };
    const unsubPending = onSnapshot(
      query(
        collection(db, 'communities_state', communityId, 'members'),
        where('status', '==', 'pending'),
        limit(100)
      ),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as CommunityMember);
        list.sort(
          (a, b) => toMs(a.joinedAt || a.updatedAt) - toMs(b.joinedAt || b.updatedAt)
        );
        setPendingMembers(list);
      },
      (err) =>
        handleFirestoreError(
          err,
          OperationType.LIST,
          `communities_state/${communityId}/members/pending`
        )
    );
    return unsubPending;
  }, [user, communityId, isRoomAdmin]);

  // Subscribe to latest 100 room messages ordered by server timestamp
  useEffect(() => {
    if (!user || !isApproved || isKicked) return;
    setOlderMessages([]);
    setHasMoreHistory(false);

    const unsubMsgs = onSnapshot(
      query(
        collection(db, 'communities_state', communityId, 'messages'),
        where('cancelled', '==', false),
        orderBy('createdAt', 'desc'),
        limit(100)
      ),
      (snap) => {
        const docs = snap.docs;
        const list = docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<CommunityMessage, 'id'>) }))
          .reverse();
        setMessages(list);
        setOldestDoc(docs.length > 0 ? docs[docs.length - 1] : null);
        setHasMoreHistory(docs.length >= 100);

        // Clear optimistic placeholders once server messages arrive
        setOptimisticMsgs((prev) =>
          prev.filter(
            (opt) =>
              opt.failed ||
              !list.some((m) => m.authorId === opt.authorId && m.text === opt.text)
          )
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `communities_state/${communityId}/messages`)
    );

    return unsubMsgs;
  }, [user, communityId, isApproved, isKicked]);

  // Subscribe to live signal documents for this community & user's signal participation
  useEffect(() => {
    if (!user || !isApproved || isKicked) return;
    const unsubSignals = onSnapshot(
      query(
        collection(db, 'signals'),
        where('communityId', '==', communityId),
        orderBy('createdAt', 'desc'),
        limit(30)
      ),
      (snap) => {
        const next: Record<string, SignalData> = {};
        snap.docs.forEach((d) => {
          next[d.id] = { id: d.id, ...(d.data() as Omit<SignalData, 'id'>) };
        });
        setLiveSignalsMap(next);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `signals/${communityId}`)
    );

    const unsubPos = onSnapshot(
      query(collection(db, 'positions'), where('uid', '==', user.uid), limit(100)),
      (snap) => {
        const next: Record<string, SignalParticipant> = {};
        snap.docs.forEach((d) => {
          const pos = { id: d.id, ...(d.data() as Omit<PositionRecord, 'id'>) };
          if (!pos.signalId) return;
          next[pos.signalId] = {
            uid: pos.uid,
            username: pos.username,
            signalId: pos.signalId,
            positionId: pos.id,
            stakeUsd: pos.marginUsed,
            side: pos.side,
            entryPrice: pos.entryPrice,
            settled: pos.status !== 'open',
            pnl: Number(pos.realizedPnl ?? pos.lastSettledPnl ?? 0),
          };
        });
        setParticipantBySignal(next);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'positions/room-signals')
    );

    return () => {
      unsubSignals();
      unsubPos();
    };
  }, [user, communityId, isApproved, isKicked]);

  // Tick every 500ms ONLY when scheduled future bot messages exist so all clients reveal them sequentially
  const hasPendingScheduled = useMemo(
    () => messages.some((m) => !m.cancelled && m.visibleAt > nowMs),
    [messages, nowMs]
  );

  useEffect(() => {
    if (!hasPendingScheduled) return;
    const timer = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(timer);
  }, [hasPendingScheduled]);

  const visibleMessages = useMemo(() => {
    const combined = [...olderMessages, ...messages, ...optimisticMsgs];
    const seen = new Set<string>();
    const filtered = combined.filter((m) => {
      if (m.cancelled) return false;
      if (m.isBot && m.visibleAt > nowMs) return false;
      if (seen.has(m.id)) return false;
      seen.add(m.id);
      return true;
    });
    filtered.sort((a, b) => {
      const diff = getMessageOrderMs(a) - getMessageOrderMs(b);
      if (diff !== 0) return diff;
      return a.id.localeCompare(b.id);
    });
    return filtered;
  }, [olderMessages, messages, optimisticMsgs, nowMs]);

  // Real-time typing indicator driven directly by upcoming scheduled messages within the next 4.2 seconds
  const typingUsernames = useMemo(() => {
    if (isLocked || !isBotsEnabled) return [];
    const seen = new Set<string>();
    const upcoming = messages
      .filter(
        (m) =>
          !m.cancelled &&
          m.isBot &&
          m.visibleAt > nowMs &&
          m.visibleAt <= nowMs + 4200
      )
      .sort((a, b) => a.visibleAt - b.visibleAt);
    const names: string[] = [];
    for (const m of upcoming) {
      if (!seen.has(m.authorUsername)) {
        seen.add(m.authorUsername);
        names.push(m.authorUsername);
      }
      if (names.length >= 3) break;
    }
    return names;
  }, [messages, nowMs, isLocked, isBotsEnabled]);

  // Auto-scroll to bottom when at bottom
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (isAtBottom) {
      el.scrollTop = el.scrollHeight;
      setUnseenCount(0);
    } else {
      setUnseenCount((c) => c + 1);
    }
  }, [visibleMessages.length, isAtBottom]);

  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    setIsAtBottom(nearBottom);
    if (nearBottom) setUnseenCount(0);
  };

  const loadOlderMessages = async () => {
    if (!oldestDoc || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const snap = await getDocs(
        query(
          collection(db, 'communities_state', communityId, 'messages'),
          where('cancelled', '==', false),
          orderBy('createdAt', 'desc'),
          startAfter(oldestDoc),
          limit(50)
        )
      );
      const older = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<CommunityMessage, 'id'>) }))
        .reverse();
      setOlderMessages((prev) => [...older, ...prev]);
      setOldestDoc(snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null);
      setHasMoreHistory(snap.docs.length >= 50);
    } catch {
      showToast('Could not load older messages.', 'error');
    } finally {
      setLoadingOlder(false);
    }
  };

  const handlePickMedia = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user) return;
    setMediaUploading(5);
    try {
      const prepared = await prepareCommunityMedia({
        file,
        communityId,
        uid: user.uid,
        onProgress: (pct) => setMediaUploading(pct),
      });
      setPendingMedia(prepared);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to attach media.', 'error');
    } finally {
      setMediaUploading(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const sendTextMessage = async (
    textToSend: string,
    mediaToSend: { kind: 'image' | 'video'; src: string; name?: string } | null,
    retryId?: string
  ) => {
    if (!user || !profile) return;
    if (isMuted && !isRoomAdmin) {
      showToast('You are currently muted in this community.', 'error');
      return;
    }
    if (isLocked && !isRoomAdmin) {
      showToast('Group is locked by admin.', 'error');
      return;
    }

    const tempId = retryId || `opt_${Date.now()}`;
    const mediaFields =
      mediaToSend?.kind === 'video'
        ? {
            mediaType: 'video' as const,
            videoUrl: mediaToSend.src,
            videoName: mediaToSend.name || 'video.mp4',
          }
        : mediaToSend?.kind === 'image'
          ? {
              mediaType: 'image' as const,
              imageData: mediaToSend.src,
            }
          : {};

    const optMsg: CommunityMessage = {
      id: tempId,
      authorId: user.uid,
      authorUsername: profile.username,
      authorAvatar: profile.avatar || '',
      isAdmin: isRoomAdmin,
      isBot: false,
      text: textToSend,
      ...mediaFields,
      replyTo: replyTarget,
      visibleAt: Date.now(),
      cancelled: false,
      createdAt: new Date(),
      optimistic: true,
      failed: false,
    };

    setOptimisticMsgs((prev) => [...prev.filter((m) => m.id !== tempId), optMsg]);
    setIsAtBottom(true);

    try {
      await addDoc(collection(db, 'communities_state', communityId, 'messages'), {
        authorId: user.uid,
        authorUsername: profile.username,
        authorAvatar: profile.avatar || '',
        isAdmin: isRoomAdmin,
        isBot: false,
        text: textToSend,
        ...mediaFields,
        replyTo: replyTarget,
        visibleAt: Date.now(),
        cancelled: false,
        createdAt: serverTimestamp(),
      });

      if (isRoomAdmin && !isSiteAdmin) {
        void logCommunityAdminMessage(communityId, textToSend);
      }

      // Trigger rate-limited Gemini bot reply when real user speaks in open room with bots ON
      if (!isLocked && isBotsEnabled && textToSend.trim().length > 0) {
        void triggerAiBotReply({
          communityId,
          coin: roomCoin,
          livePrice: `$${formatPrice(liveCoinPrice, matchedCoin.decimals)}`,
          userMessage: textToSend,
          senderUsername: profile.username,
          recentMessages: visibleMessages.slice(-8).map((m) => ({
            authorUsername: m.authorUsername,
            text: m.text,
          })),
        });
      }
    } catch {
      setOptimisticMsgs((prev) =>
        prev.map((m) => (m.id === tempId ? { ...m, optimistic: false, failed: true } : m))
      );
      showToast('Message failed to send. Tap retry.', 'error');
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mediaUploading !== null) return;
    const text = draft.trim().slice(0, 1000);
    if (!text && !pendingMedia) return;
    const media = pendingMedia;
    setDraft('');
    setPendingMedia(null);
    setReplyTarget(null);
    setShowMentions(false);
    const fallbackCaption =
      media?.kind === 'video' ? 'Shared a video' : media?.kind === 'image' ? 'Shared an image' : '';
    await sendTextMessage(text || fallbackCaption, media);
  };

  const toggleReaction = async (msg: CommunityMessage, key: string, legacyKey: string) => {
    if (!user || msg.optimistic) return;
    const current = msg.reactions || {};
    const primaryList = current[key] || [];
    const legacyList = current[legacyKey] || [];
    const hasReacted = primaryList.includes(user.uid) || legacyList.includes(user.uid);

    const nextPrimary = hasReacted
      ? primaryList.filter((id) => id !== user.uid)
      : Array.from(new Set([...primaryList, user.uid])).slice(0, 50);
    const nextLegacy = hasReacted ? legacyList.filter((id) => id !== user.uid) : legacyList;

    const nextMap: Record<string, string[]> = { ...current };
    if (nextPrimary.length > 0) nextMap[key] = nextPrimary;
    else delete nextMap[key];

    if (nextLegacy.length > 0) nextMap[legacyKey] = nextLegacy;
    else delete nextMap[legacyKey];

    try {
      await updateDoc(doc(db, 'communities_state', communityId, 'messages', msg.id), {
        reactions: nextMap,
      });
    } catch {
      // Ignore quietly
    }
  };

  const canModifyMessage = (msg: CommunityMessage): boolean => {
    if (msg.optimistic || msg.isSystem) return false;
    if (isRoomAdmin) return true;
    return Boolean(user) && msg.authorId === user?.uid && !msg.isBot;
  };

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressStartRef.current = null;
  };

  useEffect(() => () => clearLongPressTimer(), []);

  const startLongPress = (msg: CommunityMessage, clientX: number, clientY: number, target: EventTarget | null) => {
    if (msg.optimistic || msg.isSystem) return;
    const el = target instanceof HTMLElement ? target : null;
    if (el && el.closest('button:not([data-msg-image]), a, input, textarea')) {
      return;
    }
    clearLongPressTimer();
    longPressStartRef.current = { x: clientX, y: clientY };
    longPressTimerRef.current = setTimeout(() => {
      longPressTriggeredAtRef.current = Date.now();
      longPressTimerRef.current = null;
      longPressStartRef.current = null;
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(12);
        } catch {
          // Ignore vibration restriction
        }
      }
      setActionMenuMsg(msg);
    }, 450);
  };

  const moveLongPress = (clientX: number, clientY: number) => {
    const start = longPressStartRef.current;
    if (!start) return;
    if (Math.hypot(clientX - start.x, clientY - start.y) > 10) {
      clearLongPressTimer();
    }
  };

  const handleSaveEditedMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMsg) return;
    const targetMsg = editingMsg;
    setMsgActionBusy(true);
    try {
      const res = await editCommunityMessage({
        communityId,
        messageId: targetMsg.id,
        text: editMsgDraft,
      });
      const editedAtNow = new Date();
      setMessages((prev) =>
        prev.map((m) => (m.id === targetMsg.id ? { ...m, text: res.text, editedAt: editedAtNow } : m))
      );
      setOlderMessages((prev) =>
        prev.map((m) => (m.id === targetMsg.id ? { ...m, text: res.text, editedAt: editedAtNow } : m))
      );
      setEditingMsg(null);
      setEditMsgDraft('');
      showToast('Message updated', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update message.', 'error');
    } finally {
      setMsgActionBusy(false);
    }
  };

  const handleDeleteMessage = async (msg: CommunityMessage) => {
    setMsgActionBusy(true);
    try {
      await deleteCommunityMessage({
        communityId,
        messageId: msg.id,
      });
      setMessages((prev) => prev.filter((m) => m.id !== msg.id));
      setOlderMessages((prev) => prev.filter((m) => m.id !== msg.id));
      setActionMenuMsg(null);
      showToast('Message deleted', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete message.', 'error');
    } finally {
      setMsgActionBusy(false);
    }
  };

  const runAdminAction = async (fn: () => Promise<unknown>, successMsg: string) => {
    setAdminBusy(true);
    try {
      await ensureRoom({
        communityId,
        name: roomName,
        coin: roomCoin,
        category: roomCategory,
        badgeColor: roomColor,
        description: catalogItem?.description || '',
      });
      await fn();
      showToast(successMsg, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Action failed.', 'error');
    } finally {
      setAdminBusy(false);
    }
  };

  const handleDropSignal = async (e: React.FormEvent) => {
    e.preventDefault();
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
    if (sigDir === 'buy' && (sl >= entry || tp <= entry)) {
      const msg = 'For Buy / Long, Stop must be below Entry and Target must be above Entry.';
      setSigFormError(msg);
      showToast(msg, 'error');
      return;
    }
    if (sigDir === 'sell' && (sl <= entry || tp >= entry)) {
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

    const coinObj = coins.find((c) => c.id === sigCoinId) || matchedCoin;
    setAdminBusy(true);
    try {
      await ensureRoom({
        communityId,
        name: roomName,
        coin: roomCoin,
        category: roomCategory,
        badgeColor: roomColor,
        description: catalogItem?.description || '',
      });
      await adminDropSignal({
        communityId,
        communityName: roomName,
        coinId: coinObj.id,
        pair: coinObj.symbol,
        direction: sigDir,
        entry,
        takeProfit: tp,
        stopLoss: sl,
        leverage: Number(sigLev || 10),
        durationMinutes: Number(sigDuration || 15),
        requiredUnits: unitsNum,
        scenarioOutcome: sigOutcome,
        scenarioPct: pctNum,
        note: sigNote,
      });
      showToast(`Dropped ${sigDir.toUpperCase()} ${coinObj.symbol} signal`, 'success');
      setShowSignalModal(false);
      setSigNote('');
      setSigFormError('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to drop signal.';
      setSigFormError(msg);
      showToast(msg, 'error');
    } finally {
      setAdminBusy(false);
    }
  };

  const counts = getCommunityCounts(communityId, roomState);

  const structuredRules = useMemo<CommunityRuleItem[]>(() => {
    if (Array.isArray(roomState?.rulesList) && roomState.rulesList.length > 0) {
      return roomState.rulesList;
    }
    const raw =
      roomState?.rules ||
      '1. Respect all community members.\n2. Manage leverage and stop-loss risk responsibly.\n3. No spam, external referral links, or unsolicited DMs.';
    return raw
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
          updatedAtMs: 0,
        };
      });
  }, [roomState?.rulesList, roomState?.rules]);

  const persistedMemberIds = useMemo(
    () => new Set(membersList.map((m) => m.uid)),
    [membersList]
  );

  const allRoomMembers = useMemo(() => {
    const entries = [...membersList];
    const hasSyncedRoster = entries.some((m) => m.isBot);
    if (!hasSyncedRoster) {
      const seenHandles = new Set(entries.map((m) => m.username.toLowerCase()));
      for (const persona of BOT_PERSONAS.slice(0, 16)) {
        if (seenHandles.has(persona.username.toLowerCase())) continue;
        seenHandles.add(persona.username.toLowerCase());
        entries.push({
          uid: persona.id,
          username: persona.username,
          displayName: persona.username,
          avatar: '',
          role: 'member',
          status: 'approved',
          isBot: true,
          botStyle: persona.style,
          joinedAt: null,
          updatedAt: null,
        });
      }
    }
    entries.sort((a, b) => {
      if (a.role === 'admin' && b.role !== 'admin') return -1;
      if (a.role !== 'admin' && b.role === 'admin') return 1;
      return a.username.localeCompare(b.username);
    });
    return entries;
  }, [membersList]);

  const filteredRoomMembers = useMemo(() => {
    const q = membersSearch.trim().toLowerCase().replace(/^@/, '');
    if (!q) return allRoomMembers;
    return allRoomMembers.filter(
      (m) =>
        m.username.toLowerCase().includes(q) ||
        String(m.displayName || '').toLowerCase().includes(q)
    );
  }, [allRoomMembers, membersSearch]);

  const mentionCandidates = useMemo(() => {
    const match = draft.match(/(?:^|\s)@(\w*)$/);
    const q = (match?.[1] || '').toLowerCase();
    const byHandle = new Map<
      string,
      { username: string; displayName: string; isAdmin: boolean }
    >();

    for (const m of allRoomMembers) {
      if (!m.username) continue;
      const key = m.username.toLowerCase();
      if (!byHandle.has(key)) {
        byHandle.set(key, {
          username: m.username,
          displayName: m.displayName || m.username,
          isAdmin: m.role === 'admin',
        });
      }
    }

    for (const msg of visibleMessages) {
      if (msg.isSystem || !msg.authorUsername || msg.authorUsername === 'System') continue;
      const key = msg.authorUsername.toLowerCase();
      if (!byHandle.has(key)) {
        byHandle.set(key, {
          username: msg.authorUsername,
          displayName: msg.authorUsername,
          isAdmin: Boolean(msg.isAdmin),
        });
      }
    }

    return Array.from(byHandle.values())
      .filter(
        (c) =>
          !q ||
          c.username.toLowerCase().includes(q) ||
          c.displayName.toLowerCase().includes(q)
      )
      .sort((a, b) => {
        const aPrefix = q && a.username.toLowerCase().startsWith(q) ? 0 : 1;
        const bPrefix = q && b.username.toLowerCase().startsWith(q) ? 0 : 1;
        if (aPrefix !== bPrefix) return aPrefix - bPrefix;
        if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
        return a.username.localeCompare(b.username);
      })
      .slice(0, 12);
  }, [allRoomMembers, visibleMessages, draft]);

  const welcomeSuggestions = useMemo(() => {
    const q = welcomeSearch.trim().toLowerCase().replace(/^@/, '');
    return membersList
      .filter((m) => m.status === 'approved' && (!q || m.username.toLowerCase().includes(q)))
      .slice(0, 8);
  }, [membersList, welcomeSearch]);

  const handleRoomJoinRequest = async () => {
    if (effectiveStatus === 'pending') {
      showToast(`Your request to join ${roomName} is pending admin approval.`, 'info');
      return;
    }
    setJoinSubmitting(true);
    try {
      const res = await requestCommunityJoin({
        communityId,
        communityName: roomName,
      });
      if (res.status === 'approved' || res.status === 'muted') {
        showToast(`You are already an approved member of ${roomName}.`, 'success');
      } else {
        showToast(`Join request submitted for ${roomName}. Pending approval.`, 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to submit join request.', 'error');
    } finally {
      setJoinSubmitting(false);
    }
  };

  const handleReviewPending = async (targetUid: string, decision: 'approved' | 'rejected') => {
    setReviewBusyUid(targetUid);
    try {
      await ensureRoom({
        communityId,
        name: roomName,
        coin: roomCoin,
        category: roomCategory,
        badgeColor: roomColor,
        description: catalogItem?.description || '',
      });
      await reviewCommunityJoinRequest({
        communityId,
        targetUid,
        decision,
      });
      showToast(
        decision === 'approved' ? 'Join request accepted.' : 'Join request rejected.',
        decision === 'approved' ? 'success' : 'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to review join request.', 'error');
    } finally {
      setReviewBusyUid(null);
    }
  };

  // Kicked Screen
  if (isKicked) {
    return (
      <div className="h-dvh bg-[#0B0B0F] flex items-center justify-center p-6">
        <div className="max-w-sm w-full rounded-3xl bg-[#14141B] border border-[#23232F] p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-red-500/15 text-red-400 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-bold text-white">Access Removed</h2>
          <p className="text-sm text-zinc-400">
            An administrator removed your access to {roomName}. Contact a community or platform admin for assistance.
          </p>
          <div className="flex flex-col gap-2">
            <Link
              to="/communities"
              className="min-h-[44px] rounded-2xl bg-[#1C1C26] text-zinc-200 font-semibold text-sm flex items-center justify-center"
            >
              Back to Communities
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Not yet joined / Pending Approval Screen
  if (!isApproved) {
    const isPendingStatus = effectiveStatus === 'pending';
    const isRejectedStatus = effectiveStatus === 'rejected';
    return (
      <div className="h-dvh bg-[#0B0B0F] flex items-center justify-center p-6">
        <div className="max-w-sm w-full rounded-3xl bg-[#14141B] border border-[#23232F] p-6 text-center space-y-4">
          <CoinBadge coin={roomCoin} color={roomColor} size="lg" />
          <h2 className="text-xl font-bold text-white">{roomName}</h2>
          <p className="text-sm text-zinc-400">
            {isPendingStatus
              ? 'Your join request has been submitted and is waiting for approval from a community or platform admin.'
              : isRejectedStatus
                ? 'Your previous join request was declined. You can submit a new request below.'
                : 'Submit a join request to unlock this trading community, live chat, and signals.'}
          </p>
          <div className="flex flex-col gap-2">
            {isPendingStatus ? (
              <div className="min-h-[44px] rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-300 font-bold text-sm flex items-center justify-center gap-2">
                <Clock className="w-4 h-4" />
                <span>Pending Approval</span>
              </div>
            ) : (
              <button
                type="button"
                disabled={joinSubmitting}
                onClick={() => void handleRoomJoinRequest()}
                className="min-h-[44px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm flex items-center justify-center disabled:opacity-60"
              >
                {joinSubmitting
                  ? 'Submitting Request...'
                  : isRejectedStatus
                    ? 'Request Again'
                    : 'Join Community'}
              </button>
            )}
            <Link
              to="/communities"
              className="min-h-[44px] rounded-2xl bg-[#1C1C26] text-zinc-200 font-semibold text-sm flex items-center justify-center"
            >
              Back to Communities
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      style={
        mobileViewportStyle
          ? { height: `${mobileViewportStyle.height}px`, top: `${mobileViewportStyle.top}px` }
          : undefined
      }
      className="fixed inset-x-0 top-0 h-dvh lg:static lg:h-full lg:flex-1 bg-[#0B0B0F] flex flex-col overflow-hidden overscroll-none z-20"
    >
      {/* Pinned WhatsApp-style Header (never truncates member count) */}
      <header className="shrink-0 bg-[#111118] border-b border-[#23232F] px-3 sm:px-4 py-2.5 flex items-center justify-between gap-2 pt-safe">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => navigate('/communities')}
            aria-label="Back to communities"
            className="min-h-[40px] min-w-[40px] rounded-xl bg-[#1C1C26] border border-[#23232F] hover:border-[#AB9FF2] flex items-center justify-center text-white shrink-0 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <CoinBadge coin={roomCoin} color={roomColor} size="sm" />

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <h1 className="text-sm sm:text-base font-bold text-white truncate">{roomName}</h1>
              {isLocked && <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
            </div>
            <div className="text-[11px] sm:text-xs text-zinc-400 font-mono-tabular whitespace-nowrap leading-tight">
              <span className="text-[#22C55E]">{counts.onlineCount} chatting</span>
              <span className="mx-1 text-zinc-600">·</span>
              <span>{counts.membersCount} members</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isRoomAdmin && pendingMembers.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setMembersModalTab('requests');
                setShowMembersModal(true);
              }}
              aria-label="Join requests"
              className="min-h-[38px] px-2.5 rounded-xl bg-amber-500/15 border border-amber-500/40 hover:border-amber-400 flex items-center gap-1.5 text-xs font-bold text-amber-300 whitespace-nowrap transition-colors"
            >
              <Clock className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Join Requests</span>
              <span className="font-mono-tabular px-1.5 py-0.5 rounded bg-amber-500/25 text-[10px]">
                {pendingMembers.length}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setEditingRules(false);
              setRulesDraft(
                structuredRules.map((r) => ({ id: r.id, title: r.title, body: r.body }))
              );
              setShowRulesModal(true);
            }}
            aria-label="Room rules"
            className="min-h-[38px] min-w-[38px] rounded-xl bg-[#1C1C26] border border-[#23232F] hover:border-[#AB9FF2] flex items-center justify-center text-[#AB9FF2] transition-colors"
          >
            <FileText className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setMembersModalTab('members');
              setShowMembersModal(true);
            }}
            aria-label="Room members"
            className="min-h-[38px] px-2.5 rounded-xl bg-[#1C1C26] border border-[#23232F] hover:border-[#22C55E]/50 flex items-center gap-1.5 text-xs font-mono-tabular font-semibold text-white whitespace-nowrap transition-colors"
          >
            <Users className="w-4 h-4 text-[#22C55E]" />
            <span>{counts.membersCount}</span>
          </button>
        </div>
      </header>

      {/* Admin Action Bar (horizontally scrollable, never cut off; bot buttons disabled when Locked) */}
      {isRoomAdmin && (
        <div className="shrink-0 bg-[#0E0E14] border-b border-[#23232F] px-3 py-2 flex items-center gap-2 scroll-x-fade">
          <button
            type="button"
            onClick={() => {
              setMembersModalTab('members');
              setShowMembersModal(true);
            }}
            className="min-h-[34px] px-3 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-white whitespace-nowrap shrink-0 flex items-center gap-1.5 hover:border-[#AB9FF2]"
          >
            <Users className="w-3.5 h-3.5 text-[#22C55E]" />
            <span>Members</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setMembersModalTab('requests');
              setShowMembersModal(true);
            }}
            className={`min-h-[34px] px-3 rounded-xl border text-xs font-semibold whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              pendingMembers.length > 0
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                : 'bg-[#1C1C26] border-[#2C2C3D] text-zinc-200 hover:border-[#AB9FF2]'
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>Join Requests ({pendingMembers.length})</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setMembersModalTab('settings');
              setShowMembersModal(true);
            }}
            className="min-h-[34px] px-3 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-zinc-200 whitespace-nowrap shrink-0 flex items-center gap-1.5 hover:border-[#AB9FF2]"
          >
            <Settings className="w-3.5 h-3.5 text-[#AB9FF2]" />
            <span>Settings</span>
          </button>

          <button
            type="button"
            disabled={adminBusy}
            onClick={() =>
              void runAdminAction(
                () => setCommunityBotSettings({ communityId, botsEnabled: !isBotsEnabled }),
                isBotsEnabled ? 'Bot chatting switched OFF' : 'Bot chatting switched ON'
              )
            }
            className={`min-h-[34px] px-3 rounded-xl border text-xs font-semibold whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              isBotsEnabled
                ? 'bg-[#22C55E]/15 border-[#22C55E]/40 text-[#4ADE80]'
                : 'bg-zinc-800 border-zinc-700 text-zinc-400'
            }`}
          >
            <Bot className="w-3.5 h-3.5" />
            <span>Bots: {isBotsEnabled ? 'ON' : 'OFF'}</span>
          </button>

          <button
            type="button"
            disabled={isLocked || !isBotsEnabled || adminBusy}
            onClick={() =>
              void runAdminAction(
                () =>
                  adminBotAction({
                    communityId,
                    botAction: 'say_active',
                    coin: roomCoin,
                    livePrice: `$${formatPrice(liveCoinPrice, matchedCoin.decimals)}`,
                  }),
                'Activity scheduled'
              )
            }
            className="min-h-[34px] px-3 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-white whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed hover:border-[#AB9FF2]"
          >
            Say Active
          </button>

          <button
            type="button"
            disabled={isLocked || !isBotsEnabled || adminBusy}
            onClick={() =>
              void runAdminAction(
                () =>
                  adminBotAction({
                    communityId,
                    botAction: 'drop_screenshot',
                    count: 20,
                    coin: roomCoin,
                    livePrice: `$${formatPrice(liveCoinPrice, matchedCoin.decimals)}`,
                    profitMin: roomState?.screenshotProfitMin ?? null,
                    profitMax: roomState?.screenshotProfitMax ?? null,
                  }),
                'Screenshots staggered'
              )
            }
            className="min-h-[34px] px-3 rounded-xl bg-[#22C55E]/15 border border-[#22C55E]/35 text-xs font-semibold text-[#4ADE80] whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Drop Screenshot (20)
          </button>

          <button
            type="button"
            disabled={isLocked || !isBotsEnabled || adminBusy}
            onClick={() =>
              void runAdminAction(
                () =>
                  adminBotAction({
                    communityId,
                    botAction: 'drop_all',
                    count: 40,
                    coin: roomCoin,
                    livePrice: `$${formatPrice(liveCoinPrice, matchedCoin.decimals)}`,
                    profitMin: roomState?.screenshotProfitMin ?? null,
                    profitMax: roomState?.screenshotProfitMax ?? null,
                  }),
                'Staggered drops scheduled'
              )
            }
            className="min-h-[34px] px-3 rounded-xl bg-[#22C55E]/15 border border-[#22C55E]/35 text-xs font-semibold text-[#4ADE80] whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Drop All (40)
          </button>

          <button
            type="button"
            disabled={adminBusy}
            onClick={() => {
              const curMin = roomState?.screenshotProfitMin;
              const curMax = roomState?.screenshotProfitMax;
              setPnlMinInput(typeof curMin === 'number' && Number.isFinite(curMin) ? String(curMin) : '');
              setPnlMaxInput(typeof curMax === 'number' && Number.isFinite(curMax) ? String(curMax) : '');
              setShowPnlLimitModal(true);
            }}
            className="min-h-[34px] px-3 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-semibold text-[#AB9FF2] whitespace-nowrap shrink-0 flex items-center gap-1.5"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>
              {typeof roomState?.screenshotProfitMin === 'number' &&
              typeof roomState?.screenshotProfitMax === 'number'
                ? `PnL: ${formatUsd(roomState.screenshotProfitMin)}–${formatUsd(roomState.screenshotProfitMax)}`
                : 'PnL Limit'}
            </span>
          </button>

          <button
            type="button"
            disabled={adminBusy}
            onClick={() => {
              setSigCoinId(matchedCoin.id);
              setSigEntry(String(liveCoinPrice));
              setSigTp(String(Number((liveCoinPrice * 1.03).toFixed(matchedCoin.decimals))));
              setSigSl(String(Number((liveCoinPrice * 0.985).toFixed(matchedCoin.decimals))));
              setSigDuration(String(settings.defaultSignalDurations?.[1] || 15));
              setSigUnits('1');
              setSigOutcome('profit');
              setSigScenarioPct(
                String(Math.min(settings.maxProfitPct, Math.max(settings.minResultPct, 25)))
              );
              setSigFormError('');
              setShowSignalModal(true);
            }}
            className="min-h-[34px] px-3 rounded-xl bg-[#AB9FF2]/15 border border-[#AB9FF2]/40 text-xs font-semibold text-[#AB9FF2] whitespace-nowrap shrink-0 flex items-center gap-1"
          >
            <Radio className="w-3.5 h-3.5" />
            <span>Drop Signal</span>
          </button>

          <button
            type="button"
            disabled={isLocked || !isBotsEnabled || adminBusy}
            onClick={() => setShowWelcomeModal(true)}
            className="min-h-[34px] px-3 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-zinc-200 whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Welcome User
          </button>

          <button
            type="button"
            disabled={isLocked || !isBotsEnabled || adminBusy}
            onClick={() =>
              void runAdminAction(
                () =>
                  adminBotAction({
                    communityId,
                    botAction: 'congratulate',
                    coin: roomCoin,
                    livePrice: `$${formatPrice(liveCoinPrice, matchedCoin.decimals)}`,
                  }),
                'Congratulations posted'
              )
            }
            className="min-h-[34px] px-3 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-zinc-200 whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed hover:border-[#AB9FF2]"
          >
            Congratulate
          </button>

          <button
            type="button"
            disabled={adminBusy}
            onClick={() =>
              void runAdminAction(
                () => adminBotAction({ communityId, botAction: 'post_rules' }),
                'Rules posted to room'
              )
            }
            className="min-h-[34px] px-3 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-zinc-200 whitespace-nowrap shrink-0"
          >
            Rules
          </button>

          <button
            type="button"
            disabled={adminBusy}
            onClick={() =>
              void runAdminAction(
                () => adminToggleLock(communityId, !isLocked),
                !isLocked ? 'Group locked' : 'Group opened'
              )
            }
            className={`min-h-[34px] px-3 rounded-xl border text-xs font-semibold whitespace-nowrap shrink-0 flex items-center gap-1 ${
              isLocked
                ? 'bg-[#22C55E]/15 border-[#22C55E]/40 text-[#4ADE80]'
                : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
            }`}
          >
            {isLocked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
            <span>{isLocked ? 'Open Group' : 'Lock Group'}</span>
          </button>

          <button
            type="button"
            disabled={adminBusy}
            onClick={() => void runAdminAction(() => adminClearChat(communityId), 'Chat cleared')}
            className="min-h-[34px] px-3 rounded-xl bg-red-500/15 border border-red-500/35 text-xs font-semibold text-red-300 whitespace-nowrap shrink-0"
          >
            Clear Chat
          </button>

          <button
            type="button"
            onClick={() => {
              setActionTargetUsername('');
              setShowMemberActionModal('kick');
            }}
            className="min-h-[34px] px-3 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-red-300 whitespace-nowrap shrink-0"
          >
            Kick
          </button>

          <button
            type="button"
            onClick={() => {
              setActionTargetUsername('');
              setShowMemberActionModal('mute');
            }}
            className="min-h-[34px] px-3 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-zinc-300 whitespace-nowrap shrink-0"
          >
            Mute
          </button>
        </div>
      )}

      {/* Live Desk Ticker Strip */}
      <div className="shrink-0 bg-[#101017] border-b border-[#23232F] px-3 sm:px-4 py-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 text-xs font-mono-tabular">
          <span className="font-bold text-white truncate">{matchedCoin.symbol}</span>
          <span className="text-zinc-200 font-semibold">
            ${formatPrice(liveCoinPrice, matchedCoin.decimals)}
          </span>
          <span
            className={`font-semibold ${
              liveCoinChange >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
            }`}
          >
            {liveCoinChange >= 0 ? '+' : ''}
            {liveCoinChange.toFixed(2)}%
          </span>
        </div>
        <Link
          to={`/trade?coin=${matchedCoin.id}`}
          className="px-2.5 py-1 rounded-lg bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-[11px] font-semibold text-[#AB9FF2] flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
        >
          <CandlestickChart className="w-3 h-3" />
          <span>Trade {matchedCoin.symbol.split('/')[0]}</span>
        </Link>
      </div>

      {/* Pinned Message Banner */}
      {roomState?.pinnedMessage && (
        <div className="shrink-0 bg-[#14141B] border-b border-[#23232F] px-3 sm:px-4 py-2 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Pin className="w-3.5 h-3.5 text-[#AB9FF2] shrink-0" />
            <span className="text-zinc-300 truncate">
              <strong className="text-[#AB9FF2]">@{roomState.pinnedMessage.authorUsername}:</strong>{' '}
              {roomState.pinnedMessage.text}
            </span>
          </div>
          {isRoomAdmin && (
            <button
              type="button"
              onClick={() => void runAdminAction(() => adminUnpinMessage(communityId), 'Unpinned')}
              className="text-zinc-400 hover:text-white shrink-0"
              aria-label="Unpin message"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Scrolling Messages List */}
      <div className="relative flex-1 min-h-0 overflow-hidden">
        <div
          ref={listRef}
          onScroll={handleScroll}
          className="h-full overflow-y-auto ios-scroll px-2.5 sm:px-5 py-3.5 sm:py-4 space-y-3.5 sm:space-y-4"
        >
          {hasMoreHistory && (
            <div className="flex justify-center pb-2">
              <button
                type="button"
                disabled={loadingOlder}
                onClick={() => void loadOlderMessages()}
                className="px-4 py-1.5 rounded-xl bg-[#14141B] border border-[#23232F] text-xs font-semibold text-[#AB9FF2] hover:bg-[#1C1C26]"
              >
                {loadingOlder ? 'Loading...' : 'Load older messages'}
              </button>
            </div>
          )}

          {visibleMessages.length === 0 && (
            <div className="text-center py-12 space-y-2">
              <div className="text-sm font-semibold text-zinc-300">Welcome to {roomName}</div>
              <p className="text-xs text-zinc-500">
                Messages and live trade setups shared in this desk appear here in real time.
              </p>
            </div>
          )}

          {visibleMessages.map((msg) => {
            if (msg.isSystem) {
              return (
                <div key={msg.id} className="flex justify-center py-1 animate-msg-in">
                  <div className="px-3.5 py-1.5 rounded-xl bg-[#14141B] border border-[#23232F] text-[11px] text-zinc-400 text-center max-w-[92%]">
                    <span className="text-zinc-300">{msg.text}</span>
                    <span className="mx-1.5 text-zinc-600">·</span>
                    <span className="font-mono-tabular text-[10px] text-zinc-500">
                      {formatClockTime(msg.createdAt || msg.visibleAt)}
                    </span>
                  </div>
                </div>
              );
            }

            return (
            <div
              key={msg.id}
              onPointerDown={(e) => {
                if (e.pointerType === 'mouse' && e.button !== 0) return;
                startLongPress(msg, e.clientX, e.clientY, e.target);
              }}
              onPointerMove={(e) => moveLongPress(e.clientX, e.clientY)}
              onPointerUp={clearLongPressTimer}
              onPointerCancel={clearLongPressTimer}
              onContextMenu={(e) => {
                if (msg.optimistic || msg.isSystem) return;
                e.preventDefault();
                clearLongPressTimer();
                setActionMenuMsg(msg);
              }}
              className="flex items-start gap-2 sm:gap-3 group animate-msg-in select-none sm:select-text rounded-2xl transition-colors"
            >
              <UserAvatar src={msg.authorAvatar} name={msg.authorUsername} size="sm" />

              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                  <span className="font-semibold text-[#AB9FF2]">@{msg.authorUsername}</span>
                  {msg.isAdmin && (
                    <span className="text-[11px] font-bold text-[#22C55E]">· Admin</span>
                  )}
                  <span className="font-mono-tabular text-[11px] text-zinc-500">
                    {formatClockTime(msg.isBot && msg.visibleAt ? msg.visibleAt : msg.createdAt)}
                  </span>
                  {Boolean(msg.editedAt) && (
                    <span className="text-[10px] text-zinc-500">(edited)</span>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setReplyTarget({
                        id: msg.id,
                        authorUsername: msg.authorUsername,
                        text: msg.text.slice(0, 90),
                      })
                    }
                    className="text-[11px] text-zinc-500 hover:text-[#AB9FF2] inline-flex items-center gap-0.5"
                  >
                    <Reply className="w-3 h-3" />
                    <span>Reply</span>
                  </button>
                  {isRoomAdmin && !msg.optimistic && (
                    <button
                      type="button"
                      onClick={() =>
                        void runAdminAction(() => adminPinMessage(communityId, msg.id), 'Message pinned')
                      }
                      className="text-[11px] text-zinc-500 hover:text-[#AB9FF2]"
                    >
                      Pin
                    </button>
                  )}
                  {msg.optimistic && <span className="text-[11px] text-zinc-500">Sending...</span>}
                  {msg.failed && (
                    <button
                      type="button"
                      onClick={() =>
                        void sendTextMessage(
                          msg.text,
                          msg.videoUrl
                            ? { kind: 'video', src: msg.videoUrl, name: msg.videoName }
                            : msg.imageData
                              ? { kind: 'image', src: msg.imageData }
                              : null,
                          msg.id
                        )
                      }
                      className="text-[11px] text-red-400 underline"
                    >
                      Failed · Retry
                    </button>
                  )}
                </div>

                {msg.replyTo && (
                  <div className="rounded-xl bg-[#14141B] border border-[#23232F] px-2.5 sm:px-3 py-1.5 text-xs text-zinc-400 truncate">
                    Replying to <span className="text-[#AB9FF2]">@{msg.replyTo.authorUsername}</span>: {msg.replyTo.text}
                  </div>
                )}

                {msg.text && (
                  <p className="text-[13.5px] sm:text-sm text-[#F4F4F8] leading-relaxed whitespace-pre-wrap break-words">
                    {renderMessageText(msg.text)}
                  </p>
                )}

                {msg.imageData && (
                  <button
                    type="button"
                    data-msg-image="true"
                    onClick={() => {
                      if (Date.now() - longPressTriggeredAtRef.current < 450) return;
                      setLightboxMedia({ kind: 'image', src: msg.imageData || '' });
                    }}
                    className="mt-1.5 block text-left focus:outline-none"
                    aria-label="Inspect screenshot"
                  >
                    <img
                      src={msg.imageData}
                      alt="Trade capture"
                      referrerPolicy="no-referrer"
                      className="w-full max-w-[235px] sm:max-w-sm max-h-72 rounded-2xl border border-[#23232F] hover:border-[#AB9FF2]/60 object-cover transition-colors"
                    />
                  </button>
                )}

                {msg.videoUrl && (
                  <div className="mt-1.5 relative w-full max-w-[260px] sm:max-w-sm rounded-2xl overflow-hidden border border-[#23232F] bg-black">
                    <video
                      src={normalizePlayableVideoSrc(msg.videoUrl)}
                      controls
                      playsInline
                      preload={msg.videoUrl.startsWith('data:') ? 'auto' : 'metadata'}
                      className="w-full max-h-72 object-contain bg-black"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setLightboxMedia({
                          kind: 'video',
                          src: normalizePlayableVideoSrc(msg.videoUrl || ''),
                        })
                      }
                      aria-label="Expand video"
                      className="absolute top-2 right-2 w-8 h-8 rounded-xl bg-black/70 border border-white/15 flex items-center justify-center text-white hover:bg-[#AB9FF2] hover:text-[#0B0B0F] transition-colors"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {msg.signalData && (
                  <div className="mt-2 w-full max-w-full sm:max-w-md">
                    <SignalCard
                      signal={liveSignalsMap[msg.signalData.id] || msg.signalData}
                      participant={participantBySignal[msg.signalData.id] || null}
                      cancelled={Boolean(msg.cancelled)}
                      compact
                    />
                  </div>
                )}

                {/* Vector Reactions Row (Zero Emojis) */}
                <div className="flex items-center gap-1.5 pt-0.5">
                  {REACTION_OPTIONS.map((opt) => {
                    const Icon = opt.icon;
                    const merged = Array.from(
                      new Set([...(msg.reactions?.[opt.key] || []), ...(msg.reactions?.[opt.legacy] || [])])
                    );
                    const count = merged.length;
                    const reacted = user ? merged.includes(user.uid) : false;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        aria-label={opt.label}
                        onClick={() => void toggleReaction(msg, opt.key, opt.legacy)}
                        className={`px-2 py-1 rounded-lg text-[11px] font-mono-tabular inline-flex items-center gap-1 transition-colors ${
                          reacted
                            ? 'bg-[#AB9FF2]/20 text-[#AB9FF2]'
                            : count > 0
                              ? 'bg-[#14141B] text-zinc-300 hover:bg-[#1C1C26]'
                              : 'opacity-40 group-hover:opacity-100 text-zinc-400 hover:bg-[#14141B]'
                        }`}
                      >
                        <Icon className="w-3 h-3" />
                        {count > 0 && <span>{count}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
            );
          })}
        </div>

        {/* Scroll-to-latest floating trigger */}
        {!isAtBottom && (
          <button
            type="button"
            onClick={() => {
              if (listRef.current) {
                listRef.current.scrollTop = listRef.current.scrollHeight;
                setIsAtBottom(true);
                setUnseenCount(0);
              }
            }}
            className="absolute bottom-3 right-4 min-h-[40px] px-3.5 rounded-full bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold shadow-xl flex items-center gap-1.5"
          >
            <ArrowDown className="w-3.5 h-3.5" />
            <span>{unseenCount > 0 ? `${unseenCount} new messages` : 'Latest'}</span>
          </button>
        )}
      </div>

      {/* Real-time Desk Typing Bar */}
      {typingUsernames.length > 0 && (
        <div className="shrink-0 bg-[#0D0D13] border-t border-[#23232F]/60 px-3 sm:px-5 py-1 flex items-center gap-2 text-[11px] text-zinc-400">
          <span className="inline-flex items-center gap-0.5" aria-hidden="true">
            <span className="w-1 h-1 rounded-full bg-[#AB9FF2] typing-dot" />
            <span className="w-1 h-1 rounded-full bg-[#AB9FF2] typing-dot" style={{ animationDelay: '0.15s' }} />
            <span className="w-1 h-1 rounded-full bg-[#AB9FF2] typing-dot" style={{ animationDelay: '0.3s' }} />
          </span>
          <span className="truncate">
            {typingUsernames.length === 1
              ? `@${typingUsernames[0]} is typing...`
              : typingUsernames.length === 2
                ? `@${typingUsernames[0]} and @${typingUsernames[1]} are typing...`
                : `@${typingUsernames[0]} and ${typingUsernames.length - 1} others are typing...`}
          </span>
        </div>
      )}

      {/* Pinned Input Bar / Locked / Muted State */}
      <div className="shrink-0 bg-[#111118] border-t border-[#23232F] p-2.5 sm:p-3 pb-safe">
        {isLocked && !isRoomAdmin ? (
          <div className="min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 flex items-center justify-center gap-2 text-xs font-semibold text-amber-300">
            <Lock className="w-4 h-4" />
            <span>Group is locked by admin</span>
          </div>
        ) : isMuted && !isRoomAdmin ? (
          <div className="min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 flex items-center justify-center text-xs font-semibold text-zinc-400">
            You are muted by an admin in this community
          </div>
        ) : (
          <div className="space-y-2 relative">
            {showMentions && mentionCandidates.length > 0 && (
              <div className="absolute bottom-full left-0 right-0 mb-2 rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-2 max-h-56 overflow-y-auto ios-scroll space-y-1 shadow-2xl z-30">
                <div className="text-[10px] uppercase tracking-wider text-zinc-500 px-2 pb-1">
                  Mention member
                </div>
                {mentionCandidates.map((cand, idx) => (
                  <button
                    key={cand.username}
                    type="button"
                    onClick={() => {
                      setDraft((d) => d.replace(/@\w*$/, `@${cand.username} `));
                      setShowMentions(false);
                      setMentionIndex(0);
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-xl text-left text-xs flex items-center justify-between gap-2 transition-colors ${
                      idx === mentionIndex
                        ? 'bg-[#AB9FF2]/20 text-white'
                        : 'bg-[#14141B] text-zinc-200 hover:bg-[#23232F]'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <UserAvatar name={cand.username} size="sm" />
                      <span className="font-semibold text-[#AB9FF2] truncate">@{cand.username}</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {cand.isAdmin && (
                        <span className="px-1.5 py-0.5 rounded bg-[#22C55E]/15 text-[#4ADE80] text-[10px] font-bold">
                          Admin
                        </span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}

            {replyTarget && (
              <div className="flex items-center justify-between gap-2 rounded-xl bg-[#1C1C26] px-3 py-1.5 text-xs text-zinc-300">
                <span className="truncate">
                  Replying to <strong className="text-[#AB9FF2]">@{replyTarget.authorUsername}</strong>: {replyTarget.text}
                </span>
                <button type="button" onClick={() => setReplyTarget(null)} className="text-zinc-400">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {mediaUploading !== null && (
              <div className="inline-flex items-center gap-2 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 py-1.5 text-xs text-[#AB9FF2]">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Preparing media ({mediaUploading}%)...</span>
              </div>
            )}

            {pendingMedia && (
              <div className="relative inline-block">
                {pendingMedia.kind === 'video' ? (
                  <div className="relative rounded-xl border border-[#2C2C3D] bg-black overflow-hidden">
                    <video
                      src={pendingMedia.src}
                      controls
                      playsInline
                      preload="metadata"
                      className="h-24 max-w-[220px] rounded-xl object-cover"
                    />
                    <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-semibold text-white inline-flex items-center gap-1">
                      <Video className="w-3 h-3 text-[#AB9FF2]" />
                      Video
                    </span>
                  </div>
                ) : (
                  <img src={pendingMedia.src} alt="Preview" className="h-20 rounded-xl border border-[#2C2C3D]" />
                )}
                <button
                  type="button"
                  onClick={() => setPendingMedia(null)}
                  className="absolute -top-2 -right-2 w-6 h-6 rounded-full bg-[#0B0B0F] border border-[#2C2C3D] flex items-center justify-center text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <form onSubmit={handleSend} className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,video/mp4,video/webm,video/quicktime"
                onChange={(e) => void handlePickMedia(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={mediaUploading !== null}
                aria-label="Attach picture or video"
                title="Attach picture or video"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[44px] min-w-[44px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] flex items-center justify-center text-zinc-300 hover:text-white shrink-0 disabled:opacity-50"
              >
                <ImagePlus className="w-5 h-5" />
              </button>

              <input
                type="text"
                value={draft}
                onChange={(e) => {
                  const val = e.target.value;
                  setDraft(val);
                  setShowMentions(/(?:^|\s)@\w*$/.test(val));
                  setMentionIndex(0);
                }}
                onKeyDown={(e) => {
                  if (!showMentions || mentionCandidates.length === 0) return;
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setMentionIndex((i) => (i + 1) % mentionCandidates.length);
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
                  } else if (e.key === 'Escape') {
                    setShowMentions(false);
                  } else if (e.key === 'Tab') {
                    e.preventDefault();
                    const pick = mentionCandidates[mentionIndex] || mentionCandidates[0];
                    if (pick) {
                      setDraft((d) => d.replace(/@\w*$/, `@${pick.username} `));
                      setShowMentions(false);
                      setMentionIndex(0);
                    }
                  }
                }}
                placeholder="Message community or @tag member..."
                maxLength={1000}
                className="flex-1 min-w-0 min-h-[44px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#AB9FF2]"
              />

              <button
                type="submit"
                aria-label="Send message"
                className="min-h-[44px] min-w-[44px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] flex items-center justify-center shrink-0"
              >
                <Send className="w-5 h-5" />
              </button>
            </form>
          </div>
        )}
      </div>

      {/* Rules Modal (Structured + Editable for Authorized Admins) */}
      {showRulesModal && (
        <div
          onClick={() => setShowRulesModal(false)}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-none"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 pb-safe space-y-4 max-h-[85dvh] flex flex-col overflow-hidden"
          >
            <div className="w-10 h-1 rounded-full bg-zinc-700 mx-auto -mt-1 sm:hidden shrink-0" />
            <div className="flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-lg font-bold">{roomName} Rules</h3>
                <p className="text-xs text-zinc-400">
                  {structuredRules.length} community guideline{structuredRules.length === 1 ? '' : 's'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {isRoomAdmin && !editingRules && (
                  <button
                    type="button"
                    onClick={() => {
                      setRulesDraft(
                        structuredRules.map((r) => ({ id: r.id, title: r.title, body: r.body }))
                      );
                      setEditingRules(true);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-[#AB9FF2]/15 text-[#AB9FF2] text-xs font-bold flex items-center gap-1"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit Rules</span>
                  </button>
                )}
                <button type="button" onClick={() => setShowRulesModal(false)} className="p-2 text-zinc-400">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {!editingRules ? (
              <div className="overflow-y-auto ios-scroll space-y-2.5 flex-1 min-h-0 pr-0.5">
                {structuredRules.map((rule, idx) => (
                  <div
                    key={rule.id || idx}
                    className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3.5 space-y-1"
                  >
                    <div className="text-sm font-bold text-white">
                      {idx + 1}. {rule.title}
                    </div>
                    {rule.body && (
                      <p className="text-xs text-zinc-300 leading-relaxed">{rule.body}</p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="overflow-y-auto ios-scroll space-y-3 flex-1 min-h-0 pr-0.5">
                {rulesDraft.map((rule, idx) => (
                  <div
                    key={rule.id}
                    className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#AB9FF2]">Rule #{idx + 1}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setRulesDraft((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="p-1.5 rounded-lg bg-red-500/15 text-red-400 hover:bg-red-500/25"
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
                      placeholder="Rule title (e.g. Manage leverage responsibly)"
                      className="w-full min-h-[38px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm text-white"
                    />
                    <textarea
                      rows={2}
                      value={rule.body}
                      onChange={(e) =>
                        setRulesDraft((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, body: e.target.value } : item))
                        )
                      }
                      placeholder="Details (optional)"
                      className="w-full rounded-xl bg-[#14141B] border border-[#2C2C3D] p-2.5 text-xs text-zinc-200"
                    />
                  </div>
                ))}

                <button
                  type="button"
                  onClick={() =>
                    setRulesDraft((prev) => [
                      ...prev,
                      { id: `rule_${Date.now()}_${prev.length}`, title: '', body: '' },
                    ])
                  }
                  className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-dashed border-[#AB9FF2]/50 text-[#AB9FF2] text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Rule</span>
                </button>
              </div>
            )}

            <div className="shrink-0 flex items-center gap-2 pt-1">
              {editingRules ? (
                <>
                  <button
                    type="button"
                    onClick={() => setEditingRules(false)}
                    className="flex-1 min-h-[44px] rounded-2xl bg-[#1C1C26] text-zinc-200 font-semibold text-sm"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={rulesSaving}
                    onClick={async () => {
                      setRulesSaving(true);
                      try {
                        await ensureRoom({
                          communityId,
                          name: roomName,
                          coin: roomCoin,
                          category: roomCategory,
                          badgeColor: roomColor,
                          description: catalogItem?.description || '',
                        });
                        await saveCommunityRules({
                          communityId,
                          rulesList: rulesDraft,
                        });
                        setEditingRules(false);
                        showToast('Community rules saved permanently.', 'success');
                      } catch (err) {
                        showToast(
                          err instanceof Error ? err.message : 'Unable to save rules.',
                          'error'
                        );
                      } finally {
                        setRulesSaving(false);
                      }
                    }}
                    className="flex-1 min-h-[44px] rounded-2xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-sm"
                  >
                    {rulesSaving ? 'Saving...' : 'Save Rules Permanently'}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowRulesModal(false)}
                  className="w-full min-h-[44px] rounded-2xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-sm"
                >
                  Close
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Community Management Modal (Separated Members / Join Requests / Settings) */}
      {showMembersModal && (
        <div
          onClick={() => setShowMembersModal(false)}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-none"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 pb-safe space-y-4 max-h-[86dvh] flex flex-col overflow-hidden"
          >
            <div className="w-10 h-1 rounded-full bg-zinc-700 mx-auto -mt-1 sm:hidden shrink-0" />
            <div className="flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-lg font-bold">
                  {!isRoomAdmin || membersModalTab === 'members'
                    ? 'Community Members'
                    : membersModalTab === 'requests'
                      ? 'Join Requests'
                      : 'Community Settings'}
                </h3>
                <p className="text-xs text-zinc-400 font-mono-tabular">
                  {counts.onlineCount} chatting · {counts.membersCount} members
                </p>
              </div>
              <button type="button" onClick={() => setShowMembersModal(false)} className="p-2 text-zinc-400">
                <X className="w-4 h-4" />
              </button>
            </div>

            {isRoomAdmin && (
              <div className="shrink-0 grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setMembersModalTab('members')}
                  className={`min-h-[38px] px-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
                    membersModalTab === 'members'
                      ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                      : 'bg-[#1C1C26] border border-[#2C2C3D] text-zinc-300'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>Members</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMembersModalTab('requests')}
                  className={`min-h-[38px] px-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
                    membersModalTab === 'requests'
                      ? 'bg-amber-400 text-[#0B0B0F]'
                      : pendingMembers.length > 0
                        ? 'bg-amber-500/15 border border-amber-500/40 text-amber-200'
                        : 'bg-[#1C1C26] border border-[#2C2C3D] text-zinc-300'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>Requests ({pendingMembers.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMembersModalTab('settings')}
                  className={`min-h-[38px] px-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
                    membersModalTab === 'settings'
                      ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                      : 'bg-[#1C1C26] border border-[#2C2C3D] text-zinc-300'
                  }`}
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>Settings</span>
                </button>
              </div>
            )}

            {isRoomAdmin && membersModalTab === 'requests' ? (
              <div className="overflow-y-auto ios-scroll space-y-2.5 flex-1 min-h-0 pr-0.5">
                {pendingMembers.length === 0 ? (
                  <div className="rounded-2xl bg-[#1C1C26]/50 border border-[#23232F] py-8 px-4 text-center text-xs text-zinc-400">
                    No pending join requests for {roomName}.
                  </div>
                ) : (
                  pendingMembers.map((req) => (
                    <div
                      key={req.uid}
                      className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3 flex flex-wrap items-center justify-between gap-2.5"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <UserAvatar src={req.avatar} name={req.username} size="sm" color="#F59E0B" />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-white truncate">
                            @{req.username}
                          </div>
                          <div className="text-[11px] text-zinc-400">
                            Requested {formatDateTime(req.joinedAt || req.updatedAt)}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={reviewBusyUid === req.uid}
                          onClick={() => void handleReviewPending(req.uid, 'approved')}
                          className="min-h-[34px] px-3 rounded-xl bg-[#22C55E] hover:bg-[#16A34A] text-[#0B0B0F] text-xs font-bold inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Accept</span>
                        </button>
                        <button
                          type="button"
                          disabled={reviewBusyUid === req.uid}
                          onClick={() => void handleReviewPending(req.uid, 'rejected')}
                          className="min-h-[34px] px-3 rounded-xl bg-red-500/15 hover:bg-red-500/25 text-red-300 border border-red-500/30 text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Reject</span>
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            ) : isRoomAdmin && membersModalTab === 'settings' ? (
              <div className="overflow-y-auto ios-scroll space-y-3 flex-1 min-h-0 pr-0.5">
                <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-white">Room Access &amp; Lock</div>
                      <div className="text-xs text-zinc-400">
                        {isLocked ? 'Chat is currently locked to admins only.' : 'Approved members can post in this chat.'}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={adminBusy}
                      onClick={() =>
                        void runAdminAction(
                          () => adminToggleLock(communityId, !isLocked),
                          !isLocked ? 'Group locked' : 'Group opened'
                        )
                      }
                      className={`min-h-[38px] px-3.5 rounded-xl text-xs font-bold flex items-center gap-1.5 shrink-0 ${
                        isLocked
                          ? 'bg-[#22C55E] text-[#0B0B0F]'
                          : 'bg-amber-500/15 border border-amber-500/40 text-amber-300'
                      }`}
                    >
                      {isLocked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                      <span>{isLocked ? 'Open Group' : 'Lock Group'}</span>
                    </button>
                  </div>
                </div>

                <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-white flex items-center gap-1.5">
                        <Bot className="w-4 h-4 text-[#AB9FF2]" />
                        <span>Community Bot Chatting</span>
                      </div>
                      <div className="text-xs text-zinc-400">
                        {isBotsEnabled
                          ? 'Bots are ON and reply naturally without repeating recent lines.'
                          : 'Bot chatting is switched OFF for this community.'}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={adminBusy}
                      onClick={() =>
                        void runAdminAction(
                          () => setCommunityBotSettings({ communityId, botsEnabled: !isBotsEnabled }),
                          isBotsEnabled ? 'Bot chatting switched OFF' : 'Bot chatting switched ON'
                        )
                      }
                      className={`min-h-[38px] px-3.5 rounded-xl text-xs font-bold flex items-center gap-1.5 shrink-0 ${
                        isBotsEnabled
                          ? 'bg-[#22C55E] text-[#0B0B0F]'
                          : 'bg-zinc-800 border border-zinc-700 text-zinc-300'
                      }`}
                    >
                      <Bot className="w-3.5 h-3.5" />
                      <span>{isBotsEnabled ? 'Bots ON' : 'Bots OFF'}</span>
                    </button>
                  </div>

                  <div className="pt-2 border-t border-[#2C2C3D] space-y-1.5">
                    <label className="text-xs font-semibold text-zinc-300 block">
                      Bot Conversation Style
                    </label>
                    <select
                      value={activeBotStyle}
                      disabled={adminBusy}
                      onChange={(e) => {
                        const style = e.target.value as BotChatStyle;
                        void runAdminAction(
                          () => setCommunityBotSettings({ communityId, botChatStyle: style }),
                          `Bot style set to ${BOT_CHAT_STYLES.find((s) => s.id === style)?.label || style}`
                        );
                      }}
                      className="w-full min-h-[40px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-xs text-white focus:outline-none focus:border-[#AB9FF2]"
                    >
                      {BOT_CHAT_STYLES.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                    <p className="text-[11px] text-zinc-400">
                      {BOT_CHAT_STYLES.find((s) => s.id === activeBotStyle)?.description}
                    </p>
                  </div>
                </div>

                <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-white">Community Rules ({structuredRules.length})</div>
                      <div className="text-xs text-zinc-400">Manage room rules or post them directly to chat.</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={adminBusy}
                        onClick={() =>
                          void runAdminAction(
                            () => adminBotAction({ communityId, botAction: 'post_rules' }),
                            'Rules posted to room'
                          )
                        }
                        className="min-h-[36px] px-3 rounded-xl bg-[#14141B] border border-[#2C2C3D] text-xs font-semibold text-zinc-200"
                      >
                        Post Rules
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowMembersModal(false);
                          setRulesDraft(
                            structuredRules.map((r) => ({ id: r.id, title: r.title, body: r.body }))
                          );
                          setEditingRules(true);
                          setShowRulesModal(true);
                        }}
                        className="min-h-[36px] px-3 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold"
                      >
                        Edit Rules
                      </button>
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-white">Clear Chat History</div>
                    <div className="text-xs text-zinc-400">Hide current messages in this community room.</div>
                  </div>
                  <button
                    type="button"
                    disabled={adminBusy}
                    onClick={() => void runAdminAction(() => adminClearChat(communityId), 'Chat cleared')}
                    className="min-h-[36px] px-3.5 rounded-xl bg-red-500/15 border border-red-500/35 text-xs font-semibold text-red-300 shrink-0"
                  >
                    Clear Chat
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="shrink-0">
                  <input
                    type="search"
                    value={membersSearch}
                    onChange={(e) => setMembersSearch(e.target.value)}
                    placeholder="Search members by @username..."
                    className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#AB9FF2]"
                  />
                </div>

                {isRoomAdmin && (
                  <div className="shrink-0 rounded-2xl bg-[#1C1C26]/70 border border-[#2C2C3D] p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-zinc-300">Member Roster Controls</span>
                      <button
                        type="button"
                        disabled={adminBusy}
                        onClick={() =>
                          void runAdminAction(
                            () => syncCommunityBots({ communityId, count: 12 }),
                            'Synced desk members into roster'
                          )
                        }
                        className="px-2.5 py-1 rounded-lg bg-[#AB9FF2]/15 text-[#AB9FF2] text-[11px] font-bold"
                      >
                        Sync Desk Members
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <input
                          type="text"
                          value={newBotUsername}
                          onChange={(e) => setNewBotUsername(e.target.value)}
                          placeholder="Add user or member @username"
                          className="flex-1 min-w-[140px] min-h-[36px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-xs text-white"
                        />
                        <select
                          value={newBotStyle}
                          onChange={(e) =>
                            setNewBotStyle(
                              e.target.value as 'veteran' | 'cautious' | 'hype' | 'newbie' | 'skeptic'
                            )
                          }
                          className="min-h-[36px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-2.5 text-xs text-white"
                        >
                          <option value="veteran">Veteran</option>
                          <option value="cautious">Cautious</option>
                          <option value="hype">Hype</option>
                          <option value="newbie">Newbie</option>
                          <option value="skeptic">Skeptic</option>
                        </select>
                        <button
                          type="button"
                          disabled={adminBusy || !newBotUsername.trim()}
                          onClick={async () => {
                            const handle = newBotUsername.trim();
                            if (!handle) return;
                            setAdminBusy(true);
                            try {
                              await ensureRoom({
                                communityId,
                                name: roomName,
                                coin: roomCoin,
                                category: roomCategory,
                                badgeColor: roomColor,
                                description: catalogItem?.description || '',
                              });
                              const res = await addMemberToCommunity({
                                communityId,
                                username: handle,
                                style: newBotStyle,
                              });
                              setNewBotUsername('');
                              if (res.autoApprovedPending) {
                                showToast(
                                  `Accepted @${res.username}'s pending join request and added to ${roomName}.`,
                                  'success'
                                );
                              } else if (!res.isBot) {
                                showToast(
                                  `Added @${res.username} directly to ${roomName} (no join request needed).`,
                                  'success'
                                );
                              } else {
                                showToast(`Added @${res.username}.`, 'success');
                              }
                            } catch (err) {
                              showToast(err instanceof Error ? err.message : 'Unable to add member.', 'error');
                            } finally {
                              setAdminBusy(false);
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
                  </div>
                )}

                <div className="overflow-y-auto ios-scroll space-y-2 flex-1 min-h-0 pr-0.5">
                  {filteredRoomMembers.map((m) => (
                    <div
                      key={m.uid}
                      className="rounded-2xl bg-[#1C1C26] p-3 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <UserAvatar src={m.avatar} name={m.username} size="sm" />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span className="text-sm font-semibold text-white truncate">@{m.username}</span>
                            {m.role === 'admin' && (
                              <span className="px-1.5 py-0.5 rounded bg-[#22C55E]/15 text-[#4ADE80] text-[10px] font-bold">
                                Community Admin
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-zinc-400">
                            {m.status === 'muted' ? 'Muted' : 'Member'}
                            {m.joinedAt ? ` · Joined ${formatDateTime(m.joinedAt)}` : ''}
                          </div>
                        </div>
                      </div>

                      {isRoomAdmin && m.uid !== user?.uid && persistedMemberIds.has(m.uid) && (
                        <div className="flex items-center gap-1 shrink-0">
                          {m.isBot ? (
                            <button
                              type="button"
                              disabled={adminBusy}
                              onClick={() =>
                                void runAdminAction(
                                  () => removeCommunityBot({ communityId, botId: m.uid }),
                                  `Removed @${m.username}`
                                )
                              }
                              className="px-2.5 py-1 rounded-lg bg-red-500/15 text-red-300 text-xs font-semibold shrink-0"
                            >
                              Remove
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={adminBusy}
                                onClick={() =>
                                  void runAdminAction(
                                    () =>
                                      adminMemberAction({
                                        communityId,
                                        targetUid: m.uid,
                                        memberAction: m.status === 'muted' ? 'unmute' : 'mute',
                                      }),
                                    `${m.status === 'muted' ? 'Unmuted' : 'Muted'} @${m.username}`
                                  )
                                }
                                title={m.status === 'muted' ? 'Unmute' : 'Mute'}
                                className="min-h-[32px] min-w-[32px] rounded-lg bg-[#14141B] hover:bg-[#23232F] flex items-center justify-center"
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
                                  disabled={adminBusy}
                                  onClick={() =>
                                    void runAdminAction(
                                      () =>
                                        adminMemberAction({
                                          communityId,
                                          targetUid: m.uid,
                                          memberAction: m.role === 'admin' ? 'demote' : 'promote',
                                        }),
                                      m.role === 'admin'
                                        ? `Removed Community Admin from @${m.username}`
                                        : `Promoted @${m.username} to Community Admin`
                                    )
                                  }
                                  title={m.role === 'admin' ? 'Remove Community Admin' : 'Promote to Community Admin'}
                                  className="min-h-[32px] min-w-[32px] rounded-lg bg-[#14141B] hover:bg-[#23232F] flex items-center justify-center text-[#AB9FF2]"
                                >
                                  <Shield className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={adminBusy}
                                onClick={() =>
                                  void runAdminAction(
                                    () => adminMemberAction({ communityId, targetUid: m.uid, memberAction: 'kick' }),
                                    `Removed @${m.username}`
                                  )
                                }
                                className="px-2.5 py-1 rounded-lg bg-red-500/15 text-red-300 text-xs font-semibold shrink-0"
                              >
                                Kick
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                  {filteredRoomMembers.length === 0 && (
                    <div className="text-center py-6 text-xs text-zinc-400">
                      No members match that filter.
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Welcome User Autocomplete & Custom Username Modal */}
      {showWelcomeModal && (
        <div
          onClick={() => setShowWelcomeModal(false)}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-none"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              const clean = welcomeSearch.trim().replace(/^@/, '');
              if (!clean) return;
              void runAdminAction(
                () =>
                  adminBotAction({
                    communityId,
                    botAction: 'welcome_user',
                    targetUsername: clean,
                    coin: roomCoin,
                    livePrice: `$${formatPrice(liveCoinPrice, matchedCoin.decimals)}`,
                  }),
                `Welcomed @${clean}`
              );
              setShowWelcomeModal(false);
              setWelcomeSearch('');
            }}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 pb-safe space-y-4 max-h-[85dvh] flex flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">Welcome Member</h3>
              <button type="button" onClick={() => setShowWelcomeModal(false)} className="p-2 text-zinc-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              value={welcomeSearch}
              onChange={(e) => setWelcomeSearch(e.target.value)}
              placeholder="Enter @username (e.g. janny_will19)..."
              className="w-full min-h-[44px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-white focus:outline-none focus:border-[#AB9FF2]"
            />
            {welcomeSearch.trim().replace(/^@/, '').length > 0 && (
              <button
                type="submit"
                disabled={adminBusy}
                className="w-full min-h-[44px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm"
              >
                Welcome @{welcomeSearch.trim().replace(/^@/, '')}
              </button>
            )}
            <div className="space-y-1.5 max-h-48 overflow-y-auto ios-scroll min-h-0">
              {welcomeSuggestions.map((m) => (
                <button
                  key={m.uid}
                  type="button"
                  onClick={() => {
                    void runAdminAction(
                      () =>
                        adminBotAction({
                          communityId,
                          botAction: 'welcome_user',
                          targetUsername: m.username,
                          coin: roomCoin,
                          livePrice: `$${formatPrice(liveCoinPrice, matchedCoin.decimals)}`,
                        }),
                      `Welcomed @${m.username}`
                    );
                    setShowWelcomeModal(false);
                    setWelcomeSearch('');
                  }}
                  className="w-full min-h-[42px] px-3 rounded-xl bg-[#1C1C26] hover:bg-[#AB9FF2] hover:text-[#0B0B0F] text-left text-sm font-semibold flex items-center justify-between transition-colors"
                >
                  <span>@{m.username}</span>
                  <span className="text-xs opacity-75">Tap to welcome</span>
                </button>
              ))}
              {welcomeSuggestions.length === 0 && !welcomeSearch.trim() && (
                <div className="text-xs text-zinc-500 py-3 text-center">
                  Type any @username above to welcome them into the room.
                </div>
              )}
            </div>
          </form>
        </div>
      )}

      {/* Drop Signal Modal */}
      {showSignalModal && (
        <div
          onClick={() => setShowSignalModal(false)}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-none"
        >
          <form
            noValidate
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleDropSignal}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#14141B] border border-[#23232F] p-5 pb-safe space-y-3.5 max-h-[90dvh] overflow-y-auto ios-scroll"
          >
            <div className="flex items-center justify-between">
              <div>
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#AB9FF2]">
                  Timed Signal
                </span>
                <h3 className="text-lg font-bold">Drop Trading Signal</h3>
              </div>
              <button type="button" onClick={() => setShowSignalModal(false)} className="p-2 text-zinc-400">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <select
                value={sigCoinId}
                onChange={(e) => {
                  const nextCoin = coins.find((c) => c.id === e.target.value);
                  setSigCoinId(e.target.value);
                  if (nextCoin) {
                    const price = getPrice(nextCoin.id) || nextCoin.basePrice;
                    setSigEntry(String(price));
                    setSigTp(String(Number((price * 1.03).toFixed(nextCoin.decimals))));
                    setSigSl(String(Number((price * 0.985).toFixed(nextCoin.decimals))));
                  }
                }}
                className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-white text-sm"
              >
                {coins.map((c) => (
                  <option key={c.id} value={c.id}>{c.symbol}</option>
                ))}
              </select>
              <select
                value={sigDir}
                onChange={(e) => setSigDir(e.target.value as 'buy' | 'sell')}
                className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-white text-sm"
              >
                <option value="buy">Buy / Long</option>
                <option value="sell">Sell / Short</option>
              </select>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="text-[10px] text-zinc-400 block mb-1">Entry ($)</label>
                <input
                  type="number"
                  step="any"
                  placeholder="Entry"
                  value={sigEntry}
                  onChange={(e) => setSigEntry(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white font-mono-tabular"
                  required
                />
              </div>
              <div>
                <label className="text-[10px] text-zinc-400 block mb-1">Target ($)</label>
                <input
                  type="number"
                  step="any"
                  placeholder="TP"
                  value={sigTp}
                  onChange={(e) => setSigTp(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white font-mono-tabular"
                  required
                />
              </div>
              <div>
                <label className="text-[10px] text-zinc-400 block mb-1">Stop ($)</label>
                <input
                  type="number"
                  step="any"
                  placeholder="SL"
                  value={sigSl}
                  onChange={(e) => setSigSl(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white font-mono-tabular"
                  required
                />
              </div>
            </div>

            {/* Duration Presets + Custom */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-400">Countdown Duration (minutes)</span>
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
                  <label htmlFor="room-custom-duration" className="text-[11px] text-zinc-400 whitespace-nowrap">
                    Custom (min)
                  </label>
                  <input
                    id="room-custom-duration"
                    type="number"
                    min={1}
                    max={1440}
                    value={sigDuration}
                    onChange={(e) => setSigDuration(e.target.value)}
                    className="w-20 min-h-[34px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-2.5 text-xs text-white font-mono-tabular"
                    required
                  />
                </div>
              </div>
            </div>

            {/* Required Stake & Leverage */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[10px] text-zinc-400 block mb-1">Required Units</label>
                <input
                  type="number"
                  step="any"
                  value={sigUnits}
                  onChange={(e) => setSigUnits(e.target.value)}
                  placeholder="Enter units"
                  className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white font-mono-tabular"
                />
              </div>
              <div>
                <label className="text-[10px] text-zinc-400 block mb-1">Default Leverage (x)</label>
                <input
                  type="number"
                  min="1"
                  max="200"
                  value={sigLev}
                  onChange={(e) => setSigLev(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white font-mono-tabular"
                  required
                />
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

                  {/* Scripted Outcome */}
                  <div className="grid grid-cols-2 gap-3">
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
                        className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white font-mono-tabular"
                        required
                      />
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
              placeholder="Setup note (optional)"
              value={sigNote}
              onChange={(e) => setSigNote(e.target.value)}
              className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white"
            />

            {sigFormError && (
              <div className="rounded-xl bg-red-500/15 border border-red-500/35 px-3 py-2 text-xs text-red-300">
                {sigFormError}
              </div>
            )}

            <button
              type="submit"
              disabled={adminBusy}
              className="w-full min-h-[46px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm"
            >
              {adminBusy ? 'Posting...' : 'Publish Signal'}
            </button>
          </form>
        </div>
      )}

      {/* Kick / Mute Modal */}
      {showMemberActionModal && (
        <div
          onClick={() => setShowMemberActionModal(null)}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-none"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 pb-safe space-y-4 max-h-[85dvh] flex flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold capitalize">{showMemberActionModal} Member</h3>
              <button type="button" onClick={() => setShowMemberActionModal(null)} className="p-2 text-zinc-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              value={actionTargetUsername}
              onChange={(e) => setActionTargetUsername(e.target.value)}
              placeholder="Search @username..."
              className="w-full min-h-[44px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-white"
            />
            <div className="space-y-1.5 max-h-48 overflow-y-auto ios-scroll min-h-0">
              {membersList
                .filter(
                  (m) =>
                    !m.isBot &&
                    m.uid !== user?.uid &&
                    (!actionTargetUsername ||
                      m.username.toLowerCase().includes(actionTargetUsername.toLowerCase().replace(/^@/, '')))
                )
                .slice(0, 8)
                .map((m) => (
                  <button
                    key={m.uid}
                    type="button"
                    onClick={() => {
                      const actionType = showMemberActionModal;
                      void runAdminAction(
                        () =>
                          adminMemberAction({
                            communityId,
                            targetUid: m.uid,
                            memberAction: actionType,
                          }),
                        `${actionType} applied to @${m.username}`
                      );
                      setShowMemberActionModal(null);
                    }}
                    className="w-full min-h-[42px] px-3 rounded-xl bg-[#1C1C26] hover:bg-[#23232F] text-left text-sm font-semibold flex items-center justify-between"
                  >
                    <span>@{m.username}</span>
                    <span className="text-xs text-[#AB9FF2] capitalize">{showMemberActionModal}</span>
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}
      {/* Room PnL Profit Limit Modal */}
      {showPnlLimitModal && (
        <div
          onClick={() => setShowPnlLimitModal(false)}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-none"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              const minNum = Number(pnlMinInput);
              const maxNum = Number(pnlMaxInput);
              if (
                pnlMinInput.trim() === '' ||
                pnlMaxInput.trim() === '' ||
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
              await runAdminAction(
                () =>
                  saveCommunityScreenshotProfitRange({
                    communityId,
                    minProfitUsd: minNum,
                    maxProfitUsd: maxNum,
                    name: roomName,
                    coin: roomCoin,
                    category: roomCategory,
                    badgeColor: roomColor,
                    description: catalogItem?.description || '',
                  }),
                `PnL limit set to ${formatUsd(minNum)} – ${formatUsd(maxNum)}`
              );
              setShowPnlLimitModal(false);
            }}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 pb-safe space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-white">PnL Card Profit Limit</h3>
                <p className="text-xs text-zinc-400">
                  {roomName} ({roomCoin}) — random profit shown on dropped PnL cards.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowPnlLimitModal(false)}
                className="p-2 text-zinc-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-zinc-400 block mb-1">Min Profit ($)</label>
                <input
                  type="number"
                  step="any"
                  min={1}
                  max={10000000}
                  value={pnlMinInput}
                  onChange={(e) => setPnlMinInput(e.target.value)}
                  placeholder="e.g. 500"
                  className="w-full min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400 block mb-1">Max Profit ($)</label>
                <input
                  type="number"
                  step="any"
                  min={1}
                  max={10000000}
                  value={pnlMaxInput}
                  onChange={(e) => setPnlMaxInput(e.target.value)}
                  placeholder="e.g. 600"
                  className="w-full min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
                />
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={adminBusy}
                className="flex-1 min-h-[44px] rounded-2xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-sm disabled:opacity-40"
              >
                {adminBusy ? 'Saving...' : 'Save Limit'}
              </button>
              {typeof roomState?.screenshotProfitMin === 'number' &&
                typeof roomState?.screenshotProfitMax === 'number' && (
                  <button
                    type="button"
                    disabled={adminBusy}
                    onClick={async () => {
                      await runAdminAction(
                        () =>
                          saveCommunityScreenshotProfitRange({
                            communityId,
                            minProfitUsd: null,
                            maxProfitUsd: null,
                            name: roomName,
                            coin: roomCoin,
                            category: roomCategory,
                            badgeColor: roomColor,
                            description: catalogItem?.description || '',
                          }),
                        'PnL profit limit reset to default'
                      );
                      setShowPnlLimitModal(false);
                    }}
                    className="min-h-[44px] px-4 rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-zinc-300"
                  >
                    Reset
                  </button>
                )}
            </div>
          </form>
        </div>
      )}

      {/* Long-Press Message Options Sheet */}
      {actionMenuMsg && (
        <div
          onClick={() => {
            if (!msgActionBusy) setActionMenuMsg(null);
          }}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-none"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl bg-[#14141B] border border-[#23232F] p-5 pb-safe space-y-3"
          >
            <div className="w-10 h-1 rounded-full bg-zinc-700 mx-auto -mt-1 sm:hidden" />
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-bold text-[#AB9FF2]">@{actionMenuMsg.authorUsername}</span>
                  <span className="font-mono-tabular text-[11px] text-zinc-500">
                    {formatClockTime(
                      actionMenuMsg.isBot && actionMenuMsg.visibleAt
                        ? actionMenuMsg.visibleAt
                        : actionMenuMsg.createdAt
                    )}
                  </span>
                </div>
                <p className="text-xs text-zinc-400 mt-1 line-clamp-2 break-words">
                  {actionMenuMsg.text ||
                    (actionMenuMsg.videoUrl
                      ? 'Video attachment'
                      : actionMenuMsg.imageData
                        ? 'Screenshot attachment'
                        : 'Trade signal')}
                </p>
              </div>
              <button
                type="button"
                disabled={msgActionBusy}
                onClick={() => setActionMenuMsg(null)}
                className="p-1.5 text-zinc-400 hover:text-white shrink-0"
                aria-label="Close message options"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 pt-1">
              <button
                type="button"
                disabled={msgActionBusy}
                onClick={() => {
                  setReplyTarget({
                    id: actionMenuMsg.id,
                    authorUsername: actionMenuMsg.authorUsername,
                    text: actionMenuMsg.text.slice(0, 90),
                  });
                  setActionMenuMsg(null);
                }}
                className="w-full min-h-[44px] px-4 rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2]/50 text-sm font-semibold text-white flex items-center gap-3"
              >
                <Reply className="w-4 h-4 text-[#AB9FF2]" />
                <span>Reply</span>
              </button>

              {actionMenuMsg.text && (
                <button
                  type="button"
                  disabled={msgActionBusy}
                  onClick={() => {
                    void navigator.clipboard?.writeText(actionMenuMsg.text).catch(() => {});
                    showToast('Message copied', 'success');
                    setActionMenuMsg(null);
                  }}
                  className="w-full min-h-[44px] px-4 rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2]/50 text-sm font-semibold text-white flex items-center gap-3"
                >
                  <Copy className="w-4 h-4 text-zinc-300" />
                  <span>Copy Text</span>
                </button>
              )}

              {canModifyMessage(actionMenuMsg) && (
                <button
                  type="button"
                  disabled={msgActionBusy}
                  onClick={() => {
                    setEditingMsg(actionMenuMsg);
                    setEditMsgDraft(actionMenuMsg.text || '');
                    setActionMenuMsg(null);
                  }}
                  className="w-full min-h-[44px] px-4 rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2]/50 text-sm font-semibold text-white flex items-center gap-3"
                >
                  <Edit3 className="w-4 h-4 text-[#AB9FF2]" />
                  <span>Edit Message</span>
                </button>
              )}

              {isRoomAdmin && (
                <button
                  type="button"
                  disabled={msgActionBusy}
                  onClick={async () => {
                    const target = actionMenuMsg;
                    setActionMenuMsg(null);
                    await runAdminAction(() => adminPinMessage(communityId, target.id), 'Message pinned');
                  }}
                  className="w-full min-h-[44px] px-4 rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2]/50 text-sm font-semibold text-white flex items-center gap-3"
                >
                  <Pin className="w-4 h-4 text-[#AB9FF2]" />
                  <span>Pin Message</span>
                </button>
              )}

              {canModifyMessage(actionMenuMsg) && (
                <button
                  type="button"
                  disabled={msgActionBusy}
                  onClick={() => void handleDeleteMessage(actionMenuMsg)}
                  className="w-full min-h-[44px] px-4 rounded-2xl bg-red-500/15 border border-red-500/30 hover:bg-red-500/25 text-sm font-semibold text-red-400 flex items-center gap-3 disabled:opacity-40"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>{msgActionBusy ? 'Deleting...' : 'Delete Message'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Edit Message Modal */}
      {editingMsg && (
        <div
          onClick={() => {
            if (!msgActionBusy) {
              setEditingMsg(null);
              setEditMsgDraft('');
            }
          }}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-none"
        >
          <form
            onSubmit={(e) => void handleSaveEditedMessage(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 pb-safe space-y-4"
          >
            <div className="w-10 h-1 rounded-full bg-zinc-700 mx-auto -mt-1 sm:hidden" />
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-white">Edit Message</h3>
                <p className="text-xs text-zinc-400">@{editingMsg.authorUsername}</p>
              </div>
              <button
                type="button"
                disabled={msgActionBusy}
                onClick={() => {
                  setEditingMsg(null);
                  setEditMsgDraft('');
                }}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <textarea
                value={editMsgDraft}
                onChange={(e) => setEditMsgDraft(e.target.value)}
                rows={4}
                maxLength={1000}
                autoFocus
                placeholder="Update message..."
                className="w-full rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#AB9FF2] resize-none"
              />
              <div className="flex justify-end text-[11px] font-mono-tabular text-zinc-500">
                {editMsgDraft.length}/1000
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={msgActionBusy}
                onClick={() => {
                  setEditingMsg(null);
                  setEditMsgDraft('');
                }}
                className="min-h-[44px] px-4 rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] text-sm font-semibold text-zinc-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  msgActionBusy ||
                  (!editMsgDraft.trim() &&
                    !editingMsg.imageData &&
                    !editingMsg.videoUrl &&
                    !editingMsg.signalData)
                }
                className="flex-1 min-h-[44px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] text-sm font-bold disabled:opacity-40"
              >
                {msgActionBusy ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Lightbox Media Zoom Modal (Picture or Video) */}
      {lightboxMedia && (
        <div
          onClick={() => setLightboxMedia(null)}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-2xl w-full flex flex-col items-center gap-3"
          >
            <button
              type="button"
              onClick={() => setLightboxMedia(null)}
              aria-label="Close media preview"
              className="self-end min-h-[40px] min-w-[40px] rounded-xl bg-[#14141B] border border-[#23232F] flex items-center justify-center text-white"
            >
              <X className="w-4 h-4" />
            </button>
            {lightboxMedia.kind === 'video' ? (
              <video
                src={normalizePlayableVideoSrc(lightboxMedia.src)}
                controls
                autoPlay
                playsInline
                className="max-h-[80dvh] w-full max-w-full rounded-2xl border border-[#2C2C3D] bg-black"
              />
            ) : (
              <img
                src={lightboxMedia.src}
                alt="Enlarged trade capture"
                referrerPolicy="no-referrer"
                className="max-h-[80dvh] w-auto max-w-full rounded-2xl border border-[#2C2C3D] object-contain"
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
};
