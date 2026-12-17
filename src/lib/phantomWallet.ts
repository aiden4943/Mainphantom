import { Buffer } from 'buffer';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} from '@solana/web3.js';
import { auth } from './firebase';
import {
  DEFAULT_DEVNET_RPC_URL,
  DEFAULT_MAINNET_RPC_URL,
  getSolanaNetwork,
  getSolanaRpcUrl,
  resolveTradeWalletAddress,
} from './solanaConfig';

export { getSolanaNetwork };

if (typeof globalThis !== 'undefined' && !('Buffer' in globalThis)) {
  (globalThis as { Buffer?: typeof Buffer }).Buffer = Buffer;
}

export interface InjectedPhantomProvider {
  isPhantom?: boolean;
  publicKey?: PublicKey | null;
  isConnected?: boolean;
  connect: (opts?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey: PublicKey }>;
  disconnect: () => Promise<void>;
  signAndSendTransaction: (
    transaction: Transaction,
    options?: { skipPreflight?: boolean }
  ) => Promise<{ signature: string }>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  off?: (event: string, listener: (...args: unknown[]) => void) => void;
}

export interface PhantomSession {
  publicKey: string;
  mode: 'injected' | 'deeplink';
  cluster: string;
  session?: string;
  phantomEncryptionPublicKey?: string;
  connectedAt: number;
}

export interface PendingPhantomDeposit {
  amountSol: number;
  toAddress: string;
  createdAt: number;
}

export interface PendingPhantomAction {
  type: 'deposit_trade' | 'profit_swap_fee' | 'withdrawal_fee';
  swapAmount?: number;
  withdrawAmount?: number;
  withdrawAddress?: string;
  withdrawNetwork?: string;
  feeUsd?: number;
  createdAt: number;
}

export interface PhantomCallbackOutcome {
  type: 'connect' | 'signAndSendTransaction';
  session?: PhantomSession;
  signature?: string;
  pendingDeposit?: PendingPhantomDeposit | null;
  error?: string;
}

interface StoredDappKeypair {
  publicKey: string;
  secretKey: string;
}

const STORAGE_SESSION_KEY = 'ptx_phantom_session_v1';
const STORAGE_DAPP_KEYS = 'ptx_phantom_dapp_transport_v1';
const STORAGE_PENDING_DEPOSIT = 'ptx_phantom_pending_deposit_v1';
const STORAGE_PENDING_ACTION = 'ptx_phantom_pending_action_v1';
const ESTIMATED_BASE_FEE_LAMPORTS = 5_000;

declare global {
  interface Window {
    solana?: InjectedPhantomProvider;
    phantom?: {
      solana?: InjectedPhantomProvider;
    };
  }
}

export function getInjectedPhantomProvider(): InjectedPhantomProvider | null {
  if (typeof window === 'undefined') return null;
  const provider = window.phantom?.solana || window.solana;
  if (provider && provider.isPhantom) {
    return provider;
  }
  return null;
}

export function isMobileBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    navigator.userAgent || ''
  );
}

