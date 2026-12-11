import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  createServerDepositQuote,
  verifyFirebaseIdTokenLight,
  type SupportedDepositCoin,
} from '../src/lib/server/cryptoDepositService';

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  res.setHeader('Cache-Control', 'no-store, max-age=0');

  try {
    await verifyFirebaseIdTokenLight(req.headers.authorization);

    const body = (req.body || {}) as {
      coin?: string;
      usdAmount?: number | string;
    };
    const coinRaw = String(body.coin || '').trim().toUpperCase();
    if (coinRaw !== 'BTC' && coinRaw !== 'SOL') {
      res.status(400).json({ error: 'Unsupported deposit cryptocurrency. Select BTC or SOL.' });
      return;
    }

    const usdAmount = Number(body.usdAmount);
    if (!Number.isFinite(usdAmount) || usdAmount <= 0 || usdAmount > 10_000_000) {
      res.status(400).json({ error: 'Enter a valid USD deposit amount.' });
      return;
    }

    const quote = await createServerDepositQuote({
      coin: coinRaw as SupportedDepositCoin,
      usdAmount,
      authHeader: req.headers.authorization,
    });

    res.status(200).json({
      ok: true,
      quote,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to create deposit quote.';
    const status =
      message.includes('Unauthorized') || message.includes('Token') || message.includes('Verified')
        ? 401
        : message.includes('unavailable')
          ? 503
          : 400;
    res.status(status).json({ error: message });
  }
}
