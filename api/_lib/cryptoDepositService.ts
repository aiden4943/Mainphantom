import crypto from 'crypto';
import {
  getFirebaseDatabaseIdFromEnv,
  getFirebaseProjectIdFromEnv,
} from './firebaseAdmin.js';

const CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

export type SupportedDepositCoin = 'BTC' | 'SOL';

export interface LiveCryptoPricesResult {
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
  fetchedAtMs: number;
  provider: string;
  stale: boolean;
}

export interface AdminSolRateConfig {
  solUsdRate: number | null;
  solRateUpdatedAtMs: number | null;
  solRateUpdatedBy: string;
  tradeAccountAddress: string;
}

export interface SignedDepositQuote {
  quoteId: string;
  coin: SupportedDepositCoin;
  usdAmount: number;
  quotedPriceUsd: number;
  cryptoAmount: number;
  provider: string;
  priceUpdatedAtMs: number;
  issuedAtMs: number;
  expiresAtMs: number;
  signature: string;
}

export interface BlockchainVerificationResult {
  verified: boolean;
  recommendedStatus: 'confirmed' | 'under_review' | 'rejected';
  coin: SupportedDepositCoin;
  txHash: string;
  confirmations: number;
  receivedCrypto: number;
  expectedCrypto: number;
  matchedAddress: boolean;
  amountMatched: boolean;
  provider: string;
  explorerUrl: string;
  checkedAtMs: number;
  note: string;
}

function getFirebaseAppletConfig(): { projectId: string; databaseId: string } {
  return {
    projectId: getFirebaseProjectIdFromEnv(),
    databaseId: getFirebaseDatabaseIdFromEnv(),
  };
}

function getFirebaseProjectId(): string {
  return getFirebaseProjectIdFromEnv();
}

async function getGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (now < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const resp = await fetch(CERTS_URL, { signal: AbortSignal.timeout(4500) });
  if (!resp.ok) {
    throw new Error('Unable to fetch token signing certificates.');
  }
  const certs = (await resp.json()) as Record<string, string>;
  const cc = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cc.match(/max-age=(\d+)/i);
  const ttlMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 3_600_000;
  cachedCerts = certs;
  certsExpiresAt = now + ttlMs;
  return certs;
}

function decodeBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4;
  return Buffer.from(pad ? normalized + '='.repeat(4 - pad) : normalized, 'base64');
}

export async function verifyFirebaseIdTokenLight(
  authHeader: string | undefined
): Promise<{ uid: string; email?: string }> {
  const match = (authHeader || '').match(/^Bearer\s+(.+)$/i);
  if (!match) {
    throw new Error('Unauthorized');
  }
  const parts = match[1].split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid token format');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(decodeBase64Url(headerB64).toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(decodeBase64Url(payloadB64).toString('utf8')) as {
    aud?: string;
    iss?: string;
    sub?: string;
    email?: string;
    exp?: number;
    email_verified?: boolean;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token algorithm');
  }
  const projectId = getFirebaseProjectId();
  if (!projectId) {
    throw new Error('Firebase project configuration missing');
  }
  const certs = await getGooglePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error('Signing certificate not found');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const valid = verifier.verify(certPem, decodeBase64Url(sigB64));
  if (!valid) {
    throw new Error('Token signature verification failed');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error('Token expired');
  }
  if (payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Token audience mismatch');
  }
  if (!payload.sub || payload.email_verified !== true) {
    throw new Error('Verified account required');
  }
  return { uid: payload.sub, email: payload.email };
}

