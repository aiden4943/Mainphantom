import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Bell,
  Check,
  Clock,
  Coins,
  Database,
  DollarSign,
  ExternalLink,
  HelpCircle,
  ImagePlus,
  KeyRound,
  LayoutDashboard,
  Megaphone,
  MessageSquare,
  Radio,
  RefreshCw,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { Link } from 'react-router-dom';
import { AdminDepositAddressesPanel } from '../components/admin/AdminDepositAddressesPanel';
import { AdminManageBalancePanel } from '../components/admin/AdminManageBalancePanel';
import { AdminManageProfitBalancePanel } from '../components/admin/AdminManageProfitBalancePanel';
import { AdminPnlLimitsPanel } from '../components/admin/AdminPnlLimitsPanel';
import { AdminRoomsManager } from '../components/admin/AdminRoomsManager';
import { AdminSendNotificationPanel } from '../components/admin/AdminSendNotificationPanel';
import { AdminUsersPanel } from '../components/admin/AdminUsersPanel';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { useLiveCryptoPrices } from '../hooks/useLiveCryptoPrices';
import { useMarketPrices } from '../hooks/useMarketPrices';
import {
  adminCloseSignal,
  forceClosePosition,
  manageCoin,
  manageScreenshot,
  reviewDeposit,
  reviewWithdrawal,
  seedDefaults,
  sendBroadcast,
  syncBotUsersToDirectory,
  updatePlatformSettings,
  updateSolDepositRate,
  updateTradeAccountAddress,
  verifyDepositOnChain,
} from '../lib/actions/adminActions';
import { fetchSolBalance } from '../lib/phantomWallet';
import { isValidSolanaAddress, resolveTradeWalletAddress } from '../lib/solanaConfig';
import { closeTicket, replyTicket } from '../lib/actions/kycSupportActions';
import { COMMUNITY_CATALOG } from '../lib/communityCatalog';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatDateTime, formatPrice, formatSignedUsd, formatUsd } from '../lib/format';
import { compressImageFile } from '../lib/imageCompress';
import {
  formatCountdown,
  getSignalExpiresAtMs,
  isSignalExpired,
} from '../lib/signalScenario';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import type {
  CommunityState,
  DepositRequest,
  NotificationSeverity,
  PlatformSettings,
  PositionRecord,
  SignalData,
  SignalParticipant,
  SupportTicket,
  TradeRecord,
  UserProfile,
  UserWallet,
  WithdrawalRequest,
} from '../types';

type AdminTab =
  | 'overview'
  | 'users'
  | 'balance'
  | 'profit_balance'
  | 'notify'
  | 'deposits'
  | 'deposit_addresses'
  | 'withdrawals'
  | 'communities'
  | 'signals'
  | 'pnl_limits'
  | 'screenshots'
  | 'coins'
  | 'positions'
  | 'support'
  | 'settings'
  | 'audit';

interface AdminFeedItem {
  id: string;
  category: string;
  actorUid: string;
  actorUsername: string;
  summary: string;
  createdAt?: unknown;
}

interface AuditLogItem {
  id: string;
  adminUid: string;
  adminUsername: string;
  action: string;
  targetId: string;
  details: string;
  createdAt?: unknown;
}

interface ScreenshotItem {
  id: string;
  title: string;
  coin: string;
  imageData: string;
  createdAt?: unknown;
}

interface SupportMsg {
  id: string;
  authorUsername: string;
  isAdmin: boolean;
  text: string;
  createdAt?: unknown;
}

