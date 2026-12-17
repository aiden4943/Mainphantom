import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { callApi } from '../lib/apiClient';
import {
  creditVerifiedPhantomDeposit,
  moveProfitBalance,
  requestWithdrawal,
} from '../lib/actions/walletActions';
import {
  connectPhantomWallet,
  consumePendingPhantomAction,
  disconnectPhantomWallet,
  estimateSolTransferFeeSol,
  fetchSolBalance,
  getInjectedPhantomProvider,
  getSolanaConnection,
  getSolanaNetwork,
  normalizePhantomError,
  processPhantomUrlCallback,
  savePendingPhantomAction,
  savePhantomSession,
  sendSolToTradeWallet,
  tryAutoReconnectPhantom,
  type PendingPhantomAction,
  type PhantomSession,
} from '../lib/phantomWallet';
import {
  resolveTradeWalletAddress,
  shortenSolanaAddress,
} from '../lib/solanaConfig';
import { useAuth } from './useAuth';
import { useMarketPrices } from './useMarketPrices';
import { auth } from '../lib/firebase';

export interface PhantomDepositVerifyResult {
  ok: boolean;
  alreadyCredited?: boolean;
  signature: string;
  amountSol: number;
  solUsdPrice: number;
  usdCredited: number;
  newTradeBalance?: number;
  explorerUrl?: string;
}

export interface UsePhantomWalletReturn {
  session: PhantomSession | null;
  connected: boolean;
  publicKey: string;
  shortAddress: string;
  solBalance: number | null;
  solUsdPrice: number | null;
  phantomUsdBalance: number;
  estimatedFeeSol: number;
  balanceLoading: boolean;
  tradeSolBalance: number | null;
  tradeWalletUsdBalance: number;
  tradeBalanceLoading: boolean;
  tradeBalanceError: string | null;
  tradeWalletAddress: string;
  tradeShortAddress: string;
  tradeWalletSource: 'admin' | 'code';
  tradeWalletConfigured: boolean;
  connecting: boolean;
  transferring: boolean;
  error: string | null;
  statusMessage: string | null;
  lastDepositResult: PhantomDepositVerifyResult | null;
  cluster: string;
  connect: (returnPath?: string) => Promise<void>;
  disconnect: () => Promise<void>;
  refreshBalance: () => Promise<void>;
  refreshTradeBalance: () => Promise<void>;
  transferAndVerifyDeposit: (
    amountSol: number,
    options?: {
      returnPath?: string;
      pendingAction?: Omit<PendingPhantomAction, 'createdAt'>;
    }
  ) => Promise<PhantomDepositVerifyResult | null>;
  clearMessages: () => void;
}

const REFRESH_INTERVAL_MS = 30_000;

const PhantomContext = createContext<UsePhantomWalletReturn | null>(null);

async function fetchLiveSolUsdRate(): Promise<number | null> {
  try {
    const headers: Record<string, string> = {};
    if (auth.currentUser) {
      try {
        const token = await auth.currentUser.getIdToken();
        if (token) headers.Authorization = `Bearer ${token}`;
      } catch {
        // Ignore auth token race
      }
    }
    const resp = await fetch('/api/crypto-prices?coin=SOL', { cache: 'no-store', headers });
    if (resp.ok) {
      const data = (await resp.json().catch(() => ({}))) as { liveSolUsd?: unknown; solUsd?: unknown };
      const val = Number(data.liveSolUsd ?? data.solUsd);
      if (Number.isFinite(val) && val > 0) return val;
    }
  } catch {
    // Fall back to Coinbase Spot below
  }

  try {
    const cbResp = await fetch('https://api.coinbase.com/v2/prices/SOL-USD/spot', {
      signal: AbortSignal.timeout(4500),
    });
    if (cbResp.ok) {
      const cbJson = (await cbResp.json()) as { data?: { amount?: unknown } };
      const val = Number(cbJson?.data?.amount);
      if (Number.isFinite(val) && val > 0) return val;
    }
  } catch {
    // Fall back to market ticker in provider
  }

  return null;
}

