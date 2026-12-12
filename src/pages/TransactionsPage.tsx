import React, { useEffect, useMemo, useState } from 'react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { ListSkeleton } from '../components/Skeleton';
import { useAuth } from '../hooks/useAuth';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatDateTime, formatSignedUsd, formatUsd } from '../lib/format';
import type { TransactionRecord } from '../types';

const TYPE_FILTERS = [
  'all',
  'admin_credit',
  'admin_profit_adjust',
  'deposit',
  'withdrawal',
  'transfer_in',
  'transfer_out',
  'trade_open',
  'trade_close',
  'bonus',
  'referral',
  'profit_transfer',
  'admin_adjust',
] as const;

function formatTxTypeLabel(type: string): string {
  if (type === 'admin_credit') return 'Admin Credit';
  if (type === 'admin_profit_adjust') return 'Profit Adjust';
  if (type === 'admin_adjust') return 'Admin Adjust';
  return type.replace('_', ' ');
}

export const TransactionsPage: React.FC = () => {
  const { user } = useAuth();
  const [items, setItems] = useState<TransactionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<string>('all');

  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(
      query(collection(db, 'transactions'), where('uid', '==', user.uid), orderBy('createdAt', 'desc'), limit(100)),
      (snap) => {
        setItems(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<TransactionRecord, 'id'>) })));
        setLoading(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'transactions/page');
        setLoading(false);
      }
    );
    return unsub;
  }, [user]);

  const filtered = useMemo(
    () =>
      filter === 'all'
        ? items
        : items.filter((i) =>
            filter === 'referral'
              ? i.type === 'referral' || i.type === 'referral_bonus'
              : i.type === filter
          ),
    [items, filter]
  );

  return (
    <div className="max-w-5xl mx-auto p-4 lg:p-6 space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Transactions</h1>
        <p className="text-sm text-zinc-400">Complete ledger of deposits, withdrawals, transfers, trades, admin credits &amp; bonuses</p>
      </div>

      <div className="flex items-center gap-2 scroll-x-fade pb-1">
        {TYPE_FILTERS.map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setFilter(t)}
            className={`min-h-[38px] px-3.5 rounded-xl text-xs font-semibold capitalize whitespace-nowrap shrink-0 transition-colors ${
              filter === t
                ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                : 'bg-[#14141B] border border-[#23232F] text-zinc-300 hover:text-white'
            }`}
          >
            {formatTxTypeLabel(t)}
          </button>
        ))}
      </div>

      {loading ? (
        <ListSkeleton rows={6} />
      ) : filtered.length === 0 ? (
        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-10 text-center text-sm text-zinc-400">
          No matching transactions found.
        </div>
      ) : (
        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] divide-y divide-[#23232F]">
          {filtered.map((tx) => {
            const isPositive =
              tx.type === 'deposit' ||
              tx.type === 'transfer_in' ||
              tx.type === 'bonus' ||
              tx.type === 'referral' ||
              tx.type === 'referral_bonus' ||
              tx.type === 'admin_credit';
            return (
              <div key={tx.id} className="p-4 flex items-center justify-between gap-4">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-white truncate">
                      {tx.note || formatTxTypeLabel(tx.type)}
                    </span>
                    {tx.type === 'admin_credit' && (
                      <span className="px-2 py-0.5 rounded-lg bg-[#22C55E]/15 text-[#22C55E] text-[10px] font-bold uppercase">
                        Admin Credit
                      </span>
                    )}
                    {tx.type === 'admin_profit_adjust' && (
                      <span className="px-2 py-0.5 rounded-lg bg-[#AB9FF2]/15 text-[#AB9FF2] text-[10px] font-bold uppercase">
                        Profit Adjust
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-zinc-400">
                    {formatTxTypeLabel(tx.type)} · {tx.balanceType} balance · {formatDateTime(tx.createdAt)}
                  </div>
                  {(tx.type === 'admin_credit' || tx.type === 'admin_profit_adjust') && (
                    <div className="text-[11px] font-mono-tabular text-zinc-500 flex flex-wrap gap-x-3 gap-y-0.5">
                      {typeof tx.previousBalance === 'number' && typeof tx.newBalance === 'number' && (
                        <span>
                          Balance: {formatUsd(tx.previousBalance)} → {formatUsd(tx.newBalance)}
                        </span>
                      )}
                      {tx.adminUsername && <span>By: @{tx.adminUsername}</span>}
                      <span>Ref: {tx.opRef || tx.id}</span>
                    </div>
                  )}
                </div>
                <div className="text-right shrink-0">
                  <div
                    className={`text-sm font-bold font-mono-tabular ${
                      tx.type === 'trade_close' || tx.type === 'admin_profit_adjust'
                        ? tx.amount >= 0
                          ? 'text-[#22C55E]'
                          : 'text-[#EF4444]'
                        : isPositive
                          ? 'text-[#22C55E]'
                          : 'text-white'
                    }`}
                  >
                    {tx.type === 'trade_close' ||
                    tx.type === 'admin_credit' ||
                    tx.type === 'admin_profit_adjust'
                      ? formatSignedUsd(tx.amount)
                      : formatUsd(tx.amount)}
                  </div>
                  <div
                    className={`text-[11px] capitalize ${
                      tx.status === 'completed'
                        ? 'text-[#22C55E]'
                        : tx.status === 'rejected'
                          ? 'text-[#EF4444]'
                          : 'text-amber-400'
                    }`}
                  >
                    {tx.status}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
