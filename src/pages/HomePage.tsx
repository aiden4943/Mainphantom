import React, { useEffect, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  CandlestickChart,
  MessageSquare,
  Radio,
  RefreshCw,
  Send,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { Link, useNavigate } from 'react-router-dom';
import { CoinBadge } from '../components/Avatar';
import { SignalCard } from '../components/SignalCard';
import { SkeletonBox } from '../components/Skeleton';
import { useAuth } from '../hooks/useAuth';
import { useMarketPrices } from '../hooks/useMarketPrices';
import { usePhantomWallet } from '../hooks/usePhantomWallet';
import { formatPrice, formatUsd } from '../lib/format';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import type { PositionRecord, SignalData, SignalParticipant } from '../types';

export const HomePage: React.FC = () => {
  const { user, profile, wallet, walletLoading, isAnyAdmin, memberships } = useAuth();
  const { coins, getTicker } = useMarketPrices();
  const phantom = usePhantomWallet();
  const navigate = useNavigate();

  const [positions, setPositions] = useState<PositionRecord[]>([]);
  const [participantBySignal, setParticipantBySignal] = useState<Record<string, SignalParticipant>>({});
  const [signals, setSignals] = useState<SignalData[]>([]);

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

    const unsubSig = onSnapshot(
      query(collection(db, 'signals'), orderBy('createdAt', 'desc'), limit(4)),
      (snap) => {
        setSignals(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SignalData, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'signals/home')
    );

    return () => {
      unsubPos();
      unsubSig();
    };
  }, [user]);

  const watchlistIds = profile?.watchlist?.length ? profile.watchlist : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD'];
  const watchlistCoins = coins.filter((c) => watchlistIds.includes(c.id)).slice(0, 6);
  const pulseCoins = coins.slice(0, 8);
  const joinedCount = Object.values(memberships).filter((m) => m.status === 'approved').length;

  const effectiveMainBalance = Number(((wallet?.mainBalance ?? 0) + phantom.phantomUsdBalance).toFixed(2));
  const totalEquity = Number((effectiveMainBalance + (wallet?.tradeProfitBalance ?? 0)).toFixed(2));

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
            Welcome back, @{profile?.username || 'trader'}
          </h1>
          <p className="text-xs sm:text-sm text-zinc-400 font-mono-tabular">
            Net Equity {walletLoading ? '...' : formatUsd(totalEquity)} · {joinedCount} active desks ·{' '}
            {positions.length} active orders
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

      {/* Portfolio Balance Cards (Main Balance + Trade Profit Balance) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 flex flex-col justify-between gap-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-400">Main Balance</span>
              <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-[#AB9FF2]/15 text-[#AB9FF2]">
                Deposits &amp; Transfers
              </span>
            </div>
            {walletLoading ? (
              <SkeletonBox className="h-9 w-40" />
            ) : (
              <div className="text-3xl sm:text-4xl font-bold font-mono-tabular text-white">
                {formatUsd(effectiveMainBalance)}
              </div>
            )}
          </div>
          <div className="text-xs text-zinc-500">
            {phantom.connected && (wallet?.mainBalance ?? 0) > 0
              ? `Phantom ${formatUsd(phantom.phantomUsdBalance)} · App Main ${formatUsd(wallet?.mainBalance ?? 0)}`
              : phantom.connected
                ? 'Synced live from your connected Phantom wallet'
                : 'Connect Phantom to display live balance & transfer to Trade Account'}
          </div>

          {/* Main Account Phantom Wallet Bar */}
          <div className="pt-2.5 mt-1 border-t border-[#23232F] flex flex-wrap items-center justify-between gap-2">
            {phantom.connected ? (
              <>
                <div className="flex items-center gap-2 min-w-0">
                  <Wallet className="w-3.5 h-3.5 text-[#AB9FF2] shrink-0" />
                  <span className="text-xs font-mono-tabular text-zinc-200">{phantom.shortAddress}</span>
                  <span className="text-xs font-bold font-mono-tabular text-[#AB9FF2]">
                    {phantom.solBalance !== null
                      ? `${phantom.solBalance.toFixed(4)} SOL (${formatUsd(phantom.phantomUsdBalance)})`
                      : '...'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void phantom.refreshBalance()}
                    disabled={phantom.balanceLoading}
                    className="min-h-[30px] px-2.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-[11px] font-semibold text-zinc-200 inline-flex items-center gap-1 disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3 h-3 ${phantom.balanceLoading ? 'animate-spin text-[#AB9FF2]' : ''}`} />
                    <span>Refresh</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void phantom.disconnect()}
                    className="min-h-[30px] px-2.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-red-500/40 text-[11px] font-semibold text-zinc-400 hover:text-red-300"
                  >
                    Disconnect
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                  <Wallet className="w-3.5 h-3.5 text-[#AB9FF2] shrink-0" />
                  <span>Main Account · Phantom</span>
                </div>
                <button
                  type="button"
                  onClick={() => void phantom.connect('/')}
                  disabled={phantom.connecting}
                  className="min-h-[32px] px-3 rounded-xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] text-xs font-bold disabled:opacity-60"
                >
                  {phantom.connecting ? 'Connecting...' : 'Connect Phantom'}
                </button>
              </>
            )}
          </div>
          {phantom.error && (
            <div className="text-[11px] text-red-400">{phantom.error}</div>
          )}
        </div>

        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 flex flex-col justify-between gap-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-zinc-400">Trade Account</span>
                <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-[#22C55E]/15 text-[#22C55E]">
                  Auto-Synced
                </span>
              </div>
              <Link
                to="/trade"
                className="text-xs font-semibold text-[#22C55E] hover:underline inline-flex items-center gap-1"
              >
                <CandlestickChart className="w-3.5 h-3.5" />
                <span>Open Terminal</span>
              </Link>
            </div>
            {walletLoading ? (
              <SkeletonBox className="h-9 w-40" />
            ) : (
              <div
                className={`text-3xl sm:text-4xl font-bold font-mono-tabular ${
                  (wallet?.tradeProfitBalance ?? 0) >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                }`}
              >
                {formatUsd(wallet?.tradeProfitBalance ?? 0)}
              </div>
            )}
          </div>
          <div className="text-xs text-zinc-500">
            Trading balance &amp; settled profits · real Trade Wallet stays untouched on app-only trades
          </div>

          {/* Trade Account On-Chain Wallet Bar (Read-Only RPC, No Manual Connect) */}
          <div className="pt-2.5 mt-1 border-t border-[#23232F] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Wallet className="w-3.5 h-3.5 text-[#22C55E] shrink-0" />
              <span className="text-xs font-mono-tabular text-zinc-200">
                {phantom.tradeWalletConfigured ? phantom.tradeShortAddress : 'Address Not Set'}
              </span>
              <span className="text-xs font-bold font-mono-tabular text-[#22C55E]">
                {phantom.tradeWalletConfigured
                  ? phantom.tradeSolBalance !== null
                    ? `${phantom.tradeSolBalance.toFixed(4)} SOL (${formatUsd(phantom.tradeWalletUsdBalance)})`
                    : '...'
                  : '—'}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {phantom.tradeWalletConfigured && (
                <button
                  type="button"
                  onClick={() => void phantom.refreshTradeBalance()}
                  disabled={phantom.tradeBalanceLoading}
                  className="min-h-[30px] px-2.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#22C55E] text-[11px] font-semibold text-zinc-200 inline-flex items-center gap-1 disabled:opacity-60"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${phantom.tradeBalanceLoading ? 'animate-spin text-[#22C55E]' : ''}`}
                  />
                  <span>Refresh</span>
                </button>
              )}
              <Link
                to="/wallet?tab=deposit"
                className="min-h-[30px] px-3 rounded-xl bg-[#22C55E] hover:bg-[#1EB355] text-[#0B0B0F] text-[11px] font-bold inline-flex items-center gap-1"
              >
                <ArrowDownToLine className="w-3 h-3" />
                <span>Transfer</span>
              </Link>
            </div>
          </div>
          {phantom.tradeBalanceError && (
            <div className="text-[11px] text-amber-300">{phantom.tradeBalanceError}</div>
          )}
        </div>
      </div>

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
