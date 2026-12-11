import { useCallback, useEffect, useRef, useState } from 'react';

export interface LiveCryptoPricesState {
  btcUsd: number | null;
  solUsd: number | null;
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

export function useLiveCryptoPrices(refreshSeconds = 30): LiveCryptoPricesState {
  const [btcUsd, setBtcUsd] = useState<number | null>(null);
  const [solUsd, setSolUsd] = useState<number | null>(null);
  const [btcUpdatedAtMs, setBtcUpdatedAtMs] = useState<number | null>(null);
  const [solUpdatedAtMs, setSolUpdatedAtMs] = useState<number | null>(null);
  const [fetchedAtMs, setFetchedAtMs] = useState<number | null>(null);
  const [provider, setProvider] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const mountedRef = useRef(true);

  const safeIntervalMs = Math.min(300_000, Math.max(10_000, Math.round(Number(refreshSeconds || 30)) * 1000));

  const fetchPrices = useCallback(async (force = false) => {
    if (!mountedRef.current) return;
    setLoading(true);
    try {
      const url = force ? '/api/crypto-prices?refresh=1' : '/api/crypto-prices';
      const resp = await fetch(url, { cache: 'no-store' });
      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        btcUsd?: unknown;
        solUsd?: unknown;
        btcUpdatedAtMs?: unknown;
        solUpdatedAtMs?: unknown;
        fetchedAtMs?: unknown;
        provider?: unknown;
      };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `Live price feed unavailable (${resp.status})`);
      }

      const nextBtc = Number(data.btcUsd);
      const nextSol = Number(data.solUsd);
      if (!Number.isFinite(nextBtc) || nextBtc <= 0 || !Number.isFinite(nextSol) || nextSol <= 0) {
        throw new Error('Received invalid cryptocurrency price payload.');
      }

      if (!mountedRef.current) return;
      const fetched = Number(data.fetchedAtMs || Date.now());
      setBtcUsd(nextBtc);
      setSolUsd(nextSol);
      setBtcUpdatedAtMs(Number(data.btcUpdatedAtMs || fetched));
      setSolUpdatedAtMs(Number(data.solUpdatedAtMs || fetched));
      setFetchedAtMs(fetched);
      setProvider(String(data.provider || 'Live Market Feed'));
      setError(null);
      setNowTick(Date.now());
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : 'Unable to fetch live cryptocurrency prices.');
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void fetchPrices(false);
    const id = setInterval(() => {
      void fetchPrices(false);
    }, safeIntervalMs);
    const staleTimer = setInterval(() => {
      setNowTick(Date.now());
    }, 15_000);
    return () => {
      mountedRef.current = false;
      clearInterval(id);
      clearInterval(staleTimer);
    };
  }, [fetchPrices, safeIntervalMs]);

  const stale =
    Boolean(error) ||
    (fetchedAtMs !== null && nowTick - fetchedAtMs > Math.max(STALE_THRESHOLD_MS, safeIntervalMs * 3));

  return {
    btcUsd,
    solUsd,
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
