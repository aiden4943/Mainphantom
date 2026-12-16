import type { VercelRequest, VercelResponse } from '@vercel/node';
import { verifyFirebaseIdTokenLight } from './_lib/cryptoDepositService.js';
import {
  ALLOWED_SOLANA_RPC_METHODS,
  forwardSolanaRpcWithFallback,
} from './_lib/solanaRpcProxy.js';

interface JsonRpcRequestShape {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  res.setHeader('Cache-Control', 'no-store, max-age=0');

  try {
    await verifyFirebaseIdTokenLight(req.headers.authorization);

    const payload = (typeof req.body === 'string'
      ? JSON.parse(req.body)
      : req.body) as JsonRpcRequestShape | JsonRpcRequestShape[] | null;

    if (!payload) {
      res.status(400).json({ error: 'Missing JSON-RPC payload.' });
      return;
    }

    const items = Array.isArray(payload) ? payload : [payload];
    if (items.length === 0 || items.length > 10) {
      res.status(400).json({ error: 'Invalid JSON-RPC batch size.' });
      return;
    }

    for (const item of items) {
      const method = typeof item?.method === 'string' ? item.method : '';
      if (!ALLOWED_SOLANA_RPC_METHODS.has(method)) {
        res.status(403).json({ error: `Solana RPC method "${method}" is not permitted.` });
        return;
      }
    }

    const bodyText = typeof req.body === 'string' ? req.body : JSON.stringify(payload);
    const upstream = await forwardSolanaRpcWithFallback(bodyText);

    res.status(upstream.status);
    res.setHeader('Content-Type', 'application/json');
    res.send(upstream.body);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Solana RPC proxy error.';
    const status =
      message.includes('Unauthorized') ||
      message.includes('Token') ||
      message.includes('Verified account')
        ? 401
        : 500;
    res.status(status).json({ error: message });
  }
}
