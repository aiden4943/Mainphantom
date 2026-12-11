import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fetchLiveCryptoPrices } from '../src/lib/server/cryptoDepositService';

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  res.setHeader('Cache-Control', 'no-store, max-age=0');

  try {
    const forceRefresh =
      req.query?.refresh === '1' ||
      req.query?.refresh === 'true' ||
      Boolean((req.body as { refresh?: boolean } | undefined)?.refresh);
    const rawCoin = String(
      req.query?.coin || (req.body as { coin?: string } | undefined)?.coin || ''
    )
      .trim()
      .toUpperCase();
    const coin = rawCoin === 'SOL' || rawCoin === 'BTC' ? rawCoin : undefined;
    const prices = await fetchLiveCryptoPrices({
      bypassCache: forceRefresh,
      authHeader: req.headers.authorization,
      coin,
    });
    res.status(200).json({
      ok: true,
      available: true,
      ...prices,
    });
  } catch (err) {
    res.status(503).json({
      ok: false,
      available: false,
      error:
        err instanceof Error
          ? err.message
          : 'Live cryptocurrency prices are temporarily unavailable.',
    });
  }
}
