import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  verifyBlockchainDeposit,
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
      txHash?: string;
      expectedAddress?: string;
      address?: string;
      expectedCrypto?: number | string;
      minBlockTimeMs?: number | string;
    };

    const coinRaw = String(body.coin || '').trim().toUpperCase();
    if (coinRaw !== 'BTC' && coinRaw !== 'SOL') {
      res.status(400).json({ error: 'Unsupported cryptocurrency for verification.' });
      return;
    }

    const txHash = String(body.txHash || '').trim();
    if (!txHash) {
      res.status(400).json({ error: 'Transaction hash is required.' });
      return;
    }

    const expectedAddress = String(body.expectedAddress || body.address || '').trim();
    const expectedCrypto = Number(body.expectedCrypto);
    if (!expectedAddress || !Number.isFinite(expectedCrypto) || expectedCrypto <= 0) {
      res.status(400).json({ error: 'Valid receiving address and expected crypto amount are required.' });
      return;
    }

    const parsedMinTime = Number(body.minBlockTimeMs);
    const minBlockTimeMs =
      Number.isFinite(parsedMinTime) && parsedMinTime > 0 ? parsedMinTime : undefined;

    const verification = await verifyBlockchainDeposit({
      coin: coinRaw as SupportedDepositCoin,
      txHash,
      expectedAddress,
      expectedCrypto,
      minBlockTimeMs,
    });

    res.status(200).json({
      ok: true,
      verification,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to verify blockchain transaction.';
    const status =
      message.includes('Unauthorized') || message.includes('Token') || message.includes('Verified')
        ? 401
        : 502;
    res.status(status).json({ error: message });
  }
}
