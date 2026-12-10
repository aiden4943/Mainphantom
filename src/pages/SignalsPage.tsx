import React, { useEffect, useMemo, useState } from 'react';
import { Radio } from 'lucide-react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { Link } from 'react-router-dom';
import { SignalCard } from '../components/SignalCard';
import { ListSkeleton } from '../components/Skeleton';
import { useAuth } from '../hooks/useAuth';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { isSignalExpired } from '../lib/signalScenario';
import type { PositionRecord, SignalData, SignalParticipant } from '../types';

export const SignalsPage: React.FC = () => {
  const { user, memberships } = useAuth();

  const [signals, setSignals] = useState<SignalData[]>([]);
  const [participantBySignal, setParticipantBySignal] = useState<Record<string, SignalParticipant>>({});
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | 'active' | 'joined' | 'buy' | 'sell'>('all');

  useEffect(() => {
    const unsub = onSnapshot(
      query(collection(db, 'signals'), orderBy('createdAt', 'desc'), limit(60)),
      (snap) => {
        setSignals(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SignalData, 'id'>) })));
        setLoading(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'signals/page');
        setLoading(false);
      }
    );
    return unsub;
  }, []);

  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(
      query(collection(db, 'positions'), where('uid', '==', user.uid), limit(100)),
      (snap) => {
        const next: Record<string, SignalParticipant> = {};
        snap.forEach((d) => {
          const p = d.data() as PositionRecord;
          if (!p.signalId) return;
          next[p.signalId] = {
            uid: p.uid,
            username: p.username,
            signalId: p.signalId,
            positionId: d.id,
            stakeUsd: Number(p.marginUsed || 0),
            side: p.side,
            entryPrice: Number(p.entryPrice || 0),
            settled: p.status !== 'open',
            pnl: Number(p.realizedPnl ?? p.lastSettledPnl ?? 0),
          };
        });
        setParticipantBySignal(next);
      }
    );
    return unsub;
  }, [user]);

  const filtered = useMemo(() => {
    return signals.filter((s) => {
      if (filter === 'active') return !isSignalExpired(s);
      if (filter === 'joined') {
        const mem = memberships[s.communityId];
        return mem?.status === 'approved' || mem?.status === 'muted' || Boolean(participantBySignal[s.id]);
      }
      if (filter === 'buy' || filter === 'sell') return s.direction === filter;
      return true;
    });
  }, [signals, filter, memberships, participantBySignal]);

  return (
    <div className="max-w-6xl mx-auto p-4 lg:p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Trading Signals</h1>
          <p className="text-sm text-zinc-400">
            Timed trading signals from community desks · Main Balance required to enter
          </p>
        </div>
        <Link
          to="/how-it-works"
          className="text-xs font-semibold text-[#AB9FF2] hover:underline self-start sm:self-auto"
        >
          How signals work &rarr;
        </Link>
      </div>

      <div className="flex items-center gap-2 scroll-x-fade">
        {[
          { id: 'all', label: 'All Signals' },
          { id: 'active', label: 'Active Now' },
          { id: 'joined', label: 'Joined Desks' },
          { id: 'buy', label: 'Buy / Long' },
          { id: 'sell', label: 'Sell / Short' },
        ].map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilter(f.id as typeof filter)}
            className={`min-h-[40px] px-4 rounded-2xl text-xs font-semibold whitespace-nowrap shrink-0 ${
              filter === f.id
                ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                : 'bg-[#14141B] border border-[#23232F] text-zinc-300'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {loading ? (
        <ListSkeleton rows={4} />
      ) : filtered.length === 0 ? (
        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-10 text-center space-y-2">
          <Radio className="w-7 h-7 text-[#AB9FF2] mx-auto" />
          <div className="text-base font-bold">No signals posted yet</div>
          <p className="text-xs text-zinc-400">When room admins drop timed signals, they appear here live.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((sig) => (
            <SignalCard
              key={sig.id}
              signal={sig}
              participant={participantBySignal[sig.id] || null}
            />
          ))}
        </div>
      )}
    </div>
  );
};
