import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

export type SupportedDepositCoin = 'BTC' | 'SOL';

export interface LiveCryptoPricesResult {
  btcUsd: number;
  solUsd: number;
  btcUpdatedAtMs: number;
  solUpdatedAtMs: number;
  fetchedAtMs: number;
  provider: string;
  stale: boolean;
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

function getFirebaseProjectId(): string {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
      if (parsed.projectId) return parsed.projectId;
    }
  } catch {
    // ignore
  }
  return process.env.VITE_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || '';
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

const MAX_PRICE_AGE_MS = 15 * 60_000;

let lastCachedLivePrices: LiveCryptoPricesResult | null = null;
const CACHE_TTL_MS = 12_000;

async function fetchFromCoinGecko(): Promise<LiveCryptoPricesResult> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'PhantomTradex-PriceFeed/1.0',
  };
  if (process.env.COINGECKO_API_KEY && process.env.COINGECKO_API_KEY !== 'MY_COINGECKO_API_KEY') {
    headers['x-cg-demo-api-key'] = process.env.COINGECKO_API_KEY;
  }
  const resp = await fetch(
    'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,solana&vs_currencies=usd&include_last_updated_at=true',
    { headers, signal: AbortSignal.timeout(5000) }
  );
  if (!resp.ok) {
    throw new Error(`CoinGecko HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    bitcoin?: { usd?: unknown; last_updated_at?: unknown };
    solana?: { usd?: unknown; last_updated_at?: unknown };
  };
  const now = Date.now();
  const btcUsd = assertValidPositivePrice(data?.bitcoin?.usd, 'BTC');
  const solUsd = assertValidPositivePrice(data?.solana?.usd, 'SOL');
  const btcUpdatedAtMs =
    typeof data?.bitcoin?.last_updated_at === 'number' && data.bitcoin.last_updated_at > 0
      ? data.bitcoin.last_updated_at * 1000
      : now;
  const solUpdatedAtMs =
    typeof data?.solana?.last_updated_at === 'number' && data.solana.last_updated_at > 0
      ? data.solana.last_updated_at * 1000
      : now;

  if (now - btcUpdatedAtMs > MAX_PRICE_AGE_MS || now - solUpdatedAtMs > MAX_PRICE_AGE_MS) {
    throw new Error('CoinGecko price data is stale');
  }

  return {
    btcUsd,
    solUsd,
    btcUpdatedAtMs,
    solUpdatedAtMs,
    fetchedAtMs: now,
    provider: 'CoinGecko',
    stale: false,
  };
}

async function fetchFromCoinMarketCap(): Promise<LiveCryptoPricesResult> {
  const cmcKey = process.env.CMC_API_KEY;
  if (!cmcKey || cmcKey === 'MY_CMC_API_KEY') {
    throw new Error('CMC_API_KEY not configured');
  }
  const resp = await fetch(
    'https://pro-api.coinmarketcap.com/v2/cryptocurrency/quotes/latest?symbol=BTC,SOL&convert=USD',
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
      SOL?: Array<{ quote?: { USD?: { price?: unknown; last_updated?: string } } }>;
    };
  };
  const now = Date.now();
  const btcQuote = json?.data?.BTC?.[0]?.quote?.USD;
  const solQuote = json?.data?.SOL?.[0]?.quote?.USD;
  const btcUsd = assertValidPositivePrice(btcQuote?.price, 'BTC');
  const solUsd = assertValidPositivePrice(solQuote?.price, 'SOL');
  const btcUpdatedAtMs = btcQuote?.last_updated ? Date.parse(btcQuote.last_updated) || now : now;
  const solUpdatedAtMs = solQuote?.last_updated ? Date.parse(solQuote.last_updated) || now : now;
  return {
    btcUsd,
    solUsd,
    btcUpdatedAtMs,
    solUpdatedAtMs,
    fetchedAtMs: now,
    provider: 'CoinMarketCap',
    stale: false,
  };
}

async function fetchFromCoinbase(): Promise<LiveCryptoPricesResult> {
  const [btcResp, solResp] = await Promise.all([
    fetch('https://api.coinbase.com/v2/prices/BTC-USD/spot', { signal: AbortSignal.timeout(4500) }),
    fetch('https://api.coinbase.com/v2/prices/SOL-USD/spot', { signal: AbortSignal.timeout(4500) }),
  ]);
  if (!btcResp.ok || !solResp.ok) {
    throw new Error(`Coinbase HTTP ${btcResp.status}/${solResp.status}`);
  }
  const [btcJson, solJson] = (await Promise.all([btcResp.json(), solResp.json()])) as [
    { data?: { amount?: unknown } },
    { data?: { amount?: unknown } },
  ];
  const now = Date.now();
  const btcUsd = assertValidPositivePrice(btcJson?.data?.amount, 'BTC');
  const solUsd = assertValidPositivePrice(solJson?.data?.amount, 'SOL');
  return {
    btcUsd,
    solUsd,
    btcUpdatedAtMs: now,
    solUpdatedAtMs: now,
    fetchedAtMs: now,
    provider: 'Coinbase Spot',
    stale: false,
  };
}

async function fetchFromKraken(): Promise<LiveCryptoPricesResult> {
  const resp = await fetch('https://api.kraken.com/0/public/Ticker?pair=XBTUSD,SOLUSD', {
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
  const solEntry = json?.result?.SOLUSD;
  const now = Date.now();
  const btcUsd = assertValidPositivePrice(btcEntry?.c?.[0], 'BTC');
  const solUsd = assertValidPositivePrice(solEntry?.c?.[0], 'SOL');
  return {
    btcUsd,
    solUsd,
    btcUpdatedAtMs: now,
    solUpdatedAtMs: now,
    fetchedAtMs: now,
    provider: 'Kraken Spot',
    stale: false,
  };
}

async function fetchFromBinance(): Promise<LiveCryptoPricesResult> {
  const resp = await fetch(
    'https://api.binance.com/api/v3/ticker/price?symbols=%5B%22BTCUSDT%22,%22SOLUSDT%22%5D',
    { signal: AbortSignal.timeout(4500) }
  );
  if (!resp.ok) {
    throw new Error(`Binance HTTP ${resp.status}`);
  }
  const rows = (await resp.json()) as Array<{ symbol?: string; price?: unknown }>;
  if (!Array.isArray(rows)) throw new Error('Invalid Binance payload');
  const btcRow = rows.find((r) => r.symbol === 'BTCUSDT');
  const solRow = rows.find((r) => r.symbol === 'SOLUSDT');
  const now = Date.now();
  const btcUsd = assertValidPositivePrice(btcRow?.price, 'BTC');
  const solUsd = assertValidPositivePrice(solRow?.price, 'SOL');
  return {
    btcUsd,
    solUsd,
    btcUpdatedAtMs: now,
    solUpdatedAtMs: now,
    fetchedAtMs: now,
    provider: 'Binance Spot',
    stale: false,
  };
}

/**
 * Fetches live BTC/USD and SOL/USD prices from external market-price APIs.
 * NEVER returns hardcoded prices on failure.
 */
export async function fetchLiveCryptoPrices(options?: {
  bypassCache?: boolean;
}): Promise<LiveCryptoPricesResult> {
  const now = Date.now();
  if (
    !options?.bypassCache &&
    lastCachedLivePrices &&
    now - lastCachedLivePrices.fetchedAtMs < CACHE_TTL_MS
  ) {
    return lastCachedLivePrices;
  }

  const errors: string[] = [];
  const providers: Array<() => Promise<LiveCryptoPricesResult>> = [
    fetchFromCoinGecko,
    fetchFromCoinMarketCap,
    fetchFromCoinbase,
    fetchFromKraken,
    fetchFromBinance,
  ];

  for (const fetcher of providers) {
    try {
      const result = await fetcher();
      lastCachedLivePrices = result;
      return result;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  throw new Error(`Live market price feeds unavailable (${errors.slice(0, 3).join('; ')})`);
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
}): Promise<SignedDepositQuote> {
  const coin: SupportedDepositCoin = params.coin === 'SOL' ? 'SOL' : 'BTC';
  const usdAmount = Number(params.usdAmount);
  if (!Number.isFinite(usdAmount) || usdAmount <= 0) {
    throw new Error('Enter a valid positive USD deposit amount.');
  }

  const prices = await fetchLiveCryptoPrices({ bypassCache: true });
  const quotedPriceUsd = coin === 'BTC' ? prices.btcUsd : prices.solUsd;
  const priceUpdatedAtMs = coin === 'BTC' ? prices.btcUpdatedAtMs : prices.solUpdatedAtMs;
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
    provider: prices.provider,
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
}): Promise<BlockchainVerificationResult> {
  const { txHash, expectedAddress, expectedCrypto } = params;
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
    status?: { confirmed?: boolean; block_height?: number };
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
}): Promise<BlockchainVerificationResult> {
  const { txHash, expectedAddress, expectedCrypto } = params;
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
