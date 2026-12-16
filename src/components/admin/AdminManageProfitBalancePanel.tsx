import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Equal,
  Loader2,
  Minus,
  Plus,
  ShieldCheck,
  TrendingUp,
  X,
} from 'lucide-react';
import { UserAvatar } from '../Avatar';
import { useToast } from '../Toast';
import {
  adminAdjustTradeProfitBalance,
  adminLookupUserRecord,
  type AdminProfitAdjustMode,
  type AdminProfitAdjustResult,
} from '../../lib/actions/adminActions';
import { formatDateTime, formatSignedUsd, formatUsd } from '../../lib/format';
import { useBodyScrollLock } from '../../lib/useBodyScrollLock';
import type { UserProfile, UserWallet } from '../../types';
import { AdminUserSearchSelector } from './AdminUserSearchSelector';

interface AdminManageProfitBalancePanelProps {
  users: UserProfile[];
  walletsByUid: Record<string, UserWallet | null>;
  onWalletUpdated: (uid: string, wallet: UserWallet | null) => void;
  onUserDiscovered: (user: UserProfile, wallet: UserWallet | null) => void;
  onOpenTradeSettings?: () => void;
}

function makeClientRequestId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return `${Date.now().toString(36)}_${rand}`;
}

interface PendingConfirmation {
  targetUid: string;
  targetUsername: string;
  targetEmail: string;
  mode: AdminProfitAdjustMode;
  requestedAmount: number;
  previousBalance: number;
  newBalance: number;
  delta: number;
  mainBalance: number;
  reason: string;
}

