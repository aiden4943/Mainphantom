import { useCallback, useEffect, useRef, useState } from 'react';
import { callApi } from '../lib/apiClient';
import { creditVerifiedPhantomDeposit } from '../lib/actions/walletActions';
import {
  connectPhantomWallet,
  disconnectPhantomWallet,
  estimateSolTransferFeeSol,
  fetchSolBalance,
  getInjectedPhantomProvider,
  getSolanaConnection,
  getSolanaNetwork,
  normalizePhantomError,
  processPhantomUrlCallback,
  savePhantomSession,
  sendSolToTradeWallet,
  tryAutoReconnectPhantom,
  type PhantomSession,
} from '../lib/phantomWallet';
import {
  getTradeWalletAddress,
  isValidTradeWalletConfigured,
  shortenSolanaAddress,
} from '../lib/solanaConfig';

export interface PhantomDepositVerifyResult {
  ok: boolean;
  alreadyCredited?: boolean;
  signature: string;
  amountSol: number;
  solUsdPrice: number;
  usdCredited: number;
  newMainBalance?: number;
  explorerUrl?: string;
}

export interface UsePhantomWalletReturn {
  session: PhantomSession | null;
  connected: boolean;
  publicKey: string;
  shortAddress: string;
  solBalance: number | null;
  estimatedFeeSol: number;
  balanceLoading: boolean;
  connecting: boolean;
  transferring: boolean;
  error: string | null;
  statusMessage: string | null;
  lastDepositResult: PhantomDepositVerifyResult | null;
  tradeWalletAddress: string;
  tradeWalletConfigured: boolean;
  cluster: string;
  connect: (returnPath?: string) => Promise<void>;
  disconnect: () => Promise<void>;
  refreshBalance: () => Promise<void>;
  transferAndVerifyDeposit: (
    amountSol: number,
    options?: { returnPath?: string }
  ) => Promise<PhantomDepositVerifyResult | null>;
  clearMessages: () => void;
}

const REFRESH_INTERVAL_MS = 30_000;

