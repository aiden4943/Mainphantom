import React, { useEffect, useMemo, useState } from 'react';
import { Award, Check, Trophy, UserPlus } from 'lucide-react';
import { collection, doc, limit, onSnapshot, orderBy, query, serverTimestamp, updateDoc, where } from 'firebase/firestore';
import { UserAvatar } from '../components/Avatar';
import { SkeletonBox } from '../components/Skeleton';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatCompactNumber, formatSignedUsd } from '../lib/format';
import type { UserProfile } from '../types';

export const LeaderboardPage: React.FC = () => {
  const { user, profile } = useAuth();
  const { showToast } = useToast();
  const [traders, setTraders] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | 'following'>('all');
  const [updatingUid, setUpdatingUid] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(
      query(
        collection(db, 'users'),
        where('banned', '==', false),
        orderBy('stats.totalProfit', 'desc'),
        limit(50)
      ),
      (snap) => {
        setTraders(snap.docs.map((d) => d.data() as UserProfile));
        setLoading(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'users/leaderboard');
        setLoading(false);
      }
    );
    return unsub;
  }, [user]);

  const followingSet = useMemo(() => new Set(profile?.following || []), [profile?.following]);

  const displayedTraders = useMemo(() => {
    if (filter === 'following') {
      return traders.filter((t) => followingSet.has(t.uid));
    }
    return traders;
  }, [traders, filter, followingSet]);

  const toggleFollow = async (targetUid: string) => {
    if (!user || targetUid === user.uid) return;
    setUpdatingUid(targetUid);
    try {
      const current = profile?.following || [];
      const next = current.includes(targetUid)
        ? current.filter((id) => id !== targetUid)
        : [...current, targetUid].slice(0, 50);

      await updateDoc(doc(db, 'users', user.uid), {
        following: next,
        updatedAt: serverTimestamp(),
      });
    } catch {
      showToast('Could not update follow status right now.', 'error');
    } finally {
      setUpdatingUid(null);
    }
  };

  const renderRankBadge = (rank: number) => {
    if (rank === 1) {
      return (
        <div className="w-8 h-8 rounded-full bg-[#FBBF24] text-[#0B0B0F] font-extrabold text-xs flex items-center justify-center shadow-sm">
          1
        </div>
      );
    }
    if (rank === 2) {
      return (
        <div className="w-8 h-8 rounded-full bg-zinc-300 text-[#0B0B0F] font-extrabold text-xs flex items-center justify-center shadow-sm">
          2
        </div>
      );
    }
    if (rank === 3) {
      return (
        <div className="w-8 h-8 rounded-full bg-[#EA580C] text-white font-extrabold text-xs flex items-center justify-center shadow-sm">
          3
        </div>
      );
    }
    return (
      <span className="w-8 text-center text-sm font-mono-tabular text-zinc-400 font-semibold">
        {rank}
      </span>
    );
  };

  return (
    <div className="max-w-3xl mx-auto p-4 lg:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Trophy className="w-6 h-6 text-[#AB9FF2]" />
            <h1 className="text-2xl font-bold tracking-tight">Follow Top Traders</h1>
          </div>
          <p className="text-sm text-zinc-400">
            Get trade insights and track realized performance across active desks.
          </p>
        </div>

        <div className="flex items-center gap-1.5 rounded-2xl bg-[#14141B] border border-[#23232F] p-1">
          <button
            type="button"
            onClick={() => setFilter('all')}
            className={`min-h-[36px] px-3.5 rounded-xl text-xs font-semibold transition-colors ${
              filter === 'all' ? 'bg-[#AB9FF2] text-[#0B0B0F]' : 'text-zinc-400 hover:text-white'
            }`}
          >
            All Traders
          </button>
          <button
            type="button"
            onClick={() => setFilter('following')}
            className={`min-h-[36px] px-3.5 rounded-xl text-xs font-semibold transition-colors ${
              filter === 'following'
                ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            Following ({followingSet.size})
          </button>
        </div>
      </div>

      {loading ? (
        <div className="space-y-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <SkeletonBox key={i} className="h-18 w-full rounded-2xl" />
          ))}
        </div>
      ) : displayedTraders.length === 0 ? (
        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-10 text-center space-y-2">
          <Award className="w-9 h-9 text-zinc-500 mx-auto" />
          <div className="text-sm font-semibold text-zinc-200">
            {filter === 'following' ? 'You are not following anyone yet' : 'No ranked traders yet'}
          </div>
          <p className="text-xs text-zinc-400">
            Follow top-performing desks from the leaderboard to track their execution stats.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {displayedTraders.map((trader, index) => {
            const rank = index + 1;
            const profit = Number(trader.stats?.totalProfit || 0);
            const totalTrades = Number(trader.stats?.totalTrades || 0);
            const wins = Number(trader.stats?.winningTrades || 0);
            const winRate = totalTrades > 0 ? Math.round((wins / totalTrades) * 100) : 0;
            const isFollowing = followingSet.has(trader.uid);
            const isSelf = trader.uid === user?.uid;

            return (
              <div
                key={trader.uid}
                className="rounded-2xl bg-[#14141B] border border-[#23232F] px-4 py-3.5 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  {renderRankBadge(rank)}
                  <UserAvatar
                    src={trader.avatar}
                    name={trader.displayName || trader.username}
                    color={rank === 1 ? '#F7931A' : rank === 2 ? '#22C55E' : '#AB9FF2'}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold text-white truncate">
                      @{trader.username}
                      {isSelf && <span className="text-xs text-[#AB9FF2] ml-1.5">(You)</span>}
                    </div>
                    <div className="flex items-center gap-2 text-xs font-mono-tabular">
                      <span className={profit >= 0 ? 'text-[#22C55E] font-semibold' : 'text-[#EF4444] font-semibold'}>
                        {Math.abs(profit) >= 1000
                          ? `${profit >= 0 ? '+' : '-'}$${formatCompactNumber(Math.abs(profit))}`
                          : formatSignedUsd(profit)}
                      </span>
                      <span className="text-zinc-500">·</span>
                      <span className="text-zinc-400">
                        {totalTrades} trades ({winRate}% win)
                      </span>
                    </div>
                  </div>
                </div>

                {!isSelf && (
                  <button
                    type="button"
                    disabled={updatingUid === trader.uid}
                    onClick={() => void toggleFollow(trader.uid)}
                    className={`min-h-[38px] px-4 rounded-full text-xs font-bold flex items-center gap-1.5 transition-colors shrink-0 ${
                      isFollowing
                        ? 'bg-[#1C1C26] border border-[#2C2C3D] text-zinc-200 hover:border-red-400/40'
                        : 'bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F]'
                    }`}
                  >
                    {isFollowing ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Following</span>
                      </>
                    ) : (
                      <>
                        <UserPlus className="w-3.5 h-3.5" />
                        <span>Follow</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
