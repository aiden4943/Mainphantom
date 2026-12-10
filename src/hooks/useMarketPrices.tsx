import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { collection, onSnapshot, query } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import {
  computeTargetAdjustedPrice,
  DEFAULT_MARKET_COINS,
  fetchCryptoRestFallback,
  fetchLiveForexAndMetals,
} from '../lib/markets';
import type { CoinConfig, LiveTicker } from '../types';
import { useAuth } from './useAuth';

interface MarketContextValue {
  coins: CoinConfig[];
  tickers: Record<string, LiveTicker>;
  wsConnected: boolean;
  getPrice: (coinId: string) => number;
  getTicker: (coinId: string) => LiveTicker | undefined;
}

const MarketContext = createContext<MarketContextValue | null>(null);

export const MarketProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { authReady, user } = useAuth();
  const [coins, setCoins] = useState<CoinConfig[]>(DEFAULT_MARKET_COINS);
  const [tickers, setTickers] = useState<Record<string, LiveTicker>>(() => {
    const init: Record<string, LiveTicker> = {};
    for (const c of DEFAULT_MARKET_COINS) {
      init[c.id] = {
        id: c.id,
        price: c.basePrice,
        change24h: c.change24h,
        high24h: c.high24h,
        low24h: c.low24h,
        volume24h: c.volume24h,
        source: c.category === 'crypto' ? 'binance' : 'fx',
        updatedAt: Date.now(),
      };
    }
    return init;
  });
  const [wsConnected, setWsConnected] = useState(false);
  const fxAnchorsRef = useRef<Record<string, number>>({});

  // Subscribe to admin-configured coins in Firestore
  useEffect(() => {
    if (!authReady || !user) return;
    const unsub = onSnapshot(
      query(collection(db, 'coins')),
      (snap) => {
        if (!snap.empty) {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<CoinConfig, 'id'>) }))
            .filter((c) => c.active !== false);
          if (list.length > 0) {
            setCoins(list);
          }
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'coins')
    );
    return unsub;
  }, [authReady, user]);

  // Initial REST snapshot for Crypto + Forex/Metals
  useEffect(() => {
    let active = true;
    const loadInitial = async () => {
      const [cryptoMap, fxMap] = await Promise.all([
        fetchCryptoRestFallback(),
        fetchLiveForexAndMetals(),
      ]);
      if (!active) return;

      fxAnchorsRef.current = fxMap;
      setTickers((prev) => {
        const next = { ...prev };
        for (const [id, data] of Object.entries(cryptoMap)) {
          if (data.price) {
            next[id] = {
              ...(next[id] || {
                id,
                change24h: 0,
                high24h: data.price,
                low24h: data.price,
                volume24h: 0,
                source: 'binance',
              }),
              ...data,
              id,
              price: data.price,
              updatedAt: Date.now(),
            };
          }
        }
        for (const [id, rate] of Object.entries(fxMap)) {
          next[id] = {
            ...(next[id] || {
              id,
              change24h: 0.25,
              high24h: rate * 1.004,
              low24h: rate * 0.996,
              volume24h: 500000000,
              source: 'fx',
            }),
            id,
            price: rate,
            source: 'fx',
            updatedAt: Date.now(),
          };
        }
        return next;
      });
    };

    void loadInitial();
    const fxRefresh = setInterval(() => {
      void fetchLiveForexAndMetals().then((fxMap) => {
        if (active && Object.keys(fxMap).length > 0) {
          fxAnchorsRef.current = fxMap;
        }
      });
    }, 60_000);

    return () => {
      active = false;
      clearInterval(fxRefresh);
    };
  }, []);

  // Live Binance WebSocket stream for crypto (with OKX WS fallback & reconnect)
  useEffect(() => {
    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let useOkxFallback = false;

    const cryptoIds = coins
      .filter((c) => c.category === 'crypto' && !c.customPrice && !c.priceTarget)
      .map((c) => c.id);

    if (cryptoIds.length === 0) return;

    const connect = () => {
      if (disposed) return;
      try {
        if (!useOkxFallback) {
          const streams = cryptoIds.map((id) => `${id.toLowerCase()}@miniTicker`).join('/');
          ws = new WebSocket(`wss://stream.binance.com:9443/stream?streams=${streams}`);
          ws.onopen = () => {
            attempt = 0;
            setWsConnected(true);
          };
          ws.onmessage = (evt) => {
            try {
              const payload = JSON.parse(String(evt.data)) as {
                data?: { s?: string; c?: string; o?: string; h?: string; l?: string; q?: string };
              };
              const d = payload.data;
              if (!d?.s || !d.c) return;
              const price = Number(d.c);
              const open = Number(d.o || price);
              const change24h = open > 0 ? Number((((price - open) / open) * 100).toFixed(2)) : 0;
              setTickers((prev) => ({
                ...prev,
                [d.s!]: {
                  id: d.s!,
                  price,
                  change24h,
                  high24h: Number(d.h || price),
                  low24h: Number(d.l || price),
                  volume24h: Number(d.q || 0),
                  source: 'binance',
                  updatedAt: Date.now(),
                },
              }));
            } catch {
              // Ignore malformed tick
            }
          };
          ws.onerror = () => {
            useOkxFallback = true;
          };
          ws.onclose = () => {
            setWsConnected(false);
            if (disposed) return;
            attempt++;
            if (attempt >= 2) useOkxFallback = true;
            const delay = Math.min(15000, 1000 * Math.pow(1.6, attempt));
            reconnectTimer = setTimeout(connect, delay);
          };
        } else {
          // OKX public WebSocket fallback
          ws = new WebSocket('wss://ws.okx.com:8443/ws/v5/public');
          ws.onopen = () => {
            attempt = 0;
            setWsConnected(true);
            const args = cryptoIds.map((id) => ({
              channel: 'tickers',
              instId: id.replace(/USDT$/, '-USDT'),
            }));
            ws?.send(JSON.stringify({ op: 'subscribe', args }));
          };
          ws.onmessage = (evt) => {
            try {
              const msg = JSON.parse(String(evt.data)) as {
                data?: Array<{ instId?: string; last?: string; open24h?: string; high24h?: string; low24h?: string; volCcy24h?: string }>;
              };
              const item = msg.data?.[0];
              if (!item?.instId || !item.last) return;
              const sym = item.instId.replace('-', '');
              const price = Number(item.last);
              const open = Number(item.open24h || price);
              const change24h = open > 0 ? Number((((price - open) / open) * 100).toFixed(2)) : 0;
              setTickers((prev) => ({
                ...prev,
                [sym]: {
                  id: sym,
                  price,
                  change24h,
                  high24h: Number(item.high24h || price),
                  low24h: Number(item.low24h || price),
                  volume24h: Number(item.volCcy24h || 0),
                  source: 'okx',
                  updatedAt: Date.now(),
                },
              }));
            } catch {
              // Ignore
            }
          };
          ws.onclose = () => {
            setWsConnected(false);
            if (disposed) return;
            attempt++;
            const delay = Math.min(20000, 1500 * Math.pow(1.6, attempt));
            reconnectTimer = setTimeout(connect, delay);
          };
        }
      } catch {
        setWsConnected(false);
      }
    };

    connect();
    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      try {
        ws?.close();
      } catch {
        // Ignore
      }
    };
  }, [coins]);

  // Smooth real-time micro-ticks for Forex, Metals, and admin custom/target coins
  useEffect(() => {
    const timer = setInterval(() => {
      setTickers((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const c of coins) {
          if (c.category === 'crypto' && !c.customPrice && !c.priceTarget) continue;
          const anchor =
            c.customPrice ||
            fxAnchorsRef.current[c.id] ||
            prev[c.id]?.price ||
            c.basePrice;
          const targeted = computeTargetAdjustedPrice(c, anchor);
          const jitterBps = c.category === 'forex' ? 0.4 : 1.2;
          const delta = targeted * ((Math.random() - 0.5) * 2 * (jitterBps / 10000));
          const ticked = Number((targeted + delta).toFixed(c.decimals));
          next[c.id] = {
            id: c.id,
            price: ticked,
            change24h: prev[c.id]?.change24h ?? c.change24h,
            high24h: Math.max(prev[c.id]?.high24h ?? ticked, ticked),
            low24h: Math.min(prev[c.id]?.low24h ?? ticked, ticked),
            volume24h: prev[c.id]?.volume24h ?? c.volume24h,
            source: c.category === 'custom' || c.customPrice || c.priceTarget ? 'custom' : 'fx',
            updatedAt: Date.now(),
          };
          changed = true;
        }
        return changed ? next : prev;
      });
    }, 1200);
    return () => clearInterval(timer);
  }, [coins]);

  const getTicker = useCallback(
    (coinId: string): LiveTicker | undefined => tickers[coinId],
    [tickers]
  );

  const getPrice = useCallback(
    (coinId: string): number => {
      const t = tickers[coinId];
      if (t?.price) return t.price;
      const c = coins.find((x) => x.id === coinId);
      return c?.customPrice || c?.basePrice || 0;
    },
    [tickers, coins]
  );

  const value = useMemo(
    () => ({ coins, tickers, wsConnected, getPrice, getTicker }),
    [coins, tickers, wsConnected, getPrice, getTicker]
  );

  return <MarketContext.Provider value={value}>{children}</MarketContext.Provider>;
};

export function useMarketPrices(): MarketContextValue {
  const ctx = useContext(MarketContext);
  if (!ctx) throw new Error('useMarketPrices must be used inside MarketProvider');
  return ctx;
}
