import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownLeft,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  CandlestickChart,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Receipt,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { Link, useSearchParams } from 'react-router-dom';
import { SkeletonBox } from '../components/Skeleton';
import { useToast } from '../components/Toast';
import { TransferReceiptModal } from '../components/TransferReceiptModal';
import { useAuth } from '../hooks/useAuth';
import { useLiveCryptoPrices } from '../hooks/useLiveCryptoPrices';
import { usePhantomWallet } from '../hooks/usePhantomWallet';
import { callApi } from '../lib/apiClient';
import {
  lookupRecipient,
  moveProfitBalance,
  requestDeposit,
  requestWithdrawal,
  submitDepositTxHash,
  transferUser,
} from '../lib/actions/walletActions';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatDateTime, formatSignedUsd, formatUsd, toMillis } from '../lib/format';
import type { TransferReceiptData } from '../lib/receiptExport';
import type {
  DepositCryptoCoin,
  DepositRequest,
  DepositStatus,
  DepositTxVerification,
  TransactionRecord,
  WithdrawalRequest,
} from '../types';

type WalletTab = 'overview' | 'deposit' | 'withdraw' | 'transfer' | 'receive' | 'profit';

interface ServerQuoteResponse {
  ok: boolean;
  quote: {
    quoteId: string;
    coin: DepositCryptoCoin;
    usdAmount: number;
    quotedPriceUsd: number;
    cryptoAmount: number;
    provider: string;
    priceUpdatedAtMs: number;
    issuedAtMs: number;
    expiresAtMs: number;
    signature: string;
  };
}

