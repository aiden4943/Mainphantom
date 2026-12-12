import React, { useEffect, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  fetchGenuineMarketCandles,
  fetchHistoricalCandles,
  timeframeToSeconds,
  type CandlePoint,
} from '../lib/markets';
import type { ActiveScenarioConfig } from '../lib/signalScenario';
import type { CoinConfig } from '../types';

const TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1D'] as const;

export interface SignalPriceLevels {
  entry: number;
  takeProfit?: number;
  stopLoss?: number;
}

export const CandlestickChart: React.FC<{
  coin: CoinConfig;
  livePrice: number | null;
  height?: number;
  activeScenario?: ActiveScenarioConfig | null;
  genuineOnly?: boolean;
  signalLevels?: SignalPriceLevels | null;
  defaultTimeframe?: (typeof TIMEFRAMES)[number];
  autoRefreshMs?: number;
  onGenuineFeedUpdate?: (info: {
    price: number | null;
    available: boolean;
    provider: string | null;
    error?: string;
  }) => void;
}> = ({
  coin,
  livePrice,
  height = 340,
  activeScenario = null,
  genuineOnly = false,
  signalLevels = null,
  defaultTimeframe = '15m',
  autoRefreshMs = 0,
  onGenuineFeedUpdate,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const maSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const candlesRef = useRef<CandlePoint[]>([]);
  const activeChartIdRef = useRef(0);
  const feedCbRef = useRef(onGenuineFeedUpdate);
  feedCbRef.current = onGenuineFeedUpdate;

  const [timeframe, setTimeframe] = useState<string>(defaultTimeframe);
  const [showVolume, setShowVolume] = useState(true);
  const [showMA, setShowMA] = useState(!genuineOnly);
  const [loading, setLoading] = useState(true);
  const [dataUnavailableReason, setDataUnavailableReason] = useState<string | null>(null);
  const [feedProvider, setFeedProvider] = useState<string | null>(null);
  const [latestClosePrice, setLatestClosePrice] = useState<number | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{ o: number; h: number; l: number; c: number } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let disposed = false;
    activeChartIdRef.current += 1;
    const initialWidth = el.clientWidth > 0 ? el.clientWidth : 320;

    const chart = createChart(el, {
      width: initialWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: '#0E0E14' },
        textColor: '#9CA3AF',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#1A1A26' },
        horzLines: { color: '#1A1A26' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#AB9FF2', width: 1, labelBackgroundColor: '#AB9FF2' },
        horzLine: { color: '#AB9FF2', width: 1, labelBackgroundColor: '#AB9FF2' },
      },
      rightPriceScale: {
        borderColor: '#23232F',
        scaleMargins: { top: 0.14, bottom: 0.2 },
      },
      timeScale: {
        borderColor: '#23232F',
        timeVisible: true,
        secondsVisible: timeframe === '1m',
      },
      localization: {
        priceFormatter: (p: number) => p.toFixed(coin.decimals),
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#22C55E',
      downColor: '#EF4444',
      borderUpColor: '#22C55E',
      borderDownColor: '#EF4444',
      wickUpColor: '#22C55E',
      wickDownColor: '#EF4444',
      priceLineVisible: true,
      priceLineColor: '#AB9FF2',
      lastValueVisible: true,
    });

    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.8, bottom: 0 },
    });

    const maSeries = chart.addSeries(LineSeries, {
      color: '#AB9FF2',
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
    });

    chart.subscribeCrosshairMove((param) => {
      if (disposed) return;
      if (!param.time) {
        setHoverInfo(null);
        return;
      }
      const d = param.seriesData.get(candleSeries) as
        | { open: number; high: number; low: number; close: number }
        | undefined;
      if (d) {
        setHoverInfo({ o: d.open, h: d.high, l: d.low, c: d.close });
      }
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;
    maSeriesRef.current = maSeries;
    priceLinesRef.current = [];

    const handleResize = () => {
      if (disposed || chartRef.current !== chart || !containerRef.current) return;
      const w = Math.floor(containerRef.current.clientWidth);
      if (w > 0) {
        try {
          chart.applyOptions({ width: w });
        } catch {
          // ignore resize on disposed chart
        }
      }
    };
    const ro = new ResizeObserver(handleResize);
    ro.observe(el);

    return () => {
      disposed = true;
      activeChartIdRef.current += 1;
      ro.disconnect();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      maSeriesRef.current = null;
      priceLinesRef.current = [];
      try {
        chart.remove();
      } catch {
        // ignore already disposed
      }
    };
  }, [coin.id, coin.decimals, height, timeframe]);

  // Apply/refresh price lines (Entry / TP / SL) without creating duplicates
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;

    for (const line of priceLinesRef.current) {
      try {
        series.removePriceLine(line);
      } catch {
        // ignore already removed
      }
    }
    priceLinesRef.current = [];

    const levels: SignalPriceLevels | null =
      signalLevels ||
      (activeScenario && activeScenario.entryPrice > 0
        ? { entry: activeScenario.entryPrice }
        : null);

    if (!levels) return;

    try {
      if (levels.entry > 0) {
        priceLinesRef.current.push(
          series.createPriceLine({
            price: levels.entry,
            color: '#AB9FF2',
            lineWidth: 2,
            lineStyle: 2,
            axisLabelVisible: true,
            title: 'Entry',
          })
        );
      }
      if (levels.takeProfit && levels.takeProfit > 0) {
        priceLinesRef.current.push(
          series.createPriceLine({
            price: levels.takeProfit,
            color: '#22C55E',
            lineWidth: 1,
            lineStyle: 2,
            axisLabelVisible: true,
            title: 'TP',
          })
        );
      }
      if (levels.stopLoss && levels.stopLoss > 0) {
        priceLinesRef.current.push(
          series.createPriceLine({
            price: levels.stopLoss,
            color: '#EF4444',
            lineWidth: 1,
            lineStyle: 2,
            axisLabelVisible: true,
            title: 'SL',
          })
        );
      }
    } catch {
      // ignore if series disposed
    }
  }, [
    coin.id,
    timeframe,
    height,
    signalLevels?.entry,
    signalLevels?.takeProfit,
    signalLevels?.stopLoss,
    activeScenario?.signalId,
    activeScenario?.entryPrice,
  ]);

  const loadCandlesRef = useRef<((isInitialLoad: boolean) => Promise<void>) | null>(null);

  // Load historical candles when coin or timeframe changes
  useEffect(() => {
    let active = true;
    const startChartId = activeChartIdRef.current;
    setLoading(true);

    const applyBarsToChart = (bars: CandlePoint[], fitContent: boolean) => {
      if (
        !active ||
        startChartId !== activeChartIdRef.current ||
        !chartRef.current ||
        !candleSeriesRef.current ||
        !volumeSeriesRef.current ||
        !maSeriesRef.current
      ) {
        return;
      }
      candlesRef.current = bars;

      try {
        candleSeriesRef.current.setData(
          bars.map((b) => ({
            time: b.time as UTCTimestamp,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
          }))
        );

        volumeSeriesRef.current.setData(
          showVolume
            ? bars.map((b) => ({
                time: b.time as UTCTimestamp,
                value: b.volume,
                color: b.close >= b.open ? 'rgba(34, 197, 94, 0.25)' : 'rgba(239, 68, 68, 0.25)',
              }))
            : []
        );

        if (showMA && bars.length >= 20) {
          const maData = bars.slice(19).map((_, idx) => {
            const slice = bars.slice(idx, idx + 20);
            const avg = slice.reduce((acc, cur) => acc + cur.close, 0) / 20;
            return { time: bars[idx + 19].time as UTCTimestamp, value: avg };
          });
          maSeriesRef.current.setData(maData);
        } else {
          maSeriesRef.current.setData([]);
        }

        if (fitContent) {
          chartRef.current.timeScale().fitContent();
        }
      } catch {
        // ignore if chart disposed concurrently
      }
    };

    const loadCandles = async (isInitialLoad: boolean) => {
      if (genuineOnly) {
        const res = await fetchGenuineMarketCandles(coin, timeframe);
        if (!active || startChartId !== activeChartIdRef.current) return;
        if (!res.available || res.candles.length === 0) {
          candlesRef.current = [];
          setDataUnavailableReason(res.error || `Live market data unavailable for ${coin.symbol}.`);
          setFeedProvider(null);
          setLatestClosePrice(null);
          try {
            candleSeriesRef.current?.setData([]);
            volumeSeriesRef.current?.setData([]);
            maSeriesRef.current?.setData([]);
          } catch {
            // ignore
          }
          feedCbRef.current?.({
            price: null,
            available: false,
            provider: null,
            error: res.error,
          });
          if (isInitialLoad) setLoading(false);
          return;
        }

        setDataUnavailableReason(null);
        setFeedProvider(res.provider);
        const latest = res.currentPrice ?? res.candles[res.candles.length - 1].close;
        setLatestClosePrice(latest);
        applyBarsToChart(res.candles, isInitialLoad);
        feedCbRef.current?.({
          price: latest,
          available: true,
          provider: res.provider,
        });
        if (isInitialLoad) setLoading(false);
        return;
      }

      const bars = await fetchHistoricalCandles(coin, timeframe, livePrice || coin.basePrice);
      if (!active || startChartId !== activeChartIdRef.current) return;
      setDataUnavailableReason(null);
      setLatestClosePrice(bars.length > 0 ? bars[bars.length - 1].close : null);
      applyBarsToChart(bars, isInitialLoad);
      if (isInitialLoad) setLoading(false);
    };

    loadCandlesRef.current = loadCandles;
    void loadCandles(true);

    return () => {
      active = false;
      if (loadCandlesRef.current === loadCandles) {
        loadCandlesRef.current = null;
      }
    };
    // Intentionally omit livePrice from deps so history doesn't refetch on every tick
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coin.id, coin.symbol, coin.category, timeframe, coin.customPrice, coin.priceTarget, genuineOnly]);

  // Poll genuine market candles while active without triggering a loading reset when trade completes
  useEffect(() => {
    if (!genuineOnly || autoRefreshMs < 3000) return;
    const pollId = setInterval(() => {
      void loadCandlesRef.current?.(false);
    }, autoRefreshMs);
    return () => clearInterval(pollId);
  }, [genuineOnly, autoRefreshMs]);

  // Toggle volume & MA without refetching candles
  useEffect(() => {
    const bars = candlesRef.current;
    if (!chartRef.current || !volumeSeriesRef.current || !maSeriesRef.current || bars.length === 0) return;

    try {
      volumeSeriesRef.current.setData(
        showVolume
          ? bars.map((b) => ({
              time: b.time as UTCTimestamp,
              value: b.volume,
              color: b.close >= b.open ? 'rgba(34, 197, 94, 0.25)' : 'rgba(239, 68, 68, 0.25)',
            }))
          : []
      );

      if (showMA && bars.length >= 20) {
        const maData = bars.slice(19).map((_, idx) => {
          const slice = bars.slice(idx, idx + 20);
          const avg = slice.reduce((acc, cur) => acc + cur.close, 0) / 20;
          return { time: bars[idx + 19].time as UTCTimestamp, value: avg };
        });
        maSeriesRef.current.setData(maData);
      } else {
        maSeriesRef.current.setData([]);
      }
    } catch {
      // ignore if series disposed
    }
  }, [showVolume, showMA]);

  // Update active live candle on genuine price ticks
  useEffect(() => {
    if (
      !chartRef.current ||
      !candleSeriesRef.current ||
      !livePrice ||
      livePrice <= 0 ||
      candlesRef.current.length === 0 ||
      dataUnavailableReason
    ) {
      return;
    }
    const step = timeframeToSeconds(timeframe === '1D' ? '1d' : timeframe);
    const bucket = Math.floor(Date.now() / 1000 / step) * step;
    const bars = candlesRef.current;
    const last = bars[bars.length - 1];

    try {
      if (bucket > last.time) {
        const nextBar: CandlePoint = {
          time: bucket,
          open: last.close,
          high: Math.max(last.close, livePrice),
          low: Math.min(last.close, livePrice),
          close: livePrice,
          volume: 0,
        };
        bars.push(nextBar);
        candleSeriesRef.current.update({
          time: nextBar.time as UTCTimestamp,
          open: nextBar.open,
          high: nextBar.high,
          low: nextBar.low,
          close: nextBar.close,
        });
      } else {
        last.close = livePrice;
        last.high = Math.max(last.high, livePrice);
        last.low = Math.min(last.low, livePrice);
        candleSeriesRef.current.update({
          time: last.time as UTCTimestamp,
          open: last.open,
          high: last.high,
          low: last.low,
          close: last.close,
        });
      }
      setLatestClosePrice(livePrice);
    } catch {
      // ignore if series disposed during unmount
    }
  }, [livePrice, timeframe, dataUnavailableReason]);

  const latestBar = candlesRef.current[candlesRef.current.length - 1];
  const displayClose = livePrice && livePrice > 0 ? livePrice : latestClosePrice ?? latestBar?.close;
  const displayBar =
    !dataUnavailableReason && (hoverInfo || (latestBar && displayClose ? { o: latestBar.open, h: latestBar.high, l: latestBar.low, c: displayClose } : null));

  return (
    <div className="rounded-2xl bg-[#0E0E14] border border-[#23232F] overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 border-b border-[#23232F]">
        <div className="flex items-center gap-1 scroll-x-fade">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => setTimeframe(tf)}
              className={`px-2 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                timeframe === tf
                  ? 'bg-[#AB9FF2] text-[#0B0B0F] font-semibold'
                  : 'text-zinc-400 hover:text-white hover:bg-[#1C1C26]'
              }`}
            >
              {tf}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          {genuineOnly && feedProvider && !dataUnavailableReason && (
            <span className="px-2 py-0.5 rounded-lg bg-[#22C55E]/15 border border-[#22C55E]/30 text-[10px] font-semibold text-[#22C55E] whitespace-nowrap">
              {feedProvider} Live
            </span>
          )}
          <button
            type="button"
            onClick={() => setShowMA((v) => !v)}
            className={`px-2 py-1 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap ${
              showMA ? 'bg-[#AB9FF2]/20 text-[#AB9FF2] border border-[#AB9FF2]/40' : 'text-zinc-400 bg-[#1C1C26]'
            }`}
          >
            MA20
          </button>
          <button
            type="button"
            onClick={() => setShowVolume((v) => !v)}
            className={`px-2 py-1 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap ${
              showVolume ? 'bg-[#22C55E]/20 text-[#22C55E] border border-[#22C55E]/40' : 'text-zinc-400 bg-[#1C1C26]'
            }`}
          >
            Vol
          </button>
        </div>
      </div>

      {displayBar && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-[11px] font-mono-tabular text-zinc-400 border-b border-[#1A1A26]">
          <span>O {displayBar.o.toFixed(coin.decimals)}</span>
          <span>H {displayBar.h.toFixed(coin.decimals)}</span>
          <span>L {displayBar.l.toFixed(coin.decimals)}</span>
          <span className="text-white font-semibold">C {displayBar.c.toFixed(coin.decimals)}</span>
        </div>
      )}

      <div className="relative w-full" style={{ height }}>
        <div ref={containerRef} className="w-full h-full" />
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#0E0E14]/85">
            <div className="h-6 w-6 rounded-full border-2 border-[#AB9FF2] border-t-transparent animate-spin" />
          </div>
        )}
        {!loading && dataUnavailableReason && (
          <div className="absolute inset-0 flex flex-col items-center justify-center px-4 text-center bg-[#0E0E14]/95 space-y-1.5">
            <div className="text-xs font-semibold text-amber-300">Live Market Data Unavailable</div>
            <div className="text-[11px] text-zinc-400 max-w-xs leading-relaxed">
              {dataUnavailableReason}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
