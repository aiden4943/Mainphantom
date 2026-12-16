import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from '../lib/firebase';

export interface LiveCryptoPricesState {
  btcUsd: number | null;
  solUsd: number | null;
  liveSolUsd: number | null;
  liveSolUpdatedAtMs: number | null;
  liveSolProvider: string;
  solConfigured: boolean;
  solRateSource: string;
  solRateUpdatedBy: string;
  btcUpdatedAtMs: number | null;
  solUpdatedAtMs: number | null;
  fetchedAtMs: number | null;
  provider: string;
  loading: boolean;
  error: string | null;
  stale: boolean;
  refresh: (force?: boolean) => Promise<void>;
}

const STALE_THRESHOLD_MS = 120_000;

async function fetchClientFallbackBtcPrice(): Promise<{
  btcUsd: number;
  btcUpdatedAtMs: number;
  provider: string;
}> {
  try {
    const cbResp = await fetch('https://api.coinbase.com/v2/prices/BTC-USD/spot', {
      signal: AbortSignal.timeout(4500),
    });
    if (cbResp.ok) {
      const cbJson = (await cbResp.json()) as { data?: { amount?: unknown } };
      const val = Number(cbJson?.data?.amount);
      if (Number.isFinite(val) && val > 0) {
        return { btcUsd: val, btcUpdatedAtMs: Date.now(), provider: 'Coinbase Spot' };
      }
    }
  } catch {
    // try CoinGecko fallback below
  }

  const cgResp = await fetch(
    'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_last_updated_at=true',
    { signal: AbortSignal.timeout(5000) }
  );
  if (cgResp.ok) {
    const cgJson = (await cgResp.json()) as {
      bitcoin?: { usd?: unknown; last_updated_at?: unknown };
    };
    const val = Number(cgJson?.bitcoin?.usd);
    if (Number.isFinite(val) && val > 0) {
      const updatedSec = Number(cgJson?.bitcoin?.last_updated_at || 0);
      return {
        btcUsd: val,
        btcUpdatedAtMs: updatedSec > 0 ? updatedSec * 1000 : Date.now(),
        provider: 'CoinGecko',
      };
    }
  }

  throw new Error('Live BTC market prices are temporarily unavailable.');
}