export const PhantomProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, settings } = useAuth();
  const { getTicker } = useMarketPrices();

  const resolvedTradeWallet = useMemo(
    () => resolveTradeWalletAddress(settings.tradeAccountAddress),
    [settings.tradeAccountAddress]
  );

  const [session, setSession] = useState<PhantomSession | null>(null);
  const [solBalance, setSolBalance] = useState<number | null>(null);
  const [apiSolUsd, setApiSolUsd] = useState<number | null>(null);
  const [estimatedFeeSol, setEstimatedFeeSol] = useState<number>(0.000005);
  const [balanceLoading, setBalanceLoading] = useState<boolean>(false);

  const [tradeSolBalance, setTradeSolBalance] = useState<number | null>(null);
  const [tradeBalanceLoading, setTradeBalanceLoading] = useState<boolean>(false);
  const [tradeBalanceError, setTradeBalanceError] = useState<string | null>(null);

  const [connecting, setConnecting] = useState<boolean>(false);
  const [transferring, setTransferring] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [lastDepositResult, setLastDepositResult] = useState<PhantomDepositVerifyResult | null>(
    null
  );
  const mountedRef = useRef(true);
  const handledCallbackRef = useRef(false);

  const refreshSolRate = useCallback(async () => {
    const rate = await fetchLiveSolUsdRate();
    if (mountedRef.current && rate !== null && rate > 0) {
      setApiSolUsd(rate);
    }
  }, []);

  const refreshBalanceFor = useCallback(
    async (pubkey: string) => {
      if (!pubkey) return;
      setBalanceLoading(true);
      try {
        const [bal, fee] = await Promise.all([
          fetchSolBalance(pubkey),
          estimateSolTransferFeeSol(),
          refreshSolRate(),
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
    },
    [refreshSolRate]
  );

  const refreshTradeBalance = useCallback(async () => {
    if (!user || !resolvedTradeWallet.configured) {
      if (mountedRef.current) {
        setTradeSolBalance(null);
        setTradeBalanceError(null);
      }
      return;
    }
    setTradeBalanceLoading(true);
    try {
      const [bal] = await Promise.all([
        fetchSolBalance(resolvedTradeWallet.address),
        refreshSolRate(),
      ]);
      if (!mountedRef.current) return;
      setTradeBalanceError(null);
      setTradeSolBalance(bal);
    } catch (err) {
      if (!mountedRef.current) return;
      setTradeBalanceError(normalizePhantomError(err));
    } finally {
      if (mountedRef.current) {
        setTradeBalanceLoading(false);
      }
    }
  }, [user, resolvedTradeWallet.configured, resolvedTradeWallet.address, refreshSolRate]);

  const refreshBalance = useCallback(async () => {
    const tasks: Array<Promise<void>> = [refreshTradeBalance(), refreshSolRate()];
    if (session?.publicKey) {
      tasks.push(refreshBalanceFor(session.publicKey));
    }
    await Promise.all(tasks);
  }, [session?.publicKey, refreshBalanceFor, refreshTradeBalance, refreshSolRate]);

  const verifyDepositSignature = useCallback(
    async (
      signature: string,
      pubkey?: string,
      pendingAction?: PendingPhantomAction | null
    ): Promise<PhantomDepositVerifyResult> => {
      const conn = getSolanaConnection();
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

      const isFeeAction =
        pendingAction?.type === 'profit_swap_fee' || pendingAction?.type === 'withdrawal_fee';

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
        creditTarget: isFeeAction ? 'main' : 'trade',
        purpose:
          pendingAction?.type === 'profit_swap_fee'
            ? 'gas_fee'
            : pendingAction?.type === 'withdrawal_fee'
              ? 'withdrawal_fee'
              : 'deposit',
      });

      let completionMessage = credited.alreadyCredited
        ? `Transfer already credited: ${credited.amountSol.toFixed(6)} SOL ($${credited.usdCredited.toFixed(2)}).`
        : `Transferred ${credited.amountSol.toFixed(6)} SOL (+$${credited.usdCredited.toFixed(2)} USD @ $${credited.solUsdPrice.toFixed(2)}) to Trade Account.`;

      if (!credited.alreadyCredited && pendingAction?.type === 'profit_swap_fee' && pendingAction.swapAmount) {
        const swapRes = await moveProfitBalance({
          direction: 'profit_to_main',
          amount: pendingAction.swapAmount,
        });
        completionMessage = `Paid $${credited.usdCredited.toFixed(2)} (${credited.amountSol.toFixed(4)} SOL) gas & swap fee via Phantom and swapped $${swapRes.amount.toFixed(2)} from Trade Account to Main Balance.`;
      } else if (
        !credited.alreadyCredited &&
        pendingAction?.type === 'withdrawal_fee' &&
        pendingAction.withdrawAmount &&
        pendingAction.withdrawAddress
      ) {
        await requestWithdrawal({
          amount: pendingAction.withdrawAmount,
          address: pendingAction.withdrawAddress,
          network: pendingAction.withdrawNetwork,
        });
        completionMessage = `Paid $${credited.usdCredited.toFixed(2)} (${credited.amountSol.toFixed(4)} SOL) fee via Phantom and submitted your $${pendingAction.withdrawAmount.toFixed(2)} withdrawal.`;
      }

      const result: PhantomDepositVerifyResult = {
        ok: true,
        alreadyCredited: credited.alreadyCredited,
        signature: verifiedOnChain.signature || signature,
        amountSol: credited.amountSol,
        solUsdPrice: credited.solUsdPrice,
        usdCredited: credited.usdCredited,
        newTradeBalance: credited.newTradeBalance,
        explorerUrl: verifiedOnChain.explorerUrl,
      };

      if (mountedRef.current) {
        setLastDepositResult(result);
        setStatusMessage(completionMessage);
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
      void refreshSolRate();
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
        const pendingAction = consumePendingPhantomAction();
        setTransferring(true);
        try {
          await verifyDepositSignature(callbackOutcome.signature, restored?.publicKey, pendingAction);
          if (restored?.publicKey) {
            void refreshBalanceFor(restored.publicKey);
          }
          void refreshTradeBalance();
        } catch (err) {
          if (active) setError(normalizePhantomError(err));
        } finally {
          if (active) setTransferring(false);
        }
      }
    };

    void init();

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
  }, [refreshBalanceFor, refreshTradeBalance, refreshSolRate, verifyDepositSignature]);

  // Read-only RPC sync for Trade Account wallet address (no manual Phantom connection required)
  useEffect(() => {
    void refreshTradeBalance();
    if (!user || !resolvedTradeWallet.configured) return;
    const id = setInterval(() => {
      void refreshTradeBalance();
    }, REFRESH_INTERVAL_MS);
    return () => clearInterval(id);
  }, [user, resolvedTradeWallet.configured, resolvedTradeWallet.address, refreshTradeBalance]);

  // Auto-refresh connected Main Account SOL balance every 30 seconds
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
      options?: {
        returnPath?: string;
        pendingAction?: Omit<PendingPhantomAction, 'createdAt'>;
      }
    ): Promise<PhantomDepositVerifyResult | null> => {
      if (!session) {
        setError('Please connect your Phantom wallet first.');
        return null;
      }
      setError(null);
      setStatusMessage(null);
      setTransferring(true);
      try {
        const fullAction: PendingPhantomAction | null = options?.pendingAction
          ? { ...options.pendingAction, createdAt: Date.now() }
          : null;
        if (fullAction) {
          savePendingPhantomAction(fullAction);
        } else {
          savePendingPhantomAction(null);
        }

        const txRes = await sendSolToTradeWallet({
          session,
          amountSol,
          toAddress: resolvedTradeWallet.address,
          returnPath: options?.returnPath,
        });
        if (txRes.status === 'redirecting') {
          return null;
        }
        const consumedAction = consumePendingPhantomAction() || fullAction;
        const verified = await verifyDepositSignature(
          txRes.signature,
          session.publicKey,
          consumedAction
        );
        await Promise.all([refreshBalanceFor(session.publicKey), refreshTradeBalance()]);
        return verified;
      } catch (err) {
        consumePendingPhantomAction();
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
    [
      session,
      resolvedTradeWallet.address,
      verifyDepositSignature,
      refreshBalanceFor,
      refreshTradeBalance,
    ]
  );

  const clearMessages = useCallback(() => {
    setError(null);
    setStatusMessage(null);
  }, []);

  const solTicker = getTicker('SOLUSDT');
  const solUsdPrice = useMemo(() => {
    if (apiSolUsd !== null && apiSolUsd > 0) return apiSolUsd;
    if (solTicker?.price && solTicker.price > 0) return solTicker.price;
    if (typeof settings.solUsdRate === 'number' && settings.solUsdRate > 0) {
      return settings.solUsdRate;
    }
    return null;
  }, [apiSolUsd, solTicker?.price, settings.solUsdRate]);

  const phantomUsdBalance = useMemo(() => {
    if (!session?.publicKey || solBalance === null || !solUsdPrice || solUsdPrice <= 0) return 0;
    return Number((solBalance * solUsdPrice).toFixed(2));
  }, [session?.publicKey, solBalance, solUsdPrice]);

  const tradeWalletUsdBalance = useMemo(() => {
    if (!resolvedTradeWallet.configured || tradeSolBalance === null || !solUsdPrice || solUsdPrice <= 0) {
      return 0;
    }
    return Number((tradeSolBalance * solUsdPrice).toFixed(2));
  }, [resolvedTradeWallet.configured, tradeSolBalance, solUsdPrice]);

  const value = useMemo<UsePhantomWalletReturn>(
    () => ({
      session,
      connected: Boolean(session?.publicKey),
      publicKey: session?.publicKey || '',
      shortAddress: shortenSolanaAddress(session?.publicKey || '', 4),
      solBalance,
      solUsdPrice,
      phantomUsdBalance,
      estimatedFeeSol,
      balanceLoading,
      tradeSolBalance,
      tradeWalletUsdBalance,
      tradeBalanceLoading,
      tradeBalanceError,
      tradeWalletAddress: resolvedTradeWallet.address,
      tradeShortAddress: shortenSolanaAddress(resolvedTradeWallet.address, 4),
      tradeWalletSource: resolvedTradeWallet.source,
      tradeWalletConfigured: resolvedTradeWallet.configured,
      connecting,
      transferring,
      error,
      statusMessage,
      lastDepositResult,
      cluster: getSolanaNetwork(),
      connect,
      disconnect,
      refreshBalance,
      refreshTradeBalance,
      transferAndVerifyDeposit,
      clearMessages,
    }),
    [
      session,
      solBalance,
      solUsdPrice,
      phantomUsdBalance,
      estimatedFeeSol,
      balanceLoading,
      tradeSolBalance,
      tradeWalletUsdBalance,
      tradeBalanceLoading,
      tradeBalanceError,
      resolvedTradeWallet.address,
      resolvedTradeWallet.source,
      resolvedTradeWallet.configured,
      connecting,
      transferring,
      error,
      statusMessage,
      lastDepositResult,
      connect,
      disconnect,
      refreshBalance,
      refreshTradeBalance,
      transferAndVerifyDeposit,
      clearMessages,
    ]
  );

  return <PhantomContext.Provider value={value}>{children}</PhantomContext.Provider>;
};

export function usePhantomWallet(): UsePhantomWalletReturn {
  const ctx = useContext(PhantomContext);
  if (!ctx) {
    throw new Error('usePhantomWallet must be used inside PhantomProvider');
  }
  return ctx;
}
