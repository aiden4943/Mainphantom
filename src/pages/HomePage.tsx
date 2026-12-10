import React, { useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  CandlestickChart,
  ChevronRight,
  MessageSquare,
  Radio,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { Link, useNavigate } from 'react-router-dom';
import { CoinBadge } from '../components/Avatar';
import { SignalCard } from '../components/SignalCard';
import { SkeletonBox } from '../components/Skeleton';
import { useAuth } from '../hooks/useAuth';
import { useMarketPrices } from '../hooks/useMarketPrices';
import { formatPrice, formatSignedUsd, formatUsd } from '../lib/format';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import type { PositionRecord, SignalData, SignalParticipant } from '../types';

export const HomePage: React.FC = () => {
  const { user, profile, wallet, walletLoading, isAnyAdmin, memberships } = useAuth();
  const { coins, getPrice, getTicker } = useMarketPrices();
  const navigate = useNavigate();

  const [positions, setPositions] = useState<PositionRecord[]>([]);
  const [participantBySignal, setParticipantBySignal] = useState<Record<string, SignalParticipant>>({});
  const [signals, setSignals] = useState<SignalData[]>([]);

  useEffect(() => {
    if (!user) return;
    const unsubPos = onSnapshot(
      query(
        collection(db, 'positions'),
        where('uid', '==', user.uid),
        limit(80)
      ),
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

  const openPnl = positions.reduce((sum, p) => {
    if (p.status !== 'open') return sum;
    const price = getPrice(p.coinId) || p.entryPrice;
    const pct = p.side === 'buy' ? (price - p.entryPrice) / p.entryPrice : (p.entryPrice - price) / p.entryPrice;
    return sum + p.sizeUsd * pct;
  }, 0);

  const totalEquity = (wallet?.mainBalance ?? 0) + (wallet?.tradeProfitBalance ?? 0) + openPnl;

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

        {isAnyAdmin && (
          <Link
            to="/admin"
            className="min-h-[42px] px-4 rounded-2xl bg-[#AB9FF2] text-[#0B0B0F] font-semibold text-xs sm:text-sm flex items-center gap-2 hover:bg-[#9687EB] transition-colors whitespace-nowrap shrink-0"
          >
            <ShieldAlert className="w-4 h-4" />
            <span>Switch to Admin Panel</span>
          </Link>
        )}
      </div>

      {/* Portfolio Balance Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-2">
          <div className="text-xs font-medium text-zinc-400">Main Balance</div>
          {walletLoading ? (
            <SkeletonBox className="h-9 w-36" />
          ) : (
            <div className="text-2xl sm:text-3xl font-bold font-mono-tabular text-white">
              {formatUsd(wallet?.mainBalance ?? 0)}
            </div>
          )}
          <div className="text-xs text-zinc-500">Available for margin &amp; transfers</div>
        </div>

        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-2">
          <div className="text-xs font-medium text-zinc-400">Trade Profit Balance</div>
          {walletLoading ? (
            <SkeletonBox className="h-9 w-36" />
          ) : (
            <div
              className={`text-2xl sm:text-3xl font-bold font-mono-tabular ${
                (wallet?.tradeProfitBalance ?? 0) >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
              }`}
            >
              {formatUsd(wallet?.tradeProfitBalance ?? 0)}
            </div>
          )}
          <div className="text-xs text-zinc-500">Settled profit &amp; loss · swap to Main Balance</div>
        </div>

        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-2">
          <div className="text-xs font-medium text-zinc-400">Unrealized Open P&amp;L</div>
          <div
            className={`text-2xl sm:text-3xl font-bold font-mono-tabular ${
              openPnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
            }`}
          >
            {formatSignedUsd(openPnl)}
          </div>
          <Link to="/positions" className="inline-flex items-center gap-1 text-xs text-[#AB9FF2] font-medium hover:underline">
            <span>Manage {positions.length} positions</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      </div>

      {/* Horizontal Quick Actions (Scrollable with Fade) */}
      <div className="flex items-center gap-2.5 scroll-x-fade pb-1">
        <Link
          to="/wallet?tab=deposit"
          className="min-h-[44px] px-4 rounded-2xl bg-[#AB9FF2] text-[#0B0B0F] font-semibold text-sm flex items-center gap-2 whitespace-nowrap shrink-0"
        >
          <ArrowDownToLine className="w-4 h-4" />
          <span>Top Up</span>
        </Link>
        <Link
          to="/wallet?tab=withdraw"
          className="min-h-[44px] px-4 rounded-2xl bg-[#14141B] border border-[#23232F] text-white font-medium text-sm flex items-center gap-2 hover:bg-[#1C1C26] whitespace-nowrap shrink-0"
        >
          <ArrowUpFromLine className="w-4 h-4 text-zinc-300" />
          <span>Withdraw</span>
        </Link>
        <Link
          to="/wallet?tab=transfer"
          className="min-h-[44px] px-4 rounded-2xl bg-[#14141B] border border-[#23232F] text-white font-medium text-sm flex items-center gap-2 hover:bg-[#1C1C26] whitespace-nowrap shrink-0"
        >
          <ArrowLeftRight className="w-4 h-4 text-zinc-300" />
          <span>Transfer</span>
        </Link>
        <Link
          to="/trade"
          className="min-h-[44px] px-4 rounded-2xl bg-[#14141B] border border-[#23232F] text-white font-medium text-sm flex items-center gap-2 hover:bg-[#1C1C26] whitespace-nowrap shrink-0"
        >
          <CandlestickChart className="w-4 h-4 text-[#22C55E]" />
          <span>Trade Now</span>
        </Link>
        <Link
          to="/communities"
          className="min-h-[44px] px-4 rounded-2xl bg-[#14141B] border border-[#23232F] text-white font-medium text-sm flex items-center gap-2 hover:bg-[#1C1C26] whitespace-nowrap shrink-0"
        >
          <MessageSquare className="w-4 h-4 text-[#AB9FF2]" />
          <span>Communities</span>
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