export function usePhantomWallet(): UsePhantomWalletReturn {
  const [session, setSession] = useState<PhantomSession | null>(null);
  const [solBalance, setSolBalance] = useState<number | null>(null);
  const [estimatedFeeSol, setEstimatedFeeSol] = useState<number>(0.000005);
  const [balanceLoading, setBalanceLoading] = useState<boolean>(false);
  const [connecting, setConnecting] = useState<boolean>(false);
  const [transferring, setTransferring] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [lastDepositResult, setLastDepositResult] = useState<PhantomDepositVerifyResult | null>(
    null
  );
  const mountedRef = useRef(true);
  const handledCallbackRef = useRef(false);

  const refreshBalanceFor = useCallback(async (pubkey: string) => {
    if (!pubkey) return;
    setBalanceLoading(true);
    try {
      const [bal, fee] = await Promise.all([
        fetchSolBalance(pubkey),
        estimateSolTransferFeeSol(),
      ]);
      if (!mountedRef.current) return;
      setError(null);
      setSolBalance(bal);
      setEstimatedFeeSol(fee);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(normalizePhantomError(err));
    } finally {
      if (mountedRef.current) {
        setBalanceLoading(false);
      }
    }
  }, []);

  const refreshBalance = useCallback(async () => {
    if (!session?.publicKey) return;
    await refreshBalanceFor(session.publicKey);
  }, [session?.publicKey, refreshBalanceFor]);

  const verifyDepositSignature = useCallback(
    async (signature: string, pubkey?: string): Promise<PhantomDepositVerifyResult> => {
      const conn = getSolanaConnection();
      // Poll briefly in case deep-link return arrived milliseconds before RPC confirmation
      for (let i = 0; i < 6; i++) {
        try {
          const status = await conn.getSignatureStatus(signature);
          const conf = status?.value?.confirmationStatus;
          if (conf === 'confirmed' || conf === 'finalized') {
            break;
          }
        } catch {
          // Continue and let server verify with retries
        }
        await new Promise((r) => setTimeout(r, 1200));
      }

      const verifiedOnChain = await callApi<{
        ok: boolean;
        signature: string;
        amountSol: number;
        solUsdPrice: number;
        priceProvider: string;
        priceUpdatedAtMs: number | null;
        usdCredited: number;
        fromAddress: string;
        toAddress: string;
        cluster: string;
        networkLabel: string;
        explorerUrl: string;
      }>('phantom-deposit', {
        signature,
        fromAddress: pubkey || '',
      });

      const credited = await creditVerifiedPhantomDeposit({
        signature: verifiedOnChain.signature || signature,
        amountSol: verifiedOnChain.amountSol,
        solUsdPrice: verifiedOnChain.solUsdPrice,
        usdCredited: verifiedOnChain.usdCredited,
        priceProvider: verifiedOnChain.priceProvider,
        priceUpdatedAtMs: verifiedOnChain.priceUpdatedAtMs,
        fromAddress: verifiedOnChain.fromAddress || pubkey || '',
        toAddress: verifiedOnChain.toAddress,
        cluster: verifiedOnChain.cluster,
        networkLabel: verifiedOnChain.networkLabel,
        explorerUrl: verifiedOnChain.explorerUrl,
      });

      const result: PhantomDepositVerifyResult = {
        ok: true,
        alreadyCredited: credited.alreadyCredited,
        signature: verifiedOnChain.signature || signature,
        amountSol: credited.amountSol,
        solUsdPrice: credited.solUsdPrice,
        usdCredited: credited.usdCredited,
        newMainBalance: credited.newMainBalance,
        explorerUrl: verifiedOnChain.explorerUrl,
      };

      if (mountedRef.current) {
        setLastDepositResult(result);
        setStatusMessage(
          result.alreadyCredited
            ? `Deposit already credited: ${result.amountSol.toFixed(6)} SOL ($${result.usdCredited.toFixed(2)}).`
            : `Deposit confirmed! +$${result.usdCredited.toFixed(2)} USD (${result.amountSol.toFixed(6)} SOL @ $${result.solUsdPrice.toFixed(2)}) credited to Main Balance.`
        );
      }
      return result;
    },
    []
  );

  // Initial auto-reconnect + mobile deep-link callback check
  useEffect(() => {
    mountedRef.current = true;
    let active = true;

    const init = async () => {
      let callbackOutcome = null;
      if (!handledCallbackRef.current) {
        handledCallbackRef.current = true;
        callbackOutcome = processPhantomUrlCallback();
      }

      if (callbackOutcome?.error) {
        if (active) setError(callbackOutcome.error);
      } else if (callbackOutcome?.type === 'connect' && callbackOutcome.session) {
        if (active) {
          setSession(callbackOutcome.session);
          setStatusMessage('Phantom wallet connected.');
          void refreshBalanceFor(callbackOutcome.session.publicKey);
        }
        return;
      }

      const restored = await tryAutoReconnectPhantom();
      if (!active) return;

      if (restored) {
        setSession(restored);
        void refreshBalanceFor(restored.publicKey);
      }

      if (callbackOutcome?.type === 'signAndSendTransaction' && callbackOutcome.signature) {
        setTransferring(true);
        try {
          await verifyDepositSignature(callbackOutcome.signature, restored?.publicKey);
          if (restored?.publicKey) {
            void refreshBalanceFor(restored.publicKey);
          }
        } catch (err) {
          if (active) setError(normalizePhantomError(err));
        } finally {
          if (active) setTransferring(false);
        }
      }
    };

    void init();

    // Listen to injected wallet account/disconnect events
    const provider = getInjectedPhantomProvider();
    const handleAccountChanged = (newKey: unknown) => {
      if (!mountedRef.current) return;
      const base58 = (newKey as { toBase58?: () => string } | null)?.toBase58?.() || '';
      if (!base58) {
        setSession(null);
        setSolBalance(null);
        savePhantomSession(null);
        return;
      }
      const next: PhantomSession = {
        publicKey: base58,
        mode: 'injected',
        cluster: getSolanaNetwork(),
        connectedAt: Date.now(),
      };
      savePhantomSession(next);
      setSession(next);
      void refreshBalanceFor(base58);
    };
    const handleDisconnect = () => {
      if (!mountedRef.current) return;
      setSession(null);
      setSolBalance(null);
      savePhantomSession(null);
    };

    provider?.on?.('accountChanged', handleAccountChanged);
    provider?.on?.('disconnect', handleDisconnect);

    return () => {
      active = false;
      mountedRef.current = false;
      provider?.off?.('accountChanged', handleAccountChanged);
      provider?.off?.('disconnect', handleDisconnect);
    };
  }, [refreshBalanceFor, verifyDepositSignature]);

  // Auto-refresh balance every 30 seconds while connected
  useEffect(() => {
    if (!session?.publicKey) return;
    const id = setInterval(() => {
      void refreshBalanceFor(session.publicKey);
    }, REFRESH_INTERVAL_MS);
    return () => clearInterval(id);
  }, [session?.publicKey, refreshBalanceFor]);

  const connect = useCallback(
    async (returnPath?: string) => {
      setError(null);
      setStatusMessage(null);
      setConnecting(true);
      try {
        const res = await connectPhantomWallet(returnPath);
        if (res.status === 'connected' && mountedRef.current) {
          setSession(res.session);
          setStatusMessage('Phantom wallet connected.');
          await refreshBalanceFor(res.session.publicKey);
        }
      } catch (err) {
        if (mountedRef.current) {
          setError(normalizePhantomError(err));
        }
      } finally {
        if (mountedRef.current) {
          setConnecting(false);
        }
      }
    },
    [refreshBalanceFor]
  );

  const disconnect = useCallback(async () => {
    setError(null);
    setStatusMessage(null);
    await disconnectPhantomWallet(session);
    if (mountedRef.current) {
      setSession(null);
      setSolBalance(null);
    }
  }, [session]);

  const transferAndVerifyDeposit = useCallback(
    async (
      amountSol: number,
      options?: { returnPath?: string }
    ): Promise<PhantomDepositVerifyResult | null> => {
      if (!session) {
        setError('Please connect your Phantom wallet first.');
        return null;
      }
      setError(null);
      setStatusMessage(null);
      setTransferring(true);
      try {
        const txRes = await sendSolToTradeWallet({
          session,
          amountSol,
          returnPath: options?.returnPath,
        });
        if (txRes.status === 'redirecting') {
          return null;
        }
        const verified = await verifyDepositSignature(txRes.signature, session.publicKey);
        await refreshBalanceFor(session.publicKey);
        return verified;
      } catch (err) {
        if (mountedRef.current) {
          setError(normalizePhantomError(err));
        }
        return null;
      } finally {
        if (mountedRef.current) {
          setTransferring(false);
        }
      }
    },
    [session, verifyDepositSignature, refreshBalanceFor]
  );

  const clearMessages = useCallback(() => {
    setError(null);
    setStatusMessage(null);
  }, []);

  return {
    session,
    connected: Boolean(session?.publicKey),
    publicKey: session?.publicKey || '',
    shortAddress: shortenSolanaAddress(session?.publicKey || '', 4),
    solBalance,
    estimatedFeeSol,
    balanceLoading,
    connecting,
    transferring,
    error,
    statusMessage,
    lastDepositResult,
    tradeWalletAddress: getTradeWalletAddress(),
    tradeWalletConfigured: isValidTradeWalletConfigured(),
    cluster: getSolanaNetwork(),
    connect,
    disconnect,
    refreshBalance,
    transferAndVerifyDeposit,
    clearMessages,
  };
}
