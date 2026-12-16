import { Connection } from '@solana/web3.js';
import {
  DEFAULT_DEVNET_RPC_URL,
  DEFAULT_MAINNET_RPC_URL,
  getSolanaNetwork,
  getSolanaRpcUrl,
} from '../../src/lib/solanaConfig.js';

export const ALLOWED_SOLANA_RPC_METHODS = new Set([
  'getBalance',
  'getLatestBlockhash',
  'getSignatureStatuses',
  'getTransaction',
  'getFeeForMessage',
  'getAccountInfo',
  'getSlot',
  'getBlockHeight',
  'getHealth',
  'getEpochInfo',
  'getMinimumBalanceForRentExemption',
]);

export function getSolanaRpcCandidates(): string[] {
  const cluster = getSolanaNetwork();
  const configured = getSolanaRpcUrl();
  const candidates: string[] = [];

  const pushUnique = (url: string) => {
    const clean = String(url || '').trim();
    if (clean && !candidates.includes(clean)) {
      candidates.push(clean);
    }
  };

  if (cluster === 'devnet') {
    pushUnique(configured);
    pushUnique(DEFAULT_DEVNET_RPC_URL);
    return candidates;
  }

  // If user configured a custom RPC (e.g. Helius/QuickNode/Alchemy), try it first.
  if (configured && configured !== DEFAULT_MAINNET_RPC_URL) {
    pushUnique(configured);
  }
  // PublicNode allows server-to-server & serverless requests cleanly without 403 blocks.
  pushUnique('https://solana-rpc.publicnode.com');
  pushUnique(DEFAULT_MAINNET_RPC_URL);
  return candidates;
}

export async function forwardSolanaRpcWithFallback(
  bodyText: string,
  extraHeaders?: Record<string, string>
): Promise<{ status: number; body: string }> {
  const candidates = getSolanaRpcCandidates();
  let lastStatus = 502;
  let lastBody = JSON.stringify({ error: 'All Solana RPC endpoints failed.' });

  for (const endpoint of candidates) {
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(extraHeaders || {}),
        },
        body: bodyText,
        signal: AbortSignal.timeout(8000),
      });

      const text = await resp.text();
      if (resp.ok) {
        return { status: resp.status, body: text };
      }

      lastStatus = resp.status;
      lastBody = text;

      // Retry next endpoint on forbidden, rate-limit, or gateway errors
      if (resp.status === 403 || resp.status === 429 || resp.status >= 500) {
        continue;
      }

      return { status: resp.status, body: text };
    } catch (err) {
      lastStatus = 502;
      lastBody = JSON.stringify({
        error: err instanceof Error ? err.message : 'Solana RPC request timed out.',
      });
    }
  }

  return { status: lastStatus, body: lastBody };
}

export function getResilientSolanaConnection(): Connection {
  const candidates = getSolanaRpcCandidates();
  const primary = candidates[0] || DEFAULT_MAINNET_RPC_URL;

  const resilientFetch: typeof globalThis.fetch = async (_input, init) => {
    const bodyText =
      typeof init?.body === 'string'
        ? init.body
        : init?.body
          ? String(init.body)
          : '';
    const result = await forwardSolanaRpcWithFallback(bodyText);
    return new Response(result.body, {
      status: result.status,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  return new Connection(primary, {
    commitment: 'confirmed',
    fetch: resilientFetch,
  });
}