export function useLiveCryptoPrices(
  refreshSeconds = 30,
  preferredCoin?: 'BTC' | 'SOL',
  enabled = true
): LiveCryptoPricesState {
  const [btcUsd, setBtcUsd] = useState<number | null>(null);
  const [solUsd, setSolUsd] = useState<number | null>(null);
  const [liveSolUsd, setLiveSolUsd] = useState<number | null>(null);
  const [liveSolUpdatedAtMs, setLiveSolUpdatedAtMs] = useState<number | null>(null);
  const [liveSolProvider, setLiveSolProvider] = useState<string>('');
  const [solConfigured, setSolConfigured] = useState<boolean>(false);
  const [solRateSource, setSolRateSource] = useState<string>('Admin Configured Rate');
  const [solRateUpdatedBy, setSolRateUpdatedBy] = useState<string>('');
  const [btcUpdatedAtMs, setBtcUpdatedAtMs] = useState<number | null>(null);
  const [solUpdatedAtMs, setSolUpdatedAtMs] = useState<number | null>(null);
  const [fetchedAtMs, setFetchedAtMs] = useState<number | null>(null);
  const [provider, setProvider] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(enabled);
  const [error, setError] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const mountedRef = useRef(true);

  const safeIntervalMs = Math.min(
    300_000,
    Math.max(10_000, Math.round(Number(refreshSeconds || 30)) * 1000)
  );

  const fetchPrices = useCallback(
    async (force = false) => {
      if (!mountedRef.current) return;
      if (!enabled && !force) {
        setLoading(false);
        setError(null);
        return;
      }
      setLoading(true);
      try {
        const params = new URLSearchParams();
        if (force) params.set('refresh', '1');
        if (preferredCoin) params.set('coin', preferredCoin);
        const qs = params.toString();
        const url = qs ? `/api/crypto-prices?${qs}` : '/api/crypto-prices';

        const headers: Record<string, string> = {};
        if (auth.currentUser) {
          try {
            const token = await auth.currentUser.getIdToken();
            if (token) headers.Authorization = `Bearer ${token}`;
          } catch {
            // ignore token read race
          }
        }

        const resp = await fetch(url, { cache: 'no-store', headers });
        const data = (await resp.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          btcUsd?: unknown;
          solUsd?: unknown;
          liveSolUsd?: unknown;
          liveSolUpdatedAtMs?: unknown;
          liveSolProvider?: unknown;
          solConfigured?: unknown;
          solRateSource?: unknown;
          solRateUpdatedBy?: unknown;
          btcUpdatedAtMs?: unknown;
          solUpdatedAtMs?: unknown;
          fetchedAtMs?: unknown;
          provider?: unknown;
        };
        if (!resp.ok || !data.ok) {
          throw new Error(data.error || `Live price feed unavailable (${resp.status})`);
        }

        const rawBtc = data.btcUsd !== null && data.btcUsd !== undefined ? Number(data.btcUsd) : NaN;
        const nextBtc = Number.isFinite(rawBtc) && rawBtc > 0 ? rawBtc : null;
        const rawSol = data.solUsd !== null && data.solUsd !== undefined ? Number(data.solUsd) : NaN;
        const nextSol = Number.isFinite(rawSol) && rawSol > 0 ? rawSol : null;
        const rawLiveSol =
          data.liveSolUsd !== null && data.liveSolUsd !== undefined ? Number(data.liveSolUsd) : NaN;
        const nextLiveSol = Number.isFinite(rawLiveSol) && rawLiveSol > 0 ? rawLiveSol : null;

        if (!mountedRef.current) return;
        const fetched = Number(data.fetchedAtMs || Date.now());
        setBtcUsd(nextBtc);
        setSolUsd(nextSol);
        setLiveSolUsd(nextLiveSol);
        setLiveSolUpdatedAtMs(
          nextLiveSol !== null && data.liveSolUpdatedAtMs ? Number(data.liveSolUpdatedAtMs) : null
        );
        setLiveSolProvider(String(data.liveSolProvider || ''));
        setSolConfigured(Boolean(data.solConfigured && nextSol !== null));
        setSolRateSource(String(data.solRateSource || 'Admin Configured Rate'));
        setSolRateUpdatedBy(String(data.solRateUpdatedBy || ''));
        setBtcUpdatedAtMs(
          nextBtc !== null && data.btcUpdatedAtMs ? Number(data.btcUpdatedAtMs) : null
        );
        setSolUpdatedAtMs(
          nextSol !== null && data.solUpdatedAtMs ? Number(data.solUpdatedAtMs) : null
        );
        setFetchedAtMs(fetched);
        setProvider(String(data.provider || 'Live Market Feed'));
        setError(null);
        setNowTick(Date.now());
      } catch (err) {
        if (preferredCoin === 'SOL') {
          try {
            const cbSol = await fetch('https://api.coinbase.com/v2/prices/SOL-USD/spot', {
              signal: AbortSignal.timeout(4500),
            });
            if (cbSol.ok) {
              const cbJson = (await cbSol.json()) as { data?: { amount?: unknown } };
              const val = Number(cbJson?.data?.amount);
              if (Number.isFinite(val) && val > 0 && mountedRef.current) {
                const now = Date.now();
                setLiveSolUsd(val);
                setLiveSolUpdatedAtMs(now);
                setLiveSolProvider('Coinbase Spot');
                setFetchedAtMs(now);
                setError(null);
                setNowTick(now);
                return;
              }
            }
          } catch {
            // fall through
          }
        }
        if (preferredCoin !== 'SOL') {
          try {
            const fallback = await fetchClientFallbackBtcPrice();
            if (!mountedRef.current) return;
            const now = Date.now();
            setBtcUsd(fallback.btcUsd);
            setBtcUpdatedAtMs(fallback.btcUpdatedAtMs);
            setFetchedAtMs(now);
            setProvider(fallback.provider);
            setError(null);
            setNowTick(now);
            return;
          } catch {
            // fall through to setError
          }
        }
        if (!mountedRef.current) return;
        setError(
          err instanceof Error ? err.message : 'Unable to fetch live cryptocurrency prices.'
        );
      } finally {
        if (mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [preferredCoin, enabled]
  );

  useEffect(() => {
    mountedRef.current = true;
    if (!enabled) {
      setLoading(false);
      setError(null);
      return () => {
        mountedRef.current = false;
      };
    }
    void fetchPrices(false);
    const unsubAuth = onAuthStateChanged(auth, () => {
      void fetchPrices(false);
    });
    const id = setInterval(() => {
      void fetchPrices(false);
    }, safeIntervalMs);
    const staleTimer = setInterval(() => {
      setNowTick(Date.now());
    }, 15_000);
    return () => {
      mountedRef.current = false;
      unsubAuth();
      clearInterval(id);
      clearInterval(staleTimer);
    };
  }, [fetchPrices, safeIntervalMs, enabled]);

  const stale =
    !enabled || preferredCoin === 'SOL'
      ? false
      : Boolean(error) ||
        (fetchedAtMs !== null &&
          nowTick - fetchedAtMs > Math.max(STALE_THRESHOLD_MS, safeIntervalMs * 3));

  return {
    btcUsd,
    solUsd,
    liveSolUsd,
    liveSolUpdatedAtMs,
    liveSolProvider,
    solConfigured,
    solRateSource,
    solRateUpdatedBy,
    btcUpdatedAtMs,
    solUpdatedAtMs,
    fetchedAtMs,
    provider,
    loading,
    error,
    stale,
    refresh: fetchPrices,
  };
}
