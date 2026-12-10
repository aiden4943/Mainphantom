import React, { useEffect, useState } from 'react';
import { Award, Settings, ShieldCheck, TrendingUp, Wallet } from 'lucide-react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { Link } from 'react-router-dom';
import { UserAvatar } from '../components/Avatar';
import { SkeletonBox } from '../components/Skeleton';
import { useAuth } from '../hooks/useAuth';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatDateTime, formatPrice, formatSignedUsd, formatUsd } from '../lib/format';
import type { TradeRecord } from '../types';

export const ProfilePage: React.FC = () => {
  const { user, profile, wallet, walletLoading, memberships } = useAuth();
  const [recentTrades, setRecentTrades] = useState<TradeRecord[]>([]);
  const [loadingTrades, setLoadingTrades] = useState(true);

  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(
      query(
        collection(db, 'trades'),
        where('uid', '==', user.uid),
        orderBy('closedAt', 'desc'),
        limit(12)
      ),
      (snap) => {
        setRecentTrades(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<TradeRecord, 'id'>) })));
        setLoadingTrades(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'trades/profile');
        setLoadingTrades(false);
      }
    );
    return unsub;
  }, [user]);

  const stats = profile?.stats || { totalTrades: 0, winningTrades: 0, totalProfit: 0, bestTrade: 0 };
  const winRate = stats.totalTrades > 0 ? Math.round((stats.winningTrades / stats.totalTrades) * 100) : 0;
  const approvedRooms = Object.values(memberships).filter((m) => m.status === 'approved').length;

  return (
    <div className="max-w-4xl mx-auto p-4 lg:p-6 space-y-6">
      {/* Header Card */}
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <UserAvatar
            src={profile?.avatar}
            name={profile?.displayName || profile?.username || 'Trader'}
            size="lg"
            color="#AB9FF2"
          />
          <div className="min-w-0 space-y-1">
            <h1 className="text-xl font-bold truncate">
              {profile?.displayName || `@${profile?.username || 'trader'}`}
            </h1>
            <div className="text-sm text-zinc-400 truncate">
              @{profile?.username || 'trader'} · {approvedRooms} active communities
            </div>
            {profile?.bio && (
              <p className="text-xs text-zinc-300 max-w-lg">{profile.bio}</p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/kyc"
            className="min-h-[40px] px-3.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold flex items-center gap-1.5 hover:border-[#AB9FF2]"
          >
            <ShieldCheck className="w-4 h-4 text-[#22C55E]" />
            <span>KYC: {profile?.kycStatus || 'none'}</span>
          </Link>
          <Link
            to="/settings"
            className="min-h-[40px] px-3.5 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold flex items-center gap-1.5"
          >
            <Settings className="w-4 h-4" />
            <span>Edit Profile</span>
          </Link>
        </div>
      </div>

      {/* Stats Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
          <div className="text-xs text-zinc-400 flex items-center gap-1.5">
            <Wallet className="w-3.5 h-3.5 text-[#AB9FF2]" />
            <span>Total Equity</span>
          </div>
          {walletLoading ? (
            <SkeletonBox className="h-6 w-24 mt-2" />
          ) : (
            <div className="text-xl font-bold font-mono-tabular mt-1">
              {formatUsd((wallet?.mainBalance || 0) + (wallet?.tradeProfitBalance || 0))}
            </div>
          )}
        </div>

        <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
          <div className="text-xs text-zinc-400 flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5 text-[#22C55E]" />
            <span>Net Realized PnL</span>
          </div>
          <div
            className={`text-xl font-bold font-mono-tabular mt-1 ${
              stats.totalProfit >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
            }`}
          >
            {formatSignedUsd(stats.totalProfit)}
          </div>
        </div>

        <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
          <div className="text-xs text-zinc-400">Win Rate</div>
          <div className="text-xl font-bold font-mono-tabular mt-1">{winRate}%</div>
          <div className="text-[11px] text-zinc-500 font-mono-tabular">
            {stats.winningTrades}/{stats.totalTrades} wins
          </div>
        </div>

        <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
          <div className="text-xs text-zinc-400 flex items-center gap-1.5">
            <Award className="w-3.5 h-3.5 text-amber-400" />
            <span>Best Trade</span>
          </div>
          <div className="text-xl font-bold font-mono-tabular text-[#22C55E] mt-1">
            {formatSignedUsd(stats.bestTrade)}
          </div>
        </div>
      </div>

      {/* Recent Trades */}
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">Recent Closed Trades</h2>
          <Link to="/positions" className="text-xs font-semibold text-[#AB9FF2] hover:underline">
            View All
          </Link>
        </div>

        {loadingTrades ? (
          <div className="space-y-2">
            <SkeletonBox className="h-14 w-full rounded-2xl" />
            <SkeletonBox className="h-14 w-full rounded-2xl" />
          </div>
        ) : recentTrades.length === 0 ? (
          <div className="rounded-2xl bg-[#1C1C26]/50 p-6 text-center text-sm text-zinc-400">
            No closed trades yet. Open your first position from the Trade terminal.
          </div>
        ) : (
          <div className="space-y-2">
            {recentTrades.map((t) => (
              <div
                key={t.id}
                className="rounded-2xl bg-[#1C1C26] px-4 py-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold flex items-center gap-2">
                    <span className={t.side === 'buy' ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                      {t.side.toUpperCase()}
                    </span>
                    <span>{t.symbol}</span>
                    <span className="text-xs font-mono-tabular text-zinc-400">{t.leverage}x</span>
                  </div>
                  <div className="text-[11px] font-mono-tabular text-zinc-400">
                    Entry ${formatPrice(t.entryPrice)} → Exit ${formatPrice(t.exitPrice)} ·{' '}
                    {formatDateTime(t.closedAt)}
                  </div>
                </div>

                <div
                  className={`text-sm font-bold font-mono-tabular shrink-0 ${
                    t.pnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                  }`}
                >
                  {formatSignedUsd(t.pnl)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