export function getSolanaConnection(): Connection {
  if (typeof window !== 'undefined') {
    const configuredRpc = getSolanaRpcUrl();
    const isDefaultPublic =
      configuredRpc === DEFAULT_MAINNET_RPC_URL ||
      configuredRpc === DEFAULT_DEVNET_RPC_URL;

    if (isDefaultPublic) {
      const proxyUrl = `${window.location.origin}/api/solana-rpc`;
      const authedFetch: typeof globalThis.fetch = async (input, init) => {
        const token = await auth.currentUser?.getIdToken().catch(() => '');
        const existingHeaders =
          init?.headers instanceof Headers
            ? Object.fromEntries(init.headers.entries())
            : ((init?.headers as Record<string, string> | undefined) || {});
        return globalThis.fetch(input, {
          ...init,
          headers: {
            ...existingHeaders,
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        });
      };
      return new Connection(proxyUrl, {
        commitment: 'confirmed',
        fetch: authedFetch,
      });
    }
  }
  return new Connection(getSolanaRpcUrl(), 'confirmed');
}

export function savePhantomSession(session: PhantomSession | null): void {
  try {
    if (!session) {
      localStorage.removeItem(STORAGE_SESSION_KEY);
      return;
    }
    localStorage.setItem(STORAGE_SESSION_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage errors
  }
}

export function loadPhantomSession(): PhantomSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PhantomSession>;
    if (!parsed || typeof parsed.publicKey !== 'string' || !parsed.publicKey) {
      return null;
    }
    // Validate public key
    new PublicKey(parsed.publicKey);
    return {
      publicKey: parsed.publicKey,
      mode: parsed.mode === 'deeplink' ? 'deeplink' : 'injected',
      cluster: typeof parsed.cluster === 'string' ? parsed.cluster : getSolanaNetwork(),
      session: typeof parsed.session === 'string' ? parsed.session : undefined,
      phantomEncryptionPublicKey:
        typeof parsed.phantomEncryptionPublicKey === 'string'
          ? parsed.phantomEncryptionPublicKey
          : undefined,
      connectedAt: typeof parsed.connectedAt === 'number' ? parsed.connectedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

function getOrCreateTransportKeypair(): nacl.BoxKeyPair {
  // Ephemeral X25519 channel keypair required ONLY for Phantom Universal Link URL encryption.
  // Never a Solana wallet key or seed phrase.
  try {
    const raw = localStorage.getItem(STORAGE_DAPP_KEYS);
    if (raw) {
      const parsed = JSON.parse(raw) as StoredDappKeypair;
      if (parsed.publicKey && parsed.secretKey) {
        return {
          publicKey: bs58.decode(parsed.publicKey),
          secretKey: bs58.decode(parsed.secretKey),
        };
      }
    }
  } catch {
    // Regenerate below
  }
  const kp = nacl.box.keyPair();
  try {
    localStorage.setItem(
      STORAGE_DAPP_KEYS,
      JSON.stringify({
        publicKey: bs58.encode(kp.publicKey),
        secretKey: bs58.encode(kp.secretKey),
      })
    );
  } catch {
    // Ignore
  }
  return kp;
}

export function savePendingDeposit(pending: PendingPhantomDeposit | null): void {
  try {
    if (!pending) {
      localStorage.removeItem(STORAGE_PENDING_DEPOSIT);
      return;
    }
    localStorage.setItem(STORAGE_PENDING_DEPOSIT, JSON.stringify(pending));
  } catch {
    // Ignore
  }
}

export function consumePendingDeposit(): PendingPhantomDeposit | null {
  try {
    const raw = localStorage.getItem(STORAGE_PENDING_DEPOSIT);
    localStorage.removeItem(STORAGE_PENDING_DEPOSIT);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingPhantomDeposit>;
    if (!parsed || typeof parsed.amountSol !== 'number' || !parsed.toAddress) {
      return null;
    }
    // Discard stale pending marker older than 30 minutes
    if (typeof parsed.createdAt === 'number' && Date.now() - parsed.createdAt > 30 * 60_000) {
      return null;
    }
    return {
      amountSol: parsed.amountSol,
      toAddress: parsed.toAddress,
      createdAt: Number(parsed.createdAt || Date.now()),
    };
  } catch {
    return null;
  }
}

export function savePendingPhantomAction(action: PendingPhantomAction | null): void {
  try {
    if (!action) {
      localStorage.removeItem(STORAGE_PENDING_ACTION);
      return;
    }
    localStorage.setItem(STORAGE_PENDING_ACTION, JSON.stringify(action));
  } catch {
    // Ignore
  }
}

export function consumePendingPhantomAction(): PendingPhantomAction | null {
  try {
    const raw = localStorage.getItem(STORAGE_PENDING_ACTION);
    localStorage.removeItem(STORAGE_PENDING_ACTION);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingPhantomAction>;
    if (!parsed || !parsed.type) return null;
    if (typeof parsed.createdAt === 'number' && Date.now() - parsed.createdAt > 30 * 60_000) {
      return null;
    }
    return {
      type: parsed.type,
      swapAmount: typeof parsed.swapAmount === 'number' ? parsed.swapAmount : undefined,
      withdrawAmount: typeof parsed.withdrawAmount === 'number' ? parsed.withdrawAmount : undefined,
      withdrawAddress: typeof parsed.withdrawAddress === 'string' ? parsed.withdrawAddress : undefined,
      withdrawNetwork: typeof parsed.withdrawNetwork === 'string' ? parsed.withdrawNetwork : undefined,
      feeUsd: typeof parsed.feeUsd === 'number' ? parsed.feeUsd : undefined,
      createdAt: Number(parsed.createdAt || Date.now()),
    };
  } catch {
    return null;
  }
}

function buildRedirectUrl(action: 'connect' | 'signAndSendTransaction', returnPath?: string): string {
  const url = new URL(returnPath || window.location.href, window.location.origin);
  url.searchParams.delete('phantom_encryption_public_key');
  url.searchParams.delete('nonce');
  url.searchParams.delete('data');
  url.searchParams.delete('errorCode');
  url.searchParams.delete('errorMessage');
  url.searchParams.set('ptx_phantom_cb', action);
  return url.toString();
}

function encryptDeepLinkPayload(
  payloadObj: Record<string, unknown>,
  phantomEncryptionPublicKey: string
): { nonce: string; payload: string; dappPublicKey: string } {
  const dappKp = getOrCreateTransportKeypair();
  const nonceBytes = nacl.randomBytes(24);
  const sharedKey = nacl.box.before(
    bs58.decode(phantomEncryptionPublicKey),
    dappKp.secretKey
  );
  const messageBytes = new TextEncoder().encode(JSON.stringify(payloadObj));
  const encrypted = nacl.box.after(messageBytes, nonceBytes, sharedKey);
  return {
    nonce: bs58.encode(nonceBytes),
    payload: bs58.encode(encrypted),
    dappPublicKey: bs58.encode(dappKp.publicKey),
  };
}

function decryptDeepLinkPayload(
  dataB58: string,
  nonceB58: string,
  phantomEncryptionPublicKeyB58: string
): Record<string, unknown> {
  const dappKp = getOrCreateTransportKeypair();
  const sharedKey = nacl.box.before(
    bs58.decode(phantomEncryptionPublicKeyB58),
    dappKp.secretKey
  );
  const decrypted = nacl.box.open.after(
    bs58.decode(dataB58),
    bs58.decode(nonceB58),
    sharedKey
  );
  if (!decrypted) {
    throw new Error('Unable to decrypt Phantom response.');
  }
  return JSON.parse(new TextDecoder().decode(decrypted)) as Record<string, unknown>;
}

export function normalizePhantomError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Phantom request failed.');
  const code = (err as { code?: unknown })?.code;
  const lower = raw.toLowerCase();
  if (code === 4001 || lower.includes('user rejected') || lower.includes('rejected the request')) {
    return 'Transaction or connection was rejected in Phantom.';
  }
  if (
    lower.includes('8100002') ||
    lower.includes('403') ||
    lower.includes('429') ||
    lower.includes('rate limit')
  ) {
    return 'Solana RPC temporarily blocked or rate-limited the request. Please tap Refresh in a moment.';
  }
  if (lower.includes('failed to fetch') || lower.includes('network') || lower.includes('timeout')) {
    return 'Unable to reach Solana RPC network. Please check your connection and try again.';
  }
  return raw;
}

export async function fetchSolBalance(publicKeyStr: string): Promise<number> {
  const conn = getSolanaConnection();
  const pubkey = new PublicKey(publicKeyStr);
  const lamports = await conn.getBalance(pubkey, 'confirmed');
  return Number(lamports) / LAMPORTS_PER_SOL;
}

export async function estimateSolTransferFeeSol(): Promise<number> {
  return ESTIMATED_BASE_FEE_LAMPORTS / LAMPORTS_PER_SOL;
}

export async function tryAutoReconnectPhantom(): Promise<PhantomSession | null> {
  const provider = getInjectedPhantomProvider();
  const stored = loadPhantomSession();

  if (provider) {
    try {
      const resp = await provider.connect({ onlyIfTrusted: true });
      const pubkey = resp?.publicKey?.toBase58?.() || provider.publicKey?.toBase58?.();
      if (pubkey) {
        const session: PhantomSession = {
          publicKey: pubkey,
          mode: 'injected',
          cluster: getSolanaNetwork(),
          connectedAt: stored?.connectedAt || Date.now(),
        };
        savePhantomSession(session);
        return session;
      }
    } catch {
      // Fall back to stored deeplink session if applicable
    }
  }

  if (stored && stored.mode === 'deeplink' && stored.session && stored.phantomEncryptionPublicKey) {
    return stored;
  }

  return null;
}

export async function connectPhantomWallet(
  returnPath?: string
): Promise<{ status: 'connected'; session: PhantomSession } | { status: 'redirecting' }> {
  const provider = getInjectedPhantomProvider();
  if (provider) {
    try {
      const resp = await provider.connect();
      const pubkey = resp?.publicKey?.toBase58?.() || provider.publicKey?.toBase58?.();
      if (!pubkey) {
        throw new Error('Phantom did not return a public wallet address.');
      }
      const session: PhantomSession = {
        publicKey: pubkey,
        mode: 'injected',
        cluster: getSolanaNetwork(),
        connectedAt: Date.now(),
      };
      savePhantomSession(session);
      return { status: 'connected', session };
    } catch (err) {
      throw new Error(normalizePhantomError(err));
    }
  }

  if (!isMobileBrowser()) {
    throw new Error(
      'Phantom Wallet extension was not detected. Install Phantom at phantom.app or open this site inside the Phantom mobile app.'
    );
  }

  const dappKp = getOrCreateTransportKeypair();
  const cluster = getSolanaNetwork();
  const appUrl = window.location.origin;
  const redirectLink = buildRedirectUrl('connect', returnPath);

  const params = new URLSearchParams({
    app_url: appUrl,
    dapp_encryption_public_key: bs58.encode(dappKp.publicKey),
    redirect_link: redirectLink,
    cluster,
  });

  window.location.assign(`https://phantom.app/ul/v1/connect?${params.toString()}`);
  return { status: 'redirecting' };
}

export async function disconnectPhantomWallet(session: PhantomSession | null): Promise<void> {
  const provider = getInjectedPhantomProvider();
  if (provider && session?.mode === 'injected') {
    try {
      await provider.disconnect();
    } catch {
      // Ignore provider disconnect errors
    }
  }
  savePhantomSession(null);
  savePendingDeposit(null);
}

export async function sendSolToTradeWallet(params: {
  session: PhantomSession;
  amountSol: number;
  toAddress?: string;
  returnPath?: string;
}): Promise<{ status: 'sent'; signature: string } | { status: 'redirecting' }> {
  const { session, amountSol, toAddress, returnPath } = params;
  const resolved = resolveTradeWalletAddress(toAddress);
  if (!resolved.configured) {
    throw new Error(
      'Site Trade Account address is not configured yet. Set it in Admin Settings or solanaConfig.ts.'
    );
  }
  if (!Number.isFinite(amountSol) || amountSol <= 0) {
    throw new Error('Enter a valid positive SOL amount.');
  }

  const lamports = Math.round(amountSol * LAMPORTS_PER_SOL);
  if (lamports <= 0) {
    throw new Error('SOL transfer amount is too small.');
  }

  const fromPubkey = new PublicKey(session.publicKey);
  const toPubkey = new PublicKey(resolved.address);
  const conn = getSolanaConnection();

  const [balanceLamportsRaw, latestBlockhash] = await Promise.all([
    conn.getBalance(fromPubkey, 'confirmed'),
    conn.getLatestBlockhash('confirmed'),
  ]);
  const balanceLamports = Number(balanceLamportsRaw);

  if (lamports + ESTIMATED_BASE_FEE_LAMPORTS > balanceLamports) {
    const maxSol = Math.max(
      0,
      (balanceLamports - ESTIMATED_BASE_FEE_LAMPORTS) / LAMPORTS_PER_SOL
    );
    throw new Error(
      `Insufficient SOL balance after network fee (~0.000005 SOL). Max transferable: ${maxSol.toFixed(6)} SOL.`
    );
  }

  const tx = new Transaction({
    recentBlockhash: latestBlockhash.blockhash,
    feePayer: fromPubkey,
  }).add(
    SystemProgram.transfer({
      fromPubkey,
      toPubkey,
      lamports,
    })
  );

  const provider = getInjectedPhantomProvider();
  if (provider && session.mode === 'injected') {
    try {
      if (!provider.publicKey || provider.publicKey.toBase58() !== session.publicKey) {
        await provider.connect();
      }
      const { signature } = await provider.signAndSendTransaction(tx);
      // Confirm via HTTP RPC polling (avoids WebSocket dependency on serverless proxies)
      for (let attempt = 0; attempt < 15; attempt++) {
        const statusRes = await conn.getSignatureStatus(signature);
        if (statusRes?.value?.err) {
          throw new Error('Solana transaction failed on-chain execution.');
        }
        const conf = statusRes?.value?.confirmationStatus;
        if (conf === 'confirmed' || conf === 'finalized') {
          break;
        }
        await new Promise((r) => setTimeout(r, 1200));
      }
      return { status: 'sent', signature };
    } catch (err) {
      throw new Error(normalizePhantomError(err));
    }
  }

  if (!session.session || !session.phantomEncryptionPublicKey) {
    throw new Error('Phantom mobile session expired. Please reconnect your Phantom wallet.');
  }

  const serializedTx = bs58.encode(
    await tx.serialize({ requireAllSignatures: false, verifySignatures: false })
  );

  savePendingDeposit({
    amountSol,
    toAddress: toPubkey.toBase58(),
    createdAt: Date.now(),
  });

  const encrypted = encryptDeepLinkPayload(
    {
      session: session.session,
      transaction: serializedTx,
    },
    session.phantomEncryptionPublicKey
  );

  const deepParams = new URLSearchParams({
    dapp_encryption_public_key: encrypted.dappPublicKey,
    nonce: encrypted.nonce,
    redirect_link: buildRedirectUrl('signAndSendTransaction', returnPath),
    payload: encrypted.payload,
  });

  window.location.assign(`https://phantom.app/ul/v1/signAndSendTransaction?${deepParams.toString()}`);
  return { status: 'redirecting' };
}

export function processPhantomUrlCallback(): PhantomCallbackOutcome | null {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const cbAction = url.searchParams.get('ptx_phantom_cb');
  const errorCode = url.searchParams.get('errorCode');
  const errorMessage = url.searchParams.get('errorMessage');
  const data = url.searchParams.get('data');
  const nonce = url.searchParams.get('nonce');
  const phantomEncryptionPubKey = url.searchParams.get('phantom_encryption_public_key');

  if (!cbAction && !data && !errorCode) {
    return null;
  }

  const action: 'connect' | 'signAndSendTransaction' =
    cbAction === 'signAndSendTransaction' ? 'signAndSendTransaction' : 'connect';

  // Remove Phantom URL parameters immediately so refreshes never replay the callback
  url.searchParams.delete('ptx_phantom_cb');
  url.searchParams.delete('phantom_encryption_public_key');
  url.searchParams.delete('nonce');
  url.searchParams.delete('data');
  url.searchParams.delete('errorCode');
  url.searchParams.delete('errorMessage');
  window.history.replaceState({}, document.title, url.toString());

  if (errorCode || errorMessage) {
    consumePendingDeposit();
    const isRejected = String(errorCode) === '4001' || String(errorMessage || '').toLowerCase().includes('reject');
    return {
      type: action,
      error: isRejected
        ? 'Transaction or connection was rejected in Phantom.'
        : errorMessage || `Phantom returned error (${errorCode || 'unknown'}).`,
    };
  }

  if (!data || !nonce) {
    consumePendingDeposit();
    return null;
  }

  try {
    if (action === 'connect') {
      if (!phantomEncryptionPubKey) {
        throw new Error('Missing Phantom encryption public key.');
      }
      const decrypted = decryptDeepLinkPayload(data, nonce, phantomEncryptionPubKey);
      const publicKey = String(decrypted.public_key || '');
      const sessionToken = String(decrypted.session || '');
      if (!publicKey || !sessionToken) {
        throw new Error('Incomplete Phantom connect response.');
      }
      new PublicKey(publicKey);
      const session: PhantomSession = {
        publicKey,
        mode: 'deeplink',
        cluster: getSolanaNetwork(),
        session: sessionToken,
        phantomEncryptionPublicKey: phantomEncryptionPubKey,
        connectedAt: Date.now(),
      };
      savePhantomSession(session);
      return { type: 'connect', session };
    }

    const stored = loadPhantomSession();
    const encKey = phantomEncryptionPubKey || stored?.phantomEncryptionPublicKey || '';
    if (!encKey) {
      consumePendingDeposit();
      throw new Error('Missing Phantom encryption session.');
    }
    const decrypted = decryptDeepLinkPayload(data, nonce, encKey);
    const signature = String(decrypted.signature || '');
    if (!signature) {
      consumePendingDeposit();
      throw new Error('Phantom did not return a transaction signature.');
    }
    const pendingDeposit = consumePendingDeposit();
    return {
      type: 'signAndSendTransaction',
      signature,
      pendingDeposit,
    };
  } catch (err) {
    consumePendingDeposit();
    return {
      type: action,
      error: normalizePhantomError(err),
    };
  }
}
