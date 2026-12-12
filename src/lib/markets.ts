import type { CoinConfig, LiveTicker } from '../types';

export interface CandlePoint {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export const DEFAULT_MARKET_COINS: CoinConfig[] = [
  { id: 'BTCUSDT', symbol: 'BTC/USDT', name: 'Bitcoin', category: 'crypto', decimals: 2, spreadBps: 4, maxLeverage: 100, basePrice: 94250, change24h: 2.45, high24h: 95400, low24h: 91800, volume24h: 2450000000, active: true, badgeColor: '#F7931A' },
  { id: 'ETHUSDT', symbol: 'ETH/USDT', name: 'Ethereum', category: 'crypto', decimals: 2, spreadBps: 5, maxLeverage: 100, basePrice: 3420, change24h: 1.82, high24h: 3495, low24h: 3310, volume24h: 1180000000, active: true, badgeColor: '#627EEA' },
  { id: 'SOLUSDT', symbol: 'SOL/USDT', name: 'Solana', category: 'crypto', decimals: 2, spreadBps: 6, maxLeverage: 50, basePrice: 214.6, change24h: 4.18, high24h: 221.0, low24h: 204.2, volume24h: 680000000, active: true, badgeColor: '#14F195' },
  { id: 'BNBUSDT', symbol: 'BNB/USDT', name: 'BNB', category: 'crypto', decimals: 2, spreadBps: 6, maxLeverage: 50, basePrice: 685.4, change24h: 0.94, high24h: 694.0, low24h: 672.1, volume24h: 310000000, active: true, badgeColor: '#F3BA2F' },
  { id: 'XRPUSDT', symbol: 'XRP/USDT', name: 'Ripple', category: 'crypto', decimals: 4, spreadBps: 8, maxLeverage: 50, basePrice: 2.38, change24h: 3.12, high24h: 2.45, low24h: 2.26, volume24h: 490000000, active: true, badgeColor: '#3B82F6' },
  { id: 'DOGEUSDT', symbol: 'DOGE/USDT', name: 'Dogecoin', category: 'crypto', decimals: 5, spreadBps: 10, maxLeverage: 25, basePrice: 0.3845, change24h: -1.42, high24h: 0.401, low24h: 0.378, volume24h: 295000000, active: true, badgeColor: '#C2A633' },
  { id: 'AVAXUSDT', symbol: 'AVAX/USDT', name: 'Avalanche', category: 'crypto', decimals: 2, spreadBps: 8, maxLeverage: 50, basePrice: 44.8, change24h: 2.05, high24h: 46.2, low24h: 43.1, volume24h: 145000000, active: true, badgeColor: '#E84142' },
  { id: 'LINKUSDT', symbol: 'LINK/USDT', name: 'Chainlink', category: 'crypto', decimals: 2, spreadBps: 8, maxLeverage: 50, basePrice: 24.15, change24h: 5.2, high24h: 24.9, low24h: 22.8, volume24h: 162000000, active: true, badgeColor: '#2A5ADA' },
  { id: 'EURUSD', symbol: 'EUR/USD', name: 'Euro / US Dollar', category: 'forex', decimals: 5, spreadBps: 2, maxLeverage: 200, basePrice: 1.0542, change24h: 0.18, high24h: 1.0575, low24h: 1.0508, volume24h: 920000000, active: true, badgeColor: '#38BDF8' },
  { id: 'GBPUSD', symbol: 'GBP/USD', name: 'British Pound / USD', category: 'forex', decimals: 5, spreadBps: 2, maxLeverage: 200, basePrice: 1.2738, change24h: -0.14, high24h: 1.2781, low24h: 1.2702, volume24h: 640000000, active: true, badgeColor: '#A855F7' },
  { id: 'USDJPY', symbol: 'USD/JPY', name: 'US Dollar / Yen', category: 'forex', decimals: 3, spreadBps: 2, maxLeverage: 200, basePrice: 151.42, change24h: 0.42, high24h: 151.95, low24h: 150.65, volume24h: 780000000, active: true, badgeColor: '#F43F5E' },
  { id: 'XAUUSD', symbol: 'XAU/USD', name: 'Gold Spot', category: 'metals', decimals: 2, spreadBps: 3, maxLeverage: 100, basePrice: 2664.5, change24h: 0.78, high24h: 2678.0, low24h: 2641.2, volume24h: 890000000, active: true, badgeColor: '#FBBF24' },
  { id: 'XAGUSD', symbol: 'XAG/USD', name: 'Silver Spot', category: 'metals', decimals: 3, spreadBps: 5, maxLeverage: 50, basePrice: 31.42, change24h: 1.15, high24h: 31.88, low24h: 30.94, volume24h: 210000000, active: true, badgeColor: '#94A3B8' },
];

export function computeTargetAdjustedPrice(coin: CoinConfig, baseLivePrice: number): number {
  if (coin.customPrice && coin.customPrice > 0 && !coin.priceTarget) {
    return coin.customPrice;
  }
  if (coin.priceTarget && coin.priceTarget > 0) {
    const start = coin.customPrice || coin.basePrice || baseLivePrice;
    const targetAt = coin.targetAtMs || Date.now();
    const now = Date.now();
    if (now >= targetAt) return coin.priceTarget;
    const windowMs = Math.max(60_000, targetAt - (now - 3600_000));
    const progress = Math.min(1, Math.max(0, 1 - (targetAt - now) / windowMs));
    return Number((start + (coin.priceTarget - start) * progress).toFixed(coin.decimals));
  }
  return baseLivePrice;
}

export function timeframeToSeconds(tf: string): number {
  switch (tf) {
    case '1m': return 60;
    case '5m': return 300;
    case '15m': return 900;
    case '1h': return 3600;
    case '4h': return 14400;
    case '1d': return 86400;
    default: return 900;
  }
}

export function generateAnchoredCandles(
  anchorPrice: number,
  timeframe: string,
  count = 160,
  seedStr = 'ASSET'
): CandlePoint[] {
  const step = timeframeToSeconds(timeframe);
  const nowSec = Math.floor(Date.now() / 1000);
  const latestOpenSec = Math.floor(nowSec / step) * step;
  const candles: CandlePoint[] = [];

  let hash = 0;
  for (let i = 0; i < seedStr.length; i++) {
    hash = (hash * 31 + seedStr.charCodeAt(i)) >>> 0;
  }

  // Walk backwards from anchorPrice so the latest candle closes right at anchorPrice
  const closes: number[] = new Array(count);
  closes[count - 1] = anchorPrice;
  const volScale = anchorPrice * (timeframe === '1d' ? 0.015 : timeframe === '4h' ? 0.008 : 0.0025);

  for (let i = count - 2; i >= 0; i--) {
    hash = (hash * 1664525 + 1013904223) >>> 0;
    const r = (hash % 1000) / 1000 - 0.5;
    closes[i] = Math.max(anchorPrice * 0.4, closes[i + 1] - r * volScale);
  }

  for (let i = 0; i < count; i++) {
    const t = latestOpenSec - (count - 1 - i) * step;
    const open = i === 0 ? closes[0] : closes[i - 1];
    const close = closes[i];
    hash = (hash * 1664525 + 1013904223) >>> 0;
    const wickUp = ((hash % 100) / 100) * volScale * 0.55;
    hash = (hash * 1664525 + 1013904223) >>> 0;
    const wickDown = ((hash % 100) / 100) * volScale * 0.55;
    candles.push({
      time: t,
      open,
      high: Math.max(open, close) + wickUp,
      low: Math.max(0.000001, Math.min(open, close) - wickDown),
      close,
      volume: Math.round(500 + ((hash % 5000) * (anchorPrice > 100 ? 1 : 10))),
    });
  }
  return candles;
}

export async function fetchHistoricalCandles(
  coin: CoinConfig,
  timeframe: string,
  currentAnchorPrice: number
): Promise<CandlePoint[]> {
  const interval = timeframe === '1D' ? '1d' : timeframe;
  if (coin.category === 'crypto' && !coin.customPrice && !coin.priceTarget) {
    // Primary: Binance REST Klines
    try {
      const resp = await fetch(
        `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(coin.id)}&interval=${interval}&limit=160`,
        { signal: AbortSignal.timeout(4500) }
      );
      if (resp.ok) {
        const rows = (await resp.json()) as unknown[];
        if (Array.isArray(rows) && rows.length > 10) {
          return rows.map((r) => {
            const arr = r as [number, string, string, string, string, string];
            return {
              time: Math.floor(Number(arr[0]) / 1000),
              open: Number(arr[1]),
              high: Number(arr[2]),
              low: Number(arr[3]),
              close: Number(arr[4]),
              volume: Number(arr[5]),
            };
          });
        }
      }
    } catch {
      // Fall through to OKX
    }

    // Secondary: OKX REST Candles
    try {
      const instId = coin.id.replace(/USDT$/, '-USDT');
      const barMap: Record<string, string> = {
        '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1D', '1D': '1D',
      };
      const bar = barMap[interval] || '15m';
      const resp = await fetch(
        `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(instId)}&bar=${bar}&limit=140`,
        { signal: AbortSignal.timeout(4500) }
      );
      if (resp.ok) {
        const json = (await resp.json()) as { data?: string[][] };
        if (Array.isArray(json.data) && json.data.length > 10) {
          return json.data
            .slice()
            .reverse()
            .map((r) => ({
              time: Math.floor(Number(r[0]) / 1000),
              open: Number(r[1]),
              high: Number(r[2]),
              low: Number(r[3]),
              close: Number(r[4]),
              volume: Number(r[5]),
            }));
        }
      }
    } catch {
      // Fall through to anchored history
    }
  }

  return generateAnchoredCandles(currentAnchorPrice || coin.basePrice, interval, 160, coin.id);
}

export interface GenuineMarketCandlesResult {
  available: boolean;
  candles: CandlePoint[];
  currentPrice: number | null;
  provider: string | null;
  updatedAtMs: number;
  error?: string;
}

export async function fetchGenuineMarketCandles(
  coin: Pick<CoinConfig, 'id' | 'symbol' | 'category'>,
  timeframe: string
): Promise<GenuineMarketCandlesResult> {
  const interval = timeframe === '1D' ? '1d' : timeframe;
  const cleanId = String(coin.id || coin.symbol || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

  // Primary: server-side market-candles bridge (Binance, OKX, Coinbase, Yahoo Finance)
  try {
    const resp = await fetch(
      `/api/market-candles?coinId=${encodeURIComponent(cleanId)}&pair=${encodeURIComponent(coin.symbol)}&timeframe=${encodeURIComponent(interval)}`,
      { cache: 'no-store', signal: AbortSignal.timeout(6000) }
    );
    const json = (await resp.json().catch(() => null)) as
      | {
          ok?: boolean;
          available?: boolean;
          candles?: CandlePoint[];
          currentPrice?: number | null;
          provider?: string | null;
          updatedAtMs?: number;
          error?: string;
        }
      | null;
    if (json && json.available && Array.isArray(json.candles) && json.candles.length > 0) {
      return {
        available: true,
        candles: json.candles,
        currentPrice:
          typeof json.currentPrice === 'number' && json.currentPrice > 0
            ? json.currentPrice
            : json.candles[json.candles.length - 1].close,
        provider: json.provider || 'Market Feed',
        updatedAtMs: json.updatedAtMs || Date.now(),
      };
    }
    if (json && json.available === false) {
      // Only fall back to direct crypto REST if endpoint itself failed on crypto
      if (coin.category !== 'crypto') {
        return {
          available: false,
          candles: [],
          currentPrice: null,
          provider: null,
          updatedAtMs: Date.now(),
          error: json.error || `Live market data unavailable for ${coin.symbol}.`,
        };
      }
    }
  } catch {
    // Fall through to direct crypto REST fallback if crypto
  }

  // Secondary direct exchange fallback for crypto pairs
  if (coin.category === 'crypto' || cleanId.endsWith('USDT')) {
    const binanceSym = cleanId.endsWith('USDT') ? cleanId : `${cleanId}USDT`;
    try {
      const resp = await fetch(
        `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(binanceSym)}&interval=${interval}&limit=160`,
        { signal: AbortSignal.timeout(4500) }
      );
      if (resp.ok) {
        const rows = (await resp.json()) as unknown[];
        if (Array.isArray(rows) && rows.length >= 2) {
          const candles = rows.map((r) => {
            const arr = r as [number, string, string, string, string, string];
            return {
              time: Math.floor(Number(arr[0]) / 1000),
              open: Number(arr[1]),
              high: Number(arr[2]),
              low: Number(arr[3]),
              close: Number(arr[4]),
              volume: Number(arr[5]),
            };
          });
          return {
            available: true,
            candles,
            currentPrice: candles[candles.length - 1].close,
            provider: 'Binance',
            updatedAtMs: Date.now(),
          };
        }
      }
    } catch {
      // Fall through to OKX
    }

    try {
      const instId = binanceSym.replace(/USDT$/, '-USDT');
      const barMap: Record<string, string> = {
        '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1D', '1D': '1D',
      };
      const bar = barMap[interval] || '15m';
      const resp = await fetch(
        `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(instId)}&bar=${bar}&limit=140`,
        { signal: AbortSignal.timeout(4500) }
      );
      if (resp.ok) {
        const json = (await resp.json()) as { data?: string[][] };
        if (Array.isArray(json.data) && json.data.length >= 2) {
          const candles = json.data
            .slice()
            .reverse()
            .map((r) => ({
              time: Math.floor(Number(r[0]) / 1000),
              open: Number(r[1]),
              high: Number(r[2]),
              low: Number(r[3]),
              close: Number(r[4]),
              volume: Number(r[5]),
            }));
          return {
            available: true,
            candles,
            currentPrice: candles[candles.length - 1].close,
            provider: 'OKX',
            updatedAtMs: Date.now(),
          };
        }
      }
    } catch {
      // Unavailable
    }
  }

  return {
    available: false,
    candles: [],
    currentPrice: null,
    provider: null,
    updatedAtMs: Date.now(),
    error: `Live market data is currently unavailable for ${coin.symbol}.`,
  };
}

export async function fetchCryptoRestFallback(): Promise<Record<string, Partial<LiveTicker>>> {
  const out: Record<string, Partial<LiveTicker>> = {};
  try {
    const resp = await fetch('https://api.binance.com/api/v3/ticker/24hr', {
      signal: AbortSignal.timeout(4500),
    });
    if (resp.ok) {
      const list = (await resp.json()) as Array<{
        symbol: string;
        lastPrice: string;
        priceChangePercent: string;
        highPrice: string;
        lowPrice: string;
        quoteVolume: string;
      }>;
      for (const item of list) {
        if (!item.symbol.endsWith('USDT')) continue;
        out[item.symbol] = {
          id: item.symbol,
          price: Number(item.lastPrice),
          change24h: Number(item.priceChangePercent),
          high24h: Number(item.highPrice),
          low24h: Number(item.lowPrice),
          volume24h: Number(item.quoteVolume),
          source: 'binance',
          updatedAt: Date.now(),
        };
      }
      return out;
    }
  } catch {
    // Try CoinGecko fallback
  }

  try {
    const ids = 'bitcoin,ethereum,solana,binancecoin,ripple,dogecoin,avalanche-2,chainlink';
    const map: Record<string, string> = {
      bitcoin: 'BTCUSDT',
      ethereum: 'ETHUSDT',
      solana: 'SOLUSDT',
      binancecoin: 'BNBUSDT',
      ripple: 'XRPUSDT',
      dogecoin: 'DOGEUSDT',
      'avalanche-2': 'AVAXUSDT',
      chainlink: 'LINKUSDT',
    };
    const resp = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`,
      { signal: AbortSignal.timeout(4500) }
    );
    if (resp.ok) {
      const data = (await resp.json()) as Record<string, { usd?: number; usd_24h_change?: number }>;
      for (const [cgId, sym] of Object.entries(map)) {
        const entry = data[cgId];
        if (entry?.usd) {
          out[sym] = {
            id: sym,
            price: entry.usd,
            change24h: Number((entry.usd_24h_change || 0).toFixed(2)),
            source: 'okx',
            updatedAt: Date.now(),
          };
        }
      }
    }
  } catch {
    // Ignore
  }
  return out;
}

export async function fetchLiveForexAndMetals(): Promise<Record<string, number>> {
  const rates: Record<string, number> = {};
  try {
    const resp = await fetch('https://open.er-api.com/v6/latest/USD', {
      signal: AbortSignal.timeout(4500),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { rates?: Record<string, number> };
      if (data.rates) {
        if (data.rates.EUR) rates.EURUSD = Number((1 / data.rates.EUR).toFixed(5));
        if (data.rates.GBP) rates.GBPUSD = Number((1 / data.rates.GBP).toFixed(5));
        if (data.rates.JPY) rates.USDJPY = Number(data.rates.JPY.toFixed(3));
        if (data.rates.XAU) rates.XAUUSD = Number((1 / data.rates.XAU).toFixed(2));
        if (data.rates.XAG) rates.XAGUSD = Number((1 / data.rates.XAG).toFixed(3));
      }
    }
  } catch {
    // Keep anchored defaults
  }
  return rates;
}
