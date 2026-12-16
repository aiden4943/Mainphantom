import React, { useEffect, useRef, useState } from 'react';
import { Clock, Edit3, Radio, X } from 'lucide-react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { Link } from 'react-router-dom';
import { ListSkeleton, SkeletonBox } from '../components/Skeleton';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { useMarketPrices } from '../hooks/useMarketPrices';
import { closePosition, editTpSl, syncPositions } from '../lib/actions/tradeActions';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatDateTime, formatPrice, formatSignedUsd, formatUsd } from '../lib/format';
import {
  computeScenarioDisplayPrice,
  computeScenarioPnl,
  formatCountdown,
  scenarioFromPosition,
} from '../lib/signalScenario';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import type { PositionRecord, TradeRecord } from '../types';

export const PositionsPage: React.FC = () => {
  const { user, wallet, walletLoading } = useAuth();
  const { getPrice } = useMarketPrices();
  const { showToast } = useToast();

  const [positions, setPositions] = useState<PositionRecord[]>([]);
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingPos, setEditingPos] = useState<PositionRecord | null>(null);
  const [editTp, setEditTp] = useState('');
  const [editSl, setEditSl] = useState('');
  const [closingPos, setClosingPos] = useState<PositionRecord | null>(null);
  const [partialPct, setPartialPct] = useState(100);
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const syncedOnceRef = useRef(false);

  useBodyScrollLock(Boolean(editingPos || closingPos));

  const hasOpenScenario = positions.some((p) => p.status === 'open' && p.isTrainingScenario);
  useEffect(() => {
    if (!hasOpenScenario) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasOpenScenario]);

  useEffect(() => {
    if (!user) return;
    const unsubPos = onSnapshot(
      query(
        collection(db, 'positions'),
        where('uid', '==', user.uid),
        where('status', 'in', ['open', 'pending_limit']),
        orderBy('openedAt', 'desc'),
        limit(40)
      ),
      (snap) => {
        setPositions(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PositionRecord, 'id'>) })));
        setLoading(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'positions/page');
        setLoading(false);
      }
    );

    const unsubTrades = onSnapshot(
      query(collection(db, 'trades'), where('uid', '==', user.uid), orderBy('closedAt', 'desc'), limit(40)),
      (snap) => {
        setTrades(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<TradeRecord, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'trades/page')
    );

    return () => {
      unsubPos();
      unsubTrades();
    };
  }, [user]);

  // Trigger offline candle replay sync once when positions arrive
  useEffect(() => {
    if (!user || positions.length === 0 || syncedOnceRef.current) return;
    syncedOnceRef.current = true;
    const prices: Record<string, number> = {};
    for (const p of positions) {
      prices[p.coinId] = getPrice(p.coinId) || p.entryPrice;
    }
    void syncPositions(prices)
      .then((res) => {
        if (res.settledIds && res.settledIds.length > 0) {
          showToast(`${res.settledIds.length} position(s) settled via TP/SL/Liquidation replay.`, 'info');
        }
      })
      .catch(() => {});
  }, [user, positions, getPrice, showToast]);

  const getMarkPrice = (p: PositionRecord): number => {
    const scenario = scenarioFromPosition(p);
    if (scenario && p.status === 'open') {
      return computeScenarioDisplayPrice(scenario, nowMs, 4);
    }
    return getPrice(p.coinId) || p.entryPrice;
  };

  const calcUnrealized = (p: PositionRecord): number => {
    if (p.status !== 'open') return 0;
    if (p.isTrainingScenario && p.signalExpiresAtMs && nowMs >= p.signalExpiresAtMs) {
      return computeScenarioPnl({
        marginUsed: p.marginUsed,
        scenarioOutcome: p.scenarioOutcome === 'loss' ? 'loss' : 'profit',
        scenarioPct: Number(p.scenarioPct ?? 20),
      });
    }
    const live = getMarkPrice(p);
    const pct = p.side === 'buy' ? (live - p.entryPrice) / p.entryPrice : (p.entryPrice - live) / p.entryPrice;
    return p.sizeUsd * pct;
  };

  const marginUsedTotal = positions.reduce((s, p) => s + p.marginUsed, 0);
  const unrealizedTotal = positions.reduce((s, p) => s + calcUnrealized(p), 0);
  const freeMargin = wallet?.tradeProfitBalance ?? 0;
  const equity = freeMargin + marginUsedTotal + unrealizedTotal;
  const marginLevel = marginUsedTotal > 0 ? (equity / marginUsedTotal) * 100 : 999;

  const handleSaveTpSl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPos) return;
    setBusy(true);
    try {
      await editTpSl({
        positionId: editingPos.id,
        takeProfit: editTp ? Number(editTp) : null,
        stopLoss: editSl ? Number(editSl) : null,
      });
      showToast('TP / SL updated.', 'success');
      setEditingPos(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update TP/SL.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleClosePosition = async () => {
    if (!closingPos) return;
    setBusy(true);
    try {
      const price = getPrice(closingPos.coinId) || closingPos.entryPrice;
      const res = await closePosition({
        positionId: closingPos.id,
        currentPrice: price,
        partialPct,
      });
      if (res.cancelled) {
        showToast('Pending limit order cancelled and margin returned.', 'info');
      } else if (closingPos.isTrainingScenario && (res.pnl ?? 0) < 0) {
        showToast(
          `Signal settled (${formatSignedUsd(res.pnl ?? 0)}; remaining stake moved to Trade Profit Balance).`,
          'info'
        );
      } else {
        showToast(
          `Position closed (${formatSignedUsd(res.pnl ?? 0)}; payout moved to Trade Profit Balance).`,
          (res.pnl ?? 0) >= 0 ? 'success' : 'info'
        );
      }
      setClosingPos(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to close position.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto p-4 lg:p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Positions &amp; History</h1>
          <p className="text-sm text-zinc-400">Live leveraged exposure, margin health &amp; closed executions</p>
        </div>
        <Link
          to="/trade"
          className="min-h-[42px] px-4 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold flex items-center"
        >
          New Order
        </Link>
      </div>

      {/* Margin Health Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
          <div className="text-xs text-zinc-400">Unrealized P&amp;L</div>
          <div className={`text-lg font-bold font-mono-tabular mt-1 ${unrealizedTotal >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
            {formatSignedUsd(unrealizedTotal)}
          </div>
        </div>
        <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
          <div className="text-xs text-zinc-400">Margin Used</div>
          <div className="text-lg font-bold font-mono-tabular text-white mt-1">{formatUsd(marginUsedTotal)}</div>
        </div>
        <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
          <div className="text-xs text-zinc-400">Free Margin</div>
          {walletLoading ? (
            <SkeletonBox className="h-6 w-20 mt-1" />
          ) : (
            <div className="text-lg font-bold font-mono-tabular text-white mt-1">{formatUsd(freeMargin)}</div>
          )}
        </div>
        <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
          <div className="text-xs text-zinc-400">Margin Level</div>
          <div className={`text-lg font-bold font-mono-tabular mt-1 ${marginLevel < 120 ? 'text-[#EF4444]' : 'text-[#22C55E]'}`}>
            {marginUsedTotal > 0 ? `${marginLevel.toFixed(0)}%` : 'Healthy'}
          </div>
        </div>
      </div>

      {/* Active Positions */}
      <section className="space-y-3">
        <h2 className="text-lg font-bold">Open &amp; Pending Orders ({positions.length})</h2>
        {loading ? (
          <ListSkeleton rows={3} />
        ) : positions.length === 0 ? (
          <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-8 text-center text-sm text-zinc-400">
            No open positions right now. Open a market or limit trade from the Trade tab.
          </div>
        ) : (
          <div className="space-y-3">
            {positions.map((p) => {
              const live = getMarkPrice(p);
              const pnl = calcUnrealized(p);
              const roePct = p.marginUsed > 0 ? (pnl / p.marginUsed) * 100 : 0;
              const scenarioRemaining = p.signalExpiresAtMs ? Math.max(0, p.signalExpiresAtMs - nowMs) : 0;
              const isScenarioActive = Boolean(p.isTrainingScenario && p.signalExpiresAtMs && scenarioRemaining > 0);
              return (
                <div
                  key={p.id}
                  className="rounded-3xl bg-[#14141B] border border-[#23232F] p-4 sm:p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-bold text-white">{p.symbol}</span>
                      <span
                        className={`text-xs font-bold ${
                          p.side === 'buy' ? 'text-[#22C55E]' : 'text-[#EF4444]'
                        }`}
                      >
                        {p.side.toUpperCase()} {p.leverage}x
                      </span>
                      {p.status === 'pending_limit' && (
                        <span className="text-xs text-amber-400 font-medium">· Limit Pending</span>
                      )}
                      {p.isTrainingScenario ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#AB9FF2]/15 border border-[#AB9FF2]/30 text-[10px] font-semibold text-[#AB9FF2]">
                          <Radio className="w-3 h-3" />
                          <span>Timed signal</span>
                        </span>
                      ) : (
                        p.signalId && <span className="text-xs text-[#AB9FF2]">· Signal</span>
                      )}
                      {p.isTrainingScenario && p.signalExpiresAtMs && (
                        <span className="inline-flex items-center gap-1 text-xs font-mono-tabular font-bold text-[#22C55E]">
                          <Clock className="w-3.5 h-3.5" />
                          <span>{scenarioRemaining > 0 ? formatCountdown(scenarioRemaining) : 'Settling...'}</span>
                        </span>
                      )}
                    </div>

                    <div className="text-right font-mono-tabular">
                      <div className={`text-base font-bold ${pnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                        {p.status === 'open' ? formatSignedUsd(pnl) : 'Pending'}
                      </div>
                      {p.status === 'open' && (
                        <div className="text-[11px] text-zinc-400">ROE {roePct >= 0 ? '+' : ''}{roePct.toFixed(1)}%</div>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs font-mono-tabular text-zinc-300">
                    <div className="min-w-0">
                      <span className="text-zinc-500 block">Size</span>
                      <span className="truncate block">{formatUsd(p.sizeUsd)}</span>
                    </div>
                    <div className="min-w-0">
                      <span className="text-zinc-500 block">Entry</span>
                      <span className="truncate block">${formatPrice(p.entryPrice, 4)}</span>
                    </div>
                    <div className="min-w-0">
                      <span className="text-zinc-500 block">Mark</span>
                      <span className="truncate block">${formatPrice(live, 4)}</span>
                    </div>
                    <div className="min-w-0">
                      <span className="text-zinc-500 block">TP</span>
                      <span className="truncate block text-[#22C55E]">{p.takeProfit ? `$${p.takeProfit}` : '—'}</span>
                    </div>
                    <div className="min-w-0">
                      <span className="text-zinc-500 block">SL</span>
                      <span className="truncate block text-[#EF4444]">{p.stopLoss ? `$${p.stopLoss}` : '—'}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {!p.isTrainingScenario && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPos(p);
                          setEditTp(p.takeProfit ? String(p.takeProfit) : '');
                          setEditSl(p.stopLoss ? String(p.stopLoss) : '');
                        }}
                        className="min-h-[40px] px-3.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-zinc-200 hover:border-[#AB9FF2] flex items-center gap-1.5"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Edit TP/SL</span>
                      </button>
                    )}

                    {isScenarioActive ? (
                      <div className="flex items-center gap-2 flex-wrap">
                        <Link
                          to={`/trade?coin=${p.coinId}${p.signalId ? `&signalId=${p.signalId}` : ''}`}
                          className="min-h-[40px] px-4 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-[#AB9FF2] flex items-center"
                        >
                          View Signal Chart
                        </Link>
                        <span className="text-[11px] text-zinc-400">
                          Settles automatically when countdown hits 00:00
                        </span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setClosingPos(p);
                          setPartialPct(100);
                        }}
                        className="min-h-[40px] px-4 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold hover:bg-[#9687EB]"
                      >
                        {p.status === 'pending_limit' ? 'Cancel Order' : p.isTrainingScenario ? 'Settle Expired Signal' : 'Close / Partial Close'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Trade History */}
      <section className="space-y-3">
        <h2 className="text-lg font-bold">Closed Trade History</h2>
        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] divide-y divide-[#23232F]">
          {trades.map((tr) => (
            <div key={tr.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-bold text-white flex items-center gap-2">
                  <span>{tr.symbol}</span>
                  <span className={tr.side === 'buy' ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                    {tr.side.toUpperCase()} {tr.leverage}x
                  </span>
                  {tr.signalId && <span className="text-xs text-[#AB9FF2] font-medium">· From Signal</span>}
                </div>
                <div className="text-xs font-mono-tabular text-zinc-400">
                  Entry ${formatPrice(tr.entryPrice, 4)} → Exit ${formatPrice(tr.exitPrice, 4)} · {formatUsd(tr.sizeUsd)} · {tr.closeReason.toUpperCase()} · {formatDateTime(tr.closedAt)}
                </div>
              </div>
              <div className={`text-sm font-bold font-mono-tabular ${tr.pnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                {formatSignedUsd(tr.pnl)}
              </div>
            </div>
          ))}
          {trades.length === 0 && (
            <div className="p-8 text-center text-xs text-zinc-500">No closed trades yet.</div>
          )}
        </div>
      </section>

      {/* Edit TP/SL Modal */}
      {editingPos && (
        <div
          onClick={() => setEditingPos(null)}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-none"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSaveTpSl}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#14141B] border border-[#23232F] p-6 pb-safe space-y-4 max-h-[85dvh] overflow-y-auto ios-scroll"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">Edit TP / SL — {editingPos.symbol}</h3>
              <button type="button" onClick={() => setEditingPos(null)} className="p-2 text-zinc-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-xs text-zinc-400">Take Profit</span>
              <input
                type="number"
                step="any"
                value={editTp}
                onChange={(e) => setEditTp(e.target.value)}
                placeholder="Leave blank to clear"
                className="w-full min-h-[44px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-white font-mono-tabular"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-zinc-400">Stop Loss</span>
              <input
                type="number"
                step="any"
                value={editSl}
                onChange={(e) => setEditSl(e.target.value)}
                placeholder="Leave blank to clear"
                className="w-full min-h-[44px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-white font-mono-tabular"
              />
            </label>
            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[46px] rounded-2xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-sm"
            >
              {busy ? 'Saving...' : 'Save Levels'}
            </button>
          </form>
        </div>
      )}

      {/* Close / Partial Close Modal */}
      {closingPos && (
        <div
          onClick={() => setClosingPos(null)}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-none"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#14141B] border border-[#23232F] p-6 pb-safe space-y-4 max-h-[85dvh] overflow-y-auto ios-scroll"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">
                {closingPos.status === 'pending_limit' ? 'Cancel Limit Order' : `Close ${closingPos.symbol}`}
              </h3>
              <button type="button" onClick={() => setClosingPos(null)} className="p-2 text-zinc-400">
                <X className="w-4 h-4" />
              </button>
            </div>

            {closingPos.status === 'open' && (
              <div className="space-y-2">
                <div className="text-xs text-zinc-400">Select close percentage</div>
                <div className="grid grid-cols-4 gap-2">
                  {[25, 50, 75, 100].map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => setPartialPct(pct)}
                      className={`min-h-[40px] rounded-xl text-xs font-mono-tabular font-bold ${
                        partialPct === pct
                          ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                          : 'bg-[#1C1C26] text-zinc-300'
                      }`}
                    >
                      {pct}%
                    </button>
                  ))}
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleClosePosition()}
              className="w-full min-h-[46px] rounded-2xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-sm"
            >
              {busy ? 'Settling...' : closingPos.status === 'pending_limit' ? 'Confirm Cancel' : `Confirm Close (${partialPct}%)`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
