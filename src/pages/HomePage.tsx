import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  CandlestickChart,
  ChevronRight,
  Eye,
  EyeOff,
  Fuel,
  MessageSquare,
  Radio,
  RefreshCw,
  Send,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { Link, useNavigate } from 'react-router-dom';
import { CoinBadge } from '../components/Avatar';
import { SignalCard } from '../components/SignalCard';
import { SkeletonBox } from '../components/Skeleton';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { useMarketPrices } from '../hooks/useMarketPrices';
import { usePhantomWallet } from '../hooks/usePhantomWallet';
import { formatPrice, formatUsd } from '../lib/format';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { getSignalCreatedAtMs } from '../lib/signalScenario';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import type { PositionRecord, SignalData, SignalParticipant } from '../types';

export const HomePage: React.FC = () => {
  const { user, profile, wallet, walletLoading, settings, isSiteAdmin, isAnyAdmin, memberships } = useAuth();
  const { coins, getTicker } = useMarketPrices();
  const phantom = usePhantomWallet();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [positions, setPositions] = useState<PositionRecord[]>([]);
  const [participantBySignal, setParticipantBySignal] = useState<Record<string, SignalParticipant>>({});
  const [signals, setSignals] = useState<SignalData[]>([]);
  const [hideBalances, setHideBalances] = useState(false);

  // Main -> Trade Transfer Modal state
  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [transferUnit, setTransferUnit] = useState<'usd' | 'sol'>('usd');
  const [transferUsdInput, setTransferUsdInput] = useState('100');
  const [transferSolInput, setTransferSolInput] = useState('1');

  useBodyScrollLock(transferModalOpen);

  const joinedCommunityIds = useMemo(
    () =>
      Object.entries(memberships)
        .filter(([, m]) => m.status === 'approved' || m.status === 'muted')
        .map(([id]) => id)
        .sort(),
    [memberships]
  );
  const joinedKey = joinedCommunityIds.join(',');

  useEffect(() => {
    if (!user) return;
    const unsubPos = onSnapshot(
      query(collection(db, 'positions'), where('uid', '==', user.uid), limit(80)),
      (snap) => {
        const allPos = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<PositionRecord, 'id'>),
        }));
        setPositions(allPos.filter((p) => p.status === 'open' || p.status === 'pending_limit'));
        const nextParticipants: Record<string, SignalParticipant> = {};
        allPos.forEach((p) => {
          if (!p.signalId) return;
          nextParticipants[p.signalId] = {
            uid: p.uid,
            username: p.username,
            signalId: p.signalId,
            positionId: p.id,
            stakeUsd: p.marginUsed,
            side: p.side,
            entryPrice: p.entryPrice,
            settled: p.status !== 'open',
            pnl: Number(p.realizedPnl ?? p.lastSettledPnl ?? 0),
          };
        });
        setParticipantBySignal(nextParticipants);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'positions/home')
    );

    return () => {
      unsubPos();
    };
  }, [user]);

  useEffect(() => {
    if (!user) {
      setSignals([]);
      return;
    }

    if (isSiteAdmin) {
      const unsubSig = onSnapshot(
        query(collection(db, 'signals'), orderBy('createdAt', 'desc'), limit(4)),
        (snap) => {
          setSignals(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SignalData, 'id'>) })));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'signals/home')
      );
      return unsubSig;
    }

    const ids = joinedKey ? joinedKey.split(',') : [];
    if (ids.length === 0) {
      setSignals([]);
      return;
    }

    const byCommunity: Record<string, SignalData[]> = {};
    const publishMerged = () => {
      const merged = Object.values(byCommunity).flat();
      merged.sort((a, b) => getSignalCreatedAtMs(b) - getSignalCreatedAtMs(a));
      setSignals(merged.slice(0, 4));
    };

    const unsubs = ids.map((cid) =>
      onSnapshot(
        query(
          collection(db, 'signals'),
          where('communityId', '==', cid),
          orderBy('createdAt', 'desc'),
          limit(4)
        ),
        (snap) => {
          byCommunity[cid] = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<SignalData, 'id'>),
          }));
          publishMerged();
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `signals/home/${cid}`)
      )
    );

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [user, isSiteAdmin, joinedKey]);

  const watchlistIds = profile?.watchlist?.length ? profile.watchlist : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD'];
  const watchlistCoins = coins.filter((c) => watchlistIds.includes(c.id)).slice(0, 6);
  const pulseCoins = coins.slice(0, 8);
  const joinedCount = joinedCommunityIds.length;

  const effectiveMainBalance = Number(((wallet?.mainBalance ?? 0) + phantom.phantomUsdBalance).toFixed(2));
  const tradeAccountBalance = Number((wallet?.tradeProfitBalance ?? 0).toFixed(2));
  const totalEquity = Number((effectiveMainBalance + tradeAccountBalance).toFixed(2));

  const solUsdRate = phantom.solUsdPrice ?? 0;
  const networkGasSol = phantom.estimatedFeeSol;
  const networkGasUsd = solUsdRate > 0 ? Number((networkGasSol * solUsdRate).toFixed(4)) : 0;

  const modalTransferCalc = useMemo(() => {
    const solAmt =
      transferUnit === 'sol'
        ? Math.max(0, Number(transferSolInput) || 0)
        : solUsdRate > 0
          ? Math.max(0, Number(((Number(transferUsdInput) || 0) / solUsdRate).toFixed(6)))
          : 0;
    const usdAmt =
      transferUnit === 'usd'
        ? Math.max(0, Number((Number(transferUsdInput) || 0).toFixed(2)))
        : solUsdRate > 0
          ? Math.max(0, Number((solAmt * solUsdRate).toFixed(2)))
          : 0;
    const totalSolDeducted = Number((solAmt + networkGasSol).toFixed(6));
    const totalUsdDeducted = Number((usdAmt + networkGasUsd).toFixed(4));
    return { solAmt, usdAmt, totalSolDeducted, totalUsdDeducted };
  }, [transferUnit, transferUsdInput, transferSolInput, solUsdRate, networkGasSol, networkGasUsd]);

  const handleOpenTransferModal = () => {
    phantom.clearMessages();
    setTransferModalOpen(true);
  };

  const handleProceedTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phantom.connected) {
      await phantom.connect('/');
      return;
    }
    if (!phantom.tradeWalletConfigured) {
      showToast('Trade Account address is not configured yet.', 'error');
      return;
    }
    if (settings.maintenanceMode) {
      showToast('Transfers are currently paused for maintenance.', 'error');
      return;
    }
    const { solAmt } = modalTransferCalc;
    if (!Number.isFinite(solAmt) || solAmt <= 0) {
      showToast('Enter a valid amount to transfer.', 'error');
      return;
    }
    const maxTransferable = Math.max(0, (phantom.solBalance ?? 0) - networkGasSol);
    if (phantom.solBalance !== null && solAmt > maxTransferable) {
      showToast(
        `Insufficient SOL after network gas fee (~${networkGasSol.toFixed(6)} SOL). Max: ${maxTransferable.toFixed(6)} SOL.`,
        'error'
      );
      return;
    }
    const res = await phantom.transferAndVerifyDeposit(solAmt, { returnPath: '/' });
    if (res?.ok) {
      showToast(
        `Transferred +${formatUsd(res.usdCredited)} (${res.amountSol.toFixed(4)} SOL) to Trade Account!`,
        'success'
      );
      setTransferModalOpen(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-4 lg:p-6 space-y-5">
      {/* Live Market Pulse Strip */}
      <div className="flex items-center gap-2 scroll-x-fade pb-0.5">
        {pulseCoins.map((c) => {
          const t = getTicker(c.id);
          const p = t?.price ?? c.basePrice;
          const ch = t?.change24h ?? c.change24h;
          const up = ch >= 0;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => navigate(`/trade?coin=${c.id}`)}
              className="rounded-2xl bg-[#14141B] border border-[#23232F] hover:border-[#AB9FF2]/50 px-3 py-2 flex items-center gap-2.5 shrink-0 transition-colors"
            >
              <span className="text-xs font-bold text-white whitespace-nowrap">{c.symbol}</span>
              <span className="text-xs font-mono-tabular text-zinc-200 whitespace-nowrap">
                ${formatPrice(p, c.decimals)}
              </span>
              <span
                className={`text-[11px] font-mono-tabular font-semibold whitespace-nowrap ${
                  up ? 'text-[#22C55E]' : 'text-[#EF4444]'
                }`}
              >
                {up ? '+' : ''}
                {ch.toFixed(2)}%
              </span>
            </button>
          );
        })}
      </div>

      {/* Top Greeting & Net Equity Quick Summary */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight truncate">
            Hi, @{profile?.username || 'trader'}
          </h1>
          <p className="text-xs sm:text-sm text-zinc-400 font-mono-tabular">
            Net Equity {walletLoading ? '...' : hideBalances ? '••••••' : formatUsd(totalEquity)} ·{' '}
            <span
              className={
                (profile?.stats?.totalProfit ?? 0) >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
              }
            >
              Profit {hideBalances ? '••••' : formatUsd(profile?.stats?.totalProfit ?? 0)}
            </span>{' '}
            · {joinedCount} desks · {positions.length} active
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Link
            to="/communities"
            className="min-h-[42px] px-4 rounded-2xl bg-[#14141B] border border-[#23232F] hover:border-[#AB9FF2]/50 text-white font-semibold text-xs sm:text-sm flex items-center gap-2 transition-colors whitespace-nowrap"
          >
            <MessageSquare className="w-4 h-4 text-[#AB9FF2]" />
            <span>Communities</span>
          </Link>
          {isAnyAdmin && (
            <Link
              to="/admin"
              className="min-h-[42px] px-4 rounded-2xl bg-[#AB9FF2] text-[#0B0B0F] font-semibold text-xs sm:text-sm flex items-center gap-2 hover:bg-[#9687EB] transition-colors whitespace-nowrap"
            >
              <ShieldAlert className="w-4 h-4" />
              <span>Admin Panel</span>
            </Link>
          )}
        </div>
      </div>

      {/* Twin Side-by-Side Account Cards + Centered Transfer Bar (OPay Form, Initial Dark Theme) */}
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3 sm:gap-4">
          {/* Main Account Card */}
          <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-3.5 sm:p-5 flex flex-col justify-between gap-2.5 min-w-0">
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-xs sm:text-sm font-medium text-zinc-300 truncate">Main Account</span>
                <button
                  type="button"
                  onClick={() => setHideBalances((v) => !v)}
                  aria-label={hideBalances ? 'Show balances' : 'Hide balances'}
                  className="text-zinc-400 hover:text-white transition-colors shrink-0 p-0.5"
                >
                  {hideBalances ? <EyeOff className="w-3.5 h-3.5 sm:w-4 sm:h-4" /> : <Eye className="w-3.5 h-3.5 sm:w-4 sm:h-4" />}
                </button>
              </div>
              {phantom.connected ? (
                <button
                  type="button"
                  onClick={() => void phantom.refreshBalance()}
                  disabled={phantom.balanceLoading}
                  title="Refresh Phantom balance"
                  className="text-[11px] font-mono-tabular text-[#AB9FF2] hover:text-white inline-flex items-center gap-1 shrink-0"
                >
                  <RefreshCw className={`w-3 h-3 ${phantom.balanceLoading ? 'animate-spin' : ''}`} />
                  <span className="hidden sm:inline">{phantom.shortAddress}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void phantom.connect('/')}
                  disabled={phantom.connecting}
                  className="text-[11px] font-semibold text-[#AB9FF2] hover:underline shrink-0"
                >
                  {phantom.connecting ? '...' : 'Connect'}
                </button>
              )}
            </div>

            <Link to="/wallet" className="group flex items-center gap-1 min-w-0">
              {walletLoading ? (
                <SkeletonBox className="h-7 sm:h-9 w-28" />
              ) : (
                <span className="text-xl sm:text-3xl font-bold font-mono-tabular text-white truncate">
                  {hideBalances ? '••••••' : formatUsd(effectiveMainBalance)}
                </span>
              )}
              <ChevronRight className="w-4 h-4 sm:w-5 sm:h-5 text-zinc-400 group-hover:text-[#AB9FF2] transition-colors shrink-0" />
            </Link>

            <div className="pt-2 border-t border-[#23232F] flex items-center justify-between gap-1.5 text-[11px] sm:text-xs">
              <span className="text-zinc-400 flex items-center gap-1 truncate">
                <Fuel className="w-3 h-3 text-[#AB9FF2] shrink-0" />
                <span className="truncate">Est. Gas Fee</span>
              </span>
              <span className="font-mono-tabular font-semibold text-zinc-200 shrink-0">
                {solUsdRate > 0 ? `-$${networkGasUsd.toFixed(4)}` : `${networkGasSol.toFixed(5)} SOL`}
              </span>
            </div>
          </div>

          {/* Trade Account Card */}
          <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-3.5 sm:p-5 flex flex-col justify-between gap-2.5 min-w-0">
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-xs sm:text-sm font-medium text-zinc-300 truncate">Trade Account</span>
                <button
                  type="button"
                  onClick={() => setHideBalances((v) => !v)}
                  aria-label={hideBalances ? 'Show balances' : 'Hide balances'}
                  className="text-zinc-400 hover:text-white transition-colors shrink-0 p-0.5"
                >
                  {hideBalances ? <EyeOff className="w-3.5 h-3.5 sm:w-4 sm:h-4" /> : <Eye className="w-3.5 h-3.5 sm:w-4 sm:h-4" />}
                </button>
              </div>
              {phantom.tradeWalletConfigured && (
                <button
                  type="button"
                  onClick={() => void phantom.refreshTradeBalance()}
                  disabled={phantom.tradeBalanceLoading}
                  title="Refresh on-chain Trade Wallet"
                  className="text-[11px] font-mono-tabular text-[#22C55E] hover:text-white inline-flex items-center gap-1 shrink-0"
                >
                  <RefreshCw className={`w-3 h-3 ${phantom.tradeBalanceLoading ? 'animate-spin' : ''}`} />
                  <span className="hidden sm:inline">{phantom.tradeShortAddress}</span>
                </button>
              )}
            </div>

            <Link to="/trade" className="group flex items-center gap-1 min-w-0">
              {walletLoading ? (
                <SkeletonBox className="h-7 sm:h-9 w-28" />
              ) : (
                <span
                  className={`text-xl sm:text-3xl font-bold font-mono-tabular truncate ${
                    tradeAccountBalance >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                  }`}
                >
                  {hideBalances ? '••••••' : formatUsd(tradeAccountBalance)}
                </span>
              )}
              <ChevronRight className="w-4 h-4 sm:w-5 sm:h-5 text-zinc-400 group-hover:text-[#22C55E] transition-colors shrink-0" />
            </Link>

            <div className="pt-2 border-t border-[#23232F] flex items-center justify-between gap-1.5 text-[11px] sm:text-xs">
              <span className="text-zinc-400 truncate">On-Chain Wallet</span>
              <span className="font-mono-tabular font-semibold text-[#22C55E] shrink-0">
                {hideBalances
                  ? '••••'
                  : phantom.tradeWalletConfigured
                    ? phantom.tradeSolBalance !== null
                      ? formatUsd(phantom.tradeWalletUsdBalance)
                      : '...'
                    : '—'}
              </span>
            </div>
          </div>
        </div>

        {/* Centered Transfer Bar Under & Between the Two Cards */}
        <div className="rounded-2xl bg-[#14141B] border border-[#23232F] px-3.5 py-2.5 sm:px-4 sm:py-3 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0 text-xs text-zinc-300">
            <Wallet className="w-4 h-4 text-[#AB9FF2] shrink-0" />
            <span className="truncate">
              {phantom.connected
                ? `Phantom ${phantom.shortAddress} · ${phantom.solBalance !== null ? `${phantom.solBalance.toFixed(4)} SOL` : '...'}`
                : 'Connect Phantom to move funds from Main to Trade'}
            </span>
          </div>

          <div className="flex items-center gap-3 ml-auto">
            <button
              type="button"
              onClick={handleOpenTransferModal}
              className="min-h-[38px] px-4 rounded-xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] text-xs font-bold inline-flex items-center gap-1.5 transition-colors shrink-0"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              <span>Move Main → Trade</span>
            </button>
            <Link
              to="/transactions"
              className="text-xs font-semibold text-zinc-300 hover:text-white inline-flex items-center gap-0.5 shrink-0"
            >
              <span>Transactions</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>

        {phantom.error && (
          <div className="text-xs text-red-400 px-1">{phantom.error}</div>
        )}
      </div>

      {/* Main -> Trade Transfer Pop-up Modal */}
      {transferModalOpen && (
        <div
          onClick={() => !phantom.transferring && setTransferModalOpen(false)}
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-none"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleProceedTransfer(e)}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#14141B] border border-[#23232F] p-5 pb-safe space-y-4 max-h-[90dvh] overflow-y-auto ios-scroll"
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-semibold text-[#AB9FF2]">Phantom Real Transfer</div>
                <h2 className="text-lg font-bold text-white">Move Main → Trade Account</h2>
              </div>
              <button
                type="button"
                disabled={phantom.transferring}
                onClick={() => setTransferModalOpen(false)}
                aria-label="Close transfer modal"
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl bg-[#1C1C26] text-zinc-400 hover:text-white disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Account Summary Strip */}
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3">
                <div className="text-zinc-400">Main (Phantom)</div>
                <div className="text-sm font-bold font-mono-tabular text-white mt-0.5">
                  {formatUsd(effectiveMainBalance)}
                </div>
                <div className="text-[10px] font-mono-tabular text-[#AB9FF2]">
                  {phantom.connected && phantom.solBalance !== null
                    ? `${phantom.solBalance.toFixed(4)} SOL`
                    : 'Not connected'}
                </div>
              </div>
              <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3">
                <div className="text-zinc-400">Trade Account</div>
                <div className="text-sm font-bold font-mono-tabular text-[#22C55E] mt-0.5">
                  {formatUsd(tradeAccountBalance)}
                </div>
                <div className="text-[10px] font-mono-tabular text-zinc-400">
                  Real Wallet: {phantom.tradeSolBalance !== null ? formatUsd(phantom.tradeWalletUsdBalance) : '—'}
                </div>
              </div>
            </div>

            {/* Amount Input */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <label className="text-xs font-medium text-zinc-300">
                    Amount ({transferUnit === 'usd' ? 'USD' : 'SOL'})
                  </label>
                  <div className="inline-flex rounded-xl bg-[#1C1C26] border border-[#2C2C3D] p-0.5">
                    {(['usd', 'sol'] as const).map((unit) => (
                      <button
                        key={unit}
                        type="button"
                        onClick={() => setTransferUnit(unit)}
                        className={`px-2.5 py-0.5 rounded-lg text-[11px] font-bold uppercase transition-colors ${
                          transferUnit === unit
                            ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                            : 'text-zinc-400 hover:text-white'
                        }`}
                      >
                        {unit}
                      </button>
                    ))}
                  </div>
                </div>
                {phantom.connected && phantom.solBalance !== null && (
                  <button
                    type="button"
                    onClick={() => {
                      const maxSol = Math.max(0, phantom.solBalance! - networkGasSol);
                      if (transferUnit === 'usd' && solUsdRate > 0) {
                        setTransferUsdInput((maxSol * solUsdRate).toFixed(2));
                      } else {
                        setTransferSolInput(maxSol > 0 ? maxSol.toFixed(6) : '0');
                      }
                    }}
                    className="text-[11px] font-mono-tabular text-[#AB9FF2] hover:underline"
                  >
                    Max: {formatUsd(phantom.phantomUsdBalance)}
                  </button>
                )}
              </div>

              {transferUnit === 'usd' ? (
                <input
                  type="number"
                  step="0.01"
                  min="1"
                  value={transferUsdInput}
                  onChange={(e) => setTransferUsdInput(e.target.value)}
                  placeholder="100.00"
                  className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white font-mono-tabular focus:outline-none focus:border-[#AB9FF2]"
                  required
                />
              ) : (
                <input
                  type="number"
                  step="any"
                  min="0.0001"
                  value={transferSolInput}
                  onChange={(e) => setTransferSolInput(e.target.value)}
                  placeholder="1.00"
                  className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white font-mono-tabular focus:outline-none focus:border-[#AB9FF2]"
                  required
                />
              )}

              <div className="flex flex-wrap gap-1.5">
                {(transferUnit === 'usd' ? ['50', '100', '200', '500'] : ['0.1', '0.5', '1', '2']).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() =>
                      transferUnit === 'usd' ? setTransferUsdInput(preset) : setTransferSolInput(preset)
                    }
                    className="px-3 py-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-mono-tabular text-zinc-300"
                  >
                    {transferUnit === 'usd' ? `$${preset}` : `${preset} SOL`}
                  </button>
                ))}
              </div>
            </div>

            {/* Gas Fee & Deduction Calculation Box */}
            <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3.5 space-y-1.5 text-xs">
              <div className="flex justify-between font-mono-tabular">
                <span className="text-zinc-400">Transfer to Trade Account</span>
                <span className="text-[#22C55E] font-bold">
                  +{formatUsd(modalTransferCalc.usdAmt)} ({modalTransferCalc.solAmt.toFixed(4)} SOL)
                </span>
              </div>
              <div className="flex justify-between font-mono-tabular">
                <span className="text-zinc-400">Gas Fee (deducted from Main)</span>
                <span className="text-amber-300 font-semibold">
                  {networkGasSol.toFixed(6)} SOL ({solUsdRate > 0 ? `$${networkGasUsd.toFixed(4)}` : '—'})
                </span>
              </div>
              <div className="flex justify-between font-mono-tabular pt-1.5 border-t border-[#2C2C3D]">
                <span className="text-zinc-200 font-semibold">Total Deducted from Main</span>
                <span className="text-white font-bold">
                  {modalTransferCalc.totalSolDeducted.toFixed(6)} SOL ({formatUsd(modalTransferCalc.totalUsdDeducted)})
                </span>
              </div>
            </div>

            {phantom.error && (
              <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-200">
                {phantom.error}
              </div>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                disabled={phantom.transferring}
                onClick={() => setTransferModalOpen(false)}
                className="flex-1 min-h-[44px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-zinc-300 disabled:opacity-50"
              >
                Cancel
              </button>
              {!phantom.connected ? (
                <button
                  type="button"
                  disabled={phantom.connecting}
                  onClick={() => void phantom.connect('/')}
                  className="flex-1 min-h-[44px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] text-xs font-bold disabled:opacity-50"
                >
                  {phantom.connecting ? 'Connecting...' : 'Connect Phantom'}
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={
                    phantom.transferring ||
                    !phantom.tradeWalletConfigured ||
                    settings.maintenanceMode ||
                    modalTransferCalc.solAmt <= 0
                  }
                  className="flex-1 min-h-[44px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] text-xs font-bold disabled:opacity-50"
                >
                  {phantom.transferring ? 'Confirming...' : 'Proceed'}
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {/* Prominent Wallet & Trading Action Grid (No hidden horizontal scroll) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <Link
          to="/wallet?tab=deposit"
          className="rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] p-3.5 flex items-center gap-3 transition-colors shadow-lg shadow-[#AB9FF2]/10"
        >
          <div className="w-9 h-9 rounded-xl bg-[#0B0B0F]/15 flex items-center justify-center shrink-0">
            <ArrowDownToLine className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold leading-tight">Deposit</div>
            <div className="text-[11px] opacity-80 truncate">Phantom SOL / BTC</div>
          </div>
        </Link>

        <Link
          to="/wallet?tab=transfer"
          className="rounded-2xl bg-[#14141B] border border-[#23232F] hover:border-[#AB9FF2]/60 hover:bg-[#1C1C26] text-white p-3.5 flex items-center gap-3 transition-colors"
        >
          <div className="w-9 h-9 rounded-xl bg-[#AB9FF2]/15 text-[#AB9FF2] flex items-center justify-center shrink-0">
            <Send className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold leading-tight">Send</div>
            <div className="text-[11px] text-zinc-400 truncate">To @username</div>
          </div>
        </Link>

        <Link
          to="/wallet?tab=receive"
          className="rounded-2xl bg-[#14141B] border border-[#23232F] hover:border-[#AB9FF2]/60 hover:bg-[#1C1C26] text-white p-3.5 flex items-center gap-3 transition-colors"
        >
          <div className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-400 flex items-center justify-center shrink-0">
            <ArrowDownLeft className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold leading-tight">Receive</div>
            <div className="text-[11px] text-zinc-400 truncate">Share handle</div>
          </div>
        </Link>

        <Link
          to="/wallet?tab=withdraw"
          className="rounded-2xl bg-[#14141B] border border-[#23232F] hover:border-[#AB9FF2]/60 hover:bg-[#1C1C26] text-white p-3.5 flex items-center gap-3 transition-colors"
        >
          <div className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-400 flex items-center justify-center shrink-0">
            <ArrowUpFromLine className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold leading-tight">Withdraw</div>
            <div className="text-[11px] text-zinc-400 truncate">Cash out</div>
          </div>
        </Link>

        <Link
          to="/wallet?tab=profit"
          className="rounded-2xl bg-[#14141B] border border-[#23232F] hover:border-[#AB9FF2]/60 hover:bg-[#1C1C26] text-white p-3.5 flex items-center gap-3 transition-colors"
        >
          <div className="w-9 h-9 rounded-xl bg-purple-500/15 text-purple-300 flex items-center justify-center shrink-0">
            <ArrowLeftRight className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold leading-tight">Swap</div>
            <div className="text-[11px] text-zinc-400 truncate">Profit &harr; Main</div>
          </div>
        </Link>

        <Link
          to="/trade"
          className="rounded-2xl bg-[#14141B] border border-[#22C55E]/35 hover:border-[#22C55E] hover:bg-[#1C1C26] text-white p-3.5 flex items-center gap-3 transition-colors"
        >
          <div className="w-9 h-9 rounded-xl bg-[#22C55E]/15 text-[#22C55E] flex items-center justify-center shrink-0">
            <CandlestickChart className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold leading-tight">Trade Now</div>
            <div className="text-[11px] text-[#4ADE80] truncate">Live markets</div>
          </div>
        </Link>
      </div>

      {/* Main Split: Watchlist & Latest Signals */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="lg:col-span-2 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold tracking-tight">Live Watchlist</h2>
            <Link to="/markets" className="text-xs font-semibold text-[#AB9FF2] hover:underline">
              View all markets
            </Link>
          </div>

          <div className="rounded-3xl bg-[#14141B] border border-[#23232F] divide-y divide-[#23232F]">
            {watchlistCoins.map((c) => {
              const ticker = getTicker(c.id);
              const price = ticker?.price ?? c.basePrice;
              const chg = ticker?.change24h ?? c.change24h;
              const up = chg >= 0;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => navigate(`/trade?coin=${c.id}`)}
                  className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-[#1C1C26]/70 transition-colors text-left first:rounded-t-3xl last:rounded-b-3xl"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <CoinBadge coin={c.symbol} color={c.badgeColor} />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-white truncate">{c.symbol}</div>
                      <div className="text-xs text-zinc-400 truncate">
                        {c.name} · {c.maxLeverage}x
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-sm font-bold font-mono-tabular text-white">
                      ${formatPrice(price, c.decimals)}
                    </div>
                    <div
                      className={`text-xs font-mono-tabular flex items-center justify-end gap-1 ${
                        up ? 'text-[#22C55E]' : 'text-[#EF4444]'
                      }`}
                    >
                      {up ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                      <span>
                        {up ? '+' : ''}
                        {chg.toFixed(2)}%
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold tracking-tight">Recent Signals</h2>
            <Link to="/signals" className="text-xs font-semibold text-[#AB9FF2] hover:underline">
              All signals
            </Link>
          </div>

          <div className="space-y-3">
            {signals.length === 0 ? (
              <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-6 text-center space-y-2">
                <Radio className="w-6 h-6 text-[#AB9FF2] mx-auto" />
                <div className="text-sm font-semibold">No recent signals yet</div>
                <p className="text-xs text-zinc-400">
                  Join a trading community desk to receive live setups from room admins.
                </p>
                <Link
                  to="/communities"
                  className="inline-flex min-h-[40px] items-center justify-center px-4 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-semibold mt-1"
                >
                  Browse Communities
                </Link>
              </div>
            ) : (
              signals.map((sig) => (
                <SignalCard
                  key={sig.id}
                  signal={sig}
                  participant={participantBySignal[sig.id] || null}
                  compact
                />
              ))
            )}
          </div>
        </section>
      </div>

      <p className="text-[11px] text-zinc-500 text-center pt-2">
        Normal market orders execute on live price feeds, while community signals run timed desk trades.
      </p>
    </div>
  );
};