function statusLabel(status: DepositStatus | string): { label: string; cls: string } {
  switch (status) {
    case 'confirmed':
    case 'approved':
      return { label: 'Confirmed', cls: 'bg-[#22C55E]/15 text-[#4ADE80] border-[#22C55E]/30' };
    case 'under_review':
    case 'pending':
      return { label: 'Under Review', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' };
    case 'rejected':
      return { label: 'Rejected', cls: 'bg-[#EF4444]/15 text-[#F87171] border-[#EF4444]/30' };
    default:
      return { label: 'Under Review', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' };
  }
}

function explorerTxUrl(coin: string | undefined, txHash: string): string {
  const clean = txHash.trim();
  if (String(coin).toUpperCase() === 'SOL') {
    return `https://solscan.io/tx/${clean}`;
  }
  return `https://mempool.space/tx/${clean}`;
}

export const WalletPage: React.FC = () => {
  const { user, profile, wallet, walletLoading, settings } = useAuth();
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const phantom = usePhantomWallet();
  const [depositMethod, setDepositMethod] = useState<'phantom' | 'btc'>('phantom');
  const [transferUnit, setTransferUnit] = useState<'usd' | 'sol'>('usd');
  const [usdTransferAmt, setUsdTransferAmt] = useState('100');
  const [solTransferAmt, setSolTransferAmt] = useState('0.5');
  const [copiedTradeAddr, setCopiedTradeAddr] = useState(false);

  const rawTab = searchParams.get('tab') as WalletTab | null;
  const activeTab: WalletTab =
    rawTab && ['overview', 'deposit', 'withdraw', 'transfer', 'receive', 'profit'].includes(rawTab)
      ? rawTab
      : 'overview';
  const setTab = (tab: WalletTab) => setSearchParams(tab === 'overview' ? {} : { tab });

  const paramUsd = searchParams.get('usd');
  useEffect(() => {
    if (!paramUsd) return;
    const parsed = Number(paramUsd);
    if (Number.isFinite(parsed) && parsed > 0) {
      setDepositMethod('phantom');
      setTransferUnit('usd');
      setUsdTransferAmt(parsed.toFixed(2));
    }
  }, [paramUsd]);

  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [deposits, setDeposits] = useState<DepositRequest[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRequest[]>([]);

  // Deposit rate feeds (SOL uses live market feeds for Phantom; BTC uses live BTC market feeds)
  const activeDepositCoin: DepositCryptoCoin =
    depositMethod === 'btc' ? 'BTC' : settings.depositCryptoCoin === 'SOL' ? 'SOL' : 'BTC';
  const livePrices = useLiveCryptoPrices(
    settings.priceRefreshSeconds,
    activeTab === 'deposit' && depositMethod === 'phantom' ? 'SOL' : activeDepositCoin,
    true
  );
  const activeReceivingAddress = String(
    activeDepositCoin === 'SOL'
      ? wallet?.solDepositAddress || ''
      : wallet?.btcDepositAddress || ''
  ).trim();
  const adminSolRate =
    typeof settings.solUsdRate === 'number' && Number.isFinite(settings.solUsdRate) && settings.solUsdRate > 0
      ? settings.solUsdRate
      : null;
  const adminSolUpdatedMs =
    typeof settings.solRateUpdatedAtMs === 'number' && Number.isFinite(settings.solRateUpdatedAtMs) && settings.solRateUpdatedAtMs > 0
      ? settings.solRateUpdatedAtMs
      : null;
  const activeLivePriceUsd =
    activeDepositCoin === 'SOL'
      ? adminSolRate
      : typeof livePrices.btcUsd === 'number' && Number.isFinite(livePrices.btcUsd) && livePrices.btcUsd > 0
        ? livePrices.btcUsd
        : null;
  const rawPriceUpdatedMs =
    activeDepositCoin === 'SOL' ? adminSolUpdatedMs : livePrices.btcUpdatedAtMs;
  const activePriceUpdatedMs =
    typeof rawPriceUpdatedMs === 'number' && Number.isFinite(rawPriceUpdatedMs) && rawPriceUpdatedMs > 0
      ? rawPriceUpdatedMs
      : null;
  const activeRateSource =
    activeDepositCoin === 'SOL' ? '' : String(livePrices.provider || '');
  const cryptoDecimals = activeDepositCoin === 'BTC' ? 8 : 6;

  // Deposit form + txHash submission
  const [depAmount, setDepAmount] = useState('100');
  const [depTxHash, setDepTxHash] = useState('');
  const [depNote, setDepNote] = useState('');
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [copiedCryptoAmt, setCopiedCryptoAmt] = useState<string | null>(null);
  const [txDraftByDeposit, setTxDraftByDeposit] = useState<Record<string, string>>({});
  const [submittingTxFor, setSubmittingTxFor] = useState<string | null>(null);
  const [checkingTxFor, setCheckingTxFor] = useState<string | null>(null);
  const [txCheckByDeposit, setTxCheckByDeposit] = useState<Record<string, DepositTxVerification>>({});

  // Receive tab copy state
  const [copiedHandle, setCopiedHandle] = useState(false);
  const [copiedUid, setCopiedUid] = useState(false);

  // Withdraw form
  const [wdAmount, setWdAmount] = useState('50');
  const [wdAddress, setWdAddress] = useState('');
  const [wdNetwork, setWdNetwork] = useState('Desk Payout');

  // Transfer P2P form
  const [recipientInput, setRecipientInput] = useState('');
  const [lookedUpUser, setLookedUpUser] = useState<{ uid: string; username: string; displayName: string } | null>(null);
  const [transferAmt, setTransferAmt] = useState('25');
  const [transferNote, setTransferNote] = useState('');

  // Profit swap form
  const [profitAmt, setProfitAmt] = useState('20');
  const [profitDirection, setProfitDirection] = useState<'profit_to_main' | 'main_to_profit'>('profit_to_main');
  const [activeReceipt, setActiveReceipt] = useState<TransferReceiptData | null>(null);

  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!user) return;
    const unsubTx = onSnapshot(
      query(collection(db, 'transactions'), where('uid', '==', user.uid), orderBy('createdAt', 'desc'), limit(25)),
      (snap) => setTransactions(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<TransactionRecord, 'id'>) }))),
      (err) => handleFirestoreError(err, OperationType.LIST, 'transactions/wallet')
    );
    const unsubDep = onSnapshot(
      query(collection(db, 'deposits'), where('uid', '==', user.uid), orderBy('createdAt', 'desc'), limit(20)),
      (snap) => setDeposits(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<DepositRequest, 'id'>) }))),
      (err) => handleFirestoreError(err, OperationType.LIST, 'deposits/wallet')
    );
    const unsubWd = onSnapshot(
      query(collection(db, 'withdrawals'), where('uid', '==', user.uid), orderBy('createdAt', 'desc'), limit(15)),
      (snap) => setWithdrawals(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<WithdrawalRequest, 'id'>) }))),
      (err) => handleFirestoreError(err, OperationType.LIST, 'withdrawals/wallet')
    );
    return () => {
      unsubTx();
      unsubDep();
      unsubWd();
    };
  }, [user]);

  const mainBalance = Number(wallet?.mainBalance ?? 0);
  const effectiveMainBalance = Number((mainBalance + phantom.phantomUsdBalance).toFixed(2));
  const profitBalance = Number(wallet?.tradeProfitBalance ?? 0);
  const activeSolUsdRate = livePrices.liveSolUsd ?? phantom.solUsdPrice;
  const computedSolToSend = useMemo(() => {
    if (transferUnit === 'sol') {
      const val = Number(solTransferAmt);
      return Number.isFinite(val) && val > 0 ? val : 0;
    }
    const usdVal = Number(usdTransferAmt);
    if (!Number.isFinite(usdVal) || usdVal <= 0 || !activeSolUsdRate || activeSolUsdRate <= 0) {
      return 0;
    }
    return Number((usdVal / activeSolUsdRate).toFixed(6));
  }, [transferUnit, solTransferAmt, usdTransferAmt, activeSolUsdRate]);
  const estimatedUsdToTransfer = useMemo(() => {
    if (transferUnit === 'usd') {
      const val = Number(usdTransferAmt);
      return Number.isFinite(val) && val > 0 ? val : 0;
    }
    if (!activeSolUsdRate || activeSolUsdRate <= 0) return 0;
    const val = Number(solTransferAmt);
    return Number.isFinite(val) && val > 0 ? Number((val * activeSolUsdRate).toFixed(2)) : 0;
  }, [transferUnit, usdTransferAmt, solTransferAmt, activeSolUsdRate]);
  const gasFee = Number(Math.max(0, Number(settings.gasFee ?? 1.5)).toFixed(2));
  const swapFeePct = Number(Math.max(0, Number(settings.swapFeePct ?? 5)).toFixed(2));

  const parsedDepUsd = useMemo(() => {
    const val = Number(depAmount);
    return Number.isFinite(val) && val > 0 ? val : 0;
  }, [depAmount]);

  const liveConvertedCrypto = useMemo(() => {
    if (!parsedDepUsd || !activeLivePriceUsd || activeLivePriceUsd <= 0) return null;
    return Number((parsedDepUsd / activeLivePriceUsd).toFixed(cryptoDecimals));
  }, [parsedDepUsd, activeLivePriceUsd, cryptoDecimals]);

  const swapCalculations = useMemo(() => {
    const amt = Math.max(0, Number((Number(profitAmt) || 0).toFixed(2)));
    const flatGasFee = profitDirection === 'profit_to_main' ? gasFee : 0;
    const pctFee = profitDirection === 'profit_to_main' ? Number(((amt * swapFeePct) / 100).toFixed(2)) : 0;
    const fee = profitDirection === 'profit_to_main' ? Number((flatGasFee + pctFee).toFixed(2)) : 0;
    const netMainDelta = profitDirection === 'profit_to_main' ? Number((amt - fee).toFixed(2)) : -amt;
    const insufficientFee = profitDirection === 'profit_to_main' && amt >= 1 && fee > 0 && mainBalance < fee;
    const feeShortfall =
      profitDirection === 'profit_to_main' && fee > 0
        ? Math.max(0, Number((fee - mainBalance).toFixed(2)))
        : 0;
    const phantomFeeUsd =
      feeShortfall > 0 ? Number((feeShortfall + 0.02).toFixed(2)) : fee > 0 ? Number((fee + 0.02).toFixed(2)) : 0;
    const phantomFeeSol =
      activeSolUsdRate && activeSolUsdRate > 0 && phantomFeeUsd > 0
        ? Number((phantomFeeUsd / activeSolUsdRate).toFixed(6))
        : 0;
    const mainToTradeSol =
      activeSolUsdRate && activeSolUsdRate > 0 && amt > 0
        ? Number((amt / activeSolUsdRate).toFixed(6))
        : 0;
    const insufficientSource =
      profitDirection === 'profit_to_main' ? amt > profitBalance : amt > mainBalance;
    return {
      amt,
      flatGasFee,
      pctFee,
      fee,
      netMainDelta,
      insufficientFee,
      feeShortfall,
      phantomFeeUsd,
      phantomFeeSol,
      mainToTradeSol,
      insufficientSource,
    };
  }, [profitAmt, profitDirection, gasFee, swapFeePct, mainBalance, profitBalance, activeSolUsdRate]);

  const wdCalc = useMemo(() => {
    const amt = Math.max(0, Number((Number(wdAmount) || 0).toFixed(2)));
    const fee = Number(Math.max(0, settings.withdrawalFee ?? 2.5).toFixed(2));
    const totalHold = Number((amt + fee).toFixed(2));
    const shortfall = Math.max(0, Number((totalHold - mainBalance).toFixed(2)));
    const phantomShortfallUsd = shortfall > 0 ? Number((shortfall + 0.02).toFixed(2)) : 0;
    const phantomShortfallSol =
      activeSolUsdRate && activeSolUsdRate > 0 && phantomShortfallUsd > 0
        ? Number((phantomShortfallUsd / activeSolUsdRate).toFixed(6))
        : 0;
    return { amt, fee, totalHold, shortfall, phantomShortfallUsd, phantomShortfallSol };
  }, [wdAmount, settings.withdrawalFee, mainBalance, activeSolUsdRate]);

  const copyText = async (text: string, onDone: () => void, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onDone();
      showToast(`${label} copied`, 'success');
    } catch {
      showToast('Copy failed. Please copy manually.', 'error');
    }
  };

  const handleSubmitDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(depAmount);
    if (!Number.isFinite(amt) || amt < settings.minDeposit || amt > settings.maxDeposit) {
      showToast(`Deposit must be between $${settings.minDeposit} and $${settings.maxDeposit}.`, 'error');
      return;
    }
    if (!settings.depositCryptoActive || settings.maintenanceMode) {
      showToast('Deposits are currently paused by the administrator.', 'error');
      return;
    }
    if (!activeReceivingAddress) {
      showToast(`No ${activeDepositCoin} receiving wallet address has been configured yet.`, 'error');
      return;
    }
    if (activeDepositCoin === 'SOL') {
      if (!activeLivePriceUsd) {
        showToast(
          'SOL/USD exchange rate is currently unavailable. Please try again later.',
          'error'
        );
        return;
      }
    } else if (livePrices.error || !activeLivePriceUsd || livePrices.stale) {
      showToast(
        'Live market prices are currently unavailable or stale. Refresh prices before creating a deposit.',
        'error'
      );
      return;
    }

    setBusy(true);
    try {
      let resolvedQuote: ServerQuoteResponse['quote'] | null = null;
      try {
        const quoteResp = await callApi<ServerQuoteResponse>(
          'deposit-quote',
          { coin: activeDepositCoin, usdAmount: amt },
          { includeRequestId: false, retries: 0 }
        );
        if (quoteResp.ok && quoteResp.quote) {
          resolvedQuote = quoteResp.quote;
        }
      } catch {
        // Fall back to verified client-side rate from Firestore/live feed below
      }

      if (!resolvedQuote) {
        const fallbackCryptoAmount = Number((amt / activeLivePriceUsd).toFixed(cryptoDecimals));
        if (!Number.isFinite(fallbackCryptoAmount) || fallbackCryptoAmount <= 0) {
          throw new Error('Calculated cryptocurrency amount is invalid.');
        }
        const now = Date.now();
        resolvedQuote = {
          quoteId: `local_${activeDepositCoin.toLowerCase()}_${now}`,
          coin: activeDepositCoin,
          usdAmount: Number(amt.toFixed(2)),
          quotedPriceUsd: activeLivePriceUsd,
          cryptoAmount: fallbackCryptoAmount,
          provider:
            activeDepositCoin === 'SOL'
              ? 'Admin Configured Rate'
              : activeRateSource || 'Live Market Feed',
          priceUpdatedAtMs: activePriceUpdatedMs || now,
          issuedAtMs: now,
          expiresAtMs: now + 10 * 60_000,
          signature: 'client_verified_rate',
        };
      }

      const rawTxHash = depTxHash.trim();
      let precheck: DepositTxVerification | null = null;
      if (rawTxHash) {
        try {
          const checkResp = await callApi<{ ok?: boolean; verification?: DepositTxVerification }>(
            'verify-deposit',
            {
              coin: resolvedQuote.coin,
              txHash: rawTxHash,
              expectedAddress: activeReceivingAddress,
              expectedCrypto: resolvedQuote.cryptoAmount,
              minBlockTimeMs: Date.now(),
            },
            { includeRequestId: false }
          );
          if (checkResp.verification) {
            precheck = checkResp.verification;
            if (precheck.recommendedStatus === 'rejected') {
              throw new Error(
                `Transaction verification failed: ${precheck.note || 'Transfer does not match your assigned deposit address.'}`
              );
            }
          }
        } catch (checkErr) {
          if (checkErr instanceof Error && checkErr.message.startsWith('Transaction verification failed:')) {
            throw checkErr;
          }
          // Allow newly broadcast txHashes to proceed under_review if explorer hasn't indexed yet
        }
      }

      const res = await requestDeposit({
        amount: amt,
        coin: resolvedQuote.coin,
        quoteId: resolvedQuote.quoteId,
        quotedPriceUsd: resolvedQuote.quotedPriceUsd,
        cryptoAmount: resolvedQuote.cryptoAmount,
        quoteExpiresAtMs: resolvedQuote.expiresAtMs,
        priceUpdatedAtMs: resolvedQuote.priceUpdatedAtMs,
        priceProvider: resolvedQuote.provider,
        quoteSignature: resolvedQuote.signature,
        txHash: rawTxHash || undefined,
        txNote: depNote,
      });

      if (precheck) {
        setTxCheckByDeposit((prev) => ({ ...prev, [res.depositId]: precheck }));
      }

      showToast(
        res.status === 'under_review'
          ? precheck?.verified
            ? `Deposit submitted (${resolvedQuote.cryptoAmount} ${resolvedQuote.coin}) — your deposit is under review and will reflect shortly once confirmed.`
            : `Deposit is under review (${resolvedQuote.cryptoAmount} ${resolvedQuote.coin}). Verification takes a short moment before your balance updates.`
          : `Deposit is under review (${resolvedQuote.cryptoAmount} ${resolvedQuote.coin}). Verification takes a short moment while our team confirms receipt.`,
        'success'
      );
      setDepTxHash('');
      setDepNote('');
      await livePrices.refresh(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to submit deposit request.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleAttachTxHash = async (dep: DepositRequest) => {
    const hash = (txDraftByDeposit[dep.id] || '').trim();
    if (!hash) {
      showToast('Paste your blockchain transaction hash first.', 'error');
      return;
    }
    const rawNetwork = typeof dep.network === 'string' ? dep.network : String(dep.network || '');
    const coin: DepositCryptoCoin =
      String(dep.coin || '').toUpperCase() === 'SOL' || rawNetwork.toUpperCase().includes('SOL')
        ? 'SOL'
        : 'BTC';
    const expectedAddr = String(dep.address || '').trim();
    const expectedCrypto = Number(dep.cryptoAmount || 0);
    const createdMs = toMillis(dep.createdAt);

    setSubmittingTxFor(dep.id);
    try {
      let precheck: DepositTxVerification | null = null;
      if (expectedAddr && Number.isFinite(expectedCrypto) && expectedCrypto > 0) {
        try {
          const checkResp = await callApi<{ ok?: boolean; verification?: DepositTxVerification }>(
            'verify-deposit',
            {
              coin,
              txHash: hash,
              expectedAddress: expectedAddr,
              expectedCrypto,
              ...(createdMs > 0 ? { minBlockTimeMs: createdMs } : {}),
            },
            { includeRequestId: false }
          );
          if (checkResp.verification) {
            precheck = checkResp.verification;
            if (precheck.recommendedStatus === 'rejected') {
              throw new Error(
                `Transaction verification failed: ${precheck.note || 'Transfer does not match this deposit.'}`
              );
            }
          }
        } catch (checkErr) {
          if (checkErr instanceof Error && checkErr.message.startsWith('Transaction verification failed:')) {
            throw checkErr;
          }
        }
      }

      await submitDepositTxHash({ depositId: dep.id, txHash: hash });
      if (precheck) {
        setTxCheckByDeposit((prev) => ({ ...prev, [dep.id]: precheck }));
      }
      setTxDraftByDeposit((prev) => {
        const copy = { ...prev };
        delete copy[dep.id];
        return copy;
      });
      showToast(
        precheck?.verified
          ? 'Transaction verified on-chain! Pending final desk confirmation to credit your Main Balance.'
          : 'Transaction hash submitted! Your balance will update once blockchain confirmation completes.',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to submit transaction hash.', 'error');
    } finally {
      setSubmittingTxFor(null);
    }
  };

  const handleCheckDepositOnChain = async (dep: DepositRequest) => {
    const txHash = String(dep.txHash || '').trim();
    const expectedAddress = String(dep.address || '').trim();
    const expectedCrypto = Number(dep.cryptoAmount || 0);
    const rawNetwork = typeof dep.network === 'string' ? dep.network : String(dep.network || '');
    const coin: DepositCryptoCoin =
      String(dep.coin || '').toUpperCase() === 'SOL' || rawNetwork.toUpperCase().includes('SOL')
        ? 'SOL'
        : 'BTC';
    if (!txHash || !expectedAddress || !Number.isFinite(expectedCrypto) || expectedCrypto <= 0) {
      showToast('This deposit does not have complete on-chain quote details yet.', 'error');
      return;
    }
    const createdMs = toMillis(dep.createdAt);
    setCheckingTxFor(dep.id);
    try {
      const resp = await callApi<{ ok?: boolean; verification?: DepositTxVerification }>(
        'verify-deposit',
        {
          coin,
          txHash,
          expectedAddress,
          expectedCrypto,
          ...(createdMs > 0 ? { minBlockTimeMs: createdMs } : {}),
        },
        { includeRequestId: false, retries: 1 }
      );
      if (resp.verification) {
        setTxCheckByDeposit((prev) => ({ ...prev, [dep.id]: resp.verification! }));
        showToast(
          resp.verification.note,
          resp.verification.verified ? 'success' : 'info'
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to check blockchain status.', 'error');
    } finally {
      setCheckingTxFor(null);
    }
  };

  const handleSubmitWithdrawal = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(wdAmount);
    if (!Number.isFinite(amt) || amt < settings.minWithdrawal || amt > settings.maxWithdrawal) {
      showToast(`Withdrawal must be between $${settings.minWithdrawal} and $${settings.maxWithdrawal}.`, 'error');
      return;
    }
    setBusy(true);
    try {
      await requestWithdrawal({
        amount: amt,
        address: wdAddress,
        network: wdNetwork,
      });
      showToast('Withdrawal request submitted. Funds held pending approval.', 'success');
      setWdAddress('');
      setTab('overview');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to submit withdrawal.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleLookupRecipient = async () => {
    if (!recipientInput.trim()) return;
    setBusy(true);
    try {
      const recipient = await lookupRecipient(recipientInput);
      setLookedUpUser(recipient);
    } catch (err) {
      setLookedUpUser(null);
      showToast(err instanceof Error ? err.message : 'Trader not found.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSendTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(transferAmt);
    if (!Number.isFinite(amt) || amt <= 0) {
      showToast('Enter a valid amount above $0.', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await transferUser({
        recipient: lookedUpUser?.uid || recipientInput,
        amount: amt,
        note: transferNote,
      });
      showToast(`Sent $${amt.toFixed(2)} to @${res.recipientUsername}`, 'success');
      setActiveReceipt({
        transactionId: res.transferId,
        direction: 'sent',
        amount: res.amount,
        fee: res.fee,
        fromUsername: res.fromUsername,
        toUsername: res.recipientUsername,
        note: res.note,
        timestampMs: res.timestampMs,
        status: res.status,
        channel: 'Main Balance · Instant P2P',
      });
      setRecipientInput('');
      setLookedUpUser(null);
      setTransferNote('');
      setTab('overview');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Transfer failed.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const openTransferReceiptFromTx = (tx: TransactionRecord) => {
    const isIncoming = tx.type === 'transfer_in';
    const ownUsername = tx.username || profile?.username || 'You';
    const counterparty = tx.counterpartyUsername || (isIncoming ? 'Sender' : 'Recipient');
    setActiveReceipt({
      transactionId: tx.opRef || tx.id,
      direction: isIncoming ? 'received' : 'sent',
      amount: Number(tx.amount || 0),
      fee: Number(tx.fee ?? 0),
      fromUsername: isIncoming ? counterparty : ownUsername,
      toUsername: isIncoming ? ownUsername : counterparty,
      note:
        tx.note &&
        tx.note !== `Sent to @${counterparty}` &&
        tx.note !== `Received from @${counterparty}`
          ? tx.note
          : undefined,
      timestampMs: toMillis(tx.createdAt),
      status: tx.status === 'rejected' ? 'rejected' : tx.status === 'pending' ? 'pending' : 'completed',
      channel: 'Main Balance · Instant P2P',
    });
  };

  const handlePayWithdrawalViaPhantom = async () => {
    const amt = Number(wdAmount);
    if (!Number.isFinite(amt) || amt < settings.minWithdrawal || amt > settings.maxWithdrawal) {
      showToast(`Withdrawal must be between $${settings.minWithdrawal} and $${settings.maxWithdrawal}.`, 'error');
      return;
    }
    if (!wdAddress.trim() || wdAddress.trim().length < 4) {
      showToast('Enter a valid destination wallet address first.', 'error');
      return;
    }
    if (!phantom.connected) {
      await phantom.connect('/wallet?tab=withdraw');
      return;
    }
    if (!phantom.tradeWalletConfigured) {
      showToast('Trade Account Solana address is not configured yet.', 'error');
      return;
    }
    if (!wdCalc.phantomShortfallSol || wdCalc.phantomShortfallSol <= 0) {
      showToast('Live SOL/USD rate is still loading. Please try again in a moment.', 'error');
      return;
    }
    const maxSol = Math.max(0, (phantom.solBalance ?? 0) - phantom.estimatedFeeSol);
    if (phantom.solBalance !== null && wdCalc.phantomShortfallSol > maxSol) {
      showToast(
        `Insufficient Phantom SOL balance. Need ${wdCalc.phantomShortfallSol.toFixed(6)} SOL (+ network gas).`,
        'error'
      );
      return;
    }
    const res = await phantom.transferAndVerifyDeposit(wdCalc.phantomShortfallSol, {
      returnPath: '/wallet?tab=withdraw',
      pendingAction: {
        type: 'withdrawal_fee',
        withdrawAmount: amt,
        withdrawAddress: wdAddress.trim(),
        withdrawNetwork: wdNetwork,
        feeUsd: wdCalc.phantomShortfallUsd,
      },
    });
    if (res?.ok) {
      showToast(`Paid $${wdCalc.phantomShortfallUsd.toFixed(2)} via Phantom and submitted withdrawal!`, 'success');
      setWdAddress('');
      setTab('overview');
    }
  };

  const handlePaySwapFeeViaPhantom = async () => {
    const amt = Number(profitAmt);
    if (!Number.isFinite(amt) || amt < 1) {
      showToast('Minimum swap amount is $1.00.', 'error');
      return;
    }
    if (amt > profitBalance) {
      showToast('Insufficient Trade Account balance for this swap amount.', 'error');
      return;
    }
    if (!phantom.connected) {
      await phantom.connect('/wallet?tab=profit');
      return;
    }
    if (!phantom.tradeWalletConfigured) {
      showToast('Trade Account Solana address is not configured yet.', 'error');
      return;
    }
    if (profitDirection === 'main_to_profit') {
      if (!swapCalculations.mainToTradeSol || swapCalculations.mainToTradeSol <= 0) {
        showToast('Live SOL/USD rate is still loading. Please try again.', 'error');
        return;
      }
      const res = await phantom.transferAndVerifyDeposit(swapCalculations.mainToTradeSol, {
        returnPath: '/wallet?tab=profit',
      });
      if (res?.ok) {
        showToast(
          `Sent +${formatUsd(res.usdCredited)} (${res.amountSol.toFixed(4)} SOL) via Phantom from Main to Trade Account!`,
          'success'
        );
        setTab('overview');
      }
      return;
    }

    if (!swapCalculations.phantomFeeSol || swapCalculations.phantomFeeSol <= 0) {
      showToast('Live SOL/USD rate is still loading. Please try again.', 'error');
      return;
    }
    const maxSol = Math.max(0, (phantom.solBalance ?? 0) - phantom.estimatedFeeSol);
    if (phantom.solBalance !== null && swapCalculations.phantomFeeSol > maxSol) {
      showToast(
        `Insufficient Phantom SOL balance to cover the $${swapCalculations.fee.toFixed(2)} gas & swap fee.`,
        'error'
      );
      return;
    }
    const res = await phantom.transferAndVerifyDeposit(swapCalculations.phantomFeeSol, {
      returnPath: '/wallet?tab=profit',
      pendingAction: {
        type: 'profit_swap_fee',
        swapAmount: amt,
        feeUsd: swapCalculations.phantomFeeUsd,
      },
    });
    if (res?.ok) {
      showToast(
        `Gas & swap fee paid via Phantom! Swapped $${amt.toFixed(2)} from Trade Account to Main Balance.`,
        'success'
      );
      setTab('overview');
    }
  };

  const handleProfitMove = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(profitAmt);
    if (!Number.isFinite(amt) || amt < 1) {
      showToast('Minimum swap amount is $1.00.', 'error');
      return;
    }
    if (
      (profitDirection === 'profit_to_main' && swapCalculations.insufficientFee) ||
      (profitDirection === 'main_to_profit' && mainBalance < amt)
    ) {
      await handlePaySwapFeeViaPhantom();
      return;
    }
    setBusy(true);
    try {
      const res = await moveProfitBalance({
        direction: profitDirection,
        amount: amt,
      });
      showToast(
        profitDirection === 'profit_to_main'
          ? `Swapped $${res.amount.toFixed(2)} to Main Balance ($${res.fee.toFixed(2)} gas & swap fee deducted from Main).`
          : `Moved $${res.amount.toFixed(2)} to Trade Profit Balance.`,
        'success'
      );
      setTab('overview');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to move funds.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handlePhantomDepositTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phantom.connected) {
      showToast('Please connect your Phantom wallet first.', 'error');
      return;
    }
    if (!phantom.tradeWalletConfigured) {
      showToast(
        'Trade Account Solana address is not configured yet. Ask an admin to set it in Settings or set TRADE_WALLET_ADDRESS in solanaConfig.ts.',
        'error'
      );
      return;
    }
    if (settings.maintenanceMode) {
      showToast('Deposits are currently paused for maintenance.', 'error');
      return;
    }
    const amtSol = computedSolToSend;
    if (!Number.isFinite(amtSol) || amtSol <= 0) {
      showToast(
        transferUnit === 'usd'
          ? 'Enter a positive USD amount (wait for live SOL price if still loading).'
          : 'Enter a positive SOL transfer amount.',
        'error'
      );
      return;
    }
    const maxTransferable = Math.max(0, (phantom.solBalance ?? 0) - phantom.estimatedFeeSol);
    if (phantom.solBalance !== null && amtSol > maxTransferable) {
      showToast(
        `Amount exceeds your Phantom Main Account balance after network fee (~${phantom.estimatedFeeSol.toFixed(6)} SOL). Max: ${maxTransferable.toFixed(6)} SOL.`,
        'error'
      );
      return;
    }
    const res = await phantom.transferAndVerifyDeposit(amtSol, {
      returnPath: '/wallet?tab=deposit',
    });
    if (res?.ok) {
      showToast(
        `Transferred +${formatUsd(res.usdCredited)} (${res.amountSol.toFixed(6)} SOL) from Main Account to Trade Account!`,
        'success'
      );
    }
  };

  const openPendingDeposits = deposits.filter(
    (d) => (d.status === 'pending' || d.status === 'under_review') && !String(d.txHash || '').trim()
  );

  const actionItems: Array<{
    id: WalletTab;
    label: string;
    subtitle: string;
    icon: React.FC<{ className?: string }>;
    accent?: boolean;
  }> = [
    { id: 'overview', label: 'Overview', subtitle: 'Balances & ledger', icon: Wallet },
    {
      id: 'deposit',
      label: 'Deposit',
      subtitle: 'Phantom SOL / BTC',
      icon: ArrowDownToLine,
      accent: true,
    },
    { id: 'transfer', label: 'Send to User', subtitle: 'Instant P2P', icon: Send },
    { id: 'receive', label: 'Receive', subtitle: 'Share @handle', icon: ArrowDownLeft },
    { id: 'withdraw', label: 'Withdraw', subtitle: 'Desk payout', icon: ArrowUpFromLine },
    { id: 'profit', label: 'Swap Balances', subtitle: 'Profit ↔ Main', icon: ArrowLeftRight },
  ];

  return (
    <div className="max-w-5xl mx-auto p-4 lg:p-6 space-y-6">
      {/* Header + Trade Now link */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Wallet</h1>
          <p className="text-sm text-zinc-400">
            Manage Main Balance, Trade Account Balance, live crypto deposits &amp; peer transfers
          </p>
        </div>
        <Link
          to="/trade"
          className="min-h-[42px] px-4 rounded-2xl bg-[#14141B] border border-[#22C55E]/40 hover:border-[#22C55E] text-white font-semibold text-xs sm:text-sm flex items-center gap-2 transition-colors whitespace-nowrap"
        >
          <CandlestickChart className="w-4 h-4 text-[#22C55E]" />
          <span>Trade Now</span>
        </Link>
      </div>

      {/* Balances */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Main Balance {phantom.connected ? '(Phantom Connected)' : '(Deposits & Transfers)'}</span>
            <Wallet className="w-4 h-4 text-[#AB9FF2]" />
          </div>
          {walletLoading ? (
            <SkeletonBox className="h-9 w-36" />
          ) : (
            <div className="text-3xl sm:text-4xl font-bold font-mono-tabular text-white">
              {formatUsd(effectiveMainBalance)}
            </div>
          )}
          <div className="text-xs text-zinc-500">
            {phantom.connected && mainBalance > 0
              ? `Phantom ${formatUsd(phantom.phantomUsdBalance)} · App Main ${formatUsd(mainBalance)}`
              : phantom.connected
                ? `Live Phantom wallet value · Total Transferred ${formatUsd(wallet?.totalDeposited ?? 0)}`
                : `Confirmed Deposits ${formatUsd(wallet?.totalDeposited ?? 0)} · Withdrawals ${formatUsd(wallet?.totalWithdrawn ?? 0)}`}
          </div>

          {/* Main Account Phantom Wallet Strip */}
          <div className="pt-2.5 border-t border-[#23232F] flex flex-wrap items-center justify-between gap-2">
            {phantom.connected ? (
              <>
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[11px] font-medium text-zinc-400">Main Account:</span>
                  <span className="text-xs font-mono-tabular text-white">{phantom.shortAddress}</span>
                  <span className="text-xs font-bold font-mono-tabular text-[#AB9FF2]">
                    {phantom.solBalance !== null
                      ? `${phantom.solBalance.toFixed(4)} SOL (${formatUsd(phantom.phantomUsdBalance)})`
                      : '...'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void phantom.refreshBalance()}
                    disabled={phantom.balanceLoading}
                    className="min-h-[28px] px-2 rounded-lg bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-[11px] font-semibold text-zinc-200 inline-flex items-center gap-1 disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3 h-3 ${phantom.balanceLoading ? 'animate-spin text-[#AB9FF2]' : ''}`} />
                    <span>Refresh</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void phantom.disconnect()}
                    className="min-h-[28px] px-2 rounded-lg bg-[#1C1C26] border border-[#2C2C3D] hover:border-red-500/40 text-[11px] font-semibold text-zinc-400 hover:text-red-300"
                  >
                    Disconnect
                  </button>
                </div>
              </>
            ) : (
              <>
                <span className="text-[11px] text-zinc-400">Main Account · Phantom SOL</span>
                <button
                  type="button"
                  onClick={() => void phantom.connect(activeTab === 'deposit' ? '/wallet?tab=deposit' : '/wallet')}
                  disabled={phantom.connecting}
                  className="min-h-[30px] px-3 rounded-xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] text-xs font-bold disabled:opacity-60"
                >
                  {phantom.connecting ? 'Connecting...' : 'Connect Phantom'}
                </button>
              </>
            )}
          </div>
        </div>

        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Trade Account (USD Figure &amp; P&amp;L)</span>
            <ArrowLeftRight className="w-4 h-4 text-[#22C55E]" />
          </div>
          {walletLoading ? (
            <SkeletonBox className="h-9 w-36" />
          ) : (
            <div
              className={`text-3xl sm:text-4xl font-bold font-mono-tabular ${
                profitBalance >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
              }`}
            >
              {formatUsd(profitBalance)}
            </div>
          )}
          <div className="text-xs text-zinc-500">
            Used for margin &amp; settled P&amp;L · real Trade Wallet only changes on real transfers
          </div>

          {/* Trade Account Solana Wallet Strip (Read-Only RPC, No Manual Connect) */}
          <div className="pt-2.5 border-t border-[#23232F] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[11px] font-medium text-zinc-400">Real Trade Wallet:</span>
              <span className="text-xs font-mono-tabular text-white">
                {phantom.tradeWalletConfigured ? phantom.tradeShortAddress : 'Not Set'}
              </span>
              <span className="text-xs font-bold font-mono-tabular text-[#22C55E]">
                {phantom.tradeWalletConfigured
                  ? phantom.tradeSolBalance !== null
                    ? `${phantom.tradeSolBalance.toFixed(4)} SOL (${formatUsd(phantom.tradeWalletUsdBalance)})`
                    : '...'
                  : '—'}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {phantom.tradeWalletConfigured && (
                <button
                  type="button"
                  onClick={() => void phantom.refreshTradeBalance()}
                  disabled={phantom.tradeBalanceLoading}
                  className="min-h-[28px] px-2 rounded-lg bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#22C55E] text-[11px] font-semibold text-zinc-200 inline-flex items-center gap-1 disabled:opacity-60"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${phantom.tradeBalanceLoading ? 'animate-spin text-[#22C55E]' : ''}`}
                  />
                  <span>Refresh</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setDepositMethod('phantom');
                  setTab('deposit');
                }}
                className="min-h-[28px] px-2.5 rounded-lg bg-[#22C55E] hover:bg-[#1EB355] text-[#0B0B0F] text-[11px] font-bold"
              >
                Transfer
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Always-Visible Responsive Action Grid (Replaces hidden horizontal slider) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        {actionItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`rounded-2xl p-3 text-left flex items-center gap-2.5 border transition-all ${
                active
                  ? 'bg-[#AB9FF2] border-[#AB9FF2] text-[#0B0B0F] shadow-lg shadow-[#AB9FF2]/15'
                  : item.accent
                    ? 'bg-[#14141B] border-[#AB9FF2]/45 hover:border-[#AB9FF2] text-white'
                    : 'bg-[#14141B] border-[#23232F] hover:border-[#AB9FF2]/50 hover:bg-[#1C1C26] text-white'
              }`}
            >
              <div
                className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                  active ? 'bg-[#0B0B0F]/15 text-[#0B0B0F]' : 'bg-[#1C1C26] text-[#AB9FF2]'
                }`}
              >
                <Icon className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold leading-tight truncate">{item.label}</div>
                <div
                  className={`text-[10px] truncate ${active ? 'text-[#0B0B0F]/75' : 'text-zinc-400'}`}
                >
                  {item.subtitle}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Deposit View (Primary Phantom SOL Transfer + Secondary BTC Option) */}
      {activeTab === 'deposit' && (
        <div className="space-y-5">
          {/* Deposit Method Selector */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setDepositMethod('phantom')}
              className={`min-h-[46px] rounded-2xl border px-4 text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-colors ${
                depositMethod === 'phantom'
                  ? 'bg-[#AB9FF2] border-[#AB9FF2] text-[#0B0B0F]'
                  : 'bg-[#14141B] border-[#23232F] text-zinc-300 hover:border-[#AB9FF2]/50'
              }`}
            >
              <Wallet className="w-4 h-4" />
              <span>Phantom (SOL Instant)</span>
            </button>
            <button
              type="button"
              onClick={() => setDepositMethod('btc')}
              className={`min-h-[46px] rounded-2xl border px-4 text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-colors ${
                depositMethod === 'btc'
                  ? 'bg-[#AB9FF2] border-[#AB9FF2] text-[#0B0B0F]'
                  : 'bg-[#14141B] border-[#23232F] text-zinc-300 hover:border-[#AB9FF2]/50'
              }`}
            >
              <ArrowDownToLine className="w-4 h-4" />
              <span>Bitcoin (BTC)</span>
            </button>
          </div>

          {depositMethod === 'phantom' && (
            <form
              onSubmit={(e) => void handlePhantomDepositTransfer(e)}
              className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 space-y-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-bold">Transfer SOL to Trade Account</h2>
                    <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#AB9FF2]/15 text-[#AB9FF2] uppercase">
                      {phantom.cluster}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Transfer real SOL from your connected Phantom Main Account directly to the Trade Account wallet. Your Trade Account balance updates in real time once confirmed.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    void phantom.refreshBalance();
                    void livePrices.refresh(true);
                  }}
                  disabled={phantom.balanceLoading || phantom.tradeBalanceLoading || livePrices.loading}
                  className="min-h-[38px] px-3.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-semibold text-zinc-200 flex items-center gap-1.5 disabled:opacity-60"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${phantom.balanceLoading || phantom.tradeBalanceLoading || livePrices.loading ? 'animate-spin text-[#AB9FF2]' : ''}`}
                  />
                  <span>Refresh Balances</span>
                </button>
              </div>

              {/* Main Account + Trade Account + Live SOL Rate Strip */}
              <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <div className="text-[11px] text-zinc-400">Main Account (Phantom)</div>
                  {phantom.connected ? (
                    <div className="mt-0.5 space-y-0.5">
                      <div className="text-sm font-bold font-mono-tabular text-white">
                        {formatUsd(phantom.phantomUsdBalance)}
                      </div>
                      <div className="text-xs font-mono-tabular text-[#AB9FF2]">
                        {phantom.solBalance !== null ? `${phantom.solBalance.toFixed(4)} SOL` : 'Loading...'} · {phantom.shortAddress}
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void phantom.connect('/wallet?tab=deposit')}
                      disabled={phantom.connecting}
                      className="mt-1.5 min-h-[34px] px-3 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold disabled:opacity-60"
                    >
                      {phantom.connecting ? 'Connecting...' : 'Connect Phantom'}
                    </button>
                  )}
                </div>

                <div>
                  <div className="text-[11px] text-zinc-400">Real Trade Wallet (On-Chain)</div>
                  <div className="mt-0.5 space-y-0.5">
                    <div className="text-sm font-bold font-mono-tabular text-white">
                      {phantom.tradeWalletConfigured ? formatUsd(phantom.tradeWalletUsdBalance) : 'Not Configured'}
                    </div>
                    <div className="text-xs font-mono-tabular text-[#22C55E]">
                      {phantom.tradeWalletConfigured
                        ? phantom.tradeSolBalance !== null
                          ? `${phantom.tradeSolBalance.toFixed(4)} SOL`
                          : 'Loading...'
                        : 'Set address'} · {phantom.tradeShortAddress}
                    </div>
                  </div>
                </div>

                <div>
                  <div className="text-[11px] text-zinc-400">Live SOL / USD Rate</div>
                  <div className="text-lg font-bold font-mono-tabular text-white mt-0.5">
                    {activeSolUsdRate ? `1 SOL = ${formatUsd(activeSolUsdRate)}` : 'Fetching...'}
                  </div>
                  {livePrices.liveSolProvider && (
                    <div className="text-[10px] text-zinc-500">Source: {livePrices.liveSolProvider}</div>
                  )}
                </div>

                <div>
                  <div className="text-[11px] text-zinc-400">Added to Trade Account</div>
                  <div className="text-lg font-bold font-mono-tabular text-[#22C55E] mt-0.5">
                    {estimatedUsdToTransfer > 0 ? `+${formatUsd(estimatedUsdToTransfer)}` : '—'}
                  </div>
                  <div className="text-[10px] text-zinc-500">
                    {computedSolToSend > 0 ? `${computedSolToSend.toFixed(6)} SOL sent via Phantom` : 'Enter amount below'}
                  </div>
                </div>
              </div>

              {/* Receiving Trade Account Address */}
              <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-zinc-400">
                    Trade Account Solana Address (Auto-Transfer Destination)
                  </span>
                  <span className="text-[11px] text-amber-300">
                    {phantom.tradeWalletSource === 'admin' ? 'Admin Configured' : 'Code Config'} · Solana ({phantom.cluster})
                  </span>
                </div>
                {phantom.tradeWalletConfigured ? (
                  <div className="flex items-center justify-between gap-2">
                    <code className="text-xs sm:text-sm font-mono-tabular text-[#AB9FF2] break-all">
                      {phantom.tradeWalletAddress}
                    </code>
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(
                          phantom.tradeWalletAddress,
                          () => {
                            setCopiedTradeAddr(true);
                            setTimeout(() => setCopiedTradeAddr(false), 2000);
                          },
                          'Trade Account address'
                        )
                      }
                      className="min-h-[36px] px-3 rounded-xl bg-[#23232F] hover:bg-[#2F2F40] text-white text-xs font-semibold flex items-center gap-1.5 shrink-0"
                    >
                      {copiedTradeAddr ? <Check className="w-3.5 h-3.5 text-[#22C55E]" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedTradeAddr ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                ) : (
                  <div className="text-xs text-amber-300">
                    Receiving address placeholder detected ({phantom.tradeWalletAddress}). Set the Trade Account Solana address in Admin Panel → Settings or replace <code className="text-white">TRADE_WALLET_ADDRESS</code> in <code className="text-white">src/lib/solanaConfig.ts</code>.
                  </div>
                )}
              </div>

              {/* Amount Input (USD or SOL) & Transfer Submit */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <label className="text-xs font-medium text-zinc-400">
                      Transfer Amount ({transferUnit === 'usd' ? 'USD' : 'SOL'})
                    </label>
                    <div className="inline-flex rounded-xl bg-[#1C1C26] border border-[#2C2C3D] p-0.5">
                      {(['usd', 'sol'] as const).map((unit) => (
                        <button
                          key={unit}
                          type="button"
                          onClick={() => setTransferUnit(unit)}
                          className={`px-2.5 py-0.5 rounded-lg text-[11px] font-bold uppercase transition-colors ${
                            transferUnit === unit
                              ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                              : 'text-zinc-400 hover:text-white'
                          }`}
                        >
                          {unit}
                        </button>
                      ))}
                    </div>
                  </div>
                  {phantom.connected && phantom.solBalance !== null && (
                    <button
                      type="button"
                      onClick={() => {
                        const maxSol = Math.max(0, phantom.solBalance! - phantom.estimatedFeeSol);
                        if (transferUnit === 'usd' && activeSolUsdRate && activeSolUsdRate > 0) {
                          setUsdTransferAmt((maxSol * activeSolUsdRate).toFixed(2));
                        } else {
                          setSolTransferAmt(maxSol > 0 ? maxSol.toFixed(6) : '0');
                        }
                      }}
                      className="text-[11px] font-mono-tabular text-[#AB9FF2] hover:underline"
                    >
                      Max: {formatUsd(phantom.phantomUsdBalance)} ({Math.max(0, phantom.solBalance - phantom.estimatedFeeSol).toFixed(4)} SOL)
                    </button>
                  )}
                </div>

                {transferUnit === 'usd' ? (
                  <input
                    type="number"
                    step="0.01"
                    min="1"
                    value={usdTransferAmt}
                    onChange={(e) => setUsdTransferAmt(e.target.value)}
                    placeholder="100.00"
                    className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white font-mono-tabular focus:outline-none focus:border-[#AB9FF2]"
                    required
                  />
                ) : (
                  <input
                    type="number"
                    step="any"
                    min="0.0001"
                    value={solTransferAmt}
                    onChange={(e) => setSolTransferAmt(e.target.value)}
                    placeholder="0.50"
                    className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white font-mono-tabular focus:outline-none focus:border-[#AB9FF2]"
                    required
                  />
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  {transferUnit === 'usd'
                    ? ['50', '100', '200', '500', '1000'].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setUsdTransferAmt(preset)}
                          className="px-3 py-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-mono-tabular text-zinc-300"
                        >
                          ${preset}
                        </button>
                      ))
                    : ['0.05', '0.1', '0.25', '0.5', '1'].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setSolTransferAmt(preset)}
                          className="px-3 py-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-mono-tabular text-zinc-300"
                        >
                          {preset} SOL
                        </button>
                      ))}
                </div>
              </div>

              {phantom.error && (
                <div className="rounded-2xl bg-red-500/10 border border-red-500/30 p-3.5 text-xs text-red-200 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                  <span>{phantom.error}</span>
                </div>
              )}

              {phantom.statusMessage && !phantom.error && (
                <div className="rounded-2xl bg-[#22C55E]/10 border border-[#22C55E]/30 p-3.5 text-xs text-[#4ADE80] space-y-1">
                  <div className="font-semibold">{phantom.statusMessage}</div>
                  {phantom.lastDepositResult?.explorerUrl && (
                    <a
                      href={phantom.lastDepositResult.explorerUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 underline"
                    >
                      <span>View verified transaction</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              )}

              {!phantom.connected ? (
                <button
                  type="button"
                  onClick={() => void phantom.connect('/wallet?tab=deposit')}
                  disabled={phantom.connecting}
                  className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm disabled:opacity-50"
                >
                  {phantom.connecting ? 'Connecting Phantom...' : 'Connect Phantom Wallet'}
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={
                    phantom.transferring ||
                    !phantom.tradeWalletConfigured ||
                    settings.maintenanceMode ||
                    computedSolToSend <= 0
                  }
                  className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {phantom.transferring
                    ? 'Confirming in Phantom & Verifying On-Chain...'
                    : transferUnit === 'usd'
                      ? `Transfer ${formatUsd(estimatedUsdToTransfer)} (${computedSolToSend.toFixed(4)} SOL) to Trade Account`
                      : `Transfer ${computedSolToSend.toFixed(4)} SOL (${formatUsd(estimatedUsdToTransfer)}) to Trade Account`}
                </button>
              )}
            </form>
          )}

          {depositMethod === 'btc' && (
          <form
            onSubmit={handleSubmitDeposit}
            className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 space-y-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold">Deposit {activeDepositCoin === 'SOL' ? 'Solana (SOL)' : 'Bitcoin (BTC)'}</h2>
                  <span
                    className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                      settings.depositCryptoActive && !settings.maintenanceMode
                        ? 'bg-[#22C55E]/15 text-[#4ADE80]'
                        : 'bg-red-500/15 text-red-300'
                    }`}
                  >
                    {settings.depositCryptoActive && !settings.maintenanceMode ? 'Active Method' : 'Paused'}
                  </span>
                </div>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Limits: {formatUsd(settings.minDeposit)} – {formatUsd(settings.maxDeposit)} ·{' '}
                  {activeDepositCoin === 'SOL'
                    ? 'Converted at current SOL/USD deposit rate'
                    : 'Converted strictly via live market prices'}
                </p>
              </div>

              {activeDepositCoin !== 'SOL' && (
                <button
                  type="button"
                  onClick={() => void livePrices.refresh(true)}
                  disabled={livePrices.loading}
                  className="min-h-[38px] px-3.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-semibold text-zinc-200 flex items-center gap-1.5 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${livePrices.loading ? 'animate-spin text-[#AB9FF2]' : ''}`} />
                  <span>{livePrices.loading ? 'Updating...' : 'Refresh Live Price'}</span>
                </button>
              )}
            </div>

            {/* Deposit Rate Strip */}
            <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <div className="text-[11px] text-zinc-400">
                  {activeDepositCoin === 'SOL'
                    ? 'SOL / USD Exchange Rate'
                    : 'Live BTC / USD Market Rate'}
                </div>
                {activeDepositCoin === 'BTC' && livePrices.loading && activeLivePriceUsd === null ? (
                  <SkeletonBox className="h-6 w-28 mt-1" />
                ) : activeLivePriceUsd ? (
                  <div className="text-lg font-bold font-mono-tabular text-white mt-0.5">
                    1 {activeDepositCoin} = {formatUsd(activeLivePriceUsd)}
                  </div>
                ) : (
                  <div className="text-sm font-semibold text-[#EF4444] mt-0.5">
                    {activeDepositCoin === 'SOL' ? 'Not Configured' : 'Unavailable'}
                  </div>
                )}
              </div>

              <div>
                <div className="text-[11px] text-zinc-400">Calculated Crypto Amount</div>
                <div className="text-lg font-bold font-mono-tabular text-[#AB9FF2] mt-0.5">
                  {liveConvertedCrypto !== null
                    ? `${liveConvertedCrypto.toFixed(cryptoDecimals)} ${activeDepositCoin}`
                    : '—'}
                </div>
              </div>

              <div>
                <div className="text-[11px] text-zinc-400">
                  {activeDepositCoin === 'SOL' ? 'Rate Updated' : 'Last Price Update'}
                </div>
                <div className="text-xs font-mono-tabular text-zinc-200 mt-1 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                  <span>
                    {activePriceUpdatedMs
                      ? activeDepositCoin === 'SOL'
                        ? formatDateTime(activePriceUpdatedMs)
                        : new Date(activePriceUpdatedMs).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })
                      : activeDepositCoin === 'BTC' && livePrices.loading
                        ? 'Fetching...'
                        : 'Unavailable'}
                  </span>
                </div>
                {activeRateSource && (
                  <div className="text-[10px] text-zinc-500 mt-0.5">Source: {activeRateSource}</div>
                )}
              </div>
            </div>

            {/* Missing SOL Rate or Live Market Warning */}
            {activeDepositCoin === 'SOL' && !activeLivePriceUsd && (
              <div className="rounded-2xl bg-amber-500/10 border border-amber-500/30 p-3.5 text-xs text-amber-200 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">SOL / USD deposit rate unavailable</div>
                  <div className="text-amber-200/80 mt-0.5">
                    SOL deposits are temporarily unavailable while the exchange rate is being updated. Please check back shortly.
                  </div>
                </div>
              </div>
            )}

            {activeDepositCoin === 'BTC' && (livePrices.error || livePrices.stale) && (
              <div className="rounded-2xl bg-red-500/10 border border-red-500/30 p-3.5 text-xs text-red-200 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">Live market price unavailable or stale</div>
                  <div className="text-red-200/80 mt-0.5">
                    {livePrices.error || 'Market feed has not updated recently.'} Deposits require a verified live rate and will not fall back to fixed rates.
                  </div>
                </div>
              </div>
            )}

            {(!settings.depositCryptoActive || settings.maintenanceMode) && (
              <div className="rounded-2xl bg-amber-500/10 border border-amber-500/30 p-3.5 text-xs text-amber-200 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>Deposits are currently paused by the administrator. Please check back shortly.</span>
              </div>
            )}

            {/* Personal Assigned Receiving Address Box */}
            <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-zinc-400">
                  Your Personal {activeDepositCoin === 'SOL' ? 'Solana (SOL)' : 'Bitcoin (BTC)'} Deposit Address
                  {profile?.username ? (
                    <>
                      {' '}
                      · <strong className="text-white">@{profile.username}</strong>
                    </>
                  ) : null}
                </span>
                <span className="text-[11px] text-amber-300">Send {activeDepositCoin} only on mainnet</span>
              </div>

              {walletLoading ? (
                <SkeletonBox className="h-6 w-64" />
              ) : activeReceivingAddress ? (
                <div className="flex items-center justify-between gap-2">
                  <code className="text-xs sm:text-sm font-mono-tabular text-[#AB9FF2] break-all">
                    {activeReceivingAddress}
                  </code>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        activeReceivingAddress,
                        () => {
                          setCopiedAddr(true);
                          setTimeout(() => setCopiedAddr(false), 2000);
                        },
                        `${activeDepositCoin} address`
                      )
                    }
                    className="min-h-[38px] px-3 rounded-xl bg-[#23232F] hover:bg-[#2F2F40] text-white text-xs font-semibold flex items-center gap-1.5 shrink-0"
                  >
                    {copiedAddr ? <Check className="w-3.5 h-3.5 text-[#22C55E]" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedAddr ? 'Copied' : 'Copy Address'}</span>
                  </button>
                </div>
              ) : (
                <div className="text-xs text-amber-300">
                  Your personal {activeDepositCoin} deposit address has not been assigned yet. Contact support or check back once an administrator assigns your wallet address.
                </div>
              )}

              <ol className="text-[11px] text-zinc-400 list-decimal list-inside space-y-0.5 pt-1">
                <li>Copy your personal {activeDepositCoin} deposit address above and send your transfer.</li>
                <li>Enter your USD deposit amount below (Transaction Hash is optional).</li>
                <li>Click <strong>Submit Deposit</strong> to notify the desk for confirmation.</li>
                <li>Your Main Balance updates once an administrator confirms receipt.</li>
              </ol>
            </div>

            {/* USD Amount & Conversion */}
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-zinc-400">USD Deposit Amount</span>
                  <input
                    type="number"
                    step="0.01"
                    min={settings.minDeposit}
                    max={settings.maxDeposit}
                    value={depAmount}
                    onChange={(e) => setDepAmount(e.target.value)}
                    className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white font-mono-tabular focus:outline-none focus:border-[#AB9FF2]"
                    required
                  />
                </label>

                <div className="space-y-1.5">
                  <span className="text-xs font-medium text-zinc-400">You Send ({activeDepositCoin})</span>
                  <div className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 flex items-center justify-between gap-2">
                    <span className="font-mono-tabular font-bold text-[#AB9FF2]">
                      {liveConvertedCrypto !== null
                        ? `${liveConvertedCrypto.toFixed(cryptoDecimals)} ${activeDepositCoin}`
                        : activeDepositCoin === 'SOL'
                          ? 'Rate currently unavailable'
                          : 'Waiting for live rate...'}
                    </span>
                    {liveConvertedCrypto !== null && (
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(
                            liveConvertedCrypto.toFixed(cryptoDecimals),
                            () => {
                              setCopiedCryptoAmt('preview');
                              setTimeout(() => setCopiedCryptoAmt(null), 1500);
                            },
                            `${activeDepositCoin} amount`
                          )
                        }
                        className="text-xs text-zinc-400 hover:text-white flex items-center gap-1"
                      >
                        {copiedCryptoAmt === 'preview' ? (
                          <Check className="w-3.5 h-3.5 text-[#22C55E]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {[50, 100, 250, 500, 1000].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setDepAmount(String(preset))}
                    className="px-3 py-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-mono-tabular text-zinc-300"
                  >
                    ${preset}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-zinc-400">
                    Transaction Hash / Signature (optional now — can submit after sending)
                  </span>
                  <input
                    type="text"
                    value={depTxHash}
                    onChange={(e) => setDepTxHash(e.target.value)}
                    placeholder={
                      activeDepositCoin === 'BTC'
                        ? '64-char BTC transaction txid...'
                        : 'Solana transaction signature...'
                    }
                    className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-xs font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-zinc-400">Reference Note (optional)</span>
                  <input
                    type="text"
                    value={depNote}
                    onChange={(e) => setDepNote(e.target.value)}
                    placeholder="e.g. Wallet funding"
                    className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
                  />
                </label>
              </div>
            </div>

            <button
              type="submit"
              disabled={
                busy ||
                !settings.depositCryptoActive ||
                settings.maintenanceMode ||
                !activeReceivingAddress ||
                !activeLivePriceUsd ||
                (activeDepositCoin === 'BTC' && (Boolean(livePrices.error) || livePrices.stale))
              }
              className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {busy
                ? 'Submitting Deposit...'
                : liveConvertedCrypto
                  ? `Submit Deposit (${liveConvertedCrypto.toFixed(cryptoDecimals)} ${activeDepositCoin})`
                  : 'Submit Deposit'}
            </button>
          </form>
          )}

          {/* Active Deposit Under Review Notice */}
          {deposits.some((d) => d.status === 'pending' || d.status === 'under_review') && (
            <div className="rounded-3xl bg-sky-500/10 border border-sky-500/30 p-4 sm:p-5 flex items-start gap-3">
              <Clock className="w-5 h-5 text-sky-300 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="text-sm font-bold text-sky-200">Deposit Under Review</div>
                <p className="text-xs text-sky-200/85 leading-relaxed">
                  Your deposit is currently under review. Verification takes a short moment while our team confirms your transfer—your Main Balance will update automatically once accepted.
                </p>
              </div>
            </div>
          )}

          {/* Optional TxHash Submission Cards */}
          {openPendingDeposits.length > 0 && (
            <div className="rounded-3xl bg-[#14141B] border border-[#AB9FF2]/35 p-5 sm:p-6 space-y-4">
              <div>
                <h3 className="text-base font-bold">Deposits Under Review (Optional TxHash)</h3>
                <p className="text-xs text-zinc-400">
                  Your deposit is under review and verification takes a short moment. You can optionally attach a transaction hash below to speed up review.
                </p>
              </div>

              <div className="space-y-3">
                {openPendingDeposits.map((dep) => {
                  const rawNetwork = typeof dep.network === 'string' ? dep.network : String(dep.network || '');
                  const coin: DepositCryptoCoin =
                    String(dep.coin || '').toUpperCase() === 'SOL' || rawNetwork.toUpperCase().includes('SOL')
                      ? 'SOL'
                      : 'BTC';
                  const cryptoAmtNum = Number(dep.cryptoAmount);
                  const quotedRateNum = Number(dep.quotedPriceUsd);
                  const sendAddress = typeof dep.address === 'string' ? dep.address : String(dep.address || '');
                  return (
                    <div key={dep.id} className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-sm font-bold text-white font-mono-tabular">
                          {formatUsd(dep.usdAmount ?? dep.amount)} &rarr;{' '}
                          {Number.isFinite(cryptoAmtNum) && cryptoAmtNum > 0 ? cryptoAmtNum : '—'} {coin}
                        </div>
                        <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full border bg-sky-500/15 text-sky-300 border-sky-500/30">
                          Under Review
                        </span>
                      </div>
                      <div className="text-[11px] text-zinc-400 flex flex-wrap gap-x-4 gap-y-1">
                        {Number.isFinite(quotedRateNum) && quotedRateNum > 0 && (
                          <span>Quoted Rate: {formatUsd(quotedRateNum)}/{coin}</span>
                        )}
                        {sendAddress && <span className="break-all">Send To: {sendAddress}</span>}
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={txDraftByDeposit[dep.id] || ''}
                          onChange={(e) =>
                            setTxDraftByDeposit((prev) => ({ ...prev, [dep.id]: e.target.value }))
                          }
                          placeholder={`Paste ${coin} transaction hash...`}
                          className="flex-1 min-h-[42px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-xs font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
                        />
                        <button
                          type="button"
                          onClick={() => void handleAttachTxHash(dep)}
                          disabled={submittingTxFor === dep.id}
                          className="min-h-[42px] px-4 rounded-xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] text-xs font-bold shrink-0 disabled:opacity-60"
                        >
                          {submittingTxFor === dep.id ? 'Checking & Submitting...' : 'Submit TxHash'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Deposit History */}
          <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 space-y-3">
            <h3 className="text-base font-bold">Deposit History</h3>
            {deposits.length === 0 ? (
              <div className="text-xs text-zinc-500 py-4 text-center">No deposits created yet.</div>
            ) : (
              <div className="divide-y divide-[#23232F]">
                {deposits.map((dep) => {
                  const st = statusLabel(dep.status);
                  const rawNetwork = typeof dep.network === 'string' ? dep.network : String(dep.network || '');
                  const coin: DepositCryptoCoin =
                    String(dep.coin || '').toUpperCase() === 'SOL' || rawNetwork.toUpperCase().includes('SOL')
                      ? 'SOL'
                      : 'BTC';
                  const networkLabel = rawNetwork || (coin === 'SOL' ? 'Solana (SOL)' : 'Bitcoin (BTC)');
                  const cryptoAmtNum = Number(dep.cryptoAmount);
                  const quotedRateNum = Number(dep.quotedPriceUsd);
                  const txHashStr = typeof dep.txHash === 'string' ? dep.txHash.trim() : '';
                  const adminNoteStr = typeof dep.adminNote === 'string' ? dep.adminNote : '';
                  const verification = txCheckByDeposit[dep.id] || dep.txVerification || null;
                  const canCheckOnChain =
                    (dep.status === 'pending' || dep.status === 'under_review') &&
                    Boolean(txHashStr) &&
                    Boolean(dep.address) &&
                    Number(dep.cryptoAmount || 0) > 0;
                  return (
                    <div key={dep.id} className="py-3.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-sm font-bold text-white font-mono-tabular">
                          {formatUsd(dep.usdAmount ?? dep.amount)}
                          {Number.isFinite(cryptoAmtNum) && cryptoAmtNum > 0
                            ? ` · ${cryptoAmtNum} ${coin}`
                            : ''}
                        </div>
                        <div className="flex items-center gap-2">
                          {canCheckOnChain && (
                            <button
                              type="button"
                              onClick={() => void handleCheckDepositOnChain(dep)}
                              disabled={checkingTxFor === dep.id}
                              className="min-h-[28px] px-2.5 rounded-lg bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-[11px] font-semibold text-[#AB9FF2] flex items-center gap-1 disabled:opacity-60"
                            >
                              <ShieldCheck className="w-3 h-3" />
                              <span>{checkingTxFor === dep.id ? 'Checking...' : 'Check On-Chain'}</span>
                            </button>
                          )}
                          <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${st.cls}`}>
                            {st.label}
                          </span>
                        </div>
                      </div>
                      <div className="text-xs text-zinc-400 flex flex-wrap gap-x-4 gap-y-1">
                        <span>{networkLabel}</span>
                        {Number.isFinite(quotedRateNum) && quotedRateNum > 0 && (
                          <span>Quoted @ {formatUsd(quotedRateNum)}</span>
                        )}
                        <span>{formatDateTime(dep.createdAt)}</span>
                      </div>
                      {txHashStr && (
                        <div className="flex items-center gap-2 text-[11px] text-[#AB9FF2] font-mono-tabular break-all">
                          <span>
                            Tx: {txHashStr.length > 28 ? `${txHashStr.slice(0, 18)}...${txHashStr.slice(-10)}` : txHashStr}
                          </span>
                          <a
                            href={explorerTxUrl(coin, txHashStr)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 hover:underline shrink-0"
                          >
                            <span>Explorer</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        </div>
                      )}
                      {verification && dep.status !== 'confirmed' && dep.status !== 'approved' && (
                        <div
                          className={`rounded-xl border px-3 py-2 text-[11px] ${
                            verification.verified
                              ? 'bg-[#22C55E]/10 border-[#22C55E]/30 text-[#4ADE80]'
                              : verification.recommendedStatus === 'rejected'
                                ? 'bg-[#EF4444]/10 border-[#EF4444]/30 text-[#F87171]'
                                : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                          }`}
                        >
                          {verification.note} ({verification.confirmations} confs)
                        </div>
                      )}
                      {adminNoteStr && <div className="text-xs text-zinc-300">Desk Note: {adminNoteStr}</div>}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Receive View */}
      {activeTab === 'receive' && (
        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 space-y-5">
          <div>
            <h2 className="text-lg font-bold">Receive Funds from Another Trader</h2>
            <p className="text-xs text-zinc-400">
              Share your PhantomTradex username or Account ID to receive instant Main Balance transfers with zero fees.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-2">
              <div className="text-xs text-zinc-400">Your Username</div>
              <div className="flex items-center justify-between gap-2">
                <code className="text-base font-bold font-mono-tabular text-[#AB9FF2]">
                  @{profile?.username || 'trader'}
                </code>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      `@${profile?.username || ''}`,
                      () => {
                        setCopiedHandle(true);
                        setTimeout(() => setCopiedHandle(false), 1800);
                      },
                      'Username'
                    )
                  }
                  className="min-h-[36px] px-3 rounded-xl bg-[#23232F] hover:bg-[#2F2F40] text-xs font-semibold text-white flex items-center gap-1.5"
                >
                  {copiedHandle ? <Check className="w-3.5 h-3.5 text-[#22C55E]" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedHandle ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>

            <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-2">
              <div className="text-xs text-zinc-400">Account ID (UID)</div>
              <div className="flex items-center justify-between gap-2">
                <code className="text-xs font-mono-tabular text-zinc-200 truncate">{user?.uid}</code>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      user?.uid || '',
                      () => {
                        setCopiedUid(true);
                        setTimeout(() => setCopiedUid(false), 1800);
                      },
                      'Account ID'
                    )
                  }
                  className="min-h-[36px] px-3 rounded-xl bg-[#23232F] hover:bg-[#2F2F40] text-xs font-semibold text-white flex items-center gap-1.5 shrink-0"
                >
                  {copiedUid ? <Check className="w-3.5 h-3.5 text-[#22C55E]" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedUid ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setTab('deposit')}
              className="min-h-[42px] px-4 rounded-2xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold"
            >
              Deposit External Crypto ({activeDepositCoin})
            </button>
            <button
              type="button"
              onClick={() => setTab('transfer')}
              className="min-h-[42px] px-4 rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] text-white text-xs font-semibold"
            >
              Send to Another User
            </button>
          </div>
        </div>
      )}

      {/* Withdraw View */}
      {activeTab === 'withdraw' && (
        <form
          onSubmit={handleSubmitWithdrawal}
          className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 space-y-4"
        >
          <div>
            <h2 className="text-lg font-bold">Request Withdrawal</h2>
            <p className="text-xs text-zinc-400">
              Limits: {formatUsd(settings.minWithdrawal)} – {formatUsd(settings.maxWithdrawal)} · Processing Fee: {formatUsd(settings.withdrawalFee)}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-zinc-400">Amount (USD)</span>
              <input
                type="number"
                step="0.01"
                min={settings.minWithdrawal}
                max={settings.maxWithdrawal}
                value={wdAmount}
                onChange={(e) => setWdAmount(e.target.value)}
                className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white font-mono-tabular focus:outline-none focus:border-[#AB9FF2]"
                required
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-zinc-400">Payout Channel</span>
              <select
                value={wdNetwork}
                onChange={(e) => setWdNetwork(e.target.value)}
                className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white focus:outline-none focus:border-[#AB9FF2]"
              >
                <option value="Bitcoin (BTC)">Bitcoin (BTC)</option>
                <option value="Solana (SOL)">Solana (SOL)</option>
                <option value="Desk Payout">Desk Payout</option>
              </select>
            </label>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-zinc-400">Destination Wallet Address / Reference</span>
            <input
              type="text"
              value={wdAddress}
              onChange={(e) => setWdAddress(e.target.value)}
              placeholder="Enter destination wallet address"
              className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white focus:outline-none focus:border-[#AB9FF2]"
              required
            />
          </label>

          <div className="rounded-2xl bg-[#1C1C26] px-4 py-3 text-xs text-zinc-300 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>Total hold on submit (amount + fee)</span>
              <span className="font-mono-tabular font-bold text-white">
                {formatUsd(wdCalc.totalHold)}
              </span>
            </div>
            {wdCalc.shortfall > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-300">
                <span>Needed from Phantom Main → Trade Account</span>
                <span className="font-mono-tabular font-bold">
                  {formatUsd(wdCalc.phantomShortfallUsd)}
                  {wdCalc.phantomShortfallSol > 0 ? ` (${wdCalc.phantomShortfallSol.toFixed(4)} SOL)` : ''}
                </span>
              </div>
            )}
          </div>

          {wdCalc.shortfall > 0 && mainBalance < wdCalc.amt && profitBalance >= wdCalc.amt && (
            <div className="rounded-2xl bg-[#1C1C26] border border-[#AB9FF2]/30 p-3.5 text-xs text-zinc-300 flex flex-wrap items-center justify-between gap-2">
              <span>
                Your balance is currently in <strong>Trade Account</strong> ({formatUsd(profitBalance)}). Swap Profit → Main first (paying the gas fee via Phantom).
              </span>
              <button
                type="button"
                onClick={() => {
                  setProfitDirection('profit_to_main');
                  setProfitAmt(String(wdCalc.amt));
                  setTab('profit');
                }}
                className="px-3 py-1.5 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-xs shrink-0"
              >
                Swap to Main
              </button>
            </div>
          )}

          {wdCalc.shortfall > 0 ? (
            <button
              type="button"
              onClick={() => void handlePayWithdrawalViaPhantom()}
              disabled={busy || phantom.transferring || phantom.connecting}
              className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm disabled:opacity-60"
            >
              {phantom.connecting
                ? 'Connecting Phantom...'
                : phantom.transferring
                  ? 'Confirming in Phantom...'
                  : !phantom.connected
                    ? `Connect Phantom to Pay ${formatUsd(wdCalc.phantomShortfallUsd)} & Submit`
                    : `Pay ${formatUsd(wdCalc.phantomShortfallUsd)} (${wdCalc.phantomShortfallSol.toFixed(4)} SOL) in Phantom & Submit`}
            </button>
          ) : (
            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm disabled:opacity-60"
            >
              {busy ? 'Processing...' : 'Submit Withdrawal'}
            </button>
          )}
        </form>
      )}

      {/* Transfer to User View */}
      {activeTab === 'transfer' && (
        <form
          onSubmit={handleSendTransfer}
          className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 space-y-4"
        >
          <div>
            <h2 className="text-lg font-bold">Instant Peer Transfer</h2>
            <p className="text-xs text-zinc-400">Send Main Balance funds to any PhantomTradex username or user ID</p>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={recipientInput}
              onChange={(e) => {
                setRecipientInput(e.target.value);
                setLookedUpUser(null);
              }}
              placeholder="@username or user ID"
              className="flex-1 min-w-0 min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white focus:outline-none focus:border-[#AB9FF2]"
              required
            />
            <button
              type="button"
              onClick={() => void handleLookupRecipient()}
              disabled={busy}
              className="min-h-[46px] px-4 rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-sm font-semibold flex items-center justify-center gap-1.5 shrink-0"
            >
              <Search className="w-4 h-4" />
              <span>Verify</span>
            </button>
          </div>

          {lookedUpUser && (
            <div className="rounded-2xl bg-[#22C55E]/10 border border-[#22C55E]/30 px-4 py-3 text-xs text-[#4ADE80] flex items-center justify-between gap-2">
              <span className="truncate">
                Recipient verified: <strong>@{lookedUpUser.username}</strong> ({lookedUpUser.displayName})
              </span>
              <Check className="w-4 h-4 shrink-0" />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-zinc-400">Amount (USD)</span>
              <input
                type="number"
                step="0.01"
                min="1"
                value={transferAmt}
                onChange={(e) => setTransferAmt(e.target.value)}
                className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white font-mono-tabular focus:outline-none focus:border-[#AB9FF2]"
                required
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-zinc-400">Note (optional)</span>
              <input
                type="text"
                value={transferNote}
                onChange={(e) => setTransferNote(e.target.value)}
                placeholder="Payment note"
                className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white focus:outline-none focus:border-[#AB9FF2]"
              />
            </label>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm disabled:opacity-60"
          >
            {busy ? 'Sending...' : 'Confirm & Send Transfer'}
          </button>
        </form>
      )}

      {/* Balance Swap with Fee */}
      {activeTab === 'profit' && (
        <form
          onSubmit={handleProfitMove}
          className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 space-y-4"
        >
          <div>
            <h2 className="text-lg font-bold">Swap Between Balances</h2>
            <p className="text-xs text-zinc-400">
              Swapping from Trade Profit Balance to Main Balance requires a {formatUsd(gasFee)} gas fee
              {swapFeePct > 0 ? ` + ${swapFeePct}% swap fee` : ''} deducted from Main Balance at swap time.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setProfitDirection('profit_to_main')}
              className={`min-h-[44px] px-2 rounded-2xl text-xs font-semibold border transition-colors ${
                profitDirection === 'profit_to_main'
                  ? 'bg-[#AB9FF2]/15 border-[#AB9FF2] text-[#AB9FF2]'
                  : 'bg-[#1C1C26] border-[#2C2C3D] text-zinc-400'
              }`}
            >
              Trade Profit &rarr; Main
            </button>
            <button
              type="button"
              onClick={() => setProfitDirection('main_to_profit')}
              className={`min-h-[44px] px-2 rounded-2xl text-xs font-semibold border transition-colors ${
                profitDirection === 'main_to_profit'
                  ? 'bg-[#AB9FF2]/15 border-[#AB9FF2] text-[#AB9FF2]'
                  : 'bg-[#1C1C26] border-[#2C2C3D] text-zinc-400'
              }`}
            >
              Main &rarr; Trade Profit
            </button>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-zinc-400">Amount to Swap (USD, min $1.00)</span>
            <input
              type="number"
              step="0.01"
              min="1"
              value={profitAmt}
              onChange={(e) => setProfitAmt(e.target.value)}
              className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white font-mono-tabular focus:outline-none focus:border-[#AB9FF2]"
              required
            />
          </label>

          {/* Exact pre-confirmation fee summary */}
          <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-zinc-400">Swap Amount</span>
              <span className="font-mono-tabular font-semibold text-white">
                {formatUsd(swapCalculations.amt)}
              </span>
            </div>
            {profitDirection === 'profit_to_main' && (
              <>
                <div className="flex justify-between">
                  <span className="text-zinc-400">Gas Fee</span>
                  <span className="font-mono-tabular font-semibold text-amber-300">
                    {formatUsd(swapCalculations.flatGasFee)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-400">Swap Fee ({swapFeePct}%)</span>
                  <span className="font-mono-tabular font-semibold text-amber-300">
                    {formatUsd(swapCalculations.pctFee)}
                  </span>
                </div>
              </>
            )}
            <div className="flex justify-between">
              <span className="text-zinc-400">Total Required Fee</span>
              <span className="font-mono-tabular font-semibold text-amber-300">
                {formatUsd(swapCalculations.fee)} (from Main Balance)
              </span>
            </div>
            <div className="flex justify-between pt-1 border-t border-[#2C2C3D]">
              <span className="text-zinc-300 font-semibold">
                {profitDirection === 'profit_to_main' ? 'Net Added to Main Balance' : 'Added to Profit Balance'}
              </span>
              <span className="font-mono-tabular font-bold text-[#22C55E]">
                {profitDirection === 'profit_to_main'
                  ? `+${formatUsd(swapCalculations.netMainDelta)}`
                  : `+${formatUsd(swapCalculations.amt)}`}
              </span>
            </div>
            <div className="flex justify-between text-[11px] text-zinc-400 font-mono-tabular">
              <span>Current Main Balance</span>
              <span>{formatUsd(mainBalance)}</span>
            </div>
          </div>

          {phantom.statusMessage && (
            <div className="rounded-2xl bg-[#22C55E]/10 border border-[#22C55E]/30 p-3.5 text-xs text-[#4ADE80]">
              {phantom.statusMessage}
            </div>
          )}

          {phantom.error && (
            <div className="rounded-2xl bg-red-500/10 border border-red-500/30 p-3.5 text-xs text-red-200">
              {phantom.error}
            </div>
          )}

          {swapCalculations.insufficientFee && (
            <div className="rounded-2xl bg-amber-500/10 border border-amber-500/30 p-3.5 text-xs text-amber-200 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold">
                <AlertCircle className="w-4 h-4 text-amber-300 shrink-0" />
                <span>
                  Pay {formatUsd(swapCalculations.fee)} gas &amp; swap fee via Phantom
                </span>
              </div>
              <p className="text-[11px] text-amber-100/80 leading-relaxed">
                Proceeding redirects to Phantom to send{' '}
                <strong>
                  {formatUsd(swapCalculations.phantomFeeUsd)}
                  {swapCalculations.phantomFeeSol > 0 ? ` (${swapCalculations.phantomFeeSol.toFixed(4)} SOL)` : ''}
                </strong>{' '}
                from your <strong>Main Account</strong> to the <strong>Trade Account</strong> wallet, then completes your swap.
              </p>
            </div>
          )}

          {profitDirection === 'main_to_profit' && mainBalance < swapCalculations.amt && swapCalculations.amt >= 1 && (
            <div className="rounded-2xl bg-[#1C1C26] border border-[#AB9FF2]/30 p-3.5 text-xs text-zinc-300">
              Moves real SOL directly via Phantom from your <strong>Main Account</strong> to your <strong>Trade Account</strong> ({swapCalculations.mainToTradeSol > 0 ? `${swapCalculations.mainToTradeSol.toFixed(4)} SOL` : '...'}).
            </div>
          )}

          {swapCalculations.insufficientSource && profitDirection === 'profit_to_main' && (
            <div className="rounded-2xl bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-200">
              Insufficient Trade Account Balance ({formatUsd(profitBalance)}) for this swap amount.
            </div>
          )}

          {profitDirection === 'profit_to_main' ? (
            swapCalculations.insufficientFee ? (
              <button
                type="button"
                onClick={() => void handlePaySwapFeeViaPhantom()}
                disabled={
                  busy ||
                  phantom.transferring ||
                  phantom.connecting ||
                  swapCalculations.amt < 1 ||
                  swapCalculations.amt > profitBalance
                }
                className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {phantom.connecting
                  ? 'Connecting Phantom...'
                  : phantom.transferring
                    ? 'Confirming in Phantom...'
                    : !phantom.connected
                      ? `Connect Phantom to Pay ${formatUsd(swapCalculations.fee)} Fee`
                      : `Pay ${formatUsd(swapCalculations.phantomFeeUsd)} (${swapCalculations.phantomFeeSol.toFixed(4)} SOL) Fee in Phantom & Swap`}
              </button>
            ) : (
              <div className="space-y-2">
                <button
                  type="submit"
                  disabled={
                    busy ||
                    phantom.transferring ||
                    swapCalculations.amt < 1 ||
                    swapCalculations.amt > profitBalance
                  }
                  className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {busy ? 'Swapping...' : `Confirm Swap (Fee ${formatUsd(swapCalculations.fee)})`}
                </button>
                {swapCalculations.fee > 0 && (
                  <button
                    type="button"
                    onClick={() => void handlePaySwapFeeViaPhantom()}
                    disabled={
                      busy ||
                      phantom.transferring ||
                      phantom.connecting ||
                      swapCalculations.amt < 1 ||
                      swapCalculations.amt > profitBalance
                    }
                    className="w-full min-h-[44px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-semibold text-[#AB9FF2] disabled:opacity-50"
                  >
                    {!phantom.connected
                      ? `Or Connect Phantom to Pay ${formatUsd(swapCalculations.fee)} Fee`
                      : `Or Pay ${formatUsd(swapCalculations.phantomFeeUsd)} (${swapCalculations.phantomFeeSol.toFixed(4)} SOL) Fee via Phantom`}
                  </button>
                )}
              </div>
            )
          ) : mainBalance >= swapCalculations.amt ? (
            <button
              type="submit"
              disabled={busy || swapCalculations.amt < 1}
              className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {busy ? 'Moving...' : 'Confirm Transfer'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handlePaySwapFeeViaPhantom()}
              disabled={busy || phantom.transferring || phantom.connecting || swapCalculations.amt < 1}
              className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {phantom.connecting
                ? 'Connecting Phantom...'
                : phantom.transferring
                  ? 'Confirming in Phantom...'
                  : !phantom.connected
                    ? 'Connect Phantom to Send Main → Trade'
                    : `Send ${formatUsd(swapCalculations.amt)} (${swapCalculations.mainToTradeSol.toFixed(4)} SOL) via Phantom → Trade Account`}
            </button>
          )}
        </form>
      )}

      {/* Pending Requests & Recent Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="space-y-3">
          <h3 className="text-base font-bold">Recent Deposits &amp; Withdrawals</h3>
          <div className="rounded-3xl bg-[#14141B] border border-[#23232F] divide-y divide-[#23232F]">
            {[
              ...deposits.map((d) => ({ ...d, kind: 'Deposit' })),
              ...withdrawals.map((w) => ({ ...w, kind: 'Withdrawal' })),
            ]
              .slice(0, 8)
              .map((item) => {
                const st = statusLabel(item.status);
                return (
                  <div key={`${item.kind}_${item.id}`} className="p-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-white">
                        {item.kind} · <span className="font-mono-tabular">{formatUsd(item.amount)}</span>
                      </div>
                      <div className="text-xs text-zinc-400 truncate">
                        {typeof item.network === 'string' && item.network ? item.network : 'Crypto'} · {formatDateTime(item.createdAt)}
                      </div>
                    </div>
                    <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border shrink-0 ${st.cls}`}>
                      {st.label}
                    </span>
                  </div>
                );
              })}
            {deposits.length === 0 && withdrawals.length === 0 && (
              <div className="p-6 text-center text-xs text-zinc-500">No deposit or withdrawal requests yet.</div>
            )}
          </div>
        </div>

        <div className="space-y-3">
          <h3 className="text-base font-bold">Recent Ledger</h3>
          <div className="rounded-3xl bg-[#14141B] border border-[#23232F] divide-y divide-[#23232F]">
            {transactions.slice(0, 8).map((tx) => {
              const positive =
                ['deposit', 'transfer_in', 'bonus', 'referral', 'referral_bonus', 'admin_credit'].includes(tx.type) ||
                (tx.amount > 0 && tx.type === 'trade_close');
              const isPeerTransfer = tx.type === 'transfer_out' || tx.type === 'transfer_in';
              const typeLabel =
                tx.type === 'admin_credit' ? 'Admin Credit' : String(tx.type || 'transaction').replace('_', ' ');
              return (
                <div key={tx.id} className="p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-white truncate">{tx.note || typeLabel}</div>
                    <div className="text-xs text-zinc-500">
                      {typeLabel} · {formatDateTime(tx.createdAt)}
                    </div>
                    {tx.type === 'admin_credit' && typeof tx.previousBalance === 'number' && typeof tx.newBalance === 'number' && (
                      <div className="text-[11px] font-mono-tabular text-zinc-500">
                        {formatUsd(tx.previousBalance)} → {formatUsd(tx.newBalance)} · Ref: {tx.opRef || tx.id}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    {isPeerTransfer && (
                      <button
                        type="button"
                        onClick={() => openTransferReceiptFromTx(tx)}
                        className="min-h-[34px] px-2.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-[#AB9FF2] text-[11px] font-semibold flex items-center gap-1 whitespace-nowrap transition-colors"
                      >
                        <Receipt className="w-3.5 h-3.5" />
                        <span>Receipt</span>
                      </button>
                    )}
                    <div className="text-right">
                      <div
                        className={`text-sm font-bold font-mono-tabular ${
                          tx.type === 'trade_close'
                            ? tx.amount >= 0
                              ? 'text-[#22C55E]'
                              : 'text-[#EF4444]'
                            : positive
                              ? 'text-[#22C55E]'
                              : 'text-zinc-200'
                        }`}
                      >
                        {tx.type === 'trade_close' || tx.type === 'admin_credit'
                          ? formatSignedUsd(tx.amount)
                          : formatUsd(tx.amount)}
                      </div>
                      <div className="text-[11px] text-zinc-500 capitalize">{tx.status}</div>
                    </div>
                  </div>
                </div>
              );
            })}
            {transactions.length === 0 && (
              <div className="p-6 text-center text-xs text-zinc-500">No transactions yet.</div>
            )}
          </div>
        </div>
      </div>

      <TransferReceiptModal
        receipt={activeReceipt}
        onClose={() => setActiveReceipt(null)}
      />
    </div>
  );
};