export const AdminManageProfitBalancePanel: React.FC<AdminManageProfitBalancePanelProps> = ({
  users,
  walletsByUid,
  onWalletUpdated,
  onUserDiscovered,
  onOpenTradeSettings,
}) => {
  const { showToast } = useToast();
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [loadingWallet, setLoadingWallet] = useState(false);
  const [mode, setMode] = useState<AdminProfitAdjustMode>('add');
  const [amountInput, setAmountInput] = useState('');
  const [reasonInput, setReasonInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);
  const [lastReceipt, setLastReceipt] = useState<
    (AdminProfitAdjustResult & { completedAtMs: number }) | null
  >(null);

  useBodyScrollLock(pendingConfirm !== null);

  const inFlightRef = useRef(false);
  const pendingRequestIdRef = useRef<string>(makeClientRequestId());

  const selectedUser = useMemo(
    () => (selectedUid ? users.find((u) => u.uid === selectedUid) || null : null),
    [users, selectedUid]
  );

  const selectedWallet = selectedUid ? walletsByUid[selectedUid] ?? null : null;

  const currentMain = Number(Number(selectedWallet?.mainBalance ?? 0).toFixed(2));
  const currentProfit = Number(Number(selectedWallet?.tradeProfitBalance ?? 0).toFixed(2));

  const parsedInput = useMemo(() => {
    const trimmed = amountInput.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return null;
    return Number(n.toFixed(2));
  }, [amountInput]);

  const preview = useMemo(() => {
    if (parsedInput === null) {
      return {
        valid: false,
        error: '',
        newBalance: currentProfit,
        delta: 0,
      };
    }

    if (mode === 'add') {
      if (parsedInput <= 0) {
        return {
          valid: false,
          error: 'Amount to add must be greater than $0.00.',
          newBalance: currentProfit,
          delta: 0,
        };
      }
      const next = Number((currentProfit + parsedInput).toFixed(2));
      return {
        valid: next <= 100000000,
        error: next > 100000000 ? 'Result exceeds $100,000,000.00 limit.' : '',
        newBalance: next,
        delta: parsedInput,
      };
    }

    if (mode === 'subtract') {
      if (parsedInput <= 0) {
        return {
          valid: false,
          error: 'Amount to subtract must be greater than $0.00.',
          newBalance: currentProfit,
          delta: 0,
        };
      }
      if (parsedInput > currentProfit) {
        return {
          valid: false,
          error: `Cannot subtract ${formatUsd(parsedInput)} from ${formatUsd(currentProfit)}.`,
          newBalance: currentProfit,
          delta: 0,
        };
      }
      const next = Number((currentProfit - parsedInput).toFixed(2));
      return {
        valid: true,
        error: '',
        newBalance: next,
        delta: -parsedInput,
      };
    }

    // mode === 'set'
    if (parsedInput < 0 || parsedInput > 100000000) {
      return {
        valid: false,
        error: 'Target balance must be between $0.00 and $100,000,000.00.',
        newBalance: currentProfit,
        delta: 0,
      };
    }
    if (parsedInput === currentProfit) {
      return {
        valid: false,
        error: 'Enter a balance different from the current Trade Profit Balance.',
        newBalance: currentProfit,
        delta: 0,
      };
    }
    return {
      valid: true,
      error: '',
      newBalance: parsedInput,
      delta: Number((parsedInput - currentProfit).toFixed(2)),
    };
  }, [parsedInput, mode, currentProfit]);

  const rotateRequestKey = () => {
    pendingRequestIdRef.current = makeClientRequestId();
  };

  const handleSelectUser = async (u: UserProfile) => {
    setSelectedUid(u.uid);
    setPendingConfirm(null);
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

  const handleOpenConfirmation = (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlightRef.current || busy || loadingWallet) return;
    if (!selectedUser) {
      showToast('Select a user account first.', 'error');
      return;
    }
    if (parsedInput === null || !preview.valid) {
      showToast(preview.error || 'Enter a valid USD amount.', 'error');
      return;
    }

    rotateRequestKey();
    setPendingConfirm({
      targetUid: selectedUser.uid,
      targetUsername: selectedUser.username,
      targetEmail: selectedWallet?.email || '',
      mode,
      requestedAmount: parsedInput,
      previousBalance: currentProfit,
      newBalance: preview.newBalance,
      delta: preview.delta,
      mainBalance: currentMain,
      reason: reasonInput.trim(),
    });
  };

  const handleConfirmSubmit = async () => {
    if (!pendingConfirm || inFlightRef.current || busy) return;

    inFlightRef.current = true;
    setBusy(true);
    try {
      const result = await adminAdjustTradeProfitBalance({
        targetUid: pendingConfirm.targetUid,
        mode: pendingConfirm.mode,
        amount: pendingConfirm.requestedAmount,
        reason: pendingConfirm.reason,
        requestId: pendingRequestIdRef.current,
      });

      const refreshed = await adminLookupUserRecord(pendingConfirm.targetUid);
      if (refreshed) {
        onWalletUpdated(pendingConfirm.targetUid, refreshed.wallet);
      } else if (selectedWallet) {
        onWalletUpdated(pendingConfirm.targetUid, {
          ...selectedWallet,
          tradeProfitBalance: result.newBalance,
        });
      }

      setLastReceipt({ ...result, completedAtMs: Date.now() });
      setPendingConfirm(null);
      setAmountInput('');
      setReasonInput('');
      rotateRequestKey();
      showToast(
        `Updated @${result.targetUsername}'s Trade Account USD figure (${formatSignedUsd(result.delta)} → ${formatUsd(result.newBalance)}).`,
        'success'
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to update Trade Account figure.',
        'error'
      );
    } finally {
      setBusy(false);
      inFlightRef.current = false;
    }
  };

  const modeLabel = (m: AdminProfitAdjustMode) =>
    m === 'add' ? 'Add to Trade Account' : m === 'subtract' ? 'Subtract from Trade Account' : 'Set Exact Trade Figure';

  return (
    <div className="space-y-5">
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-5 h-5 text-[#22C55E]" />
            <h2 className="text-lg font-bold tracking-tight text-white">
              Manage Trade Account Balance (USD Figure)
            </h2>
          </div>
          <p className="text-xs text-zinc-400">
            Add, subtract, or set the Trade Account USD figure for any user without modifying their Main Balance.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onOpenTradeSettings && (
            <button
              type="button"
              onClick={onOpenTradeSettings}
              className="min-h-[34px] px-3 rounded-xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] text-xs font-bold"
            >
              Change Trade Account SOL Address &rarr;
            </button>
          )}
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-[#22C55E]/15 border border-[#22C55E]/30 text-[#22C55E] text-xs font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" />
            Trade Account Ledger
          </span>
        </div>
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
                <TrendingUp className="w-8 h-8 text-zinc-500 mx-auto" />
                <div className="text-sm font-semibold text-zinc-300">No user selected</div>
                <p className="text-xs text-zinc-500 max-w-sm mx-auto">
                  Search by username, email, or user ID on the left to inspect account balances and adjust Trade Profit Balance.
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#23232F]">
                  <div className="flex items-center gap-3 min-w-0">
                    <UserAvatar
                      src={selectedUser.avatar}
                      name={selectedUser.displayName || selectedUser.username}
                      color="#22C55E"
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
                        <div className="text-xs text-zinc-300 truncate">{selectedWallet.email}</div>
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
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="rounded-2xl bg-[#1C1C26] border border-[#22C55E]/40 p-3.5">
                    <div className="text-[11px] text-zinc-400">Current Trade Profit Balance</div>
                    <div className="text-xl font-bold font-mono-tabular text-[#22C55E] mt-0.5">
                      {loadingWallet ? '...' : formatUsd(currentProfit)}
                    </div>
                    <div className="text-[10px] text-zinc-500 mt-0.5">Target balance for this tool</div>
                  </div>
                  <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3.5">
                    <div className="text-[11px] text-zinc-400">Main Balance (Unchanged)</div>
                    <div className="text-lg font-bold font-mono-tabular text-white mt-0.5">
                      {loadingWallet ? '...' : formatUsd(currentMain)}
                    </div>
                    <div className="text-[10px] text-zinc-500 mt-0.5">Protected — never modified here</div>
                  </div>
                  <div className="rounded-2xl bg-[#1C1C26] p-3.5">
                    <div className="text-[11px] text-zinc-400">Lifetime Deposits / Withdraws</div>
                    <div className="text-sm font-bold font-mono-tabular text-zinc-200 mt-1">
                      {loadingWallet
                        ? '...'
                        : `${formatUsd(selectedWallet?.totalDeposited ?? 0)} / ${formatUsd(selectedWallet?.totalWithdrawn ?? 0)}`}
                    </div>
                    <div className="text-[10px] text-zinc-500 mt-0.5">Account reference</div>
                  </div>
                </div>

                {/* Edit Trade Profit Balance Form */}
                <form
                  onSubmit={handleOpenConfirmation}
                  className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-semibold text-white">Adjustment Action</div>
                    <span className="text-[11px] text-zinc-400">
                      Main Balance stays untouched
                    </span>
                  </div>

                  {/* Mode Selector */}
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setMode('add');
                        rotateRequestKey();
                      }}
                      className={`min-h-[42px] px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 border transition-colors ${
                        mode === 'add'
                          ? 'bg-[#22C55E] text-[#0B0B0F] border-[#22C55E]'
                          : 'bg-[#14141B] border-[#2C2C3D] text-zinc-300 hover:text-white'
                      }`}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMode('subtract');
                        rotateRequestKey();
                      }}
                      className={`min-h-[42px] px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 border transition-colors ${
                        mode === 'subtract'
                          ? 'bg-[#EF4444] text-white border-[#EF4444]'
                          : 'bg-[#14141B] border-[#2C2C3D] text-zinc-300 hover:text-white'
                      }`}
                    >
                      <Minus className="w-3.5 h-3.5" />
                      <span>Subtract</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMode('set');
                        rotateRequestKey();
                      }}
                      className={`min-h-[42px] px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 border transition-colors ${
                        mode === 'set'
                          ? 'bg-[#AB9FF2] text-[#0B0B0F] border-[#AB9FF2]'
                          : 'bg-[#14141B] border-[#2C2C3D] text-zinc-300 hover:text-white'
                      }`}
                    >
                      <Equal className="w-3.5 h-3.5" />
                      <span>Set Balance</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs text-zinc-400">
                        {mode === 'add'
                          ? 'Amount to Add (USD)'
                          : mode === 'subtract'
                            ? 'Amount to Subtract (USD)'
                            : 'New Exact Trade Profit Balance (USD)'}
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min={mode === 'set' ? 0 : 0.01}
                        max={mode === 'set' ? 100000000 : 10000000}
                        required
                        value={amountInput}
                        onChange={(e) => {
                          setAmountInput(e.target.value);
                          rotateRequestKey();
                        }}
                        placeholder={mode === 'set' ? 'e.g. 500.00' : 'e.g. 500.00'}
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
                        placeholder="e.g. Trade profit correction"
                        className="w-full min-h-[44px] mt-1 rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
                      />
                    </div>
                  </div>

                  {preview.error && (
                    <div className="rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/30 px-3 py-2 text-xs text-red-300">
                      {preview.error}
                    </div>
                  )}

                  {/* Live Balance Impact Preview */}
                  <div className="rounded-xl bg-[#14141B] border border-[#23232F] p-3 grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <div className="text-zinc-500">Previous Profit</div>
                      <div className="font-mono-tabular font-semibold text-zinc-200 mt-0.5">
                        {formatUsd(currentProfit)}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-500">Net Change</div>
                      <div
                        className={`font-mono-tabular font-semibold mt-0.5 ${
                          preview.delta > 0
                            ? 'text-[#22C55E]'
                            : preview.delta < 0
                              ? 'text-[#EF4444]'
                              : 'text-zinc-400'
                        }`}
                      >
                        {formatSignedUsd(preview.delta)}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-500">New Trade Profit</div>
                      <div className="font-mono-tabular font-bold text-white mt-0.5">
                        {formatUsd(preview.newBalance)}
                      </div>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={busy || loadingWallet || !preview.valid}
                    className={`w-full sm:w-auto min-h-[44px] px-6 rounded-xl font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed transition-colors ${
                      mode === 'subtract'
                        ? 'bg-[#EF4444] hover:bg-[#DC2626] text-white'
                        : mode === 'set'
                          ? 'bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F]'
                          : 'bg-[#22C55E] hover:bg-[#1EB355] text-[#0B0B0F]'
                    }`}
                  >
                    <TrendingUp className="w-4 h-4" />
                    <span>Review &amp; Confirm Adjustment</span>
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
                  <span>Trade Profit Adjustment Recorded</span>
                </div>
                <span className="text-[11px] font-mono-tabular text-zinc-400">
                  {formatDateTime(lastReceipt.completedAtMs)}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs pt-1">
                <div>
                  <span className="text-zinc-500 block">Account</span>
                  <span className="font-semibold text-white">@{lastReceipt.targetUsername}</span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Previous → New Profit</span>
                  <span className="font-mono-tabular text-white">
                    {formatUsd(lastReceipt.previousBalance)} → {formatUsd(lastReceipt.newBalance)}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Adjustment</span>
                  <span
                    className={`font-mono-tabular font-bold ${
                      lastReceipt.delta >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                    }`}
                  >
                    {formatSignedUsd(lastReceipt.delta)}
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
                Processed by Admin{' '}
                <span className="text-zinc-200 font-semibold">@{lastReceipt.adminUsername}</span>
                {' · '}Main Balance unchanged ({formatUsd(lastReceipt.mainBalance)})
                {lastReceipt.reason ? ` · Reason: ${lastReceipt.reason}` : ''}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Confirmation Modal */}
      {pendingConfirm && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-profit-adjust-title"
        >
          <div className="w-full max-w-md rounded-3xl bg-[#14141B] border border-[#2C2C3D] p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-2xl bg-[#AB9FF2]/15 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5 text-[#AB9FF2]" />
                </div>
                <div>
                  <h3 id="confirm-profit-adjust-title" className="text-base font-bold text-white">
                    Confirm Trade Profit Adjustment
                  </h3>
                  <p className="text-xs text-zinc-400">{modeLabel(pendingConfirm.mode)}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !busy && setPendingConfirm(null)}
                disabled={busy}
                aria-label="Cancel confirmation"
                className="p-1.5 rounded-xl text-zinc-400 hover:text-white hover:bg-[#1C1C26]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3.5 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">User Account</span>
                <span className="font-semibold text-white">@{pendingConfirm.targetUsername}</span>
              </div>
              {pendingConfirm.targetEmail && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">Email</span>
                  <span className="text-zinc-200 truncate max-w-[220px]">
                    {pendingConfirm.targetEmail}
                  </span>
                </div>
              )}
              <div className="border-t border-[#2C2C3D] pt-2.5 flex items-center justify-between gap-2">
                <span className="text-zinc-400">Previous Trade Profit</span>
                <span className="font-mono-tabular text-zinc-200">
                  {formatUsd(pendingConfirm.previousBalance)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">Adjustment</span>
                <span
                  className={`font-mono-tabular font-bold ${
                    pendingConfirm.delta >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                  }`}
                >
                  {formatSignedUsd(pendingConfirm.delta)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">New Trade Profit Balance</span>
                <span className="font-mono-tabular text-sm font-bold text-white">
                  {formatUsd(pendingConfirm.newBalance)}
                </span>
              </div>
              <div className="border-t border-[#2C2C3D] pt-2.5 flex items-center justify-between gap-2">
                <span className="text-zinc-400">Main Balance</span>
                <span className="font-mono-tabular text-zinc-300">
                  {formatUsd(pendingConfirm.mainBalance)} (Unchanged)
                </span>
              </div>
              {pendingConfirm.reason && (
                <div className="border-t border-[#2C2C3D] pt-2.5">
                  <span className="text-zinc-400 block mb-0.5">Reason</span>
                  <span className="text-zinc-200 break-words">{pendingConfirm.reason}</span>
                </div>
              )}
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                disabled={busy}
                className="min-h-[42px] px-4 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-zinc-300 hover:text-white disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmSubmit()}
                disabled={busy}
                className={`min-h-[42px] px-5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-50 ${
                  pendingConfirm.delta < 0
                    ? 'bg-[#EF4444] hover:bg-[#DC2626] text-white'
                    : 'bg-[#22C55E] hover:bg-[#1EB355] text-[#0B0B0F]'
                }`}
              >
                {busy ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Saving Adjustment...</span>
                  </>
                ) : (
                  <span>Confirm &amp; Apply</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
