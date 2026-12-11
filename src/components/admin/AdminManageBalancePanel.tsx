import React, { useMemo, useRef, useState } from 'react';
import { CheckCircle2, DollarSign, Loader2, ShieldCheck, Wallet } from 'lucide-react';
import { UserAvatar } from '../Avatar';
import { useToast } from '../Toast';
import {
  adminCreditUserBalance,
  adminLookupUserRecord,
  type AdminCreditResult,
} from '../../lib/actions/adminActions';
import { formatDateTime, formatUsd } from '../../lib/format';
import type { UserProfile, UserWallet } from '../../types';
import { AdminUserSearchSelector } from './AdminUserSearchSelector';

interface AdminManageBalancePanelProps {
  users: UserProfile[];
  walletsByUid: Record<string, UserWallet | null>;
  onWalletUpdated: (uid: string, wallet: UserWallet | null) => void;
  onUserDiscovered: (user: UserProfile, wallet: UserWallet | null) => void;
}

function makeClientRequestId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return `${Date.now().toString(36)}_${rand}`;
}

export const AdminManageBalancePanel: React.FC<AdminManageBalancePanelProps> = ({
  users,
  walletsByUid,
  onWalletUpdated,
  onUserDiscovered,
}) => {
  const { showToast } = useToast();
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [loadingWallet, setLoadingWallet] = useState(false);
  const [amountInput, setAmountInput] = useState('');
  const [reasonInput, setReasonInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<
    (AdminCreditResult & { completedAtMs: number }) | null
  >(null);

  const inFlightRef = useRef(false);
  const pendingRequestIdRef = useRef<string>(makeClientRequestId());

  const selectedUser = useMemo(
    () => (selectedUid ? users.find((u) => u.uid === selectedUid) || null : null),
    [users, selectedUid]
  );

  const selectedWallet = selectedUid ? walletsByUid[selectedUid] ?? null : null;

  const parsedAmount = useMemo(() => {
    const n = Number(amountInput);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Number(n.toFixed(2));
  }, [amountInput]);

  const currentMain = Number(selectedWallet?.mainBalance ?? 0);
  const projectedMain = Number((currentMain + parsedAmount).toFixed(2));

  const rotateRequestKey = () => {
    pendingRequestIdRef.current = makeClientRequestId();
  };

  const handleSelectUser = async (u: UserProfile) => {
    setSelectedUid(u.uid);
    rotateRequestKey();
    setLoadingWallet(true);
    try {
      const fresh = await adminLookupUserRecord(u.uid);
      if (fresh) {
        onWalletUpdated(u.uid, fresh.wallet);
      }
    } finally {
      setLoadingWallet(false);
    }
  };

  const handleCreditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlightRef.current || busy) return;
    if (!selectedUser) {
      showToast('Select a user account first.', 'error');
      return;
    }
    const amt = Number(amountInput);
    if (!Number.isFinite(amt) || amt <= 0) {
      showToast('Enter a valid USD credit amount greater than $0.00.', 'error');
      return;
    }

    inFlightRef.current = true;
    setBusy(true);
    try {
      const result = await adminCreditUserBalance({
        targetUid: selectedUser.uid,
        amount: amt,
        reason: reasonInput.trim(),
        requestId: pendingRequestIdRef.current,
      });

      const refreshed = await adminLookupUserRecord(selectedUser.uid);
      if (refreshed) {
        onWalletUpdated(selectedUser.uid, refreshed.wallet);
      } else if (selectedWallet) {
        onWalletUpdated(selectedUser.uid, {
          ...selectedWallet,
          mainBalance: result.newBalance,
        });
      }

      setLastReceipt({ ...result, completedAtMs: Date.now() });
      setAmountInput('');
      setReasonInput('');
      rotateRequestKey();
      showToast(
        `Added ${formatUsd(result.amount)} to @${result.targetUsername}'s Main Balance (Ref: ${result.txId}).`,
        'success'
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to process admin balance credit.',
        'error'
      );
    } finally {
      setBusy(false);
      inFlightRef.current = false;
    }
  };

  return (
    <div className="space-y-5">
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Wallet className="w-5 h-5 text-[#AB9FF2]" />
            <h2 className="text-lg font-bold tracking-tight text-white">Manage User Balance</h2>
          </div>
          <p className="text-xs text-zinc-400">
            Manually add USD funds directly to a user&apos;s Main Balance. Every adjustment is logged in transaction history as Admin Credit.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-[#AB9FF2]/15 border border-[#AB9FF2]/30 text-[#AB9FF2] text-xs font-semibold">
          <ShieldCheck className="w-3.5 h-3.5" />
          Admin Credit Ledger
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <div className="lg:col-span-2">
          <AdminUserSearchSelector
            users={users}
            walletsByUid={walletsByUid}
            selectedUid={selectedUid}
            onSelectUser={(u) => void handleSelectUser(u)}
            onUserDiscovered={onUserDiscovered}
            title="Select User Account"
          />
        </div>

        <div className="lg:col-span-3 space-y-4">
          <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-5">
            {!selectedUser ? (
              <div className="py-16 text-center space-y-2">
                <DollarSign className="w-8 h-8 text-zinc-500 mx-auto" />
                <div className="text-sm font-semibold text-zinc-300">
                  No user selected
                </div>
                <p className="text-xs text-zinc-500 max-w-sm mx-auto">
                  Search by username, email, or user ID on the left to inspect account balances and credit USD to Main Balance.
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#23232F]">
                  <div className="flex items-center gap-3 min-w-0">
                    <UserAvatar
                      src={selectedUser.avatar}
                      name={selectedUser.displayName || selectedUser.username}
                      color="#AB9FF2"
                    />
                    <div className="min-w-0">
                      <div className="font-bold text-white truncate">
                        @{selectedUser.username}
                        {selectedUser.displayName &&
                          selectedUser.displayName !== selectedUser.username && (
                            <span className="text-xs font-normal text-zinc-400 ml-2">
                              ({selectedUser.displayName})
                            </span>
                          )}
                      </div>
                      {selectedWallet?.email && (
                        <div className="text-xs text-zinc-300 truncate">
                          {selectedWallet.email}
                        </div>
                      )}
                      <div className="text-[11px] font-mono-tabular text-zinc-500 truncate">
                        UID: {selectedUser.uid}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-1 rounded-lg bg-[#1C1C26] border border-[#2C2C3D] text-[11px] font-semibold uppercase text-[#AB9FF2]">
                      {selectedUser.role}
                    </span>
                    <span
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
                        selectedUser.banned
                          ? 'bg-red-500/15 text-red-400'
                          : selectedUser.frozen
                            ? 'bg-amber-500/15 text-amber-300'
                            : 'bg-[#22C55E]/15 text-[#22C55E]'
                      }`}
                    >
                      {selectedUser.banned ? 'Banned' : selectedUser.frozen ? 'Frozen' : 'Active'}
                    </span>
                  </div>
                </div>

                {/* Current Balances */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="rounded-2xl bg-[#1C1C26] border border-[#AB9FF2]/30 p-3">
                    <div className="text-[11px] text-zinc-400">Current Main Balance</div>
                    <div className="text-lg font-bold font-mono-tabular text-white mt-0.5">
                      {loadingWallet ? '...' : formatUsd(currentMain)}
                    </div>
                  </div>
                  <div className="rounded-2xl bg-[#1C1C26] p-3">
                    <div className="text-[11px] text-zinc-400">Trade Profit</div>
                    <div className="text-base font-bold font-mono-tabular text-[#22C55E] mt-0.5">
                      {loadingWallet ? '...' : formatUsd(selectedWallet?.tradeProfitBalance ?? 0)}
                    </div>
                  </div>
                  <div className="rounded-2xl bg-[#1C1C26] p-3">
                    <div className="text-[11px] text-zinc-400">Total Deposited</div>
                    <div className="text-base font-bold font-mono-tabular text-zinc-200 mt-0.5">
                      {loadingWallet ? '...' : formatUsd(selectedWallet?.totalDeposited ?? 0)}
                    </div>
                  </div>
                  <div className="rounded-2xl bg-[#1C1C26] p-3">
                    <div className="text-[11px] text-zinc-400">Total Withdrawn</div>
                    <div className="text-base font-bold font-mono-tabular text-zinc-200 mt-0.5">
                      {loadingWallet ? '...' : formatUsd(selectedWallet?.totalWithdrawn ?? 0)}
                    </div>
                  </div>
                </div>

                {/* Manual Balance Credit Form */}
                <form
                  onSubmit={(e) => void handleCreditSubmit(e)}
                  className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-semibold text-white">
                      <DollarSign className="w-4 h-4 text-[#22C55E]" />
                      <span>Add USD to Main Balance</span>
                    </div>
                    <span className="text-[11px] text-zinc-400">
                      Adds to existing balance (never replaces)
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs text-zinc-400">Amount (USD)</label>
                      <input
                        type="number"
                        step="0.01"
                        min={0.01}
                        max={10000000}
                        required
                        value={amountInput}
                        onChange={(e) => {
                          setAmountInput(e.target.value);
                          rotateRequestKey();
                        }}
                        placeholder="e.g. 10.00"
                        className="w-full min-h-[44px] mt-1 rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
                      />
                    </div>
                    <div>
                      <label className="text-xs text-zinc-400">Reason / Admin Note (Optional)</label>
                      <input
                        type="text"
                        maxLength={200}
                        value={reasonInput}
                        onChange={(e) => {
                          setReasonInput(e.target.value);
                          rotateRequestKey();
                        }}
                        placeholder="e.g. Support compensation"
                        className="w-full min-h-[44px] mt-1 rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
                      />
                    </div>
                  </div>

                  <div className="rounded-xl bg-[#14141B] border border-[#23232F] p-3 grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <div className="text-zinc-500">Previous Balance</div>
                      <div className="font-mono-tabular font-semibold text-zinc-200 mt-0.5">
                        {formatUsd(currentMain)}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-500">Admin Credit</div>
                      <div className="font-mono-tabular font-semibold text-[#22C55E] mt-0.5">
                        +{formatUsd(parsedAmount)}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-500">New Main Balance</div>
                      <div className="font-mono-tabular font-bold text-white mt-0.5">
                        {formatUsd(projectedMain)}
                      </div>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={busy || loadingWallet || parsedAmount <= 0}
                    className="w-full sm:w-auto min-h-[44px] px-6 rounded-xl bg-[#22C55E] hover:bg-[#1EB355] text-[#0B0B0F] font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    {busy ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Adding Balance...</span>
                      </>
                    ) : (
                      <>
                        <DollarSign className="w-4 h-4" />
                        <span>Add Balance</span>
                      </>
                    )}
                  </button>
                </form>
              </>
            )}
          </div>

          {lastReceipt && (
            <div className="rounded-3xl bg-[#14141B] border border-[#22C55E]/40 p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold text-[#22C55E]">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Admin Credit Recorded</span>
                </div>
                <span className="text-[11px] font-mono-tabular text-zinc-400">
                  {formatDateTime(lastReceipt.completedAtMs)}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs pt-1">
                <div>
                  <span className="text-zinc-500 block">Recipient</span>
                  <span className="font-semibold text-white">@{lastReceipt.targetUsername}</span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Previous → New</span>
                  <span className="font-mono-tabular text-white">
                    {formatUsd(lastReceipt.previousBalance)} → {formatUsd(lastReceipt.newBalance)}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Amount Added</span>
                  <span className="font-mono-tabular font-bold text-[#22C55E]">
                    +{formatUsd(lastReceipt.amount)}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Transaction Ref</span>
                  <span className="font-mono-tabular text-zinc-300 break-all">
                    {lastReceipt.txId}
                  </span>
                </div>
              </div>
              <div className="text-[11px] text-zinc-400">
                Processed by Admin <span className="text-zinc-200 font-semibold">@{lastReceipt.adminUsername}</span>
                {lastReceipt.reason ? ` · Note: ${lastReceipt.reason}` : ''}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
