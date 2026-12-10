import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  Check,
  Copy,
  Search,
  Wallet,
} from 'lucide-react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { useSearchParams } from 'react-router-dom';
import { SkeletonBox } from '../components/Skeleton';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import {
  lookupRecipient,
  moveProfitBalance,
  requestDeposit,
  requestWithdrawal,
  transferUser,
} from '../lib/actions/walletActions';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatDateTime, formatSignedUsd, formatUsd } from '../lib/format';
import type { DepositRequest, TransactionRecord, WithdrawalRequest } from '../types';

type WalletTab = 'overview' | 'deposit' | 'withdraw' | 'transfer' | 'profit';

export const WalletPage: React.FC = () => {
  const { user, wallet, walletLoading, settings } = useAuth();
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const activeTab = (searchParams.get('tab') as WalletTab) || 'overview';
  const setTab = (tab: WalletTab) => setSearchParams(tab === 'overview' ? {} : { tab });

  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [deposits, setDeposits] = useState<DepositRequest[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRequest[]>([]);

  // Virtual top-up form
  const [depAmount, setDepAmount] = useState('100');
  const [depNote, setDepNote] = useState('');
  const [copiedAddr, setCopiedAddr] = useState(false);

  // Withdraw form (virtual payout channels only)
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

  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!user) return;
    const unsubTx = onSnapshot(
      query(collection(db, 'transactions'), where('uid', '==', user.uid), orderBy('createdAt', 'desc'), limit(25)),
      (snap) => setTransactions(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<TransactionRecord, 'id'>) }))),
      (err) => handleFirestoreError(err, OperationType.LIST, 'transactions/wallet')
    );
    const unsubDep = onSnapshot(
      query(collection(db, 'deposits'), where('uid', '==', user.uid), orderBy('createdAt', 'desc'), limit(15)),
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
  const profitBalance = Number(wallet?.tradeProfitBalance ?? 0);
  const swapFeePct = Number(settings.swapFeePct ?? 5);

  const swapCalculations = useMemo(() => {
    const amt = Math.max(0, Number(profitAmt) || 0);
    const fee = profitDirection === 'profit_to_main' ? Number(((amt * swapFeePct) / 100).toFixed(2)) : 0;
    const netMainDelta = profitDirection === 'profit_to_main' ? Number((amt - fee).toFixed(2)) : -amt;
    const insufficientFee = profitDirection === 'profit_to_main' && amt >= 1 && mainBalance < fee;
    const insufficientSource =
      profitDirection === 'profit_to_main' ? amt > profitBalance : amt > mainBalance;
    return { amt, fee, netMainDelta, insufficientFee, insufficientSource };
  }, [profitAmt, profitDirection, swapFeePct, mainBalance, profitBalance]);

  const handleCopyRef = async () => {
    try {
      await navigator.clipboard.writeText(settings.depositAddress);
      setCopiedAddr(true);
      showToast('Funding reference copied', 'success');
      setTimeout(() => setCopiedAddr(false), 2000);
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
    setBusy(true);
    try {
      await requestDeposit({
        amount: amt,
        network: settings.depositNetwork,
        txNote: depNote,
      });
      showToast('Deposit request submitted and awaiting admin approval.', 'success');
      setDepNote('');
      setTab('overview');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to submit deposit request.', 'error');
    } finally {
      setBusy(false);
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

  const handleProfitMove = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(profitAmt);
    if (!Number.isFinite(amt) || amt < 1) {
      showToast('Minimum swap amount is $1.00.', 'error');
      return;
    }
    if (swapCalculations.insufficientFee) {
      showToast('Add funds to your main balance to cover the swap fee', 'error');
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
          ? `Swapped $${res.amount.toFixed(2)} to Main Balance ($${res.fee.toFixed(2)} fee deducted from Main).`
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

  return (
    <div className="max-w-5xl mx-auto p-4 lg:p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Wallet</h1>
          <p className="text-sm text-zinc-400">
            Balances, deposits, withdrawals, swaps &amp; instant peer transfers
          </p>
        </div>
      </div>

      {/* Balances */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Main Balance (Trading &amp; Swap Fees)</span>
            <Wallet className="w-4 h-4 text-[#AB9FF2]" />
          </div>
          {walletLoading ? (
            <SkeletonBox className="h-9 w-36" />
          ) : (
            <div className="text-3xl font-bold font-mono-tabular text-white">
              {formatUsd(mainBalance)}
            </div>
          )}
          <div className="text-xs text-zinc-500">
            Deposits {formatUsd(wallet?.totalDeposited ?? 0)} · Withdrawals {formatUsd(wallet?.totalWithdrawn ?? 0)}
          </div>
        </div>

        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Trade Profit Balance</span>
            <ArrowLeftRight className="w-4 h-4 text-[#22C55E]" />
          </div>
          {walletLoading ? (
            <SkeletonBox className="h-9 w-36" />
          ) : (
            <div
              className={`text-3xl font-bold font-mono-tabular ${
                profitBalance >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
              }`}
            >
              {formatUsd(profitBalance)}
            </div>
          )}
          <div className="text-xs text-zinc-500">
            Settled P&amp;L · Cannot open trades directly (swap to Main Balance)
          </div>
        </div>
      </div>

      {/* Tab Switcher */}
      <div className="flex items-center gap-2 scroll-x-fade pb-1">
        {[
          { id: 'overview', label: 'Overview', icon: Wallet },
          { id: 'deposit', label: 'Deposit', icon: ArrowDownToLine },
          { id: 'withdraw', label: 'Withdraw', icon: ArrowUpFromLine },
          { id: 'transfer', label: 'Send to User', icon: ArrowLeftRight },
          { id: 'profit', label: 'Swap Balances', icon: ArrowLeftRight },
        ].map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as WalletTab)}
              className={`min-h-[42px] px-4 rounded-2xl text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors ${
                active
                  ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                  : 'bg-[#14141B] border border-[#23232F] text-zinc-300 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* Deposit View */}
      {activeTab === 'deposit' && (
        <form
          onSubmit={handleSubmitDeposit}
          className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 space-y-5"
        >
          <div>
            <h2 className="text-lg font-bold">Request Deposit</h2>
            <p className="text-xs text-zinc-400">
              Limits: {formatUsd(settings.minDeposit)} – {formatUsd(settings.maxDeposit)} · Deposits are credited to Main Balance upon confirmation
            </p>
          </div>

          <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-2">
            <div className="text-xs text-zinc-400">
              Funding Channel: <span className="text-white font-semibold">{settings.depositNetwork}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <code className="text-xs sm:text-sm font-mono-tabular text-[#AB9FF2] break-all">
                {settings.depositAddress}
              </code>
              <button
                type="button"
                onClick={() => void handleCopyRef()}
                className="min-h-[38px] px-3 rounded-xl bg-[#23232F] hover:bg-[#2F2F40] text-white text-xs font-semibold flex items-center gap-1.5 shrink-0"
              >
                {copiedAddr ? <Check className="w-3.5 h-3.5 text-[#22C55E]" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedAddr ? 'Copied' : 'Copy Ref'}</span>
              </button>
            </div>
            <p className="text-[11px] text-zinc-400">
              Include your username or transaction reference so your deposit can be matched promptly.
            </p>
          </div>

          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-zinc-400">Deposit Amount (USD)</span>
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
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-zinc-400">Request Note / Reference (optional)</span>
                <input
                  type="text"
                  value={depNote}
                  onChange={(e) => setDepNote(e.target.value)}
                  placeholder="e.g. Session credit refill"
                  className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white focus:outline-none focus:border-[#AB9FF2]"
                />
              </label>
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
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm disabled:opacity-60"
          >
            {busy ? 'Submitting...' : 'Request Deposit'}
          </button>
        </form>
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
                <option value="Desk Payout">Desk Payout</option>
                <option value="Desk Settlement">Desk Settlement</option>
                <option value="Desk Ledger Reference">Desk Ledger Reference</option>
              </select>
            </label>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-zinc-400">Payout Reference / Label</span>
            <input
              type="text"
              value={wdAddress}
              onChange={(e) => setWdAddress(e.target.value)}
              placeholder="e.g. Desk Settlement #01"
              className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-white focus:outline-none focus:border-[#AB9FF2]"
              required
            />
          </label>

          <div className="rounded-2xl bg-[#1C1C26] px-4 py-3 text-xs text-zinc-300 flex flex-wrap items-center justify-between gap-2">
            <span>Total hold on submit (amount + fee)</span>
            <span className="font-mono-tabular font-bold text-white">
              {formatUsd((Number(wdAmount) || 0) + settings.withdrawalFee)}
            </span>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm disabled:opacity-60"
          >
            {busy ? 'Processing...' : 'Submit Withdrawal'}
          </button>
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
              Swapping from Trade Profit Balance to Main Balance carries a {swapFeePct}% swap fee deducted from Main Balance at swap time.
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
            <div className="flex justify-between">
              <span className="text-zinc-400">
                Swap Fee ({profitDirection === 'profit_to_main' ? `${swapFeePct}%` : '0%'})
              </span>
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

          {swapCalculations.insufficientFee && (
            <div className="rounded-2xl bg-red-500/10 border border-red-500/30 p-3.5 text-xs text-red-200 flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-[#EF4444] shrink-0" />
                <span>Add funds to your main balance to cover the swap fee</span>
              </span>
              <button
                type="button"
                onClick={() => setTab('deposit')}
                className="px-3 py-1.5 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-xs shrink-0"
              >
                Go to Deposit
              </button>
            </div>
          )}

          {swapCalculations.insufficientSource && !swapCalculations.insufficientFee && (
            <div className="rounded-2xl bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-200">
              Insufficient {profitDirection === 'profit_to_main' ? 'Trade Profit Balance' : 'Main Balance'} for this swap amount.
            </div>
          )}

          <button
            type="submit"
            disabled={
              busy ||
              swapCalculations.amt < 1 ||
              swapCalculations.insufficientFee ||
              swapCalculations.insufficientSource
            }
            className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {busy
              ? 'Swapping...'
              : profitDirection === 'profit_to_main'
                ? `Confirm Swap (Fee ${formatUsd(swapCalculations.fee)})`
                : 'Confirm Transfer'}
          </button>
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
              .map((item) => (
                <div key={`${item.kind}_${item.id}`} className="p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white">
                      {item.kind} · <span className="font-mono-tabular">{formatUsd(item.amount)}</span>
                    </div>
                    <div className="text-xs text-zinc-400 truncate">
                      {item.network} · {formatDateTime(item.createdAt)}
                    </div>
                  </div>
                  <span
                    className={`text-xs font-semibold capitalize ${
                      item.status === 'approved'
                        ? 'text-[#22C55E]'
                        : item.status === 'rejected'
                          ? 'text-[#EF4444]'
                          : 'text-amber-400'
                    }`}
                  >
                    {item.status}
                  </span>
                </div>
              ))}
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
                ['deposit', 'transfer_in', 'bonus', 'referral', 'referral_bonus'].includes(tx.type) ||
                (tx.amount > 0 && tx.type === 'trade_close');
              return (
                <div key={tx.id} className="p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-white truncate">{tx.note || tx.type}</div>
                    <div className="text-xs text-zinc-500">
                      {tx.type.replace('_', ' ')} · {formatDateTime(tx.createdAt)}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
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
                      {tx.type === 'trade_close' ? formatSignedUsd(tx.amount) : formatUsd(tx.amount)}
                    </div>
                    <div className="text-[11px] text-zinc-500 capitalize">{tx.status}</div>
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

    </div>
  );
};
