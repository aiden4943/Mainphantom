import { PublicKey } from '@solana/web3.js';

export type SolanaCluster = 'mainnet-beta' | 'devnet';

// ============================================================================
// SOLANA & PHANTOM CONFIGURATION CONSTANTS
// ============================================================================
// Switch between 'mainnet-beta' and 'devnet' here:
export const SOLANA_NETWORK: SolanaCluster = 'mainnet-beta';

// Replace with your dedicated Solana RPC endpoint (Helius, QuickNode, Alchemy, etc.)
// or set VITE_SOLANA_RPC_URL (client) / SOLANA_RPC_URL (server) in .env.
export const DEFAULT_MAINNET_RPC_URL = 'https://api.mainnet-beta.solana.com';
export const DEFAULT_DEVNET_RPC_URL = 'https://api.devnet.solana.com';

// Replace this placeholder with your site's receiving Solana public wallet address.
// NEVER place a private key or seed phrase anywhere in code or env files.
export const TRADE_WALLET_ADDRESS = 'REPLACE_WITH_YOUR_TRADE_WALLET_PUBLIC_KEY';
// ============================================================================

function readRuntimeEnv(key: string): string {
  try {
    if (typeof process !== 'undefined' && process.env && typeof process.env[key] === 'string') {
      return process.env[key]!.trim();
    }
  } catch {
    // Ignore browser environments without process
  }
  try {
    const metaEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
    if (metaEnv && typeof metaEnv[key] === 'string') {
      return metaEnv[key]!.trim();
    }
  } catch {
    // Ignore Node ESM environments without import.meta.env
  }
  return '';
}

export function getSolanaNetwork(): SolanaCluster {
  const override = readRuntimeEnv('VITE_SOLANA_NETWORK') || readRuntimeEnv('SOLANA_NETWORK');
  if (override === 'devnet' || override === 'mainnet-beta') {
    return override;
  }
  return SOLANA_NETWORK;
}

export function getSolanaRpcUrl(): string {
  const cluster = getSolanaNetwork();
  const explicitRpc =
    readRuntimeEnv('SOLANA_RPC_URL') || readRuntimeEnv('VITE_SOLANA_RPC_URL');
  if (explicitRpc) {
    return explicitRpc;
  }
  return cluster === 'devnet' ? DEFAULT_DEVNET_RPC_URL : DEFAULT_MAINNET_RPC_URL;
}

export const SOLANA_RPC_URL = getSolanaRpcUrl();

export function getTradeWalletAddress(): string {
  const explicitAddr =
    readRuntimeEnv('TRADE_WALLET_ADDRESS') || readRuntimeEnv('VITE_TRADE_WALLET_ADDRESS');
  return explicitAddr || TRADE_WALLET_ADDRESS;
}

export function isValidSolanaAddress(address: string): boolean {
  const trimmed = String(address || '').trim();
  if (!trimmed || trimmed.startsWith('REPLACE_WITH_')) {
    return false;
  }
  try {
    const pk = new PublicKey(trimmed);
    return PublicKey.isOnCurve(pk.toBytes());
  } catch {
    return false;
  }
}

export function isValidTradeWalletConfigured(): boolean {
  return isValidSolanaAddress(getTradeWalletAddress());
}

export function resolveTradeWalletAddress(overrideAddress?: string | null): {
  address: string;
  source: 'admin' | 'code';
  configured: boolean;
} {
  const cleanOverride = String(overrideAddress || '').trim();
  if (cleanOverride && isValidSolanaAddress(cleanOverride)) {
    return {
      address: cleanOverride,
      source: 'admin',
      configured: true,
    };
  }
  const fallback = getTradeWalletAddress();
  return {
    address: fallback,
    source: 'code',
    configured: isValidSolanaAddress(fallback),
  };
}

export function shortenSolanaAddress(address: string, chars = 4): string {
  const clean = String(address || '').trim();
  if (!clean) return '';
  if (clean.length <= chars * 2 + 3) return clean;
  return `${clean.slice(0, chars)}...${clean.slice(-chars)}`;
}

export function getSolanaExplorerTxUrl(signature: string): string {
  const cluster = getSolanaNetwork();
  const suffix = cluster === 'devnet' ? '?cluster=devnet' : '';
  return `https://solscan.io/tx/${encodeURIComponent(signature)}${suffix}`;
}
