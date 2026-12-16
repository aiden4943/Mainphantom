import type { VercelRequest, VercelResponse } from '@vercel/node';
import { LAMPORTS_PER_SOL } from '@solana/web3.js';
import {
  fetchAdminSolConfigFromFirestore,
  fetchLiveSolPrice,
  normalizeTxHash,
  verifyFirebaseIdTokenLight,
} from './_lib/cryptoDepositService.js';
import { getResilientSolanaConnection } from './_lib/solanaRpcProxy.js';
import {
  getSolanaExplorerTxUrl,
  getSolanaNetwork,
  resolveTradeWalletAddress,
} from '../src/lib/solanaConfig.js';

const SOL_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,96}$/;
const MAX_DEPOSIT_AGE_MS = 24 * 60 * 60_000; // Prevent claiming ancient historical transactions

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  res.setHeader('Cache-Control', 'no-store, max-age=0');

  try {
    // Stateless public-cert JWT verification (Starter Tier compatible; no IAM needed)
    await verifyFirebaseIdTokenLight(req.headers.authorization);

    const body = (req.body || {}) as {
      signature?: string;
      fromAddress?: string;
    };

    const rawSig = normalizeTxHash(String(body.signature || ''));
    if (!SOL_SIG_RE.test(rawSig)) {
      res.status(400).json({ error: 'Invalid Solana transaction signature format.' });
      return;
    }

    let adminTradeAccountAddress = '';
    try {
      const adminCfg = await fetchAdminSolConfigFromFirestore(req.headers.authorization);
      adminTradeAccountAddress = adminCfg.tradeAccountAddress || '';
    } catch {
      // Fallback safely to TRADE_WALLET_ADDRESS constant in solanaConfig.ts
    }

    const resolvedTradeWallet = resolveTradeWalletAddress(adminTradeAccountAddress);
    if (!resolvedTradeWallet.configured) {
      res.status(503).json({
        error:
          'Site Trade Account address is not configured yet. Set it in Admin Settings or solanaConfig.ts.',
      });
      return;
    }

    const receivingAddress = resolvedTradeWallet.address;
    const cluster = getSolanaNetwork();
    const explorerUrl = getSolanaExplorerTxUrl(rawSig);

    // Verify transaction directly on Solana RPC (with automatic fallback)
    const conn = getResilientSolanaConnection();
    let parsedTx = await conn.getTransaction(rawSig, {
      commitment: 'confirmed',
      maxSupportedTransactionVersion: 0,
    });

    if (!parsedTx) {
      await new Promise((r) => setTimeout(r, 1500));
      parsedTx = await conn.getTransaction(rawSig, {
        commitment: 'confirmed',
        maxSupportedTransactionVersion: 0,
      });
    }

    if (!parsedTx) {
      res.status(404).json({
        error:
          'Transaction not confirmed on Solana RPC yet. Please wait a few seconds and try refreshing.',
      });
      return;
    }

    if (!parsedTx.meta || parsedTx.meta.err !== null) {
      res.status(400).json({
        error: 'On-chain Solana transaction failed execution and cannot be credited.',
      });
      return;
    }

    if (parsedTx.blockTime !== null && parsedTx.blockTime !== undefined) {
      const blockTimeSec = Number(parsedTx.blockTime);
      if (Number.isFinite(blockTimeSec) && blockTimeSec > 0) {
        const ageMs = Date.now() - blockTimeSec * 1000;
        if (ageMs > MAX_DEPOSIT_AGE_MS) {
          res.status(400).json({
            error: 'This Solana transaction is older than 24 hours and cannot be redeemed.',
          });
          return;
        }
      }
    }

    const msg = parsedTx.transaction.message;
    const accountKeys = msg.getAccountKeys().staticAccountKeys.map((k) => k.toBase58());
    const destIdx = accountKeys.findIndex((k) => k === receivingAddress);
    if (destIdx < 0) {
      res.status(400).json({
        error: `Transaction did not send SOL to the site Trade Wallet (${receivingAddress}).`,
      });
      return;
    }

    const preLamports = Number(parsedTx.meta.preBalances?.[destIdx] || 0);
    const postLamports = Number(parsedTx.meta.postBalances?.[destIdx] || 0);
    const deltaLamports = postLamports - preLamports;
    if (!Number.isFinite(deltaLamports) || deltaLamports <= 0) {
      res.status(400).json({
        error: `No positive SOL transfer was received at ${receivingAddress}.`,
      });
      return;
    }

    const amountSol = Number((deltaLamports / LAMPORTS_PER_SOL).toFixed(9));
    const senderOnChain = accountKeys[0] || String(body.fromAddress || '').trim();

    // Capture live SOL/USD market rate at verification time
    const liveSol = await fetchLiveSolPrice(true);
    const usdCredited = Number((amountSol * liveSol.solUsd).toFixed(2));
    if (!Number.isFinite(usdCredited) || usdCredited <= 0) {
      res.status(400).json({
        error: 'Verified SOL transfer value rounds below $0.01 USD minimum credit.',
      });
      return;
    }

    const networkLabel =
      cluster === 'devnet' ? 'Solana Devnet (Phantom)' : 'Solana Mainnet (Phantom)';

    res.status(200).json({
      ok: true,
      signature: rawSig,
      amountSol,
      solUsdPrice: liveSol.solUsd,
      priceProvider: liveSol.provider,
      priceUpdatedAtMs: liveSol.solUpdatedAtMs,
      usdCredited,
      fromAddress: senderOnChain,
      toAddress: receivingAddress,
      cluster,
      networkLabel,
      explorerUrl,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to verify Phantom deposit.';
    const status = message.includes('Unauthorized') || message.includes('Token') ? 401 : 500;
    res.status(status).json({ error: message });
  }
}