function assertValidPositivePrice(val: unknown, label: string): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid live ${label} price payload`);
  }
  return num;
}

interface FirestoreFieldValue {
  doubleValue?: number | string;
  integerValue?: string | number;
  stringValue?: string;
  nullValue?: unknown;
}

function readFirestoreNumber(field?: FirestoreFieldValue): number | null {
  if (!field || field.nullValue !== undefined) return null;
  if (field.doubleValue !== undefined) {
    const num = Number(field.doubleValue);
    return Number.isFinite(num) ? num : null;
  }
  if (field.integerValue !== undefined) {
    const num = Number(field.integerValue);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

export async function fetchAdminSolConfigFromFirestore(
  authHeader?: string
): Promise<AdminSolRateConfig> {
  const match = (authHeader || '').match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return {
      solUsdRate: null,
      solRateUpdatedAtMs: null,
      solRateUpdatedBy: '',
      tradeAccountAddress: '',
    };
  }
  const { projectId, databaseId } = getFirebaseAppletConfig();
  if (!projectId) {
    return {
      solUsdRate: null,
      solRateUpdatedAtMs: null,
      solRateUpdatedBy: '',
      tradeAccountAddress: '',
    };
  }

  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/settings/platform`;
  const resp = await fetch(url, {
    headers: {
      Authorization: `Bearer ${match[1]}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(5000),
  });

  if (resp.status === 404) {
    return {
      solUsdRate: null,
      solRateUpdatedAtMs: null,
      solRateUpdatedBy: '',
      tradeAccountAddress: '',
    };
  }
  if (!resp.ok) {
    throw new Error(`Unable to read platform SOL/USD rate (${resp.status}).`);
  }

  const docJson = (await resp.json()) as {
    fields?: Record<string, FirestoreFieldValue>;
  };
  const fields = docJson.fields || {};
  const rawRate = readFirestoreNumber(fields.solUsdRate);
  const solUsdRate =
    rawRate !== null && Number.isFinite(rawRate) && rawRate > 0 && rawRate <= 10_000_000
      ? Number(rawRate.toFixed(6))
      : null;
  const rawUpdatedAt = readFirestoreNumber(fields.solRateUpdatedAtMs);
  const solRateUpdatedAtMs =
    solUsdRate !== null && rawUpdatedAt !== null && rawUpdatedAt > 0 ? rawUpdatedAt : null;
  const solRateUpdatedBy =
    solUsdRate !== null && typeof fields.solRateUpdatedBy?.stringValue === 'string'
      ? fields.solRateUpdatedBy.stringValue.trim().slice(0, 64)
      : '';
  const tradeAccountAddress =
    typeof fields.tradeAccountAddress?.stringValue === 'string'
      ? fields.tradeAccountAddress.stringValue.trim().slice(0, 128)
      : '';

  return {
    solUsdRate,
    solRateUpdatedAtMs,
    solRateUpdatedBy,
    tradeAccountAddress,
  };
}

interface ExternalBtcSnapshot {
  btcUsd: number;
  btcUpdatedAtMs: number;
  fetchedAtMs: number;
  provider: string;
}

const MAX_PRICE_AGE_MS = 15 * 60_000;
let lastCachedBtcPrice: ExternalBtcSnapshot | null = null;
const CACHE_TTL_MS = 12_000;

async function fetchBtcFromCoinGecko(): Promise<ExternalBtcSnapshot> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'PhantomTradex-PriceFeed/1.0',
  };
  if (process.env.COINGECKO_API_KEY && process.env.COINGECKO_API_KEY !== 'MY_COINGECKO_API_KEY') {
    headers['x-cg-demo-api-key'] = process.env.COINGECKO_API_KEY;
  }
  const resp = await fetch(
    'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_last_updated_at=true',
    { headers, signal: AbortSignal.timeout(5000) }
  );
  if (!resp.ok) {
    throw new Error(`CoinGecko HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    bitcoin?: { usd?: unknown; last_updated_at?: unknown };
  };
  const now = Date.now();
  const btcUsd = assertValidPositivePrice(data?.bitcoin?.usd, 'BTC');
  const btcUpdatedAtMs =
    typeof data?.bitcoin?.last_updated_at === 'number' && data.bitcoin.last_updated_at > 0
      ? data.bitcoin.last_updated_at * 1000
      : now;

  if (now - btcUpdatedAtMs > MAX_PRICE_AGE_MS) {
    throw new Error('CoinGecko BTC price data is stale');
  }

  return {
    btcUsd,
    btcUpdatedAtMs,
    fetchedAtMs: now,
    provider: 'CoinGecko',
  };
}

async function fetchBtcFromCoinMarketCap(): Promise<ExternalBtcSnapshot> {
  const cmcKey = process.env.CMC_API_KEY;
  if (!cmcKey || cmcKey === 'MY_CMC_API_KEY') {
    throw new Error('CMC_API_KEY not configured');
  }
  const resp = await fetch(
    'https://pro-api.coinmarketcap.com/v2/cryptocurrency/quotes/latest?symbol=BTC&convert=USD',
    {
      headers: {
        Accept: 'application/json',
        'X-CMC_PRO_API_KEY': cmcKey,
      },
      signal: AbortSignal.timeout(5000),
    }
  );
  if (!resp.ok) {
    throw new Error(`CoinMarketCap HTTP ${resp.status}`);
  }
  const json = (await resp.json()) as {
    data?: {
      BTC?: Array<{ quote?: { USD?: { price?: unknown; last_updated?: string } } }>;
    };
  };
  const now = Date.now();
  const btcQuote = json?.data?.BTC?.[0]?.quote?.USD;
  const btcUsd = assertValidPositivePrice(btcQuote?.price, 'BTC');
  const btcUpdatedAtMs = btcQuote?.last_updated ? Date.parse(btcQuote.last_updated) || now : now;
  return {
    btcUsd,
    btcUpdatedAtMs,
    fetchedAtMs: now,
    provider: 'CoinMarketCap',
  };
}

async function fetchBtcFromCoinbase(): Promise<ExternalBtcSnapshot> {
  const btcResp = await fetch('https://api.coinbase.com/v2/prices/BTC-USD/spot', {
    signal: AbortSignal.timeout(4500),
  });
  if (!btcResp.ok) {
    throw new Error(`Coinbase HTTP ${btcResp.status}`);
  }
  const btcJson = (await btcResp.json()) as { data?: { amount?: unknown } };
  const now = Date.now();
  const btcUsd = assertValidPositivePrice(btcJson?.data?.amount, 'BTC');
  return {
    btcUsd,
    btcUpdatedAtMs: now,
    fetchedAtMs: now,
    provider: 'Coinbase Spot',
  };
}

async function fetchBtcFromKraken(): Promise<ExternalBtcSnapshot> {
  const resp = await fetch('https://api.kraken.com/0/public/Ticker?pair=XBTUSD', {
    signal: AbortSignal.timeout(4500),
  });
  if (!resp.ok) {
    throw new Error(`Kraken HTTP ${resp.status}`);
  }
  const json = (await resp.json()) as {
    error?: string[];
    result?: Record<string, { c?: [string, string] }>;
  };
  if (Array.isArray(json.error) && json.error.length > 0) {
    throw new Error(json.error.join(', '));
  }
  const btcEntry = json?.result?.XXBTZUSD || json?.result?.XBTUSD;
  const now = Date.now();
  const btcUsd = assertValidPositivePrice(btcEntry?.c?.[0], 'BTC');
  return {
    btcUsd,
    btcUpdatedAtMs: now,
    fetchedAtMs: now,
    provider: 'Kraken Spot',
  };
}

async function fetchBtcFromBinance(): Promise<ExternalBtcSnapshot> {
  const resp = await fetch('https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT', {
    signal: AbortSignal.timeout(4500),
  });
  if (!resp.ok) {
    throw new Error(`Binance HTTP ${resp.status}`);
  }
  const row = (await resp.json()) as { price?: unknown };
  const now = Date.now();
  const btcUsd = assertValidPositivePrice(row?.price, 'BTC');
  return {
    btcUsd,
    btcUpdatedAtMs: now,
    fetchedAtMs: now,
    provider: 'Binance Spot',
  };
}

async function fetchLiveBtcPrice(bypassCache = false): Promise<{
  snapshot: ExternalBtcSnapshot | null;
  errors: string[];
}> {
  const now = Date.now();
  if (!bypassCache && lastCachedBtcPrice && now - lastCachedBtcPrice.fetchedAtMs < CACHE_TTL_MS) {
    return { snapshot: lastCachedBtcPrice, errors: [] };
  }
  const errors: string[] = [];
  const providers: Array<() => Promise<ExternalBtcSnapshot>> = [
    fetchBtcFromCoinGecko,
    fetchBtcFromCoinMarketCap,
    fetchBtcFromCoinbase,
    fetchBtcFromKraken,
    fetchBtcFromBinance,
  ];
  for (const fetcher of providers) {
    try {
      const result = await fetcher();
      lastCachedBtcPrice = result;
      return { snapshot: result, errors: [] };
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { snapshot: null, errors };
}

interface ExternalSolSnapshot {
  solUsd: number;
  solUpdatedAtMs: number;
  fetchedAtMs: number;
  provider: string;
}

let lastCachedSolPrice: ExternalSolSnapshot | null = null;

async function fetchSolFromCoinGecko(): Promise<ExternalSolSnapshot> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'PhantomTradex-PriceFeed/1.0',
  };
  if (process.env.COINGECKO_API_KEY && process.env.COINGECKO_API_KEY !== 'MY_COINGECKO_API_KEY') {
    headers['x-cg-demo-api-key'] = process.env.COINGECKO_API_KEY;
  }
  const resp = await fetch(
    'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd&include_last_updated_at=true',
    { headers, signal: AbortSignal.timeout(5000) }
  );
  if (!resp.ok) throw new Error(`CoinGecko SOL HTTP ${resp.status}`);
  const data = (await resp.json()) as {
    solana?: { usd?: unknown; last_updated_at?: unknown };
  };
  const now = Date.now();
  const solUsd = assertValidPositivePrice(data?.solana?.usd, 'SOL');
  const solUpdatedAtMs =
    typeof data?.solana?.last_updated_at === 'number' && data.solana.last_updated_at > 0
      ? data.solana.last_updated_at * 1000
      : now;
  return { solUsd, solUpdatedAtMs, fetchedAtMs: now, provider: 'CoinGecko' };
}

async function fetchSolFromCoinMarketCap(): Promise<ExternalSolSnapshot> {
  const cmcKey = process.env.CMC_API_KEY;
  if (!cmcKey || cmcKey === 'MY_CMC_API_KEY') {
    throw new Error('CMC_API_KEY not configured');
  }
  const resp = await fetch(
    'https://pro-api.coinmarketcap.com/v2/cryptocurrency/quotes/latest?symbol=SOL&convert=USD',
    {
      headers: { Accept: 'application/json', 'X-CMC_PRO_API_KEY': cmcKey },
      signal: AbortSignal.timeout(5000),
    }
  );
  if (!resp.ok) throw new Error(`CoinMarketCap SOL HTTP ${resp.status}`);
  const json = (await resp.json()) as {
    data?: { SOL?: Array<{ quote?: { USD?: { price?: unknown; last_updated?: string } } }> };
  };
  const now = Date.now();
  const solQuote = json?.data?.SOL?.[0]?.quote?.USD;
  const solUsd = assertValidPositivePrice(solQuote?.price, 'SOL');
  const solUpdatedAtMs = solQuote?.last_updated ? Date.parse(solQuote.last_updated) || now : now;
  return { solUsd, solUpdatedAtMs, fetchedAtMs: now, provider: 'CoinMarketCap' };
}

async function fetchSolFromCoinbase(): Promise<ExternalSolSnapshot> {
  const resp = await fetch('https://api.coinbase.com/v2/prices/SOL-USD/spot', {
    signal: AbortSignal.timeout(4500),
  });
  if (!resp.ok) throw new Error(`Coinbase SOL HTTP ${resp.status}`);
  const json = (await resp.json()) as { data?: { amount?: unknown } };
  const now = Date.now();
  const solUsd = assertValidPositivePrice(json?.data?.amount, 'SOL');
  return { solUsd, solUpdatedAtMs: now, fetchedAtMs: now, provider: 'Coinbase Spot' };
}

async function fetchSolFromKraken(): Promise<ExternalSolSnapshot> {
  const resp = await fetch('https://api.kraken.com/0/public/Ticker?pair=SOLUSD', {
    signal: AbortSignal.timeout(4500),
  });
  if (!resp.ok) throw new Error(`Kraken SOL HTTP ${resp.status}`);
  const json = (await resp.json()) as {
    error?: string[];
    result?: Record<string, { c?: [string, string] }>;
  };
  if (Array.isArray(json.error) && json.error.length > 0) {
    throw new Error(json.error.join(', '));
  }
  const entry = json?.result?.SOLUSD || Object.values(json?.result || {})[0];
  const now = Date.now();
  const solUsd = assertValidPositivePrice(entry?.c?.[0], 'SOL');
  return { solUsd, solUpdatedAtMs: now, fetchedAtMs: now, provider: 'Kraken Spot' };
}

async function fetchSolFromBinance(): Promise<ExternalSolSnapshot> {
  const resp = await fetch('https://api.binance.com/api/v3/ticker/price?symbol=SOLUSDT', {
    signal: AbortSignal.timeout(4500),
  });
  if (!resp.ok) throw new Error(`Binance SOL HTTP ${resp.status}`);
  const row = (await resp.json()) as { price?: unknown };
  const now = Date.now();
  const solUsd = assertValidPositivePrice(row?.price, 'SOL');
  return { solUsd, solUpdatedAtMs: now, fetchedAtMs: now, provider: 'Binance Spot' };
}

export async function fetchLiveSolPrice(bypassCache = false): Promise<ExternalSolSnapshot> {
  const now = Date.now();
  if (!bypassCache && lastCachedSolPrice && now - lastCachedSolPrice.fetchedAtMs < CACHE_TTL_MS) {
    return lastCachedSolPrice;
  }
  const errors: string[] = [];
  const providers: Array<() => Promise<ExternalSolSnapshot>> = [
    fetchSolFromCoinbase,
    fetchSolFromCoinGecko,
    fetchSolFromKraken,
    fetchSolFromBinance,
    fetchSolFromCoinMarketCap,
  ];
  for (const fetcher of providers) {
    try {
      const result = await fetcher();
      lastCachedSolPrice = result;
      return result;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  throw new Error(`Live SOL/USD price feeds unavailable (${errors.slice(0, 3).join('; ')})`);
}

/**
 * Fetches live BTC/USD and live SOL/USD market prices, plus the Admin-Configured SOL/USD rate
 * from Firestore for legacy admin quotes.
 */
export async function fetchLiveCryptoPrices(options?: {
  bypassCache?: boolean;
  authHeader?: string;
  coin?: SupportedDepositCoin;
}): Promise<LiveCryptoPricesResult> {
  const now = Date.now();
  const [adminSol, liveSol] = await Promise.all([
    fetchAdminSolConfigFromFirestore(options?.authHeader).catch(() => ({
      solUsdRate: null,
      solRateUpdatedAtMs: null,
      solRateUpdatedBy: '',
    })),
    fetchLiveSolPrice(Boolean(options?.bypassCache)).catch(() => null),
  ]);
  const solConfigured = adminSol.solUsdRate !== null && adminSol.solUsdRate > 0;

  if (options?.coin === 'SOL') {
    return {
      btcUsd: lastCachedBtcPrice?.btcUsd ?? null,
      solUsd: solConfigured ? adminSol.solUsdRate : null,
      liveSolUsd: liveSol?.solUsd ?? null,
      liveSolUpdatedAtMs: liveSol?.solUpdatedAtMs ?? null,
      liveSolProvider: liveSol?.provider ?? '',
      solConfigured,
      solRateSource: 'Admin Configured Rate',
      solRateUpdatedBy: adminSol.solRateUpdatedBy,
      btcUpdatedAtMs: lastCachedBtcPrice?.btcUpdatedAtMs ?? null,
      solUpdatedAtMs: solConfigured ? adminSol.solRateUpdatedAtMs : null,
      fetchedAtMs: liveSol?.fetchedAtMs ?? now,
      provider: liveSol?.provider || 'Admin Configured Rate',
      stale: false,
    };
  }

  const { snapshot: btcSnapshot, errors } = await fetchLiveBtcPrice(Boolean(options?.bypassCache));
  if (!btcSnapshot) {
    if (options?.coin === 'BTC') {
      throw new Error(`Live BTC market price feeds unavailable (${errors.slice(0, 3).join('; ')})`);
    }
    if (!solConfigured && !liveSol && !options?.authHeader) {
      throw new Error(`Live market price feeds unavailable (${errors.slice(0, 3).join('; ')})`);
    }
    return {
      btcUsd: null,
      solUsd: solConfigured ? adminSol.solUsdRate : null,
      liveSolUsd: liveSol?.solUsd ?? null,
      liveSolUpdatedAtMs: liveSol?.solUpdatedAtMs ?? null,
      liveSolProvider: liveSol?.provider ?? '',
      solConfigured,
      solRateSource: 'Admin Configured Rate',
      solRateUpdatedBy: adminSol.solRateUpdatedBy,
      btcUpdatedAtMs: null,
      solUpdatedAtMs: solConfigured ? adminSol.solRateUpdatedAtMs : null,
      fetchedAtMs: now,
      provider: liveSol?.provider || (solConfigured ? 'Admin Configured Rate' : 'Unavailable'),
      stale: false,
    };
  }

  return {
    btcUsd: btcSnapshot.btcUsd,
    solUsd: solConfigured ? adminSol.solUsdRate : null,
    liveSolUsd: liveSol?.solUsd ?? null,
    liveSolUpdatedAtMs: liveSol?.solUpdatedAtMs ?? null,
    liveSolProvider: liveSol?.provider ?? '',
    solConfigured,
    solRateSource: 'Admin Configured Rate',
    solRateUpdatedBy: adminSol.solRateUpdatedBy,
    btcUpdatedAtMs: btcSnapshot.btcUpdatedAtMs,
    solUpdatedAtMs: solConfigured ? adminSol.solRateUpdatedAtMs : null,
    fetchedAtMs: btcSnapshot.fetchedAtMs,
    provider: btcSnapshot.provider,
    stale: false,
  };
}

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

function getQuoteSecret(): string {
  return process.env.QUOTE_SIGNING_SECRET || EPHEMERAL_FALLBACK_SECRET;
}

export function roundCryptoAmount(coin: SupportedDepositCoin, usdAmount: number, priceUsd: number): number {
  const decimals = coin === 'BTC' ? 8 : 6;
  const raw = usdAmount / priceUsd;
  return Number(raw.toFixed(decimals));
}

export async function createServerDepositQuote(params: {
  coin: SupportedDepositCoin;
  usdAmount: number;
  ttlMs?: number;
  authHeader?: string;
}): Promise<SignedDepositQuote> {
  const coin: SupportedDepositCoin = params.coin === 'SOL' ? 'SOL' : 'BTC';
  const usdAmount = Number(params.usdAmount);
  if (!Number.isFinite(usdAmount) || usdAmount <= 0) {
    throw new Error('Enter a valid positive USD deposit amount.');
  }

  let quotedPriceUsd: number;
  let priceUpdatedAtMs: number;
  let provider: string;

  if (coin === 'SOL') {
    const adminSol = await fetchAdminSolConfigFromFirestore(params.authHeader);
    if (!adminSol.solUsdRate || !Number.isFinite(adminSol.solUsdRate) || adminSol.solUsdRate <= 0) {
      throw new Error('SOL/USD deposit rate has not been configured by an administrator yet.');
    }
    quotedPriceUsd = adminSol.solUsdRate;
    priceUpdatedAtMs = adminSol.solRateUpdatedAtMs || Date.now();
    provider = 'Admin Configured Rate';
  } else {
    const prices = await fetchLiveCryptoPrices({
      bypassCache: true,
      authHeader: params.authHeader,
      coin: 'BTC',
    });
    if (!prices.btcUsd || !Number.isFinite(prices.btcUsd) || prices.btcUsd <= 0) {
      throw new Error('Live BTC/USD market rate is temporarily unavailable.');
    }
    quotedPriceUsd = prices.btcUsd;
    priceUpdatedAtMs = prices.btcUpdatedAtMs || Date.now();
    provider = prices.provider;
  }

  const cryptoAmount = roundCryptoAmount(coin, usdAmount, quotedPriceUsd);
  if (!Number.isFinite(cryptoAmount) || cryptoAmount <= 0) {
    throw new Error('Calculated cryptocurrency amount is invalid.');
  }

  const issuedAtMs = Date.now();
  const ttlMs = Math.min(15 * 60_000, Math.max(60_000, Number(params.ttlMs || 10 * 60_000)));
  const expiresAtMs = issuedAtMs + ttlMs;
  const quoteId = `q_${coin.toLowerCase()}_${issuedAtMs}_${crypto.randomBytes(4).toString('hex')}`;

  const canonical = `${quoteId}|${coin}|${usdAmount.toFixed(2)}|${quotedPriceUsd}|${cryptoAmount}|${expiresAtMs}`;
  const signature = crypto.createHmac('sha256', getQuoteSecret()).update(canonical).digest('hex');

  return {
    quoteId,
    coin,
    usdAmount: Number(usdAmount.toFixed(2)),
    quotedPriceUsd,
    cryptoAmount,
    provider,
    priceUpdatedAtMs,
    issuedAtMs,
    expiresAtMs,
    signature,
  };
}

export function normalizeTxHash(raw: string): string {
  return raw.trim().replace(/^https?:\/\/[^/]+\/(?:tx|transaction)\//i, '').split('?')[0].trim();
}

export function isValidTxHashFormat(coin: SupportedDepositCoin, txHash: string): boolean {
  if (coin === 'BTC') {
    return /^[a-fA-F0-9]{64}$/.test(txHash);
  }
  return /^[1-9A-HJ-NP-Za-km-z]{64,96}$/.test(txHash);
}

async function verifyBtcTransactionOnChain(params: {
  txHash: string;
  expectedAddress: string;
  expectedCrypto: number;
  minBlockTimeMs?: number;
}): Promise<BlockchainVerificationResult> {
  const { txHash, expectedAddress, expectedCrypto, minBlockTimeMs } = params;
  const cleanAddr = expectedAddress.trim();
  const cleanTx = normalizeTxHash(txHash);
  const explorerUrl = `https://mempool.space/tx/${cleanTx}`;
  const checkedAtMs = Date.now();

  if (!isValidTxHashFormat('BTC', cleanTx)) {
    return {
      verified: false,
      recommendedStatus: 'rejected',
      coin: 'BTC',
      txHash: cleanTx,
      confirmations: 0,
      receivedCrypto: 0,
      expectedCrypto,
      matchedAddress: false,
      amountMatched: false,
      provider: 'Blockstream / Mempool',
      explorerUrl,
      checkedAtMs,
      note: 'Invalid Bitcoin transaction hash format (expected 64-character hex txid).',
    };
  }

  interface BtcTxPayload {
    txid?: string;
    status?: { confirmed?: boolean; block_height?: number; block_time?: number };
    vout?: Array<{ scriptpubkey_address?: string; value?: number }>;
  }

  const bases = ['https://blockstream.info/api', 'https://mempool.space/api'];
  let txPayload: BtcTxPayload | null = null;
  let tipHeight = 0;
  let usedProvider = 'Blockstream';

  for (const base of bases) {
    try {
      const txResp = await fetch(`${base}/tx/${cleanTx}`, { signal: AbortSignal.timeout(6000) });
      if (txResp.status === 404) {
        usedProvider = base.includes('mempool') ? 'Mempool.space' : 'Blockstream';
        continue;
      }
      if (!txResp.ok) continue;
      txPayload = (await txResp.json()) as BtcTxPayload;
      usedProvider = base.includes('mempool') ? 'Mempool.space' : 'Blockstream';
      const tipResp = await fetch(`${base}/blocks/tip/height`, { signal: AbortSignal.timeout(4000) });
      if (tipResp.ok) {
        tipHeight = Number(await tipResp.text()) || 0;
      }
      break;
    } catch {
      // try next explorer
    }
  }

  if (!txPayload) {
    return {
      verified: false,
      recommendedStatus: 'under_review',
      coin: 'BTC',
      txHash: cleanTx,
      confirmations: 0,
      receivedCrypto: 0,
      expectedCrypto,
      matchedAddress: false,
      amountMatched: false,
      provider: usedProvider,
      explorerUrl,
      checkedAtMs,
      note: 'Transaction was not found on Bitcoin mainnet explorers yet. Keep under review or verify txid.',
    };
  }

  const confirmed = Boolean(txPayload.status?.confirmed);
  const blockHeight = Number(txPayload.status?.block_height || 0);
  const confirmations = confirmed && tipHeight >= blockHeight && blockHeight > 0 ? tipHeight - blockHeight + 1 : confirmed ? 1 : 0;

  const targetLower = cleanAddr.toLowerCase();
  let matchedSats = 0;
  for (const out of txPayload.vout || []) {
    const outAddr = String(out.scriptpubkey_address || '').trim();
    if (!outAddr) continue;
    const isMatch = outAddr.toLowerCase().startsWith('bc1') || targetLower.startsWith('bc1')
      ? outAddr.toLowerCase() === targetLower
      : outAddr === cleanAddr;
    if (isMatch) {
      matchedSats += Number(out.value || 0);
    }
  }

  const receivedCrypto = Number((matchedSats / 1e8).toFixed(8));
  const matchedAddress = matchedSats > 0;
  const minAcceptable = expectedCrypto * 0.995;
  const amountMatched = matchedAddress && receivedCrypto >= minAcceptable;

  if (!matchedAddress) {
    return {
      verified: false,
      recommendedStatus: 'rejected',
      coin: 'BTC',
      txHash: cleanTx,
      confirmations,
      receivedCrypto,
      expectedCrypto,
      matchedAddress: false,
      amountMatched: false,
      provider: usedProvider,
      explorerUrl,
      checkedAtMs,
      note: `No output on this BTC transaction sent funds to receiving address ${cleanAddr}.`,
    };
  }

  if (!confirmed) {
    return {
      verified: false,
      recommendedStatus: 'under_review',
      coin: 'BTC',
      txHash: cleanTx,
      confirmations: 0,
      receivedCrypto,
      expectedCrypto,
      matchedAddress: true,
      amountMatched,
      provider: usedProvider,
      explorerUrl,
      checkedAtMs,
      note: `BTC transaction detected in mempool (${receivedCrypto} BTC) awaiting block confirmation.`,
    };
  }

  const blockTimeSec = Number(txPayload.status?.block_time || 0);
  if (
    confirmed &&
    typeof minBlockTimeMs === 'number' &&
    Number.isFinite(minBlockTimeMs) &&
    minBlockTimeMs > 0 &&
    blockTimeSec > 0 &&
    blockTimeSec * 1000 < minBlockTimeMs - 30 * 60_000
  ) {
    return {
      verified: false,
      recommendedStatus: 'rejected',
      coin: 'BTC',
      txHash: cleanTx,
      confirmations,
      receivedCrypto,
      expectedCrypto,
      matchedAddress,
      amountMatched,
      provider: usedProvider,
      explorerUrl,
      checkedAtMs,
      note: 'This Bitcoin transaction was confirmed before this deposit request was created and cannot be reused.',
    };
  }

  if (!amountMatched) {
    return {
      verified: false,
      recommendedStatus: 'under_review',
      coin: 'BTC',
      txHash: cleanTx,
      confirmations,
      receivedCrypto,
      expectedCrypto,
      matchedAddress: true,
      amountMatched: false,
      provider: usedProvider,
      explorerUrl,
      checkedAtMs,
      note: `Received ${receivedCrypto} BTC is below quoted ${expectedCrypto} BTC.`,
    };
  }

  return {
    verified: true,
    recommendedStatus: 'confirmed',
    coin: 'BTC',
    txHash: cleanTx,
    confirmations,
    receivedCrypto,
    expectedCrypto,
    matchedAddress: true,
    amountMatched: true,
    provider: usedProvider,
    explorerUrl,
    checkedAtMs,
    note: `Verified ${receivedCrypto} BTC received at target address with ${confirmations} confirmation(s).`,
  };
}

async function verifySolTransactionOnChain(params: {
  txHash: string;
  expectedAddress: string;
  expectedCrypto: number;
  minBlockTimeMs?: number;
}): Promise<BlockchainVerificationResult> {
  const { txHash, expectedAddress, expectedCrypto, minBlockTimeMs } = params;
  const cleanAddr = expectedAddress.trim();
  const cleanTx = normalizeTxHash(txHash);
  const explorerUrl = `https://solscan.io/tx/${cleanTx}`;
  const checkedAtMs = Date.now();
  const rpcUrl = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';

  if (!isValidTxHashFormat('SOL', cleanTx)) {
    return {
      verified: false,
      recommendedStatus: 'rejected',
      coin: 'SOL',
      txHash: cleanTx,
      confirmations: 0,
      receivedCrypto: 0,
      expectedCrypto,
      matchedAddress: false,
      amountMatched: false,
      provider: 'Solana Mainnet RPC',
      explorerUrl,
      checkedAtMs,
      note: 'Invalid Solana transaction signature format.',
    };
  }

  const rpcResp = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getTransaction',
      params: [
        cleanTx,
        {
          encoding: 'jsonParsed',
          commitment: 'finalized',
          maxSupportedTransactionVersion: 0,
        },
      ],
    }),
    signal: AbortSignal.timeout(7000),
  });

  if (!rpcResp.ok) {
    throw new Error(`Solana RPC HTTP ${rpcResp.status}`);
  }

  const rpcJson = (await rpcResp.json()) as {
    error?: { message?: string };
    result?: {
      slot?: number;
      blockTime?: number | null;
      meta?: {
        err?: unknown;
        preBalances?: number[];
        postBalances?: number[];
      };
      transaction?: {
        message?: {
          accountKeys?: Array<string | { pubkey?: string }>;
        };
      };
    } | null;
  };

  if (rpcJson.error) {
    throw new Error(rpcJson.error.message || 'Solana RPC error');
  }

  const txResult = rpcJson.result;
  if (!txResult) {
    return {
      verified: false,
      recommendedStatus: 'under_review',
      coin: 'SOL',
      txHash: cleanTx,
      confirmations: 0,
      receivedCrypto: 0,
      expectedCrypto,
      matchedAddress: false,
      amountMatched: false,
      provider: 'Solana Mainnet RPC',
      explorerUrl,
      checkedAtMs,
      note: 'Transaction signature not finalized or not found on Solana mainnet yet.',
    };
  }

  if (txResult.meta?.err) {
    return {
      verified: false,
      recommendedStatus: 'rejected',
      coin: 'SOL',
      txHash: cleanTx,
      confirmations: 0,
      receivedCrypto: 0,
      expectedCrypto,
      matchedAddress: false,
      amountMatched: false,
      provider: 'Solana Mainnet RPC',
      explorerUrl,
      checkedAtMs,
      note: 'On-chain Solana transaction failed execution.',
    };
  }

  const accountKeys = (txResult.transaction?.message?.accountKeys || []).map((k) =>
    typeof k === 'string' ? k : String(k?.pubkey || '')
  );
  const idx = accountKeys.findIndex((k) => k === cleanAddr);
  if (idx < 0) {
    return {
      verified: false,
      recommendedStatus: 'rejected',
      coin: 'SOL',
      txHash: cleanTx,
      confirmations: 1,
      receivedCrypto: 0,
      expectedCrypto,
      matchedAddress: false,
      amountMatched: false,
      provider: 'Solana Mainnet RPC',
      explorerUrl,
      checkedAtMs,
      note: `Receiving address ${cleanAddr} is not a participant in this Solana transaction.`,
    };
  }

  const pre = Number(txResult.meta?.preBalances?.[idx] || 0);
  const post = Number(txResult.meta?.postBalances?.[idx] || 0);
  const deltaLamports = Math.max(0, post - pre);
  const receivedCrypto = Number((deltaLamports / 1e9).toFixed(6));
  const minAcceptable = expectedCrypto * 0.995;
  const amountMatched = receivedCrypto >= minAcceptable && receivedCrypto > 0;

  if (!amountMatched) {
    return {
      verified: false,
      recommendedStatus: deltaLamports <= 0 ? 'rejected' : 'under_review',
      coin: 'SOL',
      txHash: cleanTx,
      confirmations: 1,
      receivedCrypto,
      expectedCrypto,
      matchedAddress: true,
      amountMatched: false,
      provider: 'Solana Mainnet RPC',
      explorerUrl,
      checkedAtMs,
      note:
        deltaLamports <= 0
          ? `No net SOL balance increase observed at receiving address ${cleanAddr}.`
          : `Received ${receivedCrypto} SOL is below quoted ${expectedCrypto} SOL.`,
    };
  }

  const blockTimeSec = Number(txResult.blockTime || 0);
  if (
    typeof minBlockTimeMs === 'number' &&
    Number.isFinite(minBlockTimeMs) &&
    minBlockTimeMs > 0 &&
    blockTimeSec > 0 &&
    blockTimeSec * 1000 < minBlockTimeMs - 30 * 60_000
  ) {
    return {
      verified: false,
      recommendedStatus: 'rejected',
      coin: 'SOL',
      txHash: cleanTx,
      confirmations: 32,
      receivedCrypto,
      expectedCrypto,
      matchedAddress: true,
      amountMatched,
      provider: 'Solana Mainnet RPC',
      explorerUrl,
      checkedAtMs,
      note: 'This Solana transaction was finalized before this deposit request was created and cannot be reused.',
    };
  }

  return {
    verified: true,
    recommendedStatus: 'confirmed',
    coin: 'SOL',
    txHash: cleanTx,
    confirmations: 32,
    receivedCrypto,
    expectedCrypto,
    matchedAddress: true,
    amountMatched: true,
    provider: 'Solana Mainnet RPC',
    explorerUrl,
    checkedAtMs,
    note: `Finalized on Solana mainnet: ${receivedCrypto} SOL credited to ${cleanAddr}.`,
  };
}

export async function verifyBlockchainDeposit(params: {
  coin: SupportedDepositCoin;
  txHash: string;
  expectedAddress: string;
  expectedCrypto: number;
  minBlockTimeMs?: number;
}): Promise<BlockchainVerificationResult> {
  const coin: SupportedDepositCoin = params.coin === 'SOL' ? 'SOL' : 'BTC';
  if (!params.expectedAddress?.trim()) {
    throw new Error('Receiving wallet address is missing on this deposit.');
  }
  if (!Number.isFinite(params.expectedCrypto) || params.expectedCrypto <= 0) {
    throw new Error('Quoted cryptocurrency amount is invalid.');
  }
  if (coin === 'BTC') {
    return verifyBtcTransactionOnChain(params);
  }
  return verifySolTransactionOnChain(params);
}