export const AdminPage: React.FC = () => {
  const { user, profileLoading, isSiteAdmin, isAnyAdmin, memberships, settings } = useAuth();
  const { coins, getPrice } = useMarketPrices();
  const { showToast } = useToast();

  const managedCommunityIds = useMemo(
    () =>
      Object.values(memberships)
        .filter((m) => m.status === 'approved' && m.role === 'admin')
        .map((m) => m.communityId),
    [memberships]
  );

  const [tab, setTab] = useState<AdminTab>(isSiteAdmin ? 'overview' : 'communities');
  const didUserSwitchTabRef = useRef(false);
  const [liveRooms, setLiveRooms] = useState<Record<string, CommunityState>>({});

  useEffect(() => {
    if (!profileLoading && isSiteAdmin && !didUserSwitchTabRef.current) {
      setTab('overview');
    }
  }, [profileLoading, isSiteAdmin]);

  // Site-admin live states
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [discoveredUsers, setDiscoveredUsers] = useState<Record<string, UserProfile>>({});
  const [walletsByUid, setWalletsByUid] = useState<Record<string, UserWallet | null>>({});
  const loadedWalletsRef = useRef<Set<string>>(new Set());
  const [deposits, setDeposits] = useState<DepositRequest[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRequest[]>([]);
  const [openPositions, setOpenPositions] = useState<PositionRecord[]>([]);
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [signalsList, setSignalsList] = useState<SignalData[]>([]);
  const [selectedSignalId, setSelectedSignalId] = useState<string | null>(null);
  const [signalParticipants, setSignalParticipants] = useState<SignalParticipant[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [screenshots, setScreenshots] = useState<ScreenshotItem[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [feed, setFeed] = useState<AdminFeedItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [feedFilter, setFeedFilter] = useState<string>('all');

  // Review note
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  // Screenshot upload
  const [shotTitle, setShotTitle] = useState('');
  const [shotCoin, setShotCoin] = useState('BTC');
  const [shotImage, setShotImage] = useState('');

  // Coin form
  const [coinId, setCoinId] = useState('');
  const [coinSymbol, setCoinSymbol] = useState('');
  const [coinName, setCoinName] = useState('');
  const [coinCat, setCoinCat] = useState<'crypto' | 'forex' | 'metals' | 'custom'>('custom');
  const [coinBasePrice, setCoinBasePrice] = useState('100');
  const [coinCustomPrice, setCoinCustomPrice] = useState('');
  const [coinPriceTarget, setCoinPriceTarget] = useState('');
  const [coinTargetMins, setCoinTargetMins] = useState('30');
  const [coinLeverage, setCoinLeverage] = useState('50');

  // Support inbox selection
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [ticketMsgs, setTicketMsgs] = useState<SupportMsg[]>([]);
  const [ticketReply, setTicketReply] = useState('');

  const [settingsDraft, setSettingsDraft] = useState<PlatformSettings>(settings);
  const [durationsInput, setDurationsInput] = useState(() =>
    (settings.defaultSignalDurations || [5, 15, 30, 60]).join(', ')
  );
  const [bcTarget, setBcTarget] = useState('ALL');
  const [bcTitle, setBcTitle] = useState('');
  const [bcMessage, setBcMessage] = useState('');
  const [bcSeverity, setBcSeverity] = useState<NotificationSeverity>('warning');
  const [bcIsPopup, setBcIsPopup] = useState(true);
  const [solRateInput, setSolRateInput] = useState(() =>
    typeof settings.solUsdRate === 'number' && settings.solUsdRate > 0
      ? String(settings.solUsdRate)
      : ''
  );
  const [tradeAddressInput, setTradeAddressInput] = useState(() =>
    String(settings.tradeAccountAddress || '')
  );
  const [tradeRpcBalance, setTradeRpcBalance] = useState<number | null>(null);
  const [tradeRpcLoading, setTradeRpcLoading] = useState(false);
  const [solPreviewUsd, setSolPreviewUsd] = useState('70');
  const [pendingJoinRooms, setPendingJoinRooms] = useState<CommunityState[]>([]);
  const [verifiedPendingRooms, setVerifiedPendingRooms] = useState<
    Array<{ id: string; name: string; count: number }>
  >([]);
  const liveRoomsRef = useRef<Record<string, CommunityState>>(liveRooms);
  liveRoomsRef.current = liveRooms;

  const resolvedTradeWallet = useMemo(
    () => resolveTradeWalletAddress(settings.tradeAccountAddress),
    [settings.tradeAccountAddress]
  );

  const refreshAdminTradeSolBalance = useCallback(async () => {
    if (!resolvedTradeWallet.configured) {
      setTradeRpcBalance(null);
      return;
    }
    setTradeRpcLoading(true);
    try {
      const bal = await fetchSolBalance(resolvedTradeWallet.address);
      setTradeRpcBalance(bal);
    } catch {
      setTradeRpcBalance(null);
    } finally {
      setTradeRpcLoading(false);
    }
  }, [resolvedTradeWallet.configured, resolvedTradeWallet.address]);

  const shouldPollBtc =
    (tab === 'deposits' && settings.depositCryptoCoin === 'BTC') ||
    (tab === 'settings' && settingsDraft.depositCryptoCoin === 'BTC');

  const liveCrypto = useLiveCryptoPrices(
    settingsDraft.priceRefreshSeconds || settings.priceRefreshSeconds || 30,
    settingsDraft.depositCryptoCoin || settings.depositCryptoCoin || 'BTC',
    shouldPollBtc
  );

  useBodyScrollLock(Boolean(selectedSignalId));

  useEffect(() => {
    if (tab === 'settings') {
      void refreshAdminTradeSolBalance();
    }
  }, [tab, refreshAdminTradeSolBalance]);

  useEffect(() => {
    setSettingsDraft(settings);
    setDurationsInput((settings.defaultSignalDurations || [5, 15, 30, 60]).join(', '));
    setTradeAddressInput(String(settings.tradeAccountAddress || ''));
    setSolRateInput(
      typeof settings.solUsdRate === 'number' && settings.solUsdRate > 0
        ? String(settings.solUsdRate)
        : ''
    );
  }, [settings]);

  // Communities state (readable by any signed-in admin)
  useEffect(() => {
    if (!user || !isAnyAdmin) return;
    const unsubRooms = onSnapshot(
      query(collection(db, 'communities_state'), limit(600)),
      (snap) => {
        const map: Record<string, CommunityState> = {};
        snap.forEach((d) => {
          map[d.id] = { id: d.id, ...(d.data() as Omit<CommunityState, 'id'>) };
        });
        setLiveRooms(map);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'communities_state')
    );
    const unsubPendingRooms = onSnapshot(
      query(collection(db, 'communities_state'), where('pendingJoinCount', '>', 0), limit(100)),
      (snap) => {
        setPendingJoinRooms(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CommunityState, 'id'>) }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'communities_state/pending')
    );
    return () => {
      unsubRooms();
      unsubPendingRooms();
    };
  }, [user, isAnyAdmin]);

  // Site-admin-only subscriptions
  useEffect(() => {
    if (!user || !isSiteAdmin) return;
    void syncBotUsersToDirectory(false);

    const unsubs = [
      onSnapshot(
        query(collection(db, 'users'), orderBy('createdAt', 'desc'), limit(200)),
        (s) => setUsers(s.docs.map((d) => d.data() as UserProfile)),
        (e) => handleFirestoreError(e, OperationType.LIST, 'admin/users')
      ),
      onSnapshot(
        query(collection(db, 'deposits'), orderBy('createdAt', 'desc'), limit(60)),
        (s) => setDeposits(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<DepositRequest, 'id'>) }))),
        (e) => handleFirestoreError(e, OperationType.LIST, 'admin/deposits')
      ),
      onSnapshot(
        query(collection(db, 'withdrawals'), orderBy('createdAt', 'desc'), limit(60)),
        (s) => setWithdrawals(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<WithdrawalRequest, 'id'>) }))),
        (e) => handleFirestoreError(e, OperationType.LIST, 'admin/withdrawals')
      ),
      onSnapshot(
        query(collection(db, 'positions'), where('status', '==', 'open'), orderBy('openedAt', 'desc'), limit(60)),
        (s) => setOpenPositions(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PositionRecord, 'id'>) }))),
        (e) => handleFirestoreError(e, OperationType.LIST, 'admin/positions')
      ),
      onSnapshot(
        query(collection(db, 'trades'), orderBy('closedAt', 'desc'), limit(60)),
        (s) => setTrades(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<TradeRecord, 'id'>) }))),
        (e) => handleFirestoreError(e, OperationType.LIST, 'admin/trades')
      ),
      onSnapshot(
        query(collection(db, 'screenshots'), orderBy('createdAt', 'desc'), limit(40)),
        (s) => setScreenshots(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ScreenshotItem, 'id'>) }))),
        (e) => handleFirestoreError(e, OperationType.LIST, 'admin/screenshots')
      ),
      onSnapshot(
        query(collection(db, 'support_tickets'), orderBy('updatedAt', 'desc'), limit(50)),
        (s) => setTickets(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SupportTicket, 'id'>) }))),
        (e) => handleFirestoreError(e, OperationType.LIST, 'admin/support_tickets')
      ),
      onSnapshot(
        query(collection(db, 'admin_feed'), orderBy('createdAt', 'desc'), limit(60)),
        (s) => setFeed(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AdminFeedItem, 'id'>) }))),
        (e) => handleFirestoreError(e, OperationType.LIST, 'admin/admin_feed')
      ),
      onSnapshot(
        query(collection(db, 'audit_log'), orderBy('createdAt', 'desc'), limit(60)),
        (s) => setAuditLogs(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLogItem, 'id'>) }))),
        (e) => handleFirestoreError(e, OperationType.LIST, 'admin/audit_log')
      ),
    ];

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [user, isSiteAdmin]);

  // Load private wallets + admin-assigned deposit addresses for all human accounts
  useEffect(() => {
    if (!user || !isSiteAdmin) return;
    let cancelled = false;
    void (async () => {
      try {
        const settingsSnap = await getDocs(collection(db, 'settings'));
        if (cancelled) return;
        const dwMap: Record<string, { btcDepositAddress?: string; solDepositAddress?: string }> = {};
        settingsSnap.forEach((d) => {
          if (d.id.startsWith('deposit_wallet_')) {
            const targetUid = d.id.slice('deposit_wallet_'.length);
            const data = d.data();
            dwMap[targetUid] = {
              btcDepositAddress:
                typeof data.btcDepositAddress === 'string' ? data.btcDepositAddress : undefined,
              solDepositAddress:
                typeof data.solDepositAddress === 'string' ? data.solDepositAddress : undefined,
            };
          }
        });
        if (Object.keys(dwMap).length > 0) {
          setWalletsByUid((prev) => {
            const next = { ...prev };
            for (const [uid, dw] of Object.entries(dwMap)) {
              const existing = next[uid];
              next[uid] = {
                uid,
                email: existing?.email || '',
                mainBalance: existing?.mainBalance ?? 0,
                tradeProfitBalance: existing?.tradeProfitBalance ?? 0,
                bonusClaimed: existing?.bonusClaimed ?? false,
                totalDeposited: existing?.totalDeposited ?? 0,
                totalWithdrawn: existing?.totalWithdrawn ?? 0,
                ...(existing || {}),
                btcDepositAddress:
                  typeof dw.btcDepositAddress === 'string'
                    ? dw.btcDepositAddress
                    : existing?.btcDepositAddress || '',
                solDepositAddress:
                  typeof dw.solDepositAddress === 'string'
                    ? dw.solDepositAddress
                    : existing?.solDepositAddress || '',
              };
            }
            return next;
          });
        }
      } catch {
        // Non-fatal fallback
      }
    })();

    const missing = users.filter(
      (u) => !u.uid.startsWith('bot_') && !loadedWalletsRef.current.has(u.uid)
    );
    if (missing.length === 0) {
      return () => {
        cancelled = true;
      };
    }
    missing.forEach((u) => loadedWalletsRef.current.add(u.uid));

    void (async () => {
      for (let i = 0; i < missing.length; i += 50) {
        if (cancelled) return;
        const chunk = missing.slice(i, i + 50);
        const entries = await Promise.all(
          chunk.map(async (u) => {
            try {
              const [snap, dwSnap] = await Promise.all([
                getDoc(doc(db, 'users', u.uid, 'private', 'wallet')),
                getDoc(doc(db, 'settings', `deposit_wallet_${u.uid}`)).catch(() => null),
              ]);
              const base = snap.exists() ? (snap.data() as UserWallet) : null;
              const dw = dwSnap && dwSnap.exists() ? dwSnap.data() : null;
              if (!base && !dw) return [u.uid, null] as const;
              const merged: UserWallet = {
                uid: u.uid,
                email: base?.email || '',
                mainBalance: base?.mainBalance ?? 0,
                tradeProfitBalance: base?.tradeProfitBalance ?? 0,
                bonusClaimed: base?.bonusClaimed ?? false,
                totalDeposited: base?.totalDeposited ?? 0,
                totalWithdrawn: base?.totalWithdrawn ?? 0,
                ...(base || {}),
                btcDepositAddress:
                  typeof dw?.btcDepositAddress === 'string'
                    ? dw.btcDepositAddress
                    : base?.btcDepositAddress || '',
                solDepositAddress:
                  typeof dw?.solDepositAddress === 'string'
                    ? dw.solDepositAddress
                    : base?.solDepositAddress || '',
              };
              return [u.uid, merged] as const;
            } catch {
              return [u.uid, null] as const;
            }
          })
        );
        if (cancelled) return;
        setWalletsByUid((prev) => {
          const next = { ...prev };
          for (const [uid, walletData] of entries) {
            next[uid] = walletData;
          }
          return next;
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user, isSiteAdmin, users]);

  const allSearchableUsers = useMemo(() => {
    const map = new Map<string, UserProfile>();
    for (const u of users) map.set(u.uid, u);
    for (const u of Object.values(discoveredUsers)) {
      if (!map.has(u.uid)) map.set(u.uid, u);
    }
    return Array.from(map.values());
  }, [users, discoveredUsers]);

  const handleWalletUpdated = useCallback((uid: string, walletData: UserWallet | null) => {
    loadedWalletsRef.current.add(uid);
    setWalletsByUid((prev) => ({ ...prev, [uid]: walletData }));
  }, []);

  const handleBulkWalletsUpdated = useCallback((updatedMap: Record<string, UserWallet>) => {
    for (const uid of Object.keys(updatedMap)) {
      loadedWalletsRef.current.add(uid);
    }
    setWalletsByUid((prev) => ({ ...prev, ...updatedMap }));
  }, []);

  const unassignedAddressCount = useMemo(() => {
    const activeCoin = settings.depositCryptoCoin === 'SOL' ? 'SOL' : 'BTC';
    let missing = 0;
    for (const u of users) {
      if (u.uid.startsWith('bot_')) continue;
      const w = walletsByUid[u.uid];
      if (!w) continue;
      const addr = activeCoin === 'SOL' ? w.solDepositAddress : w.btcDepositAddress;
      if (!String(addr || '').trim()) missing += 1;
    }
    return missing;
  }, [users, walletsByUid, settings.depositCryptoCoin]);

  const handleUserDiscovered = useCallback((u: UserProfile, walletData: UserWallet | null) => {
    setDiscoveredUsers((prev) => ({ ...prev, [u.uid]: u }));
    loadedWalletsRef.current.add(u.uid);
    setWalletsByUid((prev) => ({ ...prev, [u.uid]: walletData }));
  }, []);

  // Signals list (site admins see all; community admins see signals for managed rooms)
  const managedCommunityKey = managedCommunityIds.slice().sort().join(',');
  useEffect(() => {
    if (!user || !isAnyAdmin) return;
    if (isSiteAdmin) {
      const unsub = onSnapshot(
        query(collection(db, 'signals'), orderBy('createdAt', 'desc'), limit(60)),
        (s) => setSignalsList(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SignalData, 'id'>) }))),
        (e) => handleFirestoreError(e, OperationType.LIST, 'admin/signals')
      );
      return unsub;
    }

    const ids = managedCommunityKey ? managedCommunityKey.split(',') : [];
    if (ids.length === 0) {
      setSignalsList([]);
      return;
    }

    const byCommunity: Record<string, SignalData[]> = {};
    const publishMerged = () => {
      const merged = Object.values(byCommunity).flat();
      merged.sort((a, b) => {
        const am = (a.createdAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
        const bm = (b.createdAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
        return bm - am;
      });
      setSignalsList(merged.slice(0, 60));
    };

    const unsubs = ids.map((cid) =>
      onSnapshot(
        query(
          collection(db, 'signals'),
          where('communityId', '==', cid),
          orderBy('createdAt', 'desc'),
          limit(30)
        ),
        (s) => {
          byCommunity[cid] = s.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<SignalData, 'id'>),
          }));
          publishMerged();
        },
        (e) => handleFirestoreError(e, OperationType.LIST, `admin/signals/${cid}`)
      )
    );

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [user, isAnyAdmin, isSiteAdmin, managedCommunityKey]);

  useEffect(() => {
    if (!isAnyAdmin || tab !== 'signals') return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isAnyAdmin, tab]);

  useEffect(() => {
    if (!isAnyAdmin || !selectedSignalId) {
      setSignalParticipants([]);
      return;
    }
    const unsub = onSnapshot(
      query(collection(db, 'signals', selectedSignalId, 'participants'), limit(100)),
      (snap) => {
        setSignalParticipants(snap.docs.map((d) => d.data() as SignalParticipant));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `signals/${selectedSignalId}/participants`)
    );
    return unsub;
  }, [isAnyAdmin, selectedSignalId]);

  useEffect(() => {
    if (!isSiteAdmin || !selectedTicketId) {
      setTicketMsgs([]);
      return;
    }
    const unsub = onSnapshot(
      query(
        collection(db, 'support_tickets', selectedTicketId, 'messages'),
        orderBy('createdAt', 'asc'),
        limit(100)
      ),
      (snap) => {
        setTicketMsgs(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SupportMsg, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `support_tickets/${selectedTicketId}/messages`)
    );
    return unsub;
  }, [isSiteAdmin, selectedTicketId]);

  const feedPendingRooms = useMemo(() => {
    const byName = new Map<string, { id: string; name: string }>();
    for (const c of COMMUNITY_CATALOG) {
      byName.set(c.name.toLowerCase(), { id: c.id, name: c.name });
    }
    for (const r of Object.values(liveRooms)) {
      if (r.name) byName.set(r.name.toLowerCase(), { id: r.id, name: r.name });
      byName.set(r.id.toLowerCase(), { id: r.id, name: r.name || r.id });
    }

    const pendingUsersByRoom = new Map<string, Set<string>>();
    const chrono = [...feed].reverse();
    for (const item of chrono) {
      if (item.category !== 'community') continue;
      const reqMatch = item.summary.match(/^@(\S+)\s+requested to join\s+(.+)$/);
      if (reqMatch) {
        const [, reqUser, roomLabel] = reqMatch;
        const matched = byName.get(roomLabel.trim().toLowerCase());
        const roomId = matched?.id || roomLabel.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
        const set = pendingUsersByRoom.get(roomId) || new Set<string>();
        set.add(reqUser.toLowerCase());
        pendingUsersByRoom.set(roomId, set);
        continue;
      }
      const revMatch = item.summary.match(/^@\S+\s+(?:approved|rejected)\s+@(\S+?)'s join request for\s+(.+)$/);
      if (revMatch) {
        const [, targetUser, roomLabel] = revMatch;
        const matched = byName.get(roomLabel.trim().toLowerCase());
        const roomId = matched?.id || roomLabel.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
        pendingUsersByRoom.get(roomId)?.delete(targetUser.toLowerCase());
      }
    }

    const result: Array<{ id: string; name: string; count: number }> = [];
    for (const [id, set] of pendingUsersByRoom.entries()) {
      if (set.size === 0) continue;
      const cat = COMMUNITY_CATALOG.find((c) => c.id === id);
      const name = liveRooms[id]?.name || cat?.name || id;
      result.push({ id, name, count: set.size });
    }
    return result;
  }, [feed, liveRooms]);

  useEffect(() => {
    if (!user || !isAnyAdmin) {
      setVerifiedPendingRooms([]);
      return;
    }
    const allowed = new Set(managedCommunityIds);
    const candidateIds = new Set<string>();
    for (const r of pendingJoinRooms) {
      if (isSiteAdmin || allowed.has(r.id)) candidateIds.add(r.id);
    }
    for (const fr of feedPendingRooms) {
      if (isSiteAdmin || allowed.has(fr.id)) candidateIds.add(fr.id);
    }

    if (candidateIds.size === 0) {
      setVerifiedPendingRooms([]);
      return;
    }

    let cancelled = false;
    void (async () => {
      const roomsSnapshot = liveRoomsRef.current;
      const results = await Promise.all(
        Array.from(candidateIds).map(async (rid) => {
          try {
            const snap = await getDocs(
              query(
                collection(db, 'communities_state', rid, 'members'),
                where('status', '==', 'pending'),
                limit(100)
              )
            );
            const actualCount = snap.size;
            const reported =
              pendingJoinRooms.find((r) => r.id === rid)?.pendingJoinCount ??
              roomsSnapshot[rid]?.pendingJoinCount ??
              0;
            if (Number(reported) !== actualCount) {
              void updateDoc(doc(db, 'communities_state', rid), {
                pendingJoinCount: actualCount,
                updatedAt: serverTimestamp(),
              }).catch(() => {});
            }
            const cat = COMMUNITY_CATALOG.find((c) => c.id === rid);
            const name = roomsSnapshot[rid]?.name || cat?.name || rid;
            return { id: rid, name, count: actualCount };
          } catch {
            return null;
          }
        })
      );
      if (cancelled) return;
      setVerifiedPendingRooms(
        results.filter(
          (item): item is { id: string; name: string; count: number } =>
            item !== null && item.count > 0
        )
      );
    })();

    return () => {
      cancelled = true;
    };
  }, [user, isAnyAdmin, isSiteAdmin, managedCommunityIds, pendingJoinRooms, feedPendingRooms]);

  const syncVerifiedRoomPending = useCallback(
    (communityId: string, count: number, roomName?: string) => {
      setVerifiedPendingRooms((prev) => {
        const next = prev.filter((item) => item.id !== communityId);
        if (count > 0) {
          const cat = COMMUNITY_CATALOG.find((c) => c.id === communityId);
          next.push({
            id: communityId,
            name: roomName || liveRoomsRef.current[communityId]?.name || cat?.name || communityId,
            count,
          });
        }
        return next;
      });
    },
    []
  );

  const pendingRoomJoinTotal = useMemo(
    () => verifiedPendingRooms.reduce((sum, item) => sum + item.count, 0),
    [verifiedPendingRooms]
  );

  if (!isAnyAdmin) {
    return (
      <div className="max-w-lg mx-auto p-6 mt-12 rounded-3xl bg-[#14141B] border border-[#23232F] text-center space-y-4">
        <ShieldAlert className="w-10 h-10 text-amber-400 mx-auto" />
        <h1 className="text-xl font-bold">Admin Access Required</h1>
        <p className="text-sm text-zinc-400">
          This area is restricted to site administrators and assigned community moderators.
        </p>
        <Link
          to="/"
          className="inline-flex items-center gap-2 min-h-[44px] px-5 rounded-2xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-sm"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Return Home</span>
        </Link>
      </div>
    );
  }

  const pendingDeposits = deposits.filter(
    (d) => d.status === 'pending' || d.status === 'under_review'
  );
  const pendingWithdrawals = withdrawals.filter((w) => w.status === 'pending');

  const visibleSignals = isSiteAdmin
    ? signalsList
    : signalsList.filter((s) => managedCommunityIds.includes(s.communityId));
  const activeSignalsCount = visibleSignals.filter((s) => !isSignalExpired(s, nowMs)).length;

  const handleReviewDeposit = async (
    depositId: string,
    decision: 'under_review' | 'confirmed' | 'rejected',
    options?: { allowManualOverride?: boolean }
  ) => {
    setBusyId(depositId);
    try {
      await reviewDeposit({
        depositId,
        decision,
        adminNote: reviewNotes[depositId] || '',
        allowManualOverride: options?.allowManualOverride,
      });
      const label =
        decision === 'confirmed'
          ? 'confirmed & accepted'
          : decision === 'under_review'
            ? 'marked Under Review'
            : 'rejected';
      showToast(`Deposit ${label}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to review deposit.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleVerifyDepositOnChain = async (depositId: string) => {
    setBusyId(`verify_${depositId}`);
    try {
      const res = await verifyDepositOnChain(depositId);
      showToast(res.note, res.verified ? 'success' : 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'On-chain verification failed.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleReviewWithdrawal = async (withdrawalId: string, decision: 'approved' | 'rejected') => {
    setBusyId(withdrawalId);
    try {
      await reviewWithdrawal({
        withdrawalId,
        decision,
        adminNote: reviewNotes[withdrawalId] || '',
      });
      showToast(`Withdrawal ${decision}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to review withdrawal.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleForceClose = async (pos: PositionRecord) => {
    const exitPrice = getPrice(pos.coinId) || pos.entryPrice;
    setBusyId(pos.id);
    try {
      const res = await forceClosePosition({
        positionId: pos.id,
        exitPrice,
      });
      showToast(`Settled ${pos.symbol} (${formatSignedUsd(res.pnl)}).`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to close position.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleUploadScreenshotFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const img = await compressImageFile(file, {
        maxWidth: 800,
        maxHeight: 800,
        quality: 0.72,
        maxBytes: 300_000,
      });
      setShotImage(img);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Invalid image.', 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleSaveScreenshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shotImage) {
      showToast('Select an image file first.', 'error');
      return;
    }
    setBusyId('shot');
    try {
      await manageScreenshot({
        op: 'upload',
        title: shotTitle.trim() || 'Trade Result',
        coin: shotCoin.trim().toUpperCase() || 'BTC',
        imageData: shotImage,
      });
      setShotTitle('');
      setShotImage('');
      showToast('Screenshot added to community drop pool.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Upload failed.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveCoin = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = coinId.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (id.length < 2) {
      showToast('Enter a valid coin ID (e.g. TOMXUSDT).', 'error');
      return;
    }
    setBusyId('coin');
    try {
      await manageCoin({
        op: 'upsert',
        coinId: id,
        symbol: coinSymbol.trim().toUpperCase() || `${id}/USDT`,
        name: coinName.trim() || id,
        category: coinCat,
        basePrice: Number(coinBasePrice || 1),
        customPrice: coinCustomPrice ? Number(coinCustomPrice) : null,
        priceTarget: coinPriceTarget ? Number(coinPriceTarget) : null,
        targetAtMs: coinPriceTarget
          ? Date.now() + Math.max(1, Number(coinTargetMins || 30)) * 60_000
          : null,
        maxLeverage: Number(coinLeverage || 50),
        active: true,
      });
      showToast(`Coin ${id} saved.`, 'success');
      setCoinId('');
      setCoinSymbol('');
      setCoinName('');
      setCoinCustomPrice('');
      setCoinPriceTarget('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save coin.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleCloseSignalNow = async (signalId: string) => {
    setBusyId(`close_${signalId}`);
    try {
      await adminCloseSignal(signalId);
      showToast('Signal closed for new entries.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to close signal.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const minTrade = Number(settingsDraft.minTradeAmount);
    const maxTrade = Number(settingsDraft.maxTradeAmount);
    const minRes = Number(settingsDraft.minSignalResultPct);
    const maxProf = Number(settingsDraft.maxSignalProfitPct);
    const maxLoss = Number(settingsDraft.maxSignalLossPct);

    if (!Number.isFinite(minTrade) || minTrade <= 0) {
      showToast('Minimum trade amount must be greater than $0.', 'error');
      return;
    }
    if (!Number.isFinite(maxTrade) || maxTrade < minTrade) {
      showToast('Maximum trade amount must be at least Minimum trade amount.', 'error');
      return;
    }
    if (!Number.isFinite(minRes) || minRes <= 0) {
      showToast('Minimum result % must be greater than 0.', 'error');
      return;
    }
    if (!Number.isFinite(maxProf) || maxProf < minRes) {
      showToast('Maximum profit % per signal must be at least Minimum result %.', 'error');
      return;
    }
    if (!Number.isFinite(maxLoss) || maxLoss < 1 || maxLoss > 100) {
      showToast('Maximum loss % per signal must be between 1 and 100.', 'error');
      return;
    }
    if (minRes > maxLoss) {
      showToast('Minimum result % cannot exceed Maximum loss % per signal.', 'error');
      return;
    }

    const gasFeeNum = Number(settingsDraft.gasFee);
    const swapFeeNum = Number(settingsDraft.swapFeePct);
    if (!Number.isFinite(gasFeeNum) || gasFeeNum < 0 || gasFeeNum > 5000) {
      showToast('Gas Fee must be between $0 and $5,000.', 'error');
      return;
    }
    if (!Number.isFinite(swapFeeNum) || swapFeeNum < 0 || swapFeeNum > 50) {
      showToast('Profit Swap Fee % must be between 0% and 50%.', 'error');
      return;
    }

    const trimmedSolRate = solRateInput.trim();
    let parsedSolRate: number | undefined;
    if (trimmedSolRate !== '') {
      const rateNum = Number(trimmedSolRate);
      if (!Number.isFinite(rateNum) || rateNum < 0.01 || rateNum > 10_000_000) {
        showToast('Enter a valid manual SOL/USD deposit rate greater than $0.', 'error');
        return;
      }
      parsedSolRate = rateNum;
    }

    setBusyId('settings');
    try {
      const parsedDurations = durationsInput
        .split(',')
        .map((v) => Math.round(Number(v.trim())))
        .filter((v) => Number.isFinite(v) && v >= 1 && v <= 1440);

      await updatePlatformSettings({
        ...settingsDraft,
        ...(parsedSolRate !== undefined ? { solUsdRate: parsedSolRate } : {}),
        defaultSignalDurations: parsedDurations.length > 0 ? parsedDurations : [5, 15, 30, 60],
      });
      showToast(
        parsedSolRate !== undefined
          ? `Platform settings & SOL rate ($${parsedSolRate.toLocaleString('en-US')}) saved.`
          : 'Platform settings saved.',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save settings.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveSolRate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const rate = Number(solRateInput);
    if (!Number.isFinite(rate) || rate < 0.01 || rate > 10_000_000) {
      showToast('Enter a valid SOL/USD exchange rate greater than $0.', 'error');
      return;
    }
    setBusyId('solRate');
    try {
      await updateSolDepositRate({ solUsdRate: rate });
      showToast(
        `SOL/USD exchange rate saved: 1 SOL = $${rate.toLocaleString('en-US')} USD.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save SOL/USD rate.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveTradeAddress = async (e?: React.FormEvent, resetToDefault = false) => {
    e?.preventDefault();
    const nextAddr = resetToDefault ? '' : tradeAddressInput.trim();
    if (nextAddr && !isValidSolanaAddress(nextAddr)) {
      showToast('Enter a valid Solana public wallet address (never a private key).', 'error');
      return;
    }
    setBusyId('tradeAddr');
    try {
      const res = await updateTradeAccountAddress({ address: nextAddr });
      setTradeAddressInput(res.tradeAccountAddress);
      showToast(
        res.tradeAccountAddress
          ? 'Trade Account Solana transfer address updated for all users.'
          : 'Trade Account address reset to TRADE_WALLET_ADDRESS in solanaConfig.ts.',
        'success'
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to update Trade Account address.',
        'error'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleSeedDefaults = async () => {
    setBusyId('seed');
    try {
      await seedDefaults();
      showToast('Default coins, screenshots, and settings seeded.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Seed failed.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bcTitle.trim() || !bcMessage.trim()) return;
    setBusyId('bc');
    try {
      await sendBroadcast({
        targetUid: bcTarget.trim() || 'ALL',
        title: bcTitle.trim(),
        message: bcMessage.trim(),
        severity: bcSeverity,
        isPopup: bcIsPopup,
      });
      setBcTitle('');
      setBcMessage('');
      showToast(bcIsPopup ? 'Live popup broadcast sent.' : 'Broadcast sent in real time.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Broadcast failed.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSupportReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicketId || !ticketReply.trim()) return;
    setBusyId('ticketReply');
    try {
      await replyTicket({
        ticketId: selectedTicketId,
        text: ticketReply.trim(),
        isAdmin: true,
      });
      setTicketReply('');
      showToast('Reply sent.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Reply failed.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const tabs: { id: AdminTab; label: string; icon: React.ComponentType<{ className?: string }>; badge?: number }[] =
    isSiteAdmin
      ? [
          { id: 'overview', label: 'Overview', icon: LayoutDashboard },
          { id: 'users', label: 'Users', icon: Users, badge: users.length },
          { id: 'balance', label: 'Manage Main Balance', icon: DollarSign },
          { id: 'profit_balance', label: 'Manage Trade Account', icon: TrendingUp },
          { id: 'notify', label: 'Send Notification', icon: Bell },
          { id: 'deposits', label: 'Deposits', icon: Wallet, badge: pendingDeposits.length },
          { id: 'deposit_addresses', label: 'User Wallets', icon: KeyRound, badge: unassignedAddressCount },
          { id: 'withdrawals', label: 'Withdrawals', icon: Wallet, badge: pendingWithdrawals.length },
          { id: 'communities', label: 'Communities', icon: MessageSquare, badge: pendingRoomJoinTotal },
          { id: 'signals', label: 'Signals', icon: Radio, badge: activeSignalsCount },
          { id: 'pnl_limits', label: 'PnL Limits', icon: SlidersHorizontal },
          { id: 'screenshots', label: 'Screenshots', icon: ImagePlus },
          { id: 'coins', label: 'Coins & Targets', icon: Coins },
          { id: 'positions', label: 'Positions & Trades', icon: Activity, badge: openPositions.length },
          { id: 'support', label: 'Support Inbox', icon: HelpCircle, badge: tickets.filter((t) => t.status === 'open').length },
          { id: 'settings', label: 'Settings & Broadcast', icon: Settings },
          { id: 'audit', label: 'Audit Log', icon: Database },
        ]
      : [
          { id: 'communities', label: 'Assigned Communities', icon: MessageSquare, badge: pendingRoomJoinTotal },
          { id: 'signals', label: 'Signals', icon: Radio, badge: activeSignalsCount },
        ];

  const activityBars = [
    { label: 'Users', count: users.length, color: '#AB9FF2' },
    { label: 'Deposits', count: deposits.length, color: '#22C55E' },
    { label: 'Withdraws', count: withdrawals.length, color: '#F59E0B' },
    { label: 'Signals', count: signalsList.length, color: '#38BDF8' },
    { label: 'Open Pos', count: openPositions.length, color: '#EC4899' },
    { label: 'Trades', count: trades.length, color: '#14F195' },
  ];
  const maxBar = Math.max(1, ...activityBars.map((b) => b.count));

  const filteredFeed =
    feedFilter === 'all' ? feed : feed.filter((f) => f.category === feedFilter);

  return (
    <div className="max-w-7xl mx-auto p-4 lg:p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-6 h-6 text-[#AB9FF2]" />
            <h1 className="text-2xl font-bold tracking-tight">
              {isSiteAdmin ? 'Site Administration' : 'Community Moderator Desk'}
            </h1>
          </div>
          <p className="text-sm text-zinc-400">
            {isSiteAdmin
              ? 'Full operational control across balances, markets, communities, and live activity.'
              : `Managing ${managedCommunityIds.length} assigned trading communities.`}
          </p>
        </div>

        <Link
          to="/"
          className="min-h-[40px] px-4 rounded-xl bg-[#14141B] border border-[#23232F] hover:border-[#AB9FF2] text-xs font-semibold flex items-center gap-1.5"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Switch to User App</span>
        </Link>
      </div>

      {/* Horizontal Tab Bar */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 scroll-x-fade">
        {tabs.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                didUserSwitchTabRef.current = true;
                setTab(item.id);
              }}
              className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                active
                  ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                  : 'bg-[#14141B] border border-[#23232F] text-zinc-300 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
              {typeof item.badge === 'number' && item.badge > 0 && (
                <span
                  className={`font-mono-tabular px-1.5 py-0.5 rounded-md text-[10px] ${
                    active ? 'bg-[#0B0B0F]/20 text-[#0B0B0F]' : 'bg-[#1C1C26] text-[#AB9FF2]'
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB: OVERVIEW */}
      {isSiteAdmin && tab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
              <div className="text-xs text-zinc-400">Total Users</div>
              <div className="text-2xl font-bold font-mono-tabular mt-1">{users.length}</div>
            </div>
            <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
              <div className="text-xs text-zinc-400">Pending Deposits</div>
              <div className="text-2xl font-bold font-mono-tabular text-[#22C55E] mt-1">
                {pendingDeposits.length}
              </div>
            </div>
            <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
              <div className="text-xs text-zinc-400">Pending Withdrawals</div>
              <div className="text-2xl font-bold font-mono-tabular text-amber-400 mt-1">
                {pendingWithdrawals.length}
              </div>
            </div>
            <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
              <div className="text-xs text-zinc-400">Pending Joins</div>
              <div className="text-2xl font-bold font-mono-tabular text-[#AB9FF2] mt-1">
                {pendingRoomJoinTotal}
              </div>
            </div>
            <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
              <div className="text-xs text-zinc-400">Open Positions</div>
              <div className="text-2xl font-bold font-mono-tabular mt-1">{openPositions.length}</div>
            </div>
            <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
              <div className="text-xs text-zinc-400">Open Support</div>
              <div className="text-2xl font-bold font-mono-tabular mt-1">
                {tickets.filter((t) => t.status === 'open').length}
              </div>
            </div>
          </div>

          {/* Quick Admin Actions */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 flex items-center justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 font-bold text-sm text-white">
                  <DollarSign className="w-4 h-4 text-[#22C55E]" />
                  <span>Manage Main Balance</span>
                </div>
                <p className="text-xs text-zinc-400">
                  Search any user by username, email, or ID and credit USD directly to Main Balance.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  didUserSwitchTabRef.current = true;
                  setTab('balance');
                }}
                className="min-h-[40px] px-4 rounded-xl bg-[#22C55E] text-[#0B0B0F] text-xs font-bold shrink-0"
              >
                Open
              </button>
            </div>

            <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 flex items-center justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 font-bold text-sm text-white">
                  <TrendingUp className="w-4 h-4 text-[#22C55E]" />
                  <span>Manage Trade Profit Balance</span>
                </div>
                <p className="text-xs text-zinc-400">
                  Add, subtract, or set any user&apos;s Trade Profit Balance with full audit tracking.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  didUserSwitchTabRef.current = true;
                  setTab('profit_balance');
                }}
                className="min-h-[40px] px-4 rounded-xl bg-[#22C55E] text-[#0B0B0F] text-xs font-bold shrink-0"
              >
                Open
              </button>
            </div>

            <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 flex items-center justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 font-bold text-sm text-white">
                  <Bell className="w-4 h-4 text-[#AB9FF2]" />
                  <span>Send Notification</span>
                </div>
                <p className="text-xs text-zinc-400">
                  Deliver direct notifications to a specific user&apos;s inbox labeled From: Admin.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  didUserSwitchTabRef.current = true;
                  setTab('notify');
                }}
                className="min-h-[40px] px-4 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold shrink-0"
              >
                Open
              </button>
            </div>

            <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 flex items-center justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 font-bold text-sm text-white">
                  <SlidersHorizontal className="w-4 h-4 text-[#38BDF8]" />
                  <span>PnL Card Profit Limits</span>
                </div>
                <p className="text-xs text-zinc-400">
                  Set min and max profit digits shown on auto-generated PnL cards for each group.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  didUserSwitchTabRef.current = true;
                  setTab('pnl_limits');
                }}
                className="min-h-[40px] px-4 rounded-xl bg-[#38BDF8] text-[#0B0B0F] text-xs font-bold shrink-0"
              >
                Open
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
            {/* SVG Activity Breakdown */}
            <div className="lg:col-span-2 rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-4">
              <h2 className="font-semibold text-sm">Platform Activity Volume</h2>
              <svg viewBox="0 0 320 170" className="w-full h-44">
                {activityBars.map((bar, idx) => {
                  const h = Math.max(8, Math.round((bar.count / maxBar) * 115));
                  const x = 14 + idx * 50;
                  const y = 135 - h;
                  return (
                    <g key={bar.label}>
                      <rect x={x} y={y} width={30} height={h} rx={6} fill={bar.color} opacity={0.9} />
                      <text
                        x={x + 15}
                        y={y - 6}
                        textAnchor="middle"
                        fill="#F4F4F8"
                        fontSize="10"
                        fontFamily="monospace"
                      >
                        {bar.count}
                      </text>
                      <text
                        x={x + 15}
                        y={155}
                        textAnchor="middle"
                        fill="#9CA3AF"
                        fontSize="9"
                      >
                        {bar.label}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Live Activity Feed */}
            <div className="lg:col-span-3 rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold text-sm">Live Activity Feed</h2>
                <select
                  value={feedFilter}
                  onChange={(e) => setFeedFilter(e.target.value)}
                  className="min-h-[34px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-2.5 text-xs text-white"
                >
                  <option value="all">All Events</option>
                  <option value="trade">Trades</option>
                  <option value="deposit">Deposits</option>
                  <option value="withdrawal">Withdrawals</option>
                  <option value="community">Communities</option>
                  <option value="settings">Rate &amp; Settings</option>
                  <option value="signal">Signals</option>
                  <option value="auth">Signups</option>
                </select>
              </div>

              <div className="max-h-64 overflow-y-auto space-y-2 pr-1">
                {filteredFeed.length === 0 ? (
                  <div className="text-xs text-zinc-400 py-8 text-center">No recent events.</div>
                ) : (
                  filteredFeed.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-2xl bg-[#1C1C26] px-3.5 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-xs text-zinc-200">{item.summary}</div>
                        <div className="text-[11px] font-mono-tabular text-zinc-500">
                          {item.category} · {formatDateTime(item.createdAt)}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB: USERS */}
      {isSiteAdmin && tab === 'users' && user && (
        <AdminUsersPanel
          users={allSearchableUsers}
          currentAdminUid={user.uid}
          walletsByUid={walletsByUid}
          onWalletUpdated={handleWalletUpdated}
        />
      )}

      {/* TAB: MANAGE MAIN BALANCE */}
      {isSiteAdmin && tab === 'balance' && user && (
        <AdminManageBalancePanel
          users={allSearchableUsers}
          walletsByUid={walletsByUid}
          onWalletUpdated={handleWalletUpdated}
          onUserDiscovered={handleUserDiscovered}
        />
      )}

      {/* TAB: MANAGE TRADE ACCOUNT */}
      {isSiteAdmin && tab === 'profit_balance' && user && (
        <AdminManageProfitBalancePanel
          users={allSearchableUsers}
          walletsByUid={walletsByUid}
          onWalletUpdated={handleWalletUpdated}
          onUserDiscovered={handleUserDiscovered}
          onOpenTradeSettings={() => {
            didUserSwitchTabRef.current = true;
            setTab('settings');
          }}
        />
      )}

      {/* TAB: SEND NOTIFICATION */}
      {isSiteAdmin && tab === 'notify' && user && (
        <AdminSendNotificationPanel
          users={allSearchableUsers}
          walletsByUid={walletsByUid}
          onUserDiscovered={handleUserDiscovered}
        />
      )}

      {/* TAB: DEPOSITS */}
      {isSiteAdmin && tab === 'deposits' && (
        <div className="space-y-4">
          {/* Active Deposit Method & Live Market Feed Banner */}
          <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-zinc-400">Active Deposit Method:</span>
                <span className="px-2.5 py-0.5 rounded-lg bg-[#AB9FF2]/15 text-[#AB9FF2] text-xs font-bold">
                  {settings.depositCryptoCoin === 'SOL' ? 'Solana (SOL)' : 'Bitcoin (BTC)'}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-lg text-[11px] font-semibold ${
                    settings.depositCryptoActive
                      ? 'bg-[#22C55E]/15 text-[#4ADE80]'
                      : 'bg-red-500/15 text-red-400'
                  }`}
                >
                  {settings.depositCryptoActive ? 'Active' : 'Paused'}
                </span>
              </div>
              <div className="text-xs text-zinc-400">
                Each user deposits to their own assigned {settings.depositCryptoCoin} address.{' '}
                {unassignedAddressCount > 0 && (
                  <span className="text-amber-300 font-semibold">
                    {unassignedAddressCount} trader(s) still missing a {settings.depositCryptoCoin} address.
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <div className="rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 py-2 font-mono-tabular">
                <div className="text-[10px] text-zinc-400">
                  {settings.depositCryptoCoin === 'SOL'
                    ? 'SOL Deposit Rate (Admin Configured Rate)'
                    : 'BTC Deposit Rate (Live Market Feed)'}
                </div>
                <div className="font-semibold text-white">
                  {settings.depositCryptoCoin === 'SOL' ? (
                    settings.solUsdRate && settings.solUsdRate > 0 ? (
                      `1 SOL = ${formatUsd(settings.solUsdRate)}`
                    ) : (
                      'Not Configured'
                    )
                  ) : (
                    <>1 BTC = {liveCrypto.btcUsd ? formatUsd(liveCrypto.btcUsd) : 'Unavailable'}</>
                  )}
                </div>
                <div className="text-[10px] text-zinc-500">
                  {settings.depositCryptoCoin === 'SOL'
                    ? settings.solRateUpdatedAtMs
                      ? `Updated ${formatDateTime(settings.solRateUpdatedAtMs)}`
                      : 'Set manual SOL/USD rate below'
                    : liveCrypto.fetchedAtMs
                      ? `Updated ${formatDateTime(liveCrypto.fetchedAtMs)}`
                      : liveCrypto.loading
                        ? 'Fetching live prices...'
                        : 'No live snapshot'}
                </div>
              </div>
              {settings.depositCryptoCoin === 'BTC' && (
                <button
                  type="button"
                  onClick={() => void liveCrypto.refresh(true)}
                  className="min-h-[38px] px-3 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-semibold flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${liveCrypto.loading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setTab('deposit_addresses')}
                className="min-h-[38px] px-3.5 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold flex items-center gap-1.5"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>Assign User Addresses</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('settings')}
                className="min-h-[38px] px-3.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-white text-xs font-semibold"
              >
                Deposit Settings
              </button>
            </div>
          </div>

          {/* Deposit Rate Management (Admin-Controlled SOL/USD Rate) */}
          <form
            onSubmit={(e) => void handleSaveSolRate(e)}
            className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4 sm:p-5 space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-white">Deposit Rate Management</h2>
                <p className="text-xs text-zinc-400">
                  Configure the authoritative SOL/USD exchange rate used across the deposit page and backend quote calculations.
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-[#AB9FF2]/15 text-[#AB9FF2] text-[11px] font-bold">
                Admin Configured Rate
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-xl bg-[#1C1C26] border border-[#2C2C3D] p-3">
                <div className="text-[11px] text-zinc-400">Active SOL / USD Rate</div>
                <div className="text-base font-bold font-mono-tabular text-white mt-0.5">
                  {settings.solUsdRate && settings.solUsdRate > 0
                    ? `1 SOL = ${formatUsd(settings.solUsdRate)}`
                    : 'Not Configured'}
                </div>
              </div>
              <div className="rounded-xl bg-[#1C1C26] border border-[#2C2C3D] p-3">
                <div className="text-[11px] text-zinc-400">Rate Source</div>
                <div className="text-sm font-semibold text-[#22C55E] mt-1">
                  Admin Configured Rate
                </div>
              </div>
              <div className="rounded-xl bg-[#1C1C26] border border-[#2C2C3D] p-3">
                <div className="text-[11px] text-zinc-400">Last Updated</div>
                <div className="text-xs font-mono-tabular text-zinc-200 mt-1">
                  {settings.solRateUpdatedAtMs
                    ? `${formatDateTime(settings.solRateUpdatedAtMs)}${settings.solRateUpdatedBy ? ` · @${settings.solRateUpdatedBy}` : ''}`
                    : 'Not updated yet'}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <div>
                <label className="text-xs text-zinc-400 block mb-1">
                  SOL / USD Rate ($ per 1 SOL)
                </label>
                <input
                  type="number"
                  step="any"
                  min={0.01}
                  required
                  value={solRateInput}
                  onChange={(e) => setSolRateInput(e.target.value)}
                  placeholder="Enter USD price per 1 SOL"
                  className="w-full min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400 block mb-1">
                  Preview Conversion (USD &rarr; SOL)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    step="any"
                    min={1}
                    value={solPreviewUsd}
                    onChange={(e) => setSolPreviewUsd(e.target.value)}
                    className="w-24 min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-2.5 text-sm font-mono-tabular text-white"
                  />
                  <div className="text-xs font-mono-tabular text-[#AB9FF2] font-bold">
                    {Number(solRateInput) > 0 && Number(solPreviewUsd) > 0
                      ? `= ${(Number(solPreviewUsd) / Number(solRateInput)).toFixed(6)} SOL`
                      : '—'}
                  </div>
                </div>
              </div>
              <button
                type="submit"
                disabled={busyId === 'solRate'}
                className="min-h-[42px] px-4 rounded-xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] text-xs font-bold disabled:opacity-60"
              >
                {busyId === 'solRate' ? 'Saving Rate...' : 'Update SOL/USD Rate'}
              </button>
            </div>
          </form>

          {deposits.length === 0 ? (
            <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-10 text-center text-sm text-zinc-400">
              No deposit requests yet.
            </div>
          ) : (
            deposits.map((dep) => {
              const coinLabel = dep.coin || (dep.network?.toUpperCase().includes('SOL') ? 'SOL' : 'BTC');
              const isActionable = dep.status === 'pending' || dep.status === 'under_review';
              const statusBadge =
                dep.status === 'confirmed' || dep.status === 'approved'
                  ? { label: 'Confirmed', cls: 'bg-[#22C55E]/15 text-[#4ADE80]' }
                  : dep.status === 'under_review'
                    ? { label: 'Under Review', cls: 'bg-sky-500/15 text-sky-300' }
                    : dep.status === 'rejected'
                      ? { label: 'Rejected', cls: 'bg-red-500/15 text-red-400' }
                      : { label: 'Pending', cls: 'bg-amber-500/15 text-amber-300' };
              const explorerUrl = dep.txHash
                ? coinLabel === 'SOL'
                  ? `https://solscan.io/tx/${dep.txHash}`
                  : `https://mempool.space/tx/${dep.txHash}`
                : null;

              return (
                <div
                  key={dep.id}
                  className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold font-mono-tabular text-lg text-[#22C55E]">
                          {formatUsd(dep.usdAmount ?? dep.amount)}
                        </span>
                        {typeof dep.cryptoAmount === 'number' && dep.cryptoAmount > 0 && (
                          <span className="px-2 py-0.5 rounded-lg bg-[#1C1C26] text-xs font-mono-tabular font-semibold text-[#AB9FF2]">
                            {dep.cryptoAmount} {coinLabel}
                          </span>
                        )}
                        <span className="text-sm font-semibold text-white">@{dep.username}</span>
                        <span className={`px-2.5 py-0.5 rounded-lg text-[11px] font-semibold ${statusBadge.cls}`}>
                          {statusBadge.label}
                        </span>
                      </div>

                      <div className="text-xs text-zinc-400 flex flex-wrap gap-x-3 gap-y-1 font-mono-tabular">
                        <span>{dep.network}</span>
                        {typeof dep.quotedPriceUsd === 'number' && dep.quotedPriceUsd > 0 && (
                          <span>
                            Quoted: 1 {coinLabel} = {formatUsd(dep.quotedPriceUsd)}
                            {dep.priceProvider ? ` (${dep.priceProvider})` : ''}
                          </span>
                        )}
                        <span>{formatDateTime(dep.createdAt)}</span>
                      </div>

                      <div className="text-[11px] text-zinc-400 font-mono-tabular break-all">
                        Receiving Address: <span className="text-zinc-200">{dep.address || '—'}</span>
                      </div>

                      {dep.txHash ? (
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="text-zinc-400">TxHash:</span>
                          <code className="px-2 py-0.5 rounded-md bg-[#1C1C26] text-zinc-200 font-mono-tabular break-all">
                            {dep.txHash}
                          </code>
                          {explorerUrl && (
                            <a
                              href={explorerUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[#AB9FF2] hover:underline font-semibold"
                            >
                              <span>Explorer</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      ) : (
                        <div className="text-[11px] text-amber-300/90">
                          No TxHash attached — confirm payment arrived in the user&apos;s assigned address before clicking Confirm &amp; Accept.
                        </div>
                      )}

                      {dep.txNote && (
                        <div className="text-xs text-zinc-400">User Note: {dep.txNote}</div>
                      )}
                    </div>

                    {isActionable && (
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {dep.txHash && (
                          <button
                            type="button"
                            disabled={busyId === `verify_${dep.id}`}
                            onClick={() => void handleVerifyDepositOnChain(dep.id)}
                            className="min-h-[38px] px-3 rounded-xl bg-[#AB9FF2]/15 border border-[#AB9FF2]/40 text-[#AB9FF2] text-xs font-bold flex items-center gap-1.5"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            <span>
                              {busyId === `verify_${dep.id}` ? 'Verifying...' : 'Verify On-Chain'}
                            </span>
                          </button>
                        )}
                        <input
                          type="text"
                          value={reviewNotes[dep.id] || ''}
                          onChange={(e) => setReviewNotes((p) => ({ ...p, [dep.id]: e.target.value }))}
                          placeholder="Optional admin note"
                          className="min-h-[38px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-xs text-white"
                        />
                        {dep.status === 'pending' && (
                          <button
                            type="button"
                            disabled={busyId === dep.id}
                            onClick={() => void handleReviewDeposit(dep.id, 'under_review')}
                            className="min-h-[38px] px-3 rounded-xl bg-sky-500/15 border border-sky-500/35 text-sky-300 text-xs font-bold"
                          >
                            Under Review
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyId === dep.id}
                          onClick={() => void handleReviewDeposit(dep.id, 'confirmed')}
                          className="min-h-[38px] px-3.5 rounded-xl bg-[#22C55E] hover:bg-[#16A34A] text-[#0B0B0F] text-xs font-bold flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>
                            {busyId === dep.id
                              ? 'Confirming...'
                              : dep.txHash && !dep.txVerification?.verified
                                ? 'Verify & Accept'
                                : 'Confirm & Accept'}
                          </span>
                        </button>
                        {dep.txHash &&
                          !dep.txVerification?.verified &&
                          dep.txVerification?.recommendedStatus !== 'rejected' && (
                            <button
                              type="button"
                              disabled={busyId === dep.id}
                              onClick={() =>
                                void handleReviewDeposit(dep.id, 'confirmed', {
                                  allowManualOverride: true,
                                })
                              }
                              title="Accept after verifying funds in your receiving wallet directly"
                              className="min-h-[38px] px-3 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-300 text-xs font-bold flex items-center gap-1 disabled:opacity-50"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Confirm Manually</span>
                            </button>
                          )}
                        <button
                          type="button"
                          disabled={busyId === dep.id}
                          onClick={() => void handleReviewDeposit(dep.id, 'rejected')}
                          className="min-h-[38px] px-3.5 rounded-xl bg-red-500/15 text-red-400 text-xs font-bold flex items-center gap-1"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>Reject</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {dep.txVerification ? (
                    <div
                      className={`rounded-xl border px-3 py-2.5 text-xs space-y-1 ${
                        dep.txVerification.verified
                          ? 'bg-[#22C55E]/10 border-[#22C55E]/30 text-[#4ADE80]'
                          : dep.txVerification.recommendedStatus === 'rejected'
                            ? 'bg-red-500/10 border-red-500/30 text-red-200'
                            : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                      }`}
                    >
                      <div className="font-semibold flex flex-wrap items-center justify-between gap-2">
                        <span>
                          On-Chain Check ({dep.txVerification.provider}): {dep.txVerification.note}
                        </span>
                        <span className="font-mono-tabular text-[11px]">
                          {dep.txVerification.confirmations} confs · Checked{' '}
                          {formatDateTime(dep.txVerification.checkedAtMs)}
                        </span>
                      </div>
                      <div className="font-mono-tabular text-[11px] opacity-90 flex flex-wrap gap-x-4 gap-y-0.5">
                        <span>
                          Address Match: {dep.txVerification.matchedAddress ? 'Yes' : 'No'}
                        </span>
                        <span>
                          Amount Match: {dep.txVerification.amountMatched ? 'Yes' : 'No'} (
                          {dep.txVerification.receivedCrypto} / {dep.txVerification.expectedCrypto}{' '}
                          {coinLabel})
                        </span>
                      </div>
                    </div>
                  ) : (
                    isActionable && (
                      <div className="rounded-xl border border-[#2C2C3D] bg-[#1C1C26]/70 px-3 py-2 text-[11px] text-zinc-400">
                        {dep.txHash
                          ? 'Not yet verified on-chain. Clicking Verify On-Chain or Verify & Credit will confirm funds arrived at the user address before crediting Main Balance.'
                          : 'Main Balance will not reflect anything until the user sends funds to their assigned address, submits a txHash, and on-chain confirmation succeeds.'}
                      </div>
                    )
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB: USER DEPOSIT WALLETS */}
      {isSiteAdmin && tab === 'deposit_addresses' && (
        <AdminDepositAddressesPanel
          users={allSearchableUsers}
          walletsByUid={walletsByUid}
          activeCoin={settings.depositCryptoCoin === 'SOL' ? 'SOL' : 'BTC'}
          onWalletUpdated={handleWalletUpdated}
          onBulkWalletsUpdated={handleBulkWalletsUpdated}
        />
      )}

      {/* TAB: WITHDRAWALS */}
      {isSiteAdmin && tab === 'withdrawals' && (
        <div className="space-y-3">
          {withdrawals.length === 0 ? (
            <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-10 text-center text-sm text-zinc-400">
              No withdrawal requests yet.
            </div>
          ) : (
            withdrawals.map((wd) => (
              <div
                key={wd.id}
                className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4 flex flex-wrap items-center justify-between gap-4"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-bold font-mono-tabular text-lg text-white">
                      {formatUsd(wd.amount)}
                    </span>
                    <span className="text-sm font-semibold">@{wd.username}</span>
                    <span className="text-xs text-zinc-400 capitalize">({wd.status})</span>
                  </div>
                  <div className="text-xs text-zinc-400 font-mono-tabular break-all">
                    {wd.network} → {wd.address} (Hold: {formatUsd(wd.totalHold)})
                  </div>
                  <div className="text-[11px] text-zinc-500">{formatDateTime(wd.createdAt)}</div>
                </div>

                {wd.status === 'pending' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={reviewNotes[wd.id] || ''}
                      onChange={(e) => setReviewNotes((p) => ({ ...p, [wd.id]: e.target.value }))}
                      placeholder="Optional admin note"
                      className="min-h-[38px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={busyId === wd.id}
                      onClick={() => void handleReviewWithdrawal(wd.id, 'approved')}
                      className="min-h-[38px] px-3.5 rounded-xl bg-[#22C55E] text-[#0B0B0F] text-xs font-bold flex items-center gap-1"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Approve</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyId === wd.id}
                      onClick={() => void handleReviewWithdrawal(wd.id, 'rejected')}
                      className="min-h-[38px] px-3.5 rounded-xl bg-red-500/15 text-red-400 text-xs font-bold flex items-center gap-1"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Reject &amp; Refund</span>
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB: COMMUNITIES */}
      {tab === 'communities' && (
        <AdminRoomsManager
          isSiteAdmin={isSiteAdmin}
          managedCommunityIds={managedCommunityIds}
          liveRooms={liveRooms}
          verifiedPendingRooms={verifiedPendingRooms}
          onVerifiedPendingSync={syncVerifiedRoomPending}
        />
      )}

      {/* TAB: SIGNAL MANAGER */}
      {isAnyAdmin && tab === 'signals' && (
        <div className="space-y-4">
          {visibleSignals.length === 0 ? (
            <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-10 text-center text-sm text-zinc-400">
              No signals dropped yet. Drop a timed signal from Communities.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {visibleSignals.map((sig) => {
                const expMs = getSignalExpiresAtMs(sig);
                const remMs = Math.max(0, expMs - nowMs);
                const closed = isSignalExpired(sig, nowMs);
                const outcomeProfit = sig.scenarioOutcome !== 'loss';
                return (
                  <div
                    key={sig.id}
                    className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-base font-bold text-white">{sig.pair}</span>
                          <span
                            className={`text-xs font-bold font-mono-tabular ${
                              sig.direction === 'buy' ? 'text-[#22C55E]' : 'text-[#EF4444]'
                            }`}
                          >
                            {sig.direction.toUpperCase()} {sig.leverage}x
                          </span>
                        </div>
                        <div className="text-xs text-zinc-400">
                          {sig.communityName || sig.communityId} · @{sig.authorUsername}
                        </div>
                      </div>
                      {closed ? (
                        <span className="px-2.5 py-1 rounded-lg bg-zinc-800 border border-[#23232F] text-[11px] font-bold text-zinc-400">
                          Closed
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#22C55E]/15 border border-[#22C55E]/30 text-[11px] font-bold font-mono-tabular text-[#22C55E]">
                          <Clock className="w-3 h-3" />
                          <span>{formatCountdown(remMs)}</span>
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#1C1C26] p-2.5 text-xs font-mono-tabular">
                      <div>
                        <span className="text-[10px] text-zinc-500 block">Required Stake</span>
                        <span className="text-white font-semibold">
                          {formatUsd(sig.requiredBalanceUsd || 0)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-zinc-500 block">Target</span>
                        <span className={`font-bold ${outcomeProfit ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                          {outcomeProfit ? '+' : '-'}
                          {sig.scenarioPct ?? 20}%
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-zinc-500 block">Participants</span>
                        <span className="text-[#AB9FF2] font-bold">{sig.participantsCount || 0}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedSignalId(sig.id)}
                        className="flex-1 min-h-[38px] px-3 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-semibold text-white"
                      >
                        Participants ({sig.participantsCount || 0})
                      </button>
                      {!closed && (
                        <button
                          type="button"
                          disabled={busyId === `close_${sig.id}`}
                          onClick={() => void handleCloseSignalNow(sig.id)}
                          className="min-h-[38px] px-3.5 rounded-xl bg-red-500/15 border border-red-500/30 text-xs font-bold text-red-400"
                        >
                          Close Now
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {selectedSignalId && (
            <div
              onClick={() => setSelectedSignalId(null)}
              className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-none"
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl bg-[#14141B] border border-[#23232F] p-5 pb-safe space-y-4 max-h-[82dvh] flex flex-col overflow-hidden"
              >
                <div className="flex items-center justify-between shrink-0">
                  <div>
                    <h3 className="text-base font-bold text-white">Signal Participants</h3>
                    <p className="text-xs text-zinc-400">
                      {visibleSignals.find((s) => s.id === selectedSignalId)?.pair || selectedSignalId}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedSignalId(null)}
                    className="p-2 rounded-xl bg-[#1C1C26] text-zinc-400"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="overflow-y-auto ios-scroll space-y-2 flex-1 min-h-0 pr-0.5">
                  {signalParticipants.length === 0 ? (
                    <div className="text-center py-8 text-xs text-zinc-400">
                      No traders have joined this signal yet.
                    </div>
                  ) : (
                    signalParticipants.map((pt) => (
                      <div
                        key={pt.uid}
                        className="rounded-2xl bg-[#1C1C26] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <div className="font-semibold text-white">@{pt.username}</div>
                          <div className="text-[11px] font-mono-tabular text-zinc-400">
                            Stake {formatUsd(pt.stakeUsd)} · {pt.settled ? 'Settled' : 'Active'}
                          </div>
                        </div>
                        <div
                          className={`font-bold font-mono-tabular ${
                            pt.settled
                              ? pt.pnl >= 0
                                ? 'text-[#22C55E]'
                                : 'text-[#EF4444]'
                              : 'text-[#AB9FF2]'
                          }`}
                        >
                          {pt.settled ? formatSignedUsd(pt.pnl) : 'Pending'}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB: PNL LIMITS */}
      {isSiteAdmin && tab === 'pnl_limits' && (
        <AdminPnlLimitsPanel liveRooms={liveRooms} />
      )}

      {/* TAB: SCREENSHOTS */}
      {isSiteAdmin && tab === 'screenshots' && (
        <div className="space-y-6">
          <AdminPnlLimitsPanel liveRooms={liveRooms} />
          <form
            onSubmit={(e) => void handleSaveScreenshot(e)}
            className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
          >
            <div>
              <label className="text-xs text-zinc-400">Label / Title</label>
              <input
                type="text"
                value={shotTitle}
                onChange={(e) => setShotTitle(e.target.value)}
                placeholder="BTC Breakout Long"
                className="w-full min-h-[42px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white"
              />
            </div>
            <div>
              <label className="text-xs text-zinc-400">Coin</label>
              <input
                type="text"
                value={shotCoin}
                onChange={(e) => setShotCoin(e.target.value)}
                placeholder="BTC"
                className="w-full min-h-[42px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white"
              />
            </div>
            <label className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-dashed border-[#2C2C3D] px-3 flex items-center justify-center gap-1.5 text-xs cursor-pointer">
              {shotImage && <Check className="w-3.5 h-3.5 text-[#22C55E]" />}
              <span>{shotImage ? 'Image Ready' : 'Pick Screenshot'}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => void handleUploadScreenshotFile(e)}
                className="hidden"
              />
            </label>
            <button
              type="submit"
              disabled={busyId === 'shot'}
              className="min-h-[42px] rounded-xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-xs"
            >
              Add to Drop Pool
            </button>
          </form>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {screenshots.map((s) => (
              <div
                key={s.id}
                className="rounded-2xl bg-[#14141B] border border-[#23232F] overflow-hidden"
              >
                <img src={s.imageData} alt={s.title} className="w-full h-44 object-cover bg-[#0B0B0F]" />
                <div className="p-3 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">{s.title}</div>
                    <div className="text-xs text-zinc-400">{s.coin}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void manageScreenshot({
                        op: 'delete',
                        shotId: s.id,
                      }).then(() => showToast('Screenshot removed.', 'info'))
                    }
                    className="p-2 rounded-xl bg-red-500/10 text-red-400"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB: COINS & PRICE TARGETS */}
      {isSiteAdmin && tab === 'coins' && (
        <div className="space-y-6">
          <form
            onSubmit={(e) => void handleSaveCoin(e)}
            className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3"
          >
            <h2 className="font-semibold text-sm">Add / Update Market Asset or Price Target</h2>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <input
                type="text"
                required
                value={coinId}
                onChange={(e) => setCoinId(e.target.value)}
                placeholder="ID (e.g. BTCUSDT)"
                className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white"
              />
              <input
                type="text"
                value={coinSymbol}
                onChange={(e) => setCoinSymbol(e.target.value)}
                placeholder="Symbol (BTC/USDT)"
                className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white"
              />
              <input
                type="text"
                value={coinName}
                onChange={(e) => setCoinName(e.target.value)}
                placeholder="Asset Name"
                className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white"
              />
              <select
                value={coinCat}
                onChange={(e) =>
                  setCoinCat(e.target.value as 'crypto' | 'forex' | 'metals' | 'custom')
                }
                className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white"
              >
                <option value="custom">Custom</option>
                <option value="crypto">Crypto</option>
                <option value="forex">Forex</option>
                <option value="metals">Metals</option>
              </select>
              <input
                type="number"
                step="any"
                value={coinBasePrice}
                onChange={(e) => setCoinBasePrice(e.target.value)}
                placeholder="Base Price"
                className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
              />
              <input
                type="number"
                step="any"
                value={coinCustomPrice}
                onChange={(e) => setCoinCustomPrice(e.target.value)}
                placeholder="Override Price (opt)"
                className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
              />
              <input
                type="number"
                step="any"
                value={coinPriceTarget}
                onChange={(e) => setCoinPriceTarget(e.target.value)}
                placeholder="Scheduled Target (opt)"
                className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
              />
              <input
                type="number"
                min={1}
                value={coinTargetMins}
                onChange={(e) => setCoinTargetMins(e.target.value)}
                placeholder="Minutes to target"
                className="min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="number"
                min={1}
                max={200}
                value={coinLeverage}
                onChange={(e) => setCoinLeverage(e.target.value)}
                placeholder="Max Leverage"
                className="w-full sm:w-36 min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
              />
              <button
                type="submit"
                disabled={busyId === 'coin'}
                className="w-full sm:w-auto min-h-[42px] px-5 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-xs"
              >
                Save Asset Config
              </button>
            </div>
          </form>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {coins.map((c) => (
              <div
                key={c.id}
                className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4 flex items-center justify-between gap-2"
              >
                <div>
                  <div className="font-semibold text-sm">
                    {c.symbol} <span className="text-xs text-zinc-400">({c.category})</span>
                  </div>
                  <div className="text-xs font-mono-tabular text-zinc-300">
                    Live: ${formatPrice(getPrice(c.id) || c.basePrice, c.decimals)} · Max {c.maxLeverage}x
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCoinId(c.id);
                    setCoinSymbol(c.symbol);
                    setCoinName(c.name);
                    setCoinCat(c.category);
                    setCoinBasePrice(String(c.basePrice));
                    setCoinCustomPrice(c.customPrice ? String(c.customPrice) : '');
                    setCoinPriceTarget(c.priceTarget ? String(c.priceTarget) : '');
                    setCoinLeverage(String(c.maxLeverage));
                  }}
                  className="px-3 py-1.5 rounded-xl bg-[#1C1C26] text-xs font-semibold text-[#AB9FF2]"
                >
                  Edit
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB: POSITIONS & TRADES */}
      {isSiteAdmin && tab === 'positions' && (
        <div className="space-y-6">
          <div className="space-y-2.5">
            <h2 className="font-semibold text-sm">Open Positions ({openPositions.length})</h2>
            {openPositions.length === 0 ? (
              <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-6 text-center text-xs text-zinc-400">
                No open leveraged positions right now.
              </div>
            ) : (
              openPositions.map((pos) => {
                const live = getPrice(pos.coinId) || pos.entryPrice;
                const pct =
                  pos.side === 'buy'
                    ? (live - pos.entryPrice) / pos.entryPrice
                    : (pos.entryPrice - live) / pos.entryPrice;
                const upnl = pos.sizeUsd * pct;
                return (
                  <div
                    key={pos.id}
                    className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div>
                      <div className="text-sm font-semibold flex items-center gap-2">
                        <span className={pos.side === 'buy' ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                          {pos.side.toUpperCase()}
                        </span>
                        <span>{pos.symbol}</span>
                        <span className="text-xs text-[#AB9FF2]">@{pos.username}</span>
                        <span className="text-xs font-mono-tabular text-zinc-400">
                          {pos.leverage}x · {formatUsd(pos.sizeUsd)}
                        </span>
                      </div>
                      <div className="text-xs font-mono-tabular text-zinc-400">
                        Entry ${formatPrice(pos.entryPrice)} · Mark ${formatPrice(live)} · uPnL{' '}
                        <span className={upnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                          {formatSignedUsd(upnl)}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === pos.id}
                      onClick={() => void handleForceClose(pos)}
                      className="min-h-[38px] px-3.5 rounded-xl bg-red-500/15 text-red-400 text-xs font-bold"
                    >
                      Force Close at Live
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div className="space-y-2.5">
            <h2 className="font-semibold text-sm">Recent Trade Executions ({trades.length})</h2>
            <div className="space-y-2">
              {trades.slice(0, 30).map((t) => (
                <div
                  key={t.id}
                  className="rounded-2xl bg-[#14141B] border border-[#23232F] px-4 py-3 flex items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-sm font-semibold">
                      @{t.username} · {t.side.toUpperCase()} {t.symbol} ({t.leverage}x)
                    </div>
                    <div className="text-xs font-mono-tabular text-zinc-400">
                      ${formatPrice(t.entryPrice)} → ${formatPrice(t.exitPrice)} · {t.closeReason}
                    </div>
                  </div>
                  <div
                    className={`font-bold font-mono-tabular text-sm ${
                      t.pnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                    }`}
                  >
                    {formatSignedUsd(t.pnl)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB: SUPPORT INBOX */}
      {isSiteAdmin && tab === 'support' && (
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
          <div className="lg:col-span-2 rounded-3xl bg-[#14141B] border border-[#23232F] p-4 space-y-2 max-h-[520px] overflow-y-auto">
            {tickets.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSelectedTicketId(t.id)}
                className={`w-full text-left rounded-2xl p-3 border ${
                  selectedTicketId === t.id
                    ? 'bg-[#1C1C26] border-[#AB9FF2]'
                    : 'bg-[#1C1C26]/50 border-[#23232F]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold truncate">{t.subject}</span>
                  <span className="text-[11px] text-[#AB9FF2] capitalize">{t.status}</span>
                </div>
                <div className="text-xs text-zinc-400 truncate">
                  @{t.username} · {t.lastMessage}
                </div>
              </button>
            ))}
          </div>

          <div className="lg:col-span-3 rounded-3xl bg-[#14141B] border border-[#23232F] flex flex-col min-h-[420px]">
            {!selectedTicketId ? (
              <div className="flex-1 flex items-center justify-center text-sm text-zinc-400">
                Select a ticket to reply.
              </div>
            ) : (
              <>
                <div className="p-4 border-b border-[#23232F] flex items-center justify-between">
                  <div className="font-semibold text-sm">
                    {tickets.find((x) => x.id === selectedTicketId)?.subject}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void closeTicket(selectedTicketId).then(() => showToast('Ticket closed.', 'info'))
                    }
                    className="px-3 py-1.5 rounded-xl bg-[#1C1C26] text-xs font-semibold text-zinc-300"
                  >
                    Close Ticket
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-2.5 max-h-[340px]">
                  {ticketMsgs.map((m) => (
                    <div
                      key={m.id}
                      className={`rounded-2xl p-3 max-w-[85%] ${
                        m.isAdmin ? 'bg-[#AB9FF2]/15 ml-auto' : 'bg-[#1C1C26] mr-auto'
                      }`}
                    >
                      <div className="text-xs font-semibold mb-0.5">@{m.authorUsername}</div>
                      <div className="text-sm text-zinc-200">{m.text}</div>
                    </div>
                  ))}
                </div>

                <form
                  onSubmit={(e) => void handleSupportReply(e)}
                  className="p-3 border-t border-[#23232F] flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={ticketReply}
                    onChange={(e) => setTicketReply(e.target.value)}
                    placeholder="Reply to trader..."
                    className="flex-1 min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white"
                  />
                  <button
                    type="submit"
                    disabled={busyId === 'ticketReply'}
                    className="min-h-[42px] px-4 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-xs flex items-center gap-1"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Send</span>
                  </button>
                </form>
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB: SETTINGS & BROADCAST */}
      {isSiteAdmin && tab === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form
            onSubmit={(e) => void handleSaveSettings(e)}
            className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-semibold text-sm">Platform Limits &amp; Wallet Settings</h2>
              <button
                type="button"
                disabled={busyId === 'seed'}
                onClick={() => void handleSeedDefaults()}
                className="px-3 py-1.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-[#AB9FF2]"
              >
                Seed Default Config &amp; Coins
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-zinc-400">Min Deposit ($)</label>
                <input
                  type="number"
                  step="any"
                  value={settingsDraft.minDeposit}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, minDeposit: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400">Max Deposit ($)</label>
                <input
                  type="number"
                  step="any"
                  value={settingsDraft.maxDeposit}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, maxDeposit: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400">Min Withdrawal ($)</label>
                <input
                  type="number"
                  step="any"
                  value={settingsDraft.minWithdrawal}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, minWithdrawal: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400">Max Withdrawal ($)</label>
                <input
                  type="number"
                  step="any"
                  value={settingsDraft.maxWithdrawal}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, maxWithdrawal: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400">Withdrawal Fee ($)</label>
                <input
                  type="number"
                  step="any"
                  value={settingsDraft.withdrawalFee}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, withdrawalFee: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400">Gas Fee ($)</label>
                <input
                  type="number"
                  step="any"
                  min={0}
                  max={5000}
                  value={settingsDraft.gasFee}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, gasFee: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
                <span className="text-[10px] text-zinc-500 block mt-0.5">
                  Required from Main Balance on Profit &rarr; Main swaps
                </span>
              </div>
              <div className="col-span-2">
                <label className="text-xs text-zinc-400">Referral Bonus ($)</label>
                <input
                  type="number"
                  step="any"
                  value={settingsDraft.referralBonus}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, referralBonus: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-zinc-400">Minimum result %</label>
                <input
                  type="number"
                  step="any"
                  min={0.01}
                  value={settingsDraft.minResultPct}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, minResultPct: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400">Maximum profit % per signal</label>
                <input
                  type="number"
                  step="any"
                  min={0.01}
                  value={settingsDraft.maxProfitPct}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, maxProfitPct: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400">Maximum loss % per signal (1–100)</label>
                <input
                  type="number"
                  step="any"
                  min={1}
                  max={100}
                  value={settingsDraft.maxLossPct}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, maxLossPct: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400">Profit Swap Fee (%)</label>
                <input
                  type="number"
                  step="0.5"
                  min={0}
                  max={50}
                  value={settingsDraft.swapFeePct}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, swapFeePct: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
              <div className="col-span-2">
                <label className="text-xs text-zinc-400">Signal Durations (mins)</label>
                <input
                  type="text"
                  value={durationsInput}
                  onChange={(e) => setDurationsInput(e.target.value)}
                  placeholder="5, 15, 30, 60"
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1 border-t border-[#23232F]">
              <div>
                <label className="text-xs text-zinc-400">Minimum trade amount ($)</label>
                <input
                  type="number"
                  step="any"
                  min={0.01}
                  value={settingsDraft.minTradeAmount}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, minTradeAmount: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400">Maximum trade amount ($)</label>
                <input
                  type="number"
                  step="any"
                  min={0.01}
                  value={settingsDraft.maxTradeAmount}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, maxTradeAmount: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-xs text-zinc-400">Minimum result %</label>
                <input
                  type="number"
                  step="any"
                  min={0.01}
                  value={settingsDraft.minSignalResultPct}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, minSignalResultPct: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400">Maximum profit % per signal</label>
                <input
                  type="number"
                  step="any"
                  min={0.01}
                  value={settingsDraft.maxSignalProfitPct}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, maxSignalProfitPct: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400">Maximum loss % per signal</label>
                <input
                  type="number"
                  step="any"
                  min={1}
                  max={100}
                  value={settingsDraft.maxSignalLossPct}
                  onChange={(e) =>
                    setSettingsDraft((p) => ({ ...p, maxSignalLossPct: Number(e.target.value) }))
                  }
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
                <span className="text-[10px] text-zinc-500 block mt-0.5">Allowed range: 1 to 100</span>
              </div>
            </div>

            {/* Admin-Controlled Crypto Deposit Configuration */}
            <div className="rounded-2xl bg-[#1C1C26]/70 border border-[#2C2C3D] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-white">Crypto Deposit Configuration</h3>
                  <p className="text-[11px] text-zinc-400">
                    Only one cryptocurrency can be active at a time. SOL uses your manual Admin Configured Rate (no live market feed); BTC uses live market feeds.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setSettingsDraft((p) => ({
                      ...p,
                      depositCryptoActive: !p.depositCryptoActive,
                    }))
                  }
                  className={`min-h-[34px] px-3 rounded-xl text-xs font-bold border ${
                    settingsDraft.depositCryptoActive
                      ? 'bg-[#22C55E]/15 border-[#22C55E]/40 text-[#4ADE80]'
                      : 'bg-red-500/15 border-red-500/40 text-red-300'
                  }`}
                >
                  {settingsDraft.depositCryptoActive ? 'Deposits Active' : 'Deposits Paused'}
                </button>
              </div>

              {/* Active Rate Bar */}
              <div className="rounded-xl bg-[#14141B] border border-[#23232F] p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                {settingsDraft.depositCryptoCoin === 'SOL' ? (
                  <>
                    <div className="space-y-0.5 font-mono-tabular">
                      <div className="text-white font-semibold">
                        Active SOL/USD Deposit Rate:{' '}
                        <span className="text-[#AB9FF2]">
                          {settings.solUsdRate && settings.solUsdRate > 0
                            ? `1 SOL = ${formatUsd(settings.solUsdRate)}`
                            : 'Not Configured'}
                        </span>
                      </div>
                      <div className="text-[11px] text-zinc-400">
                        {settings.solRateUpdatedAtMs
                          ? `Source: Admin Configured Rate · Updated ${formatDateTime(settings.solRateUpdatedAtMs)}${settings.solRateUpdatedBy ? ` (@${settings.solRateUpdatedBy})` : ''}`
                          : 'Source: Admin Configured Rate · Enter manual SOL/USD price below'}
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded-lg bg-[#AB9FF2]/15 text-[#AB9FF2] text-[11px] font-bold">
                      Manual Admin Rate
                    </span>
                  </>
                ) : (
                  <>
                    <div className="space-y-0.5 font-mono-tabular">
                      <div className="text-white font-semibold">
                        Live BTC/USD Market Rate:{' '}
                        <span className="text-[#22C55E]">
                          {liveCrypto.btcUsd ? formatUsd(liveCrypto.btcUsd) : liveCrypto.loading ? 'Loading...' : 'Unavailable'}
                        </span>
                      </div>
                      <div className="text-[11px] text-zinc-400">
                        {liveCrypto.fetchedAtMs
                          ? `Updated ${formatDateTime(liveCrypto.fetchedAtMs)} · Provider: ${liveCrypto.provider}`
                          : liveCrypto.loading
                            ? 'Contacting market price API...'
                            : 'Awaiting valid live market price'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void liveCrypto.refresh(true)}
                      className="min-h-[34px] px-2.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold flex items-center gap-1"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${liveCrypto.loading ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                  </>
                )}
              </div>

              {settingsDraft.depositCryptoCoin === 'SOL' &&
                (!settings.solUsdRate || settings.solUsdRate <= 0) && (
                  <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 px-3 py-2 text-xs text-amber-200 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>
                      SOL is selected, but no manual SOL/USD rate is saved yet. Enter the price per 1 SOL below and click Save SOL Rate or Save Platform Settings.
                    </span>
                  </div>
                )}

              {settingsDraft.depositCryptoCoin === 'BTC' && (liveCrypto.error || liveCrypto.stale) && (
                <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 px-3 py-2 text-xs text-amber-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>
                    {liveCrypto.error || 'Live BTC price feed is stale. Check connection before confirming quotes.'}
                  </span>
                </div>
              )}

              <div>
                <label className="text-xs text-zinc-400 block mb-1.5">
                  Active Deposit Cryptocurrency (One active method)
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(['BTC', 'SOL'] as const).map((coinOpt) => {
                    const selected = settingsDraft.depositCryptoCoin === coinOpt;
                    return (
                      <button
                        key={coinOpt}
                        type="button"
                        onClick={() =>
                          setSettingsDraft((p) => ({
                            ...p,
                            depositCryptoCoin: coinOpt,
                            depositNetwork: coinOpt === 'SOL' ? 'Solana (SOL)' : 'Bitcoin (BTC)',
                            depositAddress:
                              coinOpt === 'SOL' ? p.solDepositAddress : p.btcDepositAddress,
                          }))
                        }
                        className={`min-h-[42px] rounded-xl text-xs font-bold border transition-colors ${
                          selected
                            ? 'bg-[#AB9FF2] border-[#AB9FF2] text-[#0B0B0F]'
                            : 'bg-[#14141B] border-[#2C2C3D] text-zinc-300 hover:text-white'
                        }`}
                      >
                        {coinOpt === 'BTC' ? 'Bitcoin (BTC)' : 'Solana (SOL)'}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-xl bg-[#14141B] border border-[#2C2C3D] p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-zinc-400">
                  Per-user BTC &amp; SOL deposit addresses are assigned individually in the{' '}
                  <strong className="text-white">User Wallets</strong> tab (never shared globally).
                </div>
                <button
                  type="button"
                  onClick={() => setTab('deposit_addresses')}
                  className="min-h-[34px] px-3 rounded-lg bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold whitespace-nowrap"
                >
                  Manage User Wallets
                </button>
              </div>

              {/* Manual SOL / USD Deposit Price right inside Crypto Deposit Configuration */}
              <div className="rounded-xl bg-[#14141B] border border-[#AB9FF2]/30 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-white">
                      Manual SOL / USD Deposit Price ($ per 1 SOL)
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      Replaces live market pricing for all SOL deposits (SOL Amount = USD &divide; Manual Rate).
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded-lg bg-[#22C55E]/15 text-[#4ADE80] text-[10px] font-bold">
                    Admin Configured Rate
                  </span>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="flex-1 min-w-[180px]">
                    <input
                      type="number"
                      step="any"
                      min={0.01}
                      value={solRateInput}
                      onChange={(e) => setSolRateInput(e.target.value)}
                      placeholder="Enter USD price per 1 SOL"
                      className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busyId === 'solRate'}
                    onClick={() => void handleSaveSolRate()}
                    className="min-h-[40px] px-4 rounded-xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-xs disabled:opacity-60"
                  >
                    {busyId === 'solRate' ? 'Saving...' : 'Save SOL Rate'}
                  </button>
                </div>
                {Number(solRateInput) > 0 && (
                  <div className="text-[11px] font-mono-tabular text-zinc-400">
                    Preview: $100 USD ={' '}
                    <span className="text-[#AB9FF2] font-semibold">
                      {(100 / Number(solRateInput)).toFixed(6)} SOL
                    </span>
                    {' '}at 1 SOL = {formatUsd(Number(solRateInput))}
                  </div>
                )}
              </div>

              {settingsDraft.depositCryptoCoin === 'BTC' && (
                <div>
                  <label className="text-xs text-zinc-400">BTC Live Price Refresh Interval (seconds, 10–300)</label>
                  <input
                    type="number"
                    min={10}
                    max={300}
                    value={settingsDraft.priceRefreshSeconds}
                    onChange={(e) =>
                      setSettingsDraft((p) => ({
                        ...p,
                        priceRefreshSeconds: Number(e.target.value),
                      }))
                    }
                    className="w-full min-h-[40px] mt-1 rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                  />
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={busyId === 'settings'}
              className="w-full min-h-[44px] rounded-2xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-sm"
            >
              Save Platform Settings
            </button>
          </form>

          <div className="space-y-6 h-fit">
            {/* Trade Account Solana Transfer Address */}
            <form
              onSubmit={(e) => void handleSaveTradeAddress(e, false)}
              className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold text-sm">Trade Account Solana Address (Transfer Target)</h2>
                <span
                  className={`px-2 py-0.5 rounded-lg text-[10px] font-bold ${
                    resolvedTradeWallet.source === 'admin'
                      ? 'bg-[#AB9FF2]/15 text-[#AB9FF2]'
                      : 'bg-[#22C55E]/15 text-[#4ADE80]'
                  }`}
                >
                  {resolvedTradeWallet.source === 'admin' ? 'Admin Override' : 'Code Default'}
                </span>
              </div>

              <div className="rounded-xl bg-[#1C1C26] border border-[#2C2C3D] p-3 text-xs space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-zinc-400">Active Transfer Address:</span>
                  <span className="font-mono-tabular font-bold text-[#22C55E]">
                    {resolvedTradeWallet.configured
                      ? tradeRpcBalance !== null
                        ? `${tradeRpcBalance.toFixed(6)} SOL`
                        : tradeRpcLoading
                          ? 'Loading SOL...'
                          : '—'
                      : 'Not Configured'}
                  </span>
                </div>
                <div className="font-mono-tabular text-[11px] text-[#AB9FF2] break-all">
                  {resolvedTradeWallet.address}
                </div>
                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-zinc-500">
                    Used automatically when users click Transfer in Phantom Deposit
                  </span>
                  {resolvedTradeWallet.configured && (
                    <button
                      type="button"
                      onClick={() => void refreshAdminTradeSolBalance()}
                      disabled={tradeRpcLoading}
                      className="px-2.5 py-1 rounded-lg bg-[#14141B] border border-[#2C2C3D] text-[11px] font-semibold text-zinc-200 inline-flex items-center gap-1"
                    >
                      <RefreshCw className={`w-3 h-3 ${tradeRpcLoading ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label className="text-xs text-zinc-400">
                  Solana Public Address (leave blank to use TRADE_WALLET_ADDRESS in code)
                </label>
                <input
                  type="text"
                  value={tradeAddressInput}
                  onChange={(e) => setTradeAddressInput(e.target.value)}
                  placeholder="Solana public wallet address..."
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-xs font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={busyId === 'tradeAddr'}
                  className="min-h-[40px] px-4 rounded-xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-xs disabled:opacity-60"
                >
                  {busyId === 'tradeAddr' ? 'Saving...' : 'Save Trade Address'}
                </button>
                {settings.tradeAccountAddress && (
                  <button
                    type="button"
                    disabled={busyId === 'tradeAddr'}
                    onClick={() => void handleSaveTradeAddress(undefined, true)}
                    className="min-h-[40px] px-3.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-amber-500/40 text-xs font-semibold text-zinc-300"
                  >
                    Reset to Code Default
                  </button>
                )}
              </div>
            </form>

            {/* Deposit Rate Management (Admin-Controlled SOL/USD Rate) */}
            <form
              onSubmit={(e) => void handleSaveSolRate(e)}
              className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold text-sm">Deposit Rate Management (SOL/USD)</h2>
                <span className="px-2 py-0.5 rounded-lg bg-[#AB9FF2]/15 text-[#AB9FF2] text-[10px] font-bold">
                  Admin Configured Rate
                </span>
              </div>
              <div className="rounded-xl bg-[#1C1C26] border border-[#2C2C3D] p-3 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">Active SOL/USD Rate:</span>
                  <span className="font-mono-tabular font-bold text-white">
                    {settings.solUsdRate && settings.solUsdRate > 0
                      ? `1 SOL = ${formatUsd(settings.solUsdRate)}`
                      : 'Not Configured'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">Last Updated:</span>
                  <span className="font-mono-tabular text-zinc-300">
                    {settings.solRateUpdatedAtMs
                      ? `${formatDateTime(settings.solRateUpdatedAtMs)}${settings.solRateUpdatedBy ? ` (@${settings.solRateUpdatedBy})` : ''}`
                      : 'Never'}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex-1 min-w-[160px]">
                  <label className="text-xs text-zinc-400">New SOL/USD Rate ($)</label>
                  <input
                    type="number"
                    step="any"
                    min={0.01}
                    required
                    value={solRateInput}
                    onChange={(e) => setSolRateInput(e.target.value)}
                    placeholder="USD per 1 SOL"
                    className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busyId === 'solRate'}
                  className="min-h-[40px] px-4 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-xs disabled:opacity-60"
                >
                  {busyId === 'solRate' ? 'Saving...' : 'Save Rate'}
                </button>
              </div>
            </form>

            {/* Broadcast Form */}
            <form
              onSubmit={(e) => void handleSendBroadcast(e)}
              className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3 h-fit"
            >
              <div className="flex items-center gap-2 font-semibold text-sm">
                <Megaphone className="w-4 h-4 text-[#AB9FF2]" />
                <h2>Broadcast Notification</h2>
              </div>

              <div>
                <label className="text-xs text-zinc-400">Recipient (&quot;ALL&quot; or user UID)</label>
                <input
                  type="text"
                  value={bcTarget}
                  onChange={(e) => setBcTarget(e.target.value)}
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="text-xs text-zinc-400">Alert Level</label>
                  <select
                    value={bcSeverity}
                    onChange={(e) => setBcSeverity(e.target.value as NotificationSeverity)}
                    className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white"
                  >
                    <option value="info">Info / Notice</option>
                    <option value="warning">Warning</option>
                    <option value="alert">Alert</option>
                    <option value="critical">Critical Alert</option>
                  </select>
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    onClick={() => setBcIsPopup((v) => !v)}
                    className={`w-full min-h-[40px] px-3 rounded-xl border text-xs font-bold flex items-center justify-between ${
                      bcIsPopup
                        ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                        : 'bg-[#1C1C26] border-[#2C2C3D] text-zinc-300'
                    }`}
                  >
                    <span>Live Account Popup</span>
                    <span>{bcIsPopup ? 'ON' : 'OFF'}</span>
                  </button>
                </div>
              </div>

              <div>
                <label className="text-xs text-zinc-400">Title</label>
                <input
                  type="text"
                  required
                  value={bcTitle}
                  onChange={(e) => setBcTitle(e.target.value)}
                  placeholder="Platform Update"
                  className="w-full min-h-[40px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white"
                />
              </div>

              <div>
                <label className="text-xs text-zinc-400">Message</label>
                <textarea
                  required
                  rows={4}
                  value={bcMessage}
                  onChange={(e) => setBcMessage(e.target.value)}
                  placeholder="Write a real-time announcement..."
                  className="w-full mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] p-3 text-sm text-white"
                />
              </div>

              <button
                type="submit"
                disabled={busyId === 'bc'}
                className="w-full min-h-[44px] rounded-2xl bg-[#22C55E] text-[#0B0B0F] font-bold text-sm"
              >
                {bcIsPopup ? 'Send Live Popup Broadcast' : 'Send Live Broadcast'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB: AUDIT LOG */}
      {isSiteAdmin && tab === 'audit' && (
        <div className="space-y-2">
          {auditLogs.length === 0 ? (
            <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-10 text-center text-sm text-zinc-400">
              No audit log entries recorded yet.
            </div>
          ) : (
            auditLogs.map((log) => (
              <div
                key={log.id}
                className="rounded-2xl bg-[#14141B] border border-[#23232F] px-4 py-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white">
                    @{log.adminUsername} · <span className="text-[#AB9FF2]">{log.action}</span>
                  </div>
                  <div className="text-xs text-zinc-400">{log.details}</div>
                </div>
                <div className="text-[11px] font-mono-tabular text-zinc-500">
                  {formatDateTime(log.createdAt)}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
