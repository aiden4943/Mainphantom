import type { VercelRequest, VercelResponse } from '@vercel/node';

export interface GenuineCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const YAHOO_SYMBOL_MAP: Record<string, string> = {
  EURUSD: 'EURUSD=X',
  GBPUSD: 'GBPUSD=X',
  USDJPY: 'USDJPY=X',
  XAUUSD: 'GC=F',
  XAGUSD: 'SI=F',
};

function normalizeCoinSymbol(coinIdRaw: string, pairRaw?: string): {
  coinId: string;
  base: string;
  quote: string;
  isCrypto: boolean;
} {
  const fromPair = String(pairRaw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const coinId = (String(coinIdRaw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || fromPair);

  if (coinId in YAHOO_SYMBOL_MAP) {
    return {
      coinId,
      base: coinId.slice(0, 3),
      quote: coinId.slice(3),
      isCrypto: false,
    };
  }

  if (coinId.endsWith('USDT') && coinId.length > 4) {
    return {
      coinId,
      base: coinId.slice(0, -4),
      quote: 'USDT',
      isCrypto: true,
    };
  }
  if (coinId.endsWith('USD') && coinId.length > 3) {
    return {
      coinId,
      base: coinId.slice(0, -3),
      quote: 'USD',
      isCrypto: true,
    };
  }
  return {
    coinId,
    base: coinId,
    quote: 'USDT',
    isCrypto: true,
  };
}

function normalizeTimeframe(tfRaw: string): '1m' | '5m' | '15m' | '1h' | '4h' | '1d' {
  const clean = String(tfRaw || '15m').trim();
  switch (clean) {
    case '1m':
    case '5m':
    case '15m':
    case '1h':
    case '4h':
      return clean;
    case '1d':
    case '1D':
      return '1d';
    default:
      return '15m';
  }
}

function tfSeconds(tf: '1m' | '5m' | '15m' | '1h' | '4h' | '1d'): number {
  switch (tf) {
    case '1m': return 60;
    case '5m': return 300;
    case '15m': return 900;
    case '1h': return 3600;
    case '4h': return 14400;
    case '1d': return 86400;
  }
}

function sanitizeCandles(list: GenuineCandle[]): GenuineCandle[] {
  const byTime = new Map<number, GenuineCandle>();
  for (const c of list) {
    if (
      Number.isFinite(c.time) &&
      c.time > 0 &&
      Number.isFinite(c.open) && c.open > 0 &&
      Number.isFinite(c.high) && c.high > 0 &&
      Number.isFinite(c.low) && c.low > 0 &&
      Number.isFinite(c.close) && c.close > 0
    ) {
      byTime.set(Math.floor(c.time), {
        time: Math.floor(c.time),
        open: c.open,
        high: Math.max(c.high, c.open, c.close),
        low: Math.min(c.low, c.open, c.close),
        close: c.close,
        volume: Number.isFinite(c.volume) && c.volume >= 0 ? c.volume : 0,
      });
    }
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

async function fetchBinanceCandles(
  binanceSymbol: string,
  tf: '1m' | '5m' | '15m' | '1h' | '4h' | '1d'
): Promise<{ candles: GenuineCandle[]; provider: string } | null> {
  try {
    const resp = await fetch(
      `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(binanceSymbol)}&interval=${tf}&limit=160`,
      { signal: AbortSignal.timeout(4500) }
    );
    if (!resp.ok) return null;
    const rows = (await resp.json()) as unknown[];
    if (!Array.isArray(rows) || rows.length < 2) return null;
    const candles = sanitizeCandles(
      rows
        .filter((r): r is [number, string, string, string, string, string] => Array.isArray(r) && r.length >= 6)
        .map((r) => ({
          time: Math.floor(Number(r[0]) / 1000),
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: Number(r[5]),
        }))
    );
    return candles.length >= 2 ? { candles, provider: 'Binance' } : null;
  } catch {
    return null;
  }
}

async function fetchOkxCandles(
  base: string,
  tf: '1m' | '5m' | '15m' | '1h' | '4h' | '1d'
): Promise<{ candles: GenuineCandle[]; provider: string } | null> {
  const barMap: Record<typeof tf, string> = {
    '1m': '1m',
    '5m': '5m',
    '15m': '15m',
    '1h': '1H',
    '4h': '4H',
    '1d': '1D',
  };
  try {
    const instId = `${base}-USDT`;
    const resp = await fetch(
      `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(instId)}&bar=${barMap[tf]}&limit=140`,
      { signal: AbortSignal.timeout(4500) }
    );
    if (!resp.ok) return null;
    const json = (await resp.json()) as { data?: string[][] };
    if (!Array.isArray(json.data) || json.data.length < 2) return null;
    const candles = sanitizeCandles(
      json.data.map((r) => ({
        time: Math.floor(Number(r[0]) / 1000),
        open: Number(r[1]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[5]),
      }))
    );
    return candles.length >= 2 ? { candles, provider: 'OKX' } : null;
  } catch {
    return null;
  }
}

async function fetchCoinbaseCandles(
  base: string,
  tf: '1m' | '5m' | '15m' | '1h' | '4h' | '1d'
): Promise<{ candles: GenuineCandle[]; provider: string } | null> {
  // Coinbase natively supports 60, 300, 900, 3600, 21600, 86400; for 4h aggregate 1h bars
  const gran = tf === '4h' ? 3600 : tfSeconds(tf);
  try {
    const resp = await fetch(
      `https://api.exchange.coinbase.com/products/${encodeURIComponent(`${base}-USD`)}/candles?granularity=${gran}`,
      {
        headers: { 'User-Agent': 'PhantomTradex/1.0' },
        signal: AbortSignal.timeout(4500),
      }
    );
    if (!resp.ok) return null;
    const rows = (await resp.json()) as number[][];
    if (!Array.isArray(rows) || rows.length < 2) return null;
    const raw = sanitizeCandles(
      rows.map((r) => ({
        time: Number(r[0]),
        low: Number(r[1]),
        high: Number(r[2]),
        open: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[5]),
      }))
    );
    if (tf !== '4h') {
      return raw.length >= 2 ? { candles: raw.slice(-160), provider: 'Coinbase' } : null;
    }
    const grouped = aggregateCandles(raw, 14400);
    return grouped.length >= 2 ? { candles: grouped.slice(-160), provider: 'Coinbase' } : null;
  } catch {
    return null;
  }
}

function aggregateCandles(bars: GenuineCandle[], bucketSec: number): GenuineCandle[] {
  const buckets = new Map<number, GenuineCandle>();
  for (const bar of bars) {
    const key = Math.floor(bar.time / bucketSec) * bucketSec;
    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, { ...bar, time: key });
    } else {
      existing.high = Math.max(existing.high, bar.high);
      existing.low = Math.min(existing.low, bar.low);
      existing.close = bar.close;
      existing.volume += bar.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

async function fetchYahooCandles(
  yahooSymbol: string,
  tf: '1m' | '5m' | '15m' | '1h' | '4h' | '1d'
): Promise<{ candles: GenuineCandle[]; currentPrice: number | null; provider: string } | null> {
  const paramsByTf: Record<typeof tf, { range: string; interval: string }> = {
    '1m': { range: '1d', interval: '1m' },
    '5m': { range: '5d', interval: '5m' },
    '15m': { range: '5d', interval: '15m' },
    '1h': { range: '1mo', interval: '60m' },
    '4h': { range: '3mo', interval: '60m' },
    '1d': { range: '6mo', interval: '1d' },
  };
  const cfg = paramsByTf[tf];
  try {
    const resp = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?range=${cfg.range}&interval=${cfg.interval}`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      chart?: {
        result?: Array<{
          meta?: { regularMarketPrice?: number };
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
              volume?: Array<number | null>;
            }>;
          };
        }>;
      };
    };
    const res = json.chart?.result?.[0];
    const ts = res?.timestamp;
    const q = res?.indicators?.quote?.[0];
    if (!Array.isArray(ts) || !q || ts.length < 2) return null;

    const list: GenuineCandle[] = [];
    for (let i = 0; i < ts.length; i++) {
      const o = q.open?.[i];
      const h = q.high?.[i];
      const l = q.low?.[i];
      const c = q.close?.[i];
      const v = q.volume?.[i] ?? 0;
      if (
        typeof ts[i] === 'number' &&
        typeof o === 'number' &&
        typeof h === 'number' &&
        typeof l === 'number' &&
        typeof c === 'number' &&
        o > 0 && h > 0 && l > 0 && c > 0
      ) {
        list.push({
          time: ts[i],
          open: o,
          high: h,
          low: l,
          close: c,
          volume: typeof v === 'number' && Number.isFinite(v) ? v : 0,
        });
      }
    }
    const clean = sanitizeCandles(list);
    const finalBars = tf === '4h' ? aggregateCandles(clean, 14400) : clean;
    if (finalBars.length < 2) return null;
    const marketPrice =
      typeof res?.meta?.regularMarketPrice === 'number' && res.meta.regularMarketPrice > 0
        ? res.meta.regularMarketPrice
        : finalBars[finalBars.length - 1].close;
    return {
      candles: finalBars.slice(-160),
      currentPrice: marketPrice,
      provider: 'Yahoo Finance',
    };
  } catch {
    return null;
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.status(405).json({ ok: false, available: false, error: 'Method not allowed' });
    return;
  }

  res.setHeader('Cache-Control', 'no-store, max-age=0');

  const coinIdRaw = String(req.query?.coinId || '');
  const pairRaw = String(req.query?.pair || '');
  const tf = normalizeTimeframe(String(req.query?.timeframe || '15m'));
  const norm = normalizeCoinSymbol(coinIdRaw, pairRaw);

  if (!norm.coinId) {
    res.status(400).json({
      ok: false,
      available: false,
      candles: [],
      currentPrice: null,
      error: 'Missing trading pair identifier.',
    });
    return;
  }

  if (!norm.isCrypto) {
    const yahooSym = YAHOO_SYMBOL_MAP[norm.coinId];
    const yahooRes = yahooSym ? await fetchYahooCandles(yahooSym, tf) : null;
    if (!yahooRes) {
      res.status(503).json({
        ok: false,
        available: false,
        candles: [],
        currentPrice: null,
        provider: null,
        error: `Live market data is currently unavailable for ${norm.coinId}.`,
      });
      return;
    }
    res.status(200).json({
      ok: true,
      available: true,
      coinId: norm.coinId,
      timeframe: tf,
      provider: yahooRes.provider,
      currentPrice: yahooRes.currentPrice,
      candles: yahooRes.candles,
      updatedAtMs: Date.now(),
    });
    return;
  }

  const binanceSym = `${norm.base}USDT`;
  const result =
    (await fetchBinanceCandles(binanceSym, tf)) ||
    (await fetchOkxCandles(norm.base, tf)) ||
    (await fetchCoinbaseCandles(norm.base, tf));

  if (!result || result.candles.length === 0) {
    res.status(503).json({
      ok: false,
      available: false,
      candles: [],
      currentPrice: null,
      provider: null,
      error: `Live market data is currently unavailable for ${norm.coinId}.`,
    });
    return;
  }

  const last = result.candles[result.candles.length - 1];
  res.status(200).json({
    ok: true,
    available: true,
    coinId: norm.coinId,
    timeframe: tf,
    provider: result.provider,
    currentPrice: last.close,
    candles: result.candles,
    updatedAtMs: Date.now(),
  });
}
