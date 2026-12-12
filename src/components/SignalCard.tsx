import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  ChevronUp,
  Clock,
  ExternalLink,
  Lock,
  Radio,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useMarketPrices } from '../hooks/useMarketPrices';
import { closeExpiredSignal } from '../lib/actions/communityActions';
import { enterSignalTrade } from '../lib/actions/tradeActions';
import { formatPrice, formatSignedUsd, formatUsd } from '../lib/format';
import {
  computeRequiredBalanceUsd,
  computeScenarioPnl,
  formatCountdown,
  getSignalCreatedAtMs,
  getSignalExpiresAtMs,
  isSignalExpired,
} from '../lib/signalScenario';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import type { CoinConfig, SignalData, SignalParticipant } from '../types';
import { CandlestickChart } from './CandlestickChart';
import { useToast } from './Toast';

interface SignalCardProps {
  signal: SignalData;
  participant?: SignalParticipant | null;
  compact?: boolean;
  cancelled?: boolean;
  onJoined?: () => void;
}

function inferPriceDecimals(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 2;
  if (price >= 100) return 2;
  if (price >= 1) return 4;
  return 5;
}

export const SignalCard: React.FC<SignalCardProps> = ({
  signal,
  participant,
  compact = false,
  cancelled = false,
  onJoined,
}) => {
  const { wallet } = useAuth();
  const { coins, getTicker } = useMarketPrices();
  const { showToast } = useToast();

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showConfirm, setShowConfirm] = useState(false);
  const [showChart, setShowChart] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [leverage, setLeverage] = useState(Number(signal.leverage || 10));
  const [genuineFeed, setGenuineFeed] = useState<{
    price: number | null;
    available: boolean;
    provider: string | null;
    checked: boolean;
  }>({
    price: null,
    available: false,
    provider: null,
    checked: false,
  });
  const autoClosedRef = useRef(false);

  useBodyScrollLock(showConfirm);

  const expiresAtMs = useMemo(() => getSignalExpiresAtMs(signal), [signal]);
  const createdAtMs = useMemo(() => getSignalCreatedAtMs(signal), [signal]);
  const totalDurationMs = Math.max(1000, expiresAtMs - createdAtMs);
  const remainingMs = Math.max(0, expiresAtMs - nowMs);
  const closed = cancelled || isSignalExpired(signal, nowMs);
  const progressPct = closed ? 0 : Math.min(100, Math.max(0, (remainingMs / totalDurationMs) * 100));

  const requiredUnits = Number(signal.requiredUnits || 1);
  const requiredBalanceUsd = useMemo(
    () =>
      Number(
        signal.requiredBalanceUsd || computeRequiredBalanceUsd(requiredUnits, Number(signal.entry || 0))
      ),
    [signal.requiredBalanceUsd, requiredUnits, signal.entry]
  );

  const mainBalance = Number(wallet?.mainBalance ?? 0);
  const insufficientBalance = mainBalance < requiredBalanceUsd;

  const outcome = signal.scenarioOutcome === 'loss' ? 'loss' : 'profit';
  const scenarioPct = Number(signal.scenarioPct ?? 20);
  const projectedPnl = useMemo(
    () =>
      computeScenarioPnl({
        marginUsed: requiredBalanceUsd,
        scenarioOutcome: outcome,
        scenarioPct,
      }),
    [requiredBalanceUsd, outcome, scenarioPct]
  );

  const chartCoin: CoinConfig = useMemo(() => {
    const cleanSignalId = String(signal.coinId || '').toUpperCase();
    const cleanPair = String(signal.pair || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const found = coins.find(
      (c) =>
        c.id.toUpperCase() === cleanSignalId ||
        c.id.toUpperCase() === cleanPair ||
        c.symbol.toUpperCase() === String(signal.pair || '').toUpperCase()
    );
    if (found) return found;

    const id = cleanSignalId || cleanPair || 'BTCUSDT';
    const isFx = ['EURUSD', 'GBPUSD', 'USDJPY'].includes(id);
    const isMetal = ['XAUUSD', 'XAGUSD'].includes(id);
    return {
      id,
      symbol: signal.pair || id,
      name: signal.pair || id,
      category: isFx ? 'forex' : isMetal ? 'metals' : 'crypto',
      decimals: inferPriceDecimals(Number(signal.entry || 0)),
      spreadBps: 4,
      maxLeverage: Number(signal.leverage || 50),
      basePrice: Number(signal.entry || 0),
      change24h: 0,
      high24h: Number(signal.entry || 0),
      low24h: Number(signal.entry || 0),
      volume24h: 0,
      active: true,
      badgeColor: '#AB9FF2',
    };
  }, [coins, signal.coinId, signal.pair, signal.entry, signal.leverage]);

  // Only consume WebSocket crypto price if it is from a genuine live crypto exchange feed
  const liveTicker = getTicker(chartCoin.id);
  const hasGenuineWsPrice =
    chartCoin.category === 'crypto' &&
    !chartCoin.customPrice &&
    !chartCoin.priceTarget &&
    (liveTicker?.source === 'binance' || liveTicker?.source === 'okx') &&
    typeof liveTicker?.price === 'number' &&
    liveTicker.price > 0;

  const genuineCurrentPrice = useMemo(() => {
    if (!showChart) return null;
    if (genuineFeed.checked && !genuineFeed.available) {
      return hasGenuineWsPrice ? liveTicker!.price : null;
    }
    if (hasGenuineWsPrice && !closed) {
      return liveTicker!.price;
    }
    return genuineFeed.price;
  }, [showChart, genuineFeed, hasGenuineWsPrice, liveTicker, closed]);

  const handleGenuineFeedUpdate = useCallback(
    (info: { price: number | null; available: boolean; provider: string | null }) => {
      setGenuineFeed({
        price: info.price,
        available: info.available,
        provider: info.provider,
        checked: true,
      });
    },
    []
  );

  useEffect(() => {
    setLeverage(Number(signal.leverage || 10));
  }, [signal.leverage]);

  useEffect(() => {
    if (signal.status === 'closed' || cancelled) return;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [signal.status, cancelled]);

  useEffect(() => {
    if (remainingMs <= 0 && signal.status === 'active' && !cancelled && !autoClosedRef.current) {
      autoClosedRef.current = true;
      void closeExpiredSignal(signal.id);
    }
  }, [remainingMs, signal.status, signal.id, cancelled]);

  const handleConfirmEntry = async () => {
    if (submitting || closed || participant || insufficientBalance) return;
    setSubmitting(true);
    try {
      await enterSignalTrade({ signalId: signal.id, leverage });
      showToast(
        `Joined ${signal.pair} signal ($${requiredBalanceUsd.toFixed(2)} staked from Main Balance).`,
        'success'
      );
      setShowConfirm(false);
      onJoined?.();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to enter signal.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const finalPnl = participant
    ? participant.settled
      ? Number(participant.pnl || 0)
      : projectedPnl
    : projectedPnl;

  const tradeStatus: 'Active' | 'Completed' | 'Cancelled' = cancelled
    ? 'Cancelled'
    : closed || Boolean(participant?.settled)
      ? 'Completed'
      : 'Active';

  const directionLabel = signal.direction === 'sell' ? 'SHORT' : 'LONG';

  const liveUnrealizedPnl = useMemo(() => {
    if (tradeStatus !== 'Active' || !genuineCurrentPrice || genuineCurrentPrice <= 0) return null;
    const entry = Number(participant?.entryPrice || signal.entry || 0);
    if (entry <= 0) return null;
    const stake = Number(participant?.stakeUsd || requiredBalanceUsd || 0);
    const lev = Number(signal.leverage || 10);
    const notional = stake * lev;
    const pct =
      signal.direction === 'sell'
        ? (entry - genuineCurrentPrice) / entry
        : (genuineCurrentPrice - entry) / entry;
    return Number((notional * pct).toFixed(2));
  }, [
    tradeStatus,
    genuineCurrentPrice,
    participant?.entryPrice,
    participant?.stakeUsd,
    signal.entry,
    signal.leverage,
    signal.direction,
    requiredBalanceUsd,
  ]);

  const signalLevels = useMemo(
    () => ({
      entry: Number(signal.entry || 0),
      takeProfit: Number(signal.takeProfit || 0) || undefined,
      stopLoss: Number(signal.stopLoss || 0) || undefined,
    }),
    [signal.entry, signal.takeProfit, signal.stopLoss]
  );

  return (
    <>
      <div
        className={`rounded-2xl bg-[#14141B] border ${
          closed ? 'border-[#23232F] opacity-95' : 'border-[#AB9FF2]/35'
        } ${compact ? 'p-3.5 space-y-2.5' : 'p-5 space-y-3.5'} flex flex-col justify-between`}
      >
        <div className="space-y-2.5">
          {/* Top badges: Timed signal + live countdown / Closed */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#AB9FF2]/12 border border-[#AB9FF2]/25 text-[10px] font-semibold text-[#AB9FF2]">
              <Radio className="w-3 h-3" />
              <span>Timed signal</span>
            </span>

            {cancelled ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/30 text-[10px] font-bold text-[#EF4444]">
                <Lock className="w-3 h-3" />
                <span>Cancelled</span>
              </span>
            ) : closed ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-zinc-800 border border-[#23232F] text-[10px] font-bold text-zinc-400">
                <Lock className="w-3 h-3" />
                <span>Closed</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-[#22C55E]/15 border border-[#22C55E]/30 text-[11px] font-bold font-mono-tabular text-[#22C55E]">
                <Clock className="w-3 h-3" />
                <span>{formatCountdown(remainingMs)}</span>
              </span>
            )}
          </div>

          {/* Pair & direction (no joined-user count or people icon) */}
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-sm sm:text-base font-bold text-white truncate">{signal.pair}</div>
              <div className="text-[11px] text-zinc-400 truncate">
                {signal.communityName || 'Desk'} · @{signal.authorUsername}
              </div>
            </div>
            <div className="text-right shrink-0">
              <span
                className={`inline-flex items-center gap-1 text-xs font-bold font-mono-tabular ${
                  signal.direction === 'buy' ? 'text-[#22C55E]' : 'text-[#EF4444]'
                }`}
              >
                {signal.direction === 'buy' ? (
                  <TrendingUp className="w-3.5 h-3.5" />
                ) : (
                  <TrendingDown className="w-3.5 h-3.5" />
                )}
                <span>
                  {signal.direction.toUpperCase()} {signal.leverage}x
                </span>
              </span>
            </div>
          </div>

          {/* Countdown bar */}
          <div className="h-1.5 w-full rounded-full bg-[#1C1C26] overflow-hidden">
            <div
              className={`h-full transition-all duration-1000 ${
                closed ? 'bg-zinc-700' : remainingMs < 60_000 ? 'bg-amber-400' : 'bg-[#AB9FF2]'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>

          {/* Entry / TP / SL */}
          <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#1C1C26] p-2.5 text-xs font-mono-tabular">
            <div>
              <span className="text-[10px] text-zinc-500 block">Entry</span>
              <span className="text-white font-semibold">${signal.entry}</span>
            </div>
            <div>
              <span className="text-[10px] text-zinc-500 block">Target</span>
              <span className="text-[#22C55E] font-semibold">${signal.takeProfit}</span>
            </div>
            <div>
              <span className="text-[10px] text-zinc-500 block">Stop</span>
              <span className="text-[#EF4444] font-semibold">${signal.stopLoss}</span>
            </div>
          </div>

          {/* Required stake box */}
          <div className="rounded-xl bg-[#0E0E14] border border-[#23232F] px-3 py-2 space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div>
                <span className="text-zinc-400 block text-[11px]">Required Main Balance</span>
                <span className="font-mono-tabular font-semibold text-zinc-200">
                  {requiredUnits} units × ${signal.entry} ={' '}
                  <span className="text-white font-bold">{formatUsd(requiredBalanceUsd)}</span>
                </span>
              </div>
              <div className="text-right shrink-0">
                <span className="text-[10px] text-zinc-500 block">Duration</span>
                <span className="font-mono-tabular text-zinc-300 font-semibold">
                  {signal.durationMinutes || 15}m
                </span>
              </div>
            </div>
            <div className="flex items-center justify-between pt-1 border-t border-[#23232F]/70 text-[11px]">
              <span className="text-zinc-400">Expected result</span>
              <span
                className={`font-mono-tabular font-bold ${
                  outcome === 'profit' ? 'text-[#22C55E]' : 'text-[#EF4444]'
                }`}
              >
                {outcome === 'profit' ? '+' : '-'}
                {scenarioPct}% of your stake
              </span>
            </div>
          </div>

          {signal.note && <p className="text-xs text-zinc-300 leading-relaxed">{signal.note}</p>}
        </div>

        {/* Action & participant state */}
        <div className="space-y-2 pt-1">
          {participant ? (
            <div
              className={`rounded-xl border px-3 py-2.5 text-xs flex items-center justify-between gap-2 ${
                closed || participant.settled
                  ? finalPnl >= 0
                    ? 'bg-[#22C55E]/10 border-[#22C55E]/30 text-[#22C55E]'
                    : 'bg-[#EF4444]/10 border-[#EF4444]/30 text-[#EF4444]'
                  : 'bg-[#AB9FF2]/10 border-[#AB9FF2]/30 text-[#AB9FF2]'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <div className="min-w-0">
                  {closed || participant.settled ? (
                    <>
                      <div className="font-bold">
                        Final Result: {finalPnl >= 0 ? '+' : '-'}
                        {formatUsd(Math.abs(finalPnl))}
                      </div>
                      <div className="text-[11px] opacity-80">
                        {finalPnl < 0
                          ? `Deducted from stake · ${formatUsd(Math.max(0, participant.stakeUsd - Math.abs(finalPnl)))} moved to Trade Profit Balance`
                          : `${formatUsd(participant.stakeUsd + finalPnl)} (stake + profit) settled to Trade Profit Balance`}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="font-bold">
                        Joined ({formatUsd(participant.stakeUsd)} staked)
                      </div>
                      <div className="text-[11px] opacity-80">Auto-settles when timer ends</div>
                    </>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowChart((v) => !v)}
                aria-expanded={showChart}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border shrink-0 inline-flex items-center gap-1 transition-colors ${
                  showChart
                    ? 'bg-[#AB9FF2] text-[#0B0B0F] border-[#AB9FF2]'
                    : 'bg-[#14141B] text-white border-[#23232F] hover:border-[#AB9FF2]/50'
                }`}
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>{showChart ? 'Hide' : 'Chart'}</span>
              </button>
            </div>
          ) : closed ? (
            <div className="space-y-1.5">
              <div className="rounded-xl bg-[#1C1C26] border border-[#23232F] px-3 py-2 text-[11px] text-zinc-400 flex items-center justify-between gap-2">
                <span>
                  {cancelled ? 'Signal cancelled' : 'Signal closed · Wait for the next signal'}
                </span>
                <span className="font-bold text-zinc-300">{tradeStatus}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled
                  className="flex-1 min-h-[40px] rounded-xl bg-[#1C1C26] text-zinc-500 text-xs font-bold cursor-not-allowed"
                >
                  {cancelled ? 'Cancelled' : 'Closed'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowChart((v) => !v)}
                  aria-expanded={showChart}
                  className={`min-h-[40px] px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                    showChart
                      ? 'bg-[#AB9FF2] text-[#0B0B0F] border-[#AB9FF2]'
                      : 'bg-[#1C1C26] border-[#23232F] hover:border-[#AB9FF2]/50 text-zinc-200'
                  }`}
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  <span>{showChart ? 'Hide' : 'Chart'}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {insufficientBalance && (
                <div className="rounded-xl bg-amber-500/10 border border-amber-500/25 px-3 py-2 text-[11px] text-amber-200 flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Need {formatUsd(requiredBalanceUsd)} in Main Balance (have{' '}
                      {formatUsd(mainBalance)}). Profit Balance cannot open trades.
                    </span>
                  </span>
                  <Link
                    to="/wallet?tab=deposit"
                    className="font-bold text-[#AB9FF2] underline shrink-0"
                  >
                    Top up
                  </Link>
                </div>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={insufficientBalance}
                  onClick={() => setShowConfirm(true)}
                  className="flex-1 min-h-[42px] rounded-xl bg-[#AB9FF2] hover:bg-[#9687EB] disabled:bg-[#1C1C26] disabled:text-zinc-500 text-[#0B0B0F] text-xs font-bold transition-colors"
                >
                  {insufficientBalance ? 'Main Balance Too Low' : 'Trade this signal'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowChart((v) => !v)}
                  aria-expanded={showChart}
                  className={`min-h-[42px] px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                    showChart
                      ? 'bg-[#AB9FF2] text-[#0B0B0F] border-[#AB9FF2]'
                      : 'bg-[#1C1C26] border-[#23232F] hover:border-[#AB9FF2]/50 text-zinc-200'
                  }`}
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  <span>{showChart ? 'Hide' : 'Chart'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Genuine Live Expandable Signal Chart */}
          {showChart && (
            <div className="rounded-2xl bg-[#0E0E14] border border-[#23232F] p-3 space-y-2.5 mt-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span
                    className={`px-2 py-0.5 rounded-md text-[10px] font-bold font-mono-tabular ${
                      directionLabel === 'LONG'
                        ? 'bg-[#22C55E]/15 text-[#22C55E] border border-[#22C55E]/30'
                        : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/30'
                    }`}
                  >
                    {directionLabel} {signal.leverage}x
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                      tradeStatus === 'Active'
                        ? 'bg-[#22C55E]/15 text-[#22C55E]'
                        : tradeStatus === 'Cancelled'
                          ? 'bg-[#EF4444]/15 text-[#EF4444]'
                          : 'bg-zinc-800 text-zinc-300'
                    }`}
                  >
                    {tradeStatus}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <Link
                    to={`/trade?coin=${chartCoin.id}&signalId=${signal.id}`}
                    className="text-[11px] font-semibold text-[#AB9FF2] hover:underline inline-flex items-center gap-1"
                  >
                    <span>Terminal</span>
                    <ExternalLink className="w-3 h-3" />
                  </Link>
                  <button
                    type="button"
                    onClick={() => setShowChart(false)}
                    aria-label="Collapse signal chart"
                    className="p-1 rounded-lg bg-[#1C1C26] text-zinc-400 hover:text-white"
                  >
                    <ChevronUp className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Genuine Market Price & Live Unrealized / Final Result Bar */}
              <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#14141B] border border-[#23232F] px-2.5 py-2 text-[11px] font-mono-tabular">
                <div className="min-w-0">
                  <span className="text-[10px] text-zinc-500 block">Live Market Price</span>
                  {genuineCurrentPrice && genuineCurrentPrice > 0 ? (
                    <span className="text-white font-bold truncate block">
                      ${formatPrice(genuineCurrentPrice, chartCoin.decimals)}
                    </span>
                  ) : genuineFeed.checked ? (
                    <span className="text-amber-400 font-semibold">Data unavailable</span>
                  ) : (
                    <span className="text-zinc-400">Loading...</span>
                  )}
                </div>

                <div className="text-right min-w-0">
                  {tradeStatus === 'Active' ? (
                    <>
                      <span className="text-[10px] text-zinc-500 block">Live Unrealized P&amp;L</span>
                      {liveUnrealizedPnl !== null ? (
                        <span
                          className={`font-bold truncate block ${
                            liveUnrealizedPnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                          }`}
                        >
                          {formatSignedUsd(liveUnrealizedPnl)}
                        </span>
                      ) : (
                        <span className="text-zinc-400">
                          {genuineFeed.checked ? 'Unavailable' : 'Calculating...'}
                        </span>
                      )}
                    </>
                  ) : tradeStatus === 'Completed' ? (
                    <>
                      <span className="text-[10px] text-zinc-500 block">Final Trade Result</span>
                      {participant ? (
                        <span
                          className={`font-bold truncate block ${
                            finalPnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                          }`}
                        >
                          {formatSignedUsd(finalPnl)}
                        </span>
                      ) : (
                        <span className="text-zinc-300 font-semibold">Settled</span>
                      )}
                    </>
                  ) : (
                    <>
                      <span className="text-[10px] text-zinc-500 block">Trade Status</span>
                      <span className="text-[#EF4444] font-bold">Cancelled</span>
                    </>
                  )}
                </div>
              </div>

              <CandlestickChart
                coin={chartCoin}
                livePrice={hasGenuineWsPrice && !closed ? liveTicker!.price : genuineFeed.price}
                height={compact ? 220 : 270}
                genuineOnly
                defaultTimeframe="1m"
                autoRefreshMs={tradeStatus === 'Active' ? 5000 : 0}
                signalLevels={signalLevels}
                onGenuineFeedUpdate={handleGenuineFeedUpdate}
              />
            </div>
          )}
        </div>
      </div>

      {/* Entry confirmation modal */}
      {showConfirm && (
        <div
          onClick={() => setShowConfirm(false)}
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-none"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-[#14141B] border border-[#23232F] p-5 pb-safe space-y-4 max-h-[90dvh] overflow-y-auto ios-scroll"
          >
            <div className="flex items-center justify-between">
              <div>
                <span className="text-[11px] text-[#AB9FF2] font-semibold">
                  Timed signal · Main Balance
                </span>
                <h3 className="text-lg font-bold text-white">Confirm Signal Entry</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowConfirm(false)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl bg-[#1C1C26] text-zinc-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-2xl bg-[#1C1C26] p-3.5 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-zinc-400">Pair &amp; Side</span>
                <span
                  className={`font-bold ${
                    signal.direction === 'buy' ? 'text-[#22C55E]' : 'text-[#EF4444]'
                  }`}
                >
                  {signal.pair} · {signal.direction.toUpperCase()}
                </span>
              </div>
              <div className="flex justify-between font-mono-tabular">
                <span className="text-zinc-400">Entry Price</span>
                <span className="text-white font-semibold">${signal.entry}</span>
              </div>
              <div className="flex justify-between font-mono-tabular">
                <span className="text-zinc-400">Time Remaining</span>
                <span className="text-[#22C55E] font-bold">{formatCountdown(remainingMs)}</span>
              </div>
              <div className="flex justify-between font-mono-tabular">
                <span className="text-zinc-400">Required Main Balance</span>
                <span className="text-white font-bold">
                  {requiredUnits} × ${signal.entry} = {formatUsd(requiredBalanceUsd)}
                </span>
              </div>
              <div className="flex justify-between font-mono-tabular">
                <span className="text-zinc-400">Available Main Balance</span>
                <span className="text-zinc-200 font-semibold">{formatUsd(mainBalance)}</span>
              </div>
              <div className="flex justify-between font-mono-tabular">
                <span className="text-zinc-400">Expected Result</span>
                <span className={outcome === 'profit' ? 'text-[#22C55E] font-bold' : 'text-[#EF4444] font-bold'}>
                  {outcome === 'profit' ? '+' : '-'}
                  {scenarioPct}% ({outcome === 'profit' ? '+' : '-'}
                  {formatUsd(Math.abs(projectedPnl))})
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-400">Leverage</span>
                <span className="font-mono-tabular font-bold text-[#AB9FF2]">{leverage}x</span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[5, 10, 20, 50].map((lev) => (
                  <button
                    key={lev}
                    type="button"
                    onClick={() => setLeverage(lev)}
                    className={`min-h-[34px] rounded-xl text-xs font-mono-tabular font-semibold ${
                      leverage === lev
                        ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                        : 'bg-[#1C1C26] text-zinc-300 border border-[#23232F]'
                    }`}
                  >
                    {lev}x
                  </button>
                ))}
              </div>
            </div>

            <p className="text-[11px] text-zinc-400 leading-relaxed">
              Stake is deducted from your <strong className="text-zinc-200">Main Balance only</strong>{' '}
              (Trade Profit Balance cannot be used). One entry per trader. When the countdown ends,
              your remaining stake plus any profit moves to{' '}
              <strong className="text-zinc-200">Trade Profit Balance</strong>.
            </p>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowConfirm(false)}
                className="flex-1 min-h-[44px] rounded-2xl bg-[#1C1C26] text-xs font-semibold text-zinc-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting || closed || insufficientBalance}
                onClick={() => void handleConfirmEntry()}
                className="flex-1 min-h-[44px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] text-xs font-bold disabled:opacity-50"
              >
                {submitting ? 'Entering...' : `Stake ${formatUsd(requiredBalanceUsd)}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
