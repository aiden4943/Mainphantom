import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Clock,
  Layers,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CoinBadge } from '../components/Avatar';
import { CandlestickChart } from '../components/CandlestickChart';
import { OrderBookPanel } from '../components/OrderBookPanel';
import { SignalCard } from '../components/SignalCard';
import { SkeletonBox } from '../components/Skeleton';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { useMarketPrices } from '../hooks/useMarketPrices';
import { usePhantomWallet } from '../hooks/usePhantomWallet';
import { openOrder } from '../lib/actions/tradeActions';
import { db } from '../lib/firebase';
import { formatCompactNumber, formatPrice, formatUsd } from '../lib/format';
import {
  formatCountdown,
  isSignalExpired,
  scenarioFromPosition,
  scenarioFromSignal,
  type ActiveScenarioConfig,
} from '../lib/signalScenario';
import type { PositionRecord, SignalData, SignalParticipant } from '../types';

export const TradePage: React.FC = () => {
  const { user, wallet, walletLoading } = useAuth();
  const { coins, getTicker } = useMarketPrices();
  const phantom = usePhantomWallet();
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const paramCoin = searchParams.get('coin') || 'BTCUSDT';
  const paramSignalId = searchParams.get('signalId') || '';

  const selectedCoin = useMemo(
    () => coins.find((c) => c.id === paramCoin) || coins[0],
    [coins, paramCoin]
  );

  const [mobilePanel, setMobilePanel] = useState<'chart' | 'book'>('chart');
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [orderType, setOrderType] = useState<'market' | 'limit'>('market');
  const [sizeUnit, setSizeUnit] = useState<'usd' | 'lots'>('usd');
  const [sizeInput, setSizeInput] = useState('100');
  const [leverage, setLeverage] = useState(10);
  const [limitPrice, setLimitPrice] = useState('');
  const [takeProfit, setTakeProfit] = useState('');
  const [stopLoss, setStopLoss] = useState('');
  const [activeSignal, setActiveSignal] = useState<SignalData | null>(null);
  const [signalParticipant, setSignalParticipant] = useState<SignalParticipant | null>(null);
  const [openScenarioPositions, setOpenScenarioPositions] = useState<PositionRecord[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [submitting, setSubmitting] = useState(false);
  const [signalGenuineFeed, setSignalGenuineFeed] = useState<{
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

  const handleSignalFeedUpdate = useCallback(
    (info: { price: number | null; available: boolean; provider: string | null }) => {
      setSignalGenuineFeed({
        price: info.price,
        available: info.available,
        provider: info.provider,
        checked: true,
      });
    },
    []
  );

  // Real-time listener on signal doc when signalId is provided
  useEffect(() => {
    if (!paramSignalId) {
      setActiveSignal(null);
      setSignalParticipant(null);
      return;
    }

    const unsubSig = onSnapshot(
      doc(db, 'signals', paramSignalId),
      (snap) => {
        if (!snap.exists()) {
          setActiveSignal(null);
          return;
        }
        const sig = { id: snap.id, ...(snap.data() as Omit<SignalData, 'id'>) };
        setActiveSignal(sig);
        setSide(sig.direction);
        setLeverage(sig.leverage || 10);
        setTakeProfit(String(sig.takeProfit || ''));
        setStopLoss(String(sig.stopLoss || ''));
        if (sig.coinId && sig.coinId !== paramCoin) {
          setSearchParams({ coin: sig.coinId, signalId: sig.id });
        }
      },
      () => {
        showToast('Could not load signal details.', 'info');
      }
    );

    const unsubPart = user
      ? onSnapshot(doc(db, 'signals', paramSignalId, 'participants', user.uid), (snap) => {
          setSignalParticipant(snap.exists() ? (snap.data() as SignalParticipant) : null);
        })
      : () => {};

    return () => {
      unsubSig();
      unsubPart();
    };
  }, [paramSignalId, paramCoin, setSearchParams, showToast, user]);

  // Listen to user's open positions so active training scenarios drive the chart dynamically
  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(
      query(collection(db, 'positions'), where('uid', '==', user.uid), where('status', '==', 'open'), limit(20)),
      (snap) => {
        setOpenScenarioPositions(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<PositionRecord, 'id'>) }))
            .filter((p) => Boolean(p.isTrainingScenario))
        );
      }
    );
    return unsub;
  }, [user]);

  const activeScenario: ActiveScenarioConfig | null = useMemo(() => {
    if (
      activeSignal &&
      activeSignal.coinId === selectedCoin.id &&
      !isSignalExpired(activeSignal, nowMs)
    ) {
      return scenarioFromSignal(activeSignal);
    }
    const matchingPos = openScenarioPositions.find(
      (p) => p.coinId === selectedCoin.id && (!p.signalExpiresAtMs || nowMs < p.signalExpiresAtMs)
    );
    return matchingPos ? scenarioFromPosition(matchingPos) : null;
  }, [activeSignal, selectedCoin.id, openScenarioPositions, nowMs]);

  useEffect(() => {
    if (!activeScenario) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activeScenario]);

  const ticker = getTicker(selectedCoin.id);
  const marketFeedPrice = ticker?.price ?? selectedCoin.basePrice;
  const hasGenuineWsPrice =
    selectedCoin.category === 'crypto' &&
    !selectedCoin.customPrice &&
    !selectedCoin.priceTarget &&
    (ticker?.source === 'binance' || ticker?.source === 'okx') &&
    typeof ticker?.price === 'number' &&
    ticker.price > 0;
  const signalDataUnavailable =
    Boolean(activeSignal) &&
    signalGenuineFeed.checked &&
    !signalGenuineFeed.available &&
    !hasGenuineWsPrice;
  const livePrice = activeSignal
    ? hasGenuineWsPrice
      ? ticker!.price
      : (signalGenuineFeed.price ?? marketFeedPrice)
    : marketFeedPrice;

  const chg = ticker?.change24h ?? selectedCoin.change24h;
  const high24h = ticker?.high24h ?? selectedCoin.high24h;
  const low24h = ticker?.low24h ?? selectedCoin.low24h;
  const volume24h = ticker?.volume24h ?? selectedCoin.volume24h;
  const spreadBps = selectedCoin.spreadBps || 4;
  const spreadUsd = livePrice * (spreadBps / 10000);

  const numericInput = Number(sizeInput) || 0;
  const sizeUsd = sizeUnit === 'usd' ? numericInput : numericInput * livePrice;
  const estLots = livePrice > 0 ? sizeUsd / livePrice : 0;
  const marginRequired = leverage > 0 ? sizeUsd / leverage : sizeUsd;
  const feeEst = sizeUsd * 0.0006;
  const execPrice = orderType === 'limit' && Number(limitPrice) > 0 ? Number(limitPrice) : livePrice;
  const estLiqPrice =
    execPrice > 0 && leverage > 0
      ? side === 'buy'
        ? execPrice * (1 - 0.85 / leverage)
        : execPrice * (1 + 0.85 / leverage)
      : 0;

  const applyAllocationPct = (pct: number) => {
    const avail = Math.max(0, wallet?.tradeProfitBalance ?? 0);
    const maxNotional = (avail * pct * leverage) / (1 + leverage * 0.0008);
    const clampedNotional = Math.max(0, Math.floor(maxNotional * 100) / 100);
    if (sizeUnit === 'usd') {
      setSizeInput(clampedNotional.toFixed(2));
    } else if (livePrice > 0) {
      setSizeInput((clampedNotional / livePrice).toFixed(4));
    }
  };

  const handleSelectOrderBookPrice = (price: number) => {
    setOrderType('limit');
    setLimitPrice(price.toFixed(selectedCoin.decimals));
    showToast(`Limit price set to $${formatPrice(price, selectedCoin.decimals)}`, 'info');
  };

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!Number.isFinite(sizeUsd) || sizeUsd < 1) {
      showToast('Enter a valid trade amount (minimum $1.00).', 'error');
      return;
    }
    if (orderType === 'limit' && (!Number(limitPrice) || Number(limitPrice) <= 0)) {
      showToast('Enter a valid Limit Price.', 'error');
      return;
    }
    if (!walletLoading && wallet && wallet.tradeProfitBalance < marginRequired + feeEst) {
      showToast(
        `Insufficient Trade Account Balance. Needed ${formatUsd(marginRequired + feeEst)}, available ${formatUsd(wallet.tradeProfitBalance)}.`,
        'error'
      );
      return;
    }

    setSubmitting(true);
    try {
      await openOrder({
        coinId: selectedCoin.id,
        side,
        orderType,
        sizeUsd: Number(sizeUsd.toFixed(2)),
        leverage,
        marketPrice: marketFeedPrice,
        limitPrice: orderType === 'limit' ? Number(limitPrice) : null,
        takeProfit: takeProfit ? Number(takeProfit) : null,
        stopLoss: stopLoss ? Number(stopLoss) : null,
      });
      showToast(`${side.toUpperCase()} ${selectedCoin.symbol} ${orderType} order placed!`, 'success');
      navigate('/positions');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to execute order.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-[1440px] mx-auto p-3 sm:p-4 lg:p-6 space-y-4">
      {/* Pair Stats Header */}
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <CoinBadge coin={selectedCoin.symbol} color={selectedCoin.badgeColor} />
            <div className="min-w-0">
              <select
                aria-label="Select trading pair"
                value={selectedCoin.id}
                onChange={(e) => setSearchParams({ coin: e.target.value })}
                className="bg-transparent text-base sm:text-lg font-bold text-white focus:outline-none cursor-pointer max-w-full"
              >
                {coins.map((c) => (
                  <option key={c.id} value={c.id} className="bg-[#14141B] text-white">
                    {c.symbol} — {c.name}
                  </option>
                ))}
              </select>
              <div className="text-[11px] sm:text-xs text-zinc-400">
                Perpetual · Cross Margin · Up to {selectedCoin.maxLeverage}x
              </div>
            </div>
          </div>

          <div className="flex items-center gap-4 sm:gap-6 ml-auto">
            <div className="text-right sm:text-left">
              <div className="text-lg sm:text-2xl font-bold font-mono-tabular text-white">
                {signalDataUnavailable ? (
                  <span className="text-amber-400 text-base sm:text-lg">Data unavailable</span>
                ) : (
                  `$${formatPrice(livePrice, selectedCoin.decimals)}`
                )}
              </div>
              {activeScenario ? (
                <div className="text-[11px] font-mono-tabular text-[#AB9FF2] flex items-center justify-end sm:justify-start gap-1">
                  <Clock className="w-3 h-3" />
                  <span>Timed signal · {formatCountdown(activeScenario.expiresAtMs - nowMs)}</span>
                </div>
              ) : (
                <div
                  className={`text-xs font-mono-tabular flex items-center justify-end sm:justify-start gap-1 ${
                    chg >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                  }`}
                >
                  {chg >= 0 ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                  <span>
                    {chg >= 0 ? '+' : ''}
                    {chg.toFixed(2)}% (24h)
                  </span>
                </div>
              )}
            </div>

            <Link
              to="/positions"
              className="min-h-[38px] px-3 sm:px-3.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-semibold text-[#AB9FF2] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <Activity className="w-3.5 h-3.5" />
              <span>Positions</span>
            </Link>
          </div>
        </div>

        {/* Market Telemetry Ribbon */}
        <div className="flex items-center gap-5 sm:gap-8 pt-2 border-t border-[#23232F] scroll-x-fade text-xs font-mono-tabular">
          <div className="shrink-0">
            <div className="text-[11px] text-zinc-500">24h High</div>
            <div className="text-zinc-200 font-medium">${formatPrice(high24h, selectedCoin.decimals)}</div>
          </div>
          <div className="shrink-0">
            <div className="text-[11px] text-zinc-500">24h Low</div>
            <div className="text-zinc-200 font-medium">${formatPrice(low24h, selectedCoin.decimals)}</div>
          </div>
          <div className="shrink-0">
            <div className="text-[11px] text-zinc-500">24h Volume</div>
            <div className="text-zinc-200 font-medium">${formatCompactNumber(volume24h)}</div>
          </div>
          <div className="shrink-0">
            <div className="text-[11px] text-zinc-500">Spread</div>
            <div className="text-zinc-200 font-medium">{spreadBps} bps</div>
          </div>
          <div className="shrink-0">
            <div className="text-[11px] text-zinc-500">Price Source</div>
            <div className="text-[#AB9FF2] font-medium flex items-center gap-1">
              {signalDataUnavailable ? (
                <span className="text-amber-400">Unavailable</span>
              ) : activeSignal ? (
                <span>{signalGenuineFeed.provider || (hasGenuineWsPrice ? 'Binance / OKX' : 'Live Market')}</span>
              ) : (
                <span>Live Market</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Timed Signal Banner / Card when viewing a signal */}
      {activeSignal && (
        <div className="grid grid-cols-1">
          <SignalCard signal={activeSignal} participant={signalParticipant} />
        </div>
      )}

      {/* Mobile View Switcher (Chart vs Order Book) */}
      <div className="grid grid-cols-2 gap-2 lg:hidden rounded-2xl bg-[#14141B] border border-[#23232F] p-1">
        <button
          type="button"
          onClick={() => setMobilePanel('chart')}
          className={`min-h-[38px] rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
            mobilePanel === 'chart' ? 'bg-[#AB9FF2] text-[#0B0B0F]' : 'text-zinc-400'
          }`}
        >
          <BarChart3 className="w-3.5 h-3.5" />
          <span>Price Chart</span>
        </button>
        <button
          type="button"
          onClick={() => setMobilePanel('book')}
          className={`min-h-[38px] rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
            mobilePanel === 'book' ? 'bg-[#AB9FF2] text-[#0B0B0F]' : 'text-zinc-400'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span>Order Book</span>
        </button>
      </div>

      {/* Main Terminal Grid: Chart + Order Book + Standard Order Ticket */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <div className={`lg:col-span-6 xl:col-span-6 ${mobilePanel === 'chart' ? 'block' : 'hidden lg:block'}`}>
          <CandlestickChart
            coin={selectedCoin}
            livePrice={
              activeSignal
                ? hasGenuineWsPrice
                  ? ticker!.price
                  : signalGenuineFeed.price
                : livePrice
            }
            height={380}
            activeScenario={activeScenario}
            genuineOnly={Boolean(activeSignal)}
            autoRefreshMs={activeSignal && !isSignalExpired(activeSignal, nowMs) ? 5000 : 0}
            signalLevels={
              activeSignal
                ? {
                    entry: Number(activeSignal.entry || 0),
                    takeProfit: Number(activeSignal.takeProfit || 0) || undefined,
                    stopLoss: Number(activeSignal.stopLoss || 0) || undefined,
                  }
                : null
            }
            onGenuineFeedUpdate={activeSignal ? handleSignalFeedUpdate : undefined}
          />
        </div>

        <div className={`lg:col-span-3 xl:col-span-3 ${mobilePanel === 'book' ? 'block' : 'hidden lg:block'}`}>
          <OrderBookPanel
            coin={selectedCoin}
            livePrice={livePrice}
            onSelectPrice={handleSelectOrderBookPrice}
          />
        </div>

        <form
          onSubmit={handlePlaceOrder}
          className="lg:col-span-3 xl:col-span-3 rounded-3xl bg-[#14141B] border border-[#23232F] p-4 sm:p-5 space-y-3.5 flex flex-col justify-between"
        >
          <div className="space-y-3.5">
            <div className="text-[11px] text-zinc-400 flex items-center justify-between">
              <span className="font-semibold text-zinc-300">Live Market Order</span>
              <span>Trade Account Balance</span>
            </div>

            {/* Buy / Sell Segmented Toggle */}
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-[#0E0E14] border border-[#23232F]">
              <button
                type="button"
                onClick={() => setSide('buy')}
                className={`min-h-[40px] rounded-xl text-xs sm:text-sm font-bold transition-colors ${
                  side === 'buy' ? 'bg-[#22C55E] text-[#0B0B0F]' : 'text-zinc-400 hover:text-white'
                }`}
              >
                Buy / Long
              </button>
              <button
                type="button"
                onClick={() => setSide('sell')}
                className={`min-h-[40px] rounded-xl text-xs sm:text-sm font-bold transition-colors ${
                  side === 'sell' ? 'bg-[#EF4444] text-white' : 'text-zinc-400 hover:text-white'
                }`}
              >
                Sell / Short
              </button>
            </div>

            {/* Market / Limit */}
            <div className="grid grid-cols-2 gap-2">
              {(['market', 'limit'] as const).map((ot) => (
                <button
                  key={ot}
                  type="button"
                  onClick={() => setOrderType(ot)}
                  className={`min-h-[36px] rounded-xl text-xs font-semibold capitalize border transition-colors ${
                    orderType === ot
                      ? 'bg-[#AB9FF2]/15 border-[#AB9FF2] text-[#AB9FF2]'
                      : 'bg-[#1C1C26] border-[#2C2C3D] text-zinc-400'
                  }`}
                >
                  {ot} Order
                </button>
              ))}
            </div>

            {orderType === 'limit' && (
              <label className="block space-y-1">
                <span className="text-xs text-zinc-400">Limit Price (USD)</span>
                <input
                  type="number"
                  step="any"
                  value={limitPrice}
                  onChange={(e) => setLimitPrice(e.target.value)}
                  placeholder={livePrice.toFixed(selectedCoin.decimals)}
                  className="w-full min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-white font-mono-tabular focus:outline-none focus:border-[#AB9FF2]"
                  required
                />
              </label>
            )}

            {/* Size in USD or Lots + Allocation Presets */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span>Size ({sizeUnit === 'usd' ? 'USD' : 'Lots'})</span>
                <button
                  type="button"
                  onClick={() => setSizeUnit((u) => (u === 'usd' ? 'lots' : 'usd'))}
                  className="text-[#AB9FF2] font-semibold"
                >
                  Use {sizeUnit === 'usd' ? 'Lots' : 'USD'}
                </button>
              </div>
              <input
                type="number"
                step="any"
                min="0"
                value={sizeInput}
                onChange={(e) => setSizeInput(e.target.value)}
                className="w-full min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-white font-mono-tabular focus:outline-none focus:border-[#AB9FF2]"
                required
              />
              <div className="grid grid-cols-4 gap-1.5">
                {[0.25, 0.5, 0.75, 1].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => applyAllocationPct(pct)}
                    className="py-1 rounded-lg bg-[#1C1C26] hover:bg-[#232334] text-[11px] font-mono-tabular text-zinc-300 font-medium transition-colors"
                  >
                    {pct * 100}%
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between text-[11px] font-mono-tabular text-zinc-500">
                <span>Notional: {formatUsd(sizeUsd)}</span>
                <span>{estLots.toFixed(4)} units</span>
              </div>
            </div>

            {/* Leverage Selector */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-400">Leverage</span>
                <span className="font-mono-tabular font-bold text-[#AB9FF2]">{leverage}x</span>
              </div>
              <input
                type="range"
                min={1}
                max={selectedCoin.maxLeverage}
                value={leverage}
                onChange={(e) => setLeverage(Number(e.target.value))}
                className="w-full accent-[#AB9FF2]"
              />
              <div className="flex items-center gap-1 scroll-x-fade">
                {[2, 5, 10, 25, 50, 100, 200]
                  .filter((l) => l <= selectedCoin.maxLeverage)
                  .map((l) => (
                    <button
                      key={l}
                      type="button"
                      onClick={() => setLeverage(l)}
                      className={`px-2 py-1 rounded-lg text-[11px] font-mono-tabular font-semibold shrink-0 ${
                        leverage === l
                          ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                          : 'bg-[#1C1C26] text-zinc-400 hover:text-white'
                      }`}
                    >
                      {l}x
                    </button>
                  ))}
              </div>
            </div>

            {/* TP / SL */}
            <div className="grid grid-cols-2 gap-2.5">
              <label className="block space-y-1">
                <span className="text-[11px] text-zinc-400">Take Profit</span>
                <input
                  type="number"
                  step="any"
                  value={takeProfit}
                  onChange={(e) => setTakeProfit(e.target.value)}
                  placeholder="Optional"
                  className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-2.5 text-white font-mono-tabular focus:outline-none focus:border-[#22C55E]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] text-zinc-400">Stop Loss</span>
                <input
                  type="number"
                  step="any"
                  value={stopLoss}
                  onChange={(e) => setStopLoss(e.target.value)}
                  placeholder="Optional"
                  className="w-full min-h-[40px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-2.5 text-white font-mono-tabular focus:outline-none focus:border-[#EF4444]"
                />
              </label>
            </div>
          </div>

          <div className="space-y-3 pt-1">
            {/* Live Margin, Fee, Spread Summary */}
            <div className="rounded-2xl bg-[#0E0E14] border border-[#23232F] p-3 space-y-1 text-xs">
              <div className="flex justify-between">
                <span className="text-zinc-400">Main Balance {phantom.connected ? '(Phantom)' : ''}</span>
                {walletLoading ? (
                  <SkeletonBox className="h-4 w-16" />
                ) : (
                  <span className="font-mono-tabular text-white font-semibold">
                    {formatUsd((wallet?.mainBalance ?? 0) + phantom.phantomUsdBalance)}
                  </span>
                )}
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Trade Account Balance</span>
                {walletLoading ? (
                  <SkeletonBox className="h-4 w-16" />
                ) : (
                  <span
                    className={`font-mono-tabular font-semibold ${
                      (wallet?.tradeProfitBalance ?? 0) >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                    }`}
                  >
                    {formatUsd(wallet?.tradeProfitBalance ?? 0)}
                  </span>
                )}
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Margin Req.</span>
                <span className="font-mono-tabular text-white">{formatUsd(marginRequired)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Fee · Spread</span>
                <span className="font-mono-tabular text-zinc-300">
                  {formatUsd(feeEst)} · ${spreadUsd.toFixed(selectedCoin.decimals)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Est. Liq.</span>
                <span className="font-mono-tabular text-amber-400">
                  ${formatPrice(estLiqPrice, selectedCoin.decimals)}
                </span>
              </div>
              {!walletLoading && wallet && wallet.tradeProfitBalance < marginRequired + feeEst ? (
                <div className="text-[10px] text-amber-300 pt-1 border-t border-[#23232F] flex items-center justify-between gap-2">
                  <span>
                    Shortfall {formatUsd(Math.max(0.01, marginRequired + feeEst - wallet.tradeProfitBalance))} in Trade Account
                  </span>
                  <Link
                    to={`/wallet?tab=deposit&usd=${Math.max(0.01, marginRequired + feeEst - wallet.tradeProfitBalance).toFixed(2)}`}
                    className="font-bold text-[#AB9FF2] underline shrink-0"
                  >
                    Transfer
                  </Link>
                </div>
              ) : (
                <div className="text-[10px] text-zinc-500 pt-1 border-t border-[#23232F]">
                  Orders debit directly from Trade Account without touching your real Phantom wallet.
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className={`w-full min-h-[46px] rounded-2xl font-bold text-sm transition-all disabled:opacity-60 ${
                side === 'buy'
                  ? 'bg-[#22C55E] hover:bg-[#16A34A] text-[#0B0B0F]'
                  : 'bg-[#EF4444] hover:bg-[#DC2626] text-white'
              }`}
            >
              {submitting
                ? 'Executing...'
                : `${side === 'buy' ? 'Buy / Long' : 'Sell / Short'} ${selectedCoin.symbol}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
