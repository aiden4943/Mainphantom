import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Ban, CheckCircle2, DollarSign, Edit3, History, KeyRound, Lock, Search, Shield, ShieldPlus, Trash2, Unlock, UserMinus } from 'lucide-react';
import { doc, getDoc } from 'firebase/firestore';
import { UserAvatar } from '../Avatar';
import { useToast } from '../Toast';
import {
  adjustBalance,
  adminAssignUserDepositAddress,
  adminUpdateUsername,
  grantSiteAdmin,
  listSiteAdmins,
  revokeSiteAdmin,
  updateUserStatus,
  type AdminRoleAuditItem,
  type SiteAdminEntry,
} from '../../lib/actions/adminActions';
import { db } from '../../lib/firebase';
import { formatDateTime, formatUsd } from '../../lib/format';
import type { UserProfile, UserWallet } from '../../types';

interface AdminUsersPanelProps {
  users: UserProfile[];
  currentAdminUid: string;
  walletsByUid?: Record<string, UserWallet | null>;
  onWalletUpdated?: (uid: string, wallet: UserWallet | null) => void;
}

export const AdminUsersPanel: React.FC<AdminUsersPanelProps> = ({
  users,
  currentAdminUid,
  walletsByUid = {},
  onWalletUpdated,
}) => {
  const { showToast } = useToast();
  const [search, setSearch] = useState('');
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [wallet, setWallet] = useState<UserWallet | null>(null);
  const [loadingWallet, setLoadingWallet] = useState(false);

  const [balType, setBalType] = useState<'main' | 'profit'>('main');
  const [balMode, setBalMode] = useState<'delta' | 'set'>('delta');
  const [balAmount, setBalAmount] = useState('');
  const [balReason, setBalReason] = useState('');
  const [usernameDraft, setUsernameDraft] = useState('');
  const [btcAddrDraft, setBtcAddrDraft] = useState('');
  const [solAddrDraft, setSolAddrDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDeleteUid, setConfirmDeleteUid] = useState<string | null>(null);
  const [siteAdmins, setSiteAdmins] = useState<SiteAdminEntry[]>([]);
  const [adminRoleLogs, setAdminRoleLogs] = useState<AdminRoleAuditItem[]>([]);
  const [loadingAdmins, setLoadingAdmins] = useState(false);
  const [newAdminIdentifier, setNewAdminIdentifier] = useState('');
  const [adminActionBusy, setAdminActionBusy] = useState(false);

  const loadSiteAdmins = useCallback(async () => {
    setLoadingAdmins(true);
    try {
      const data = await listSiteAdmins();
      setSiteAdmins(data.admins);
      setAdminRoleLogs(data.logs);
    } catch {
      // Fall back quietly if backend Firebase Admin is not yet configured
    } finally {
      setLoadingAdmins(false);
    }
  }, []);

  useEffect(() => {
    void loadSiteAdmins();
  }, [loadSiteAdmins]);

  const selectedUser = useMemo(
    () => (selectedUid ? users.find((u) => u.uid === selectedUid) || null : null),
    [users, selectedUid]
  );

  useEffect(() => {
    setUsernameDraft(selectedUser?.username || '');
  }, [selectedUser?.uid, selectedUser?.username]);

  useEffect(() => {
    setBtcAddrDraft(String(wallet?.btcDepositAddress || ''));
    setSolAddrDraft(String(wallet?.solDepositAddress || ''));
  }, [wallet?.uid, wallet?.btcDepositAddress, wallet?.solDepositAddress]);

  const filtered = useMemo(() => {
    const raw = search.trim().toLowerCase();
    const q = raw.replace(/^@/, '');
    if (!q) return users;
    return users.filter((u) => {
      const email = (walletsByUid[u.uid]?.email || '').toLowerCase();
      return (
        u.username.toLowerCase().includes(q) ||
        (u.displayName || '').toLowerCase().includes(q) ||
        u.uid.toLowerCase().includes(q) ||
        email.includes(raw)
      );
    });
  }, [users, walletsByUid, search]);

  const inspectUser = async (u: UserProfile) => {
    setSelectedUid(u.uid);
    setLoadingWallet(true);
    setWallet(null);
    try {
      const [snap, dwSnap] = await Promise.all([
        getDoc(doc(db, 'users', u.uid, 'private', 'wallet')),
        getDoc(doc(db, 'settings', `deposit_wallet_${u.uid}`)).catch(() => null),
      ]);
      const base = snap.exists() ? (snap.data() as UserWallet) : null;
      const dw = dwSnap && dwSnap.exists() ? dwSnap.data() : null;
      if (!base && !dw) {
        setWallet(null);
      } else {
        setWallet({
          uid: u.uid,
          email: base?.email || '',
          mainBalance: base?.mainBalance ?? 0,
          tradeProfitBalance: base?.tradeProfitBalance ?? 0,
          bonusClaimed: base?.bonusClaimed ?? false,
          totalDeposited: base?.totalDeposited ?? 0,
          totalWithdrawn: base?.totalWithdrawn ?? 0,
          ...(base || {}),
          btcDepositAddress:
            typeof dw?.btcDepositAddress === 'string'
              ? dw.btcDepositAddress
              : base?.btcDepositAddress || '',
          solDepositAddress:
            typeof dw?.solDepositAddress === 'string'
              ? dw.solDepositAddress
              : base?.solDepositAddress || '',
        });
      }
    } catch {
      showToast('Could not load user wallet.', 'error');
    } finally {
      setLoadingWallet(false);
    }
  };

  const handleAdjustBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUser) return;
    const amt = Number(balAmount);
    if (!Number.isFinite(amt) || balReason.trim().length < 3) {
      showToast('Enter a valid amount and mandatory reason (3+ chars).', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await adjustBalance({
        targetUid: selectedUser.uid,
        balanceType: balType,
        mode: balMode,
        amount: amt,
        reason: balReason.trim(),
      });
      setBalAmount('');
      setBalReason('');
      await inspectUser(selectedUser);
      showToast(`Balance updated to ${formatUsd(res.nextBal)}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to adjust balance.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateUsername = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUser) return;
    const cleaned = usernameDraft.trim().replace(/^@+/, '');
    if (!/^[a-zA-Z0-9_]{2,32}$/.test(cleaned)) {
      showToast('Username must be 2 to 32 letters, numbers, or underscores.', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await adminUpdateUsername({
        targetUid: selectedUser.uid,
        username: cleaned,
      });
      setUsernameDraft(res.newUsername);
      showToast(`Username updated to @${res.newUsername}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update username.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDepositAddresses = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUser) return;
    if (selectedUser.uid.startsWith('bot_')) {
      showToast('Simulated bot accounts do not use deposit addresses.', 'error');
      return;
    }
    const nextBtc = btcAddrDraft.trim();
    const nextSol = solAddrDraft.trim();
    for (const [otherUid, otherWallet] of Object.entries(walletsByUid)) {
      if (otherUid === selectedUser.uid || !otherWallet) continue;
      if (nextBtc && String(otherWallet.btcDepositAddress || '').trim().toLowerCase() === nextBtc.toLowerCase()) {
        showToast('That BTC address is already assigned to another user.', 'error');
        return;
      }
      if (nextSol && String(otherWallet.solDepositAddress || '').trim() === nextSol) {
        showToast('That SOL address is already assigned to another user.', 'error');
        return;
      }
    }
    setBusy(true);
    try {
      const res = await adminAssignUserDepositAddress({
        targetUid: selectedUser.uid,
        btcDepositAddress: nextBtc,
        solDepositAddress: nextSol,
        notifyUser: true,
      });
      setWallet(res.wallet);
      onWalletUpdated?.(selectedUser.uid, res.wallet);
      showToast(`Updated deposit addresses for @${res.targetUsername}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update deposit addresses.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleStatusAction = async (
    u: UserProfile,
    subAction: 'freeze' | 'unfreeze' | 'ban' | 'unban' | 'set_role' | 'delete',
    role?: 'admin' | 'user'
  ) => {
    if (subAction === 'delete' && confirmDeleteUid !== u.uid) {
      setConfirmDeleteUid(u.uid);
      setTimeout(() => setConfirmDeleteUid(null), 4000);
      return;
    }
    setBusy(true);
    setConfirmDeleteUid(null);
    try {
      await updateUserStatus({
        targetUid: u.uid,
        subAction,
        role,
      });
      if (subAction === 'delete' && selectedUser?.uid === u.uid) {
        setSelectedUid(null);
      }
      if (subAction === 'set_role') {
        await loadSiteAdmins();
      }
      showToast(
        subAction === 'set_role'
          ? `Role updated to ${role === 'admin' ? 'Site Admin' : 'Standard User'}.`
          : `Account updated (${subAction}).`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update user.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleAddSiteAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newAdminIdentifier.trim();
    if (!cleaned) {
      showToast('Enter an email address or @username.', 'error');
      return;
    }
    setAdminActionBusy(true);
    try {
      const target = await grantSiteAdmin(cleaned);
      setNewAdminIdentifier('');
      await loadSiteAdmins();
      showToast(
        target.alreadyAdmin
          ? `@${target.username} already has full Site Admin access.`
          : `Granted full Site Admin access to @${target.username}.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to add site admin.', 'error');
    } finally {
      setAdminActionBusy(false);
    }
  };

  const handleRemoveSiteAdmin = async (adminEntry: SiteAdminEntry) => {
    if (siteAdmins.length <= 1) {
      showToast('The last remaining site admin cannot be removed.', 'error');
      return;
    }
    setAdminActionBusy(true);
    try {
      await revokeSiteAdmin(adminEntry.uid);
      await loadSiteAdmins();
      showToast(`Removed Site Admin access from @${adminEntry.username}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to remove site admin.', 'error');
    } finally {
      setAdminActionBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Server-Enforced Site Admin Management */}
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldPlus className="w-4 h-4 text-[#AB9FF2]" />
            <h3 className="text-sm font-bold">Site Admin Access Management</h3>
          </div>
          <span className="text-[11px] text-zinc-400">
            {loadingAdmins ? 'Refreshing...' : `${siteAdmins.length} active site admin(s)`}
          </span>
        </div>

        <form onSubmit={(e) => void handleAddSiteAdmin(e)} className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={newAdminIdentifier}
            onChange={(e) => setNewAdminIdentifier(e.target.value)}
            placeholder="Add admin by email or @username..."
            className="flex-1 min-h-[42px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
          />
          <button
            type="submit"
            disabled={adminActionBusy || !newAdminIdentifier.trim()}
            className="min-h-[42px] px-4 rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] text-xs font-bold shrink-0 disabled:opacity-50"
          >
            {adminActionBusy ? 'Updating...' : 'Add Site Admin'}
          </button>
        </form>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-2">
            <div className="text-xs font-semibold text-zinc-400">Active Site Admins</div>
            {siteAdmins.length === 0 ? (
              <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3 text-xs text-zinc-500">
                {loadingAdmins
                  ? 'Loading site admins...'
                  : 'No active site admins found yet.'}
              </div>
            ) : (
              <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                {siteAdmins.map((adminEntry) => {
                  const isLastAdmin = siteAdmins.length <= 1;
                  return (
                    <div
                      key={adminEntry.uid}
                      className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 py-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-white truncate">
                          @{adminEntry.username}{' '}
                          <span className="text-[10px] uppercase text-[#AB9FF2] ml-1">
                            {adminEntry.role}
                          </span>
                        </div>
                        <div className="text-[11px] text-zinc-400 truncate">
                          {adminEntry.email || adminEntry.uid}
                        </div>
                        {adminEntry.addedByUsername && (
                          <div className="text-[10px] text-zinc-500 truncate">
                            Added by @{adminEntry.addedByUsername}
                            {adminEntry.createdAtMs ? ` · ${formatDateTime(adminEntry.createdAtMs)}` : ''}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={adminActionBusy || isLastAdmin}
                        title={
                          isLastAdmin
                            ? 'The last remaining admin can never be removed'
                            : 'Remove admin access'
                        }
                        onClick={() => void handleRemoveSiteAdmin(adminEntry)}
                        className="min-h-[32px] px-2.5 rounded-xl bg-red-500/15 border border-red-500/30 text-red-300 text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <UserMinus className="w-3 h-3" />
                        <span>Remove</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="text-xs font-semibold text-zinc-400 flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-[#AB9FF2]" />
              <span>Admin Role Audit Log</span>
            </div>
            {adminRoleLogs.length === 0 ? (
              <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3 text-xs text-zinc-500">
                No admin additions or removals logged yet.
              </div>
            ) : (
              <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                {adminRoleLogs.map((log) => (
                  <div
                    key={log.id}
                    className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 py-2 text-[11px]"
                  >
                    <div className="text-zinc-200">{log.details}</div>
                    <div className="text-[10px] text-zinc-500 mt-0.5">
                      {log.createdAtMs ? formatDateTime(log.createdAtMs) : 'Just now'}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
      {/* User Directory */}
      <div className="lg:col-span-2 rounded-3xl bg-[#14141B] border border-[#23232F] p-4 space-y-3">
        <div className="flex items-center justify-between px-1">
          <span className="text-xs font-semibold text-zinc-400">
            Users ({filtered.length})
          </span>
          {search.trim() && (
            <span className="text-[11px] text-zinc-500">Filtered from {users.length}</span>
          )}
        </div>
        <div className="relative">
          <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search @username, email, or UID..."
            className="w-full min-h-[42px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] pl-10 pr-3 text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
          />
        </div>

        <div className="max-h-[520px] overflow-y-auto space-y-2 pr-1">
          {filtered.map((u) => (
            <button
              key={u.uid}
              type="button"
              onClick={() => void inspectUser(u)}
              className={`w-full text-left rounded-2xl p-3 border flex items-center justify-between gap-2 transition-colors ${
                selectedUser?.uid === u.uid
                  ? 'bg-[#1C1C26] border-[#AB9FF2]'
                  : 'bg-[#1C1C26]/50 border-[#23232F] hover:border-[#2C2C3D]'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <UserAvatar src={u.avatar} name={u.username} size="sm" color="#AB9FF2" />
                <div className="min-w-0">
                  <div className="text-sm font-semibold truncate">@{u.username}</div>
                  <div className="text-[11px] text-zinc-400 truncate">
                    {u.role}
                  </div>
                </div>
              </div>
              <div className="text-[11px] font-semibold shrink-0">
                {u.banned ? (
                  <span className="text-[#EF4444]">Banned</span>
                ) : u.frozen ? (
                  <span className="text-amber-400">Frozen</span>
                ) : (
                  <span className="text-[#22C55E]">Active</span>
                )}
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Selected User Controls */}
      <div className="lg:col-span-3 rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-5">
        {!selectedUser ? (
          <div className="py-20 text-center text-sm text-zinc-400">
            Select a user on the left to view balances, adjust funds, or manage permissions.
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
                  <div className="font-bold truncate">@{selectedUser.username}</div>
                  <div className="text-xs font-mono-tabular text-zinc-400 truncate">
                    {selectedUser.uid}
                  </div>
                  {wallet?.email && (
                    <div className="text-xs text-zinc-400 truncate">{wallet.email}</div>
                  )}
                </div>
              </div>

              <div className="text-xs font-semibold text-[#AB9FF2] uppercase">
                {selectedUser.role}
              </div>
            </div>

            {/* Wallet Balances */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="rounded-2xl bg-[#1C1C26] p-3">
                <div className="text-[11px] text-zinc-400">Main Balance</div>
                <div className="text-base font-bold font-mono-tabular mt-0.5">
                  {loadingWallet ? '...' : formatUsd(wallet?.mainBalance ?? 0)}
                </div>
              </div>
              <div className="rounded-2xl bg-[#1C1C26] p-3">
                <div className="text-[11px] text-zinc-400">Trade Profit</div>
                <div className="text-base font-bold font-mono-tabular text-[#22C55E] mt-0.5">
                  {loadingWallet ? '...' : formatUsd(wallet?.tradeProfitBalance ?? 0)}
                </div>
              </div>
              <div className="rounded-2xl bg-[#1C1C26] p-3">
                <div className="text-[11px] text-zinc-400">Deposited</div>
                <div className="text-base font-bold font-mono-tabular mt-0.5">
                  {loadingWallet ? '...' : formatUsd(wallet?.totalDeposited ?? 0)}
                </div>
              </div>
              <div className="rounded-2xl bg-[#1C1C26] p-3">
                <div className="text-[11px] text-zinc-400">Withdrawn</div>
                <div className="text-base font-bold font-mono-tabular mt-0.5">
                  {loadingWallet ? '...' : formatUsd(wallet?.totalWithdrawn ?? 0)}
                </div>
              </div>
            </div>

            {/* Edit Username Form */}
            {(selectedUser.role !== 'owner' || selectedUser.uid === currentAdminUid) && (
              <form
                onSubmit={(e) => void handleUpdateUsername(e)}
                className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <Edit3 className="w-4 h-4 text-[#AB9FF2]" />
                    <span>Edit Username</span>
                  </div>
                  <span className="text-[11px] text-zinc-400">2–32 letters, numbers, or _</span>
                </div>
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <div className="relative flex-1">
                    <span className="text-zinc-400 text-sm absolute left-3 top-1/2 -translate-y-1/2 select-none">
                      @
                    </span>
                    <input
                      type="text"
                      required
                      maxLength={33}
                      value={usernameDraft}
                      onChange={(e) => setUsernameDraft(e.target.value)}
                      placeholder="username"
                      className="w-full min-h-[42px] rounded-xl bg-[#14141B] border border-[#2C2C3D] pl-7 pr-3 text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={
                      busy ||
                      usernameDraft.trim().replace(/^@+/, '').toLowerCase() ===
                        selectedUser.username.toLowerCase()
                    }
                    className="min-h-[42px] px-4 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-xs disabled:opacity-40 shrink-0"
                  >
                    Save Username
                  </button>
                </div>
              </form>
            )}

            {/* Personal Deposit Addresses */}
            {!selectedUser.uid.startsWith('bot_') && (
              <form
                onSubmit={(e) => void handleSaveDepositAddresses(e)}
                className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <KeyRound className="w-4 h-4 text-[#AB9FF2]" />
                    <span>Personal Deposit Addresses</span>
                  </div>
                  <span className="text-[11px] text-zinc-400">Unique per user</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span className="text-[11px] text-zinc-400">BTC Address</span>
                    <input
                      type="text"
                      value={btcAddrDraft}
                      onChange={(e) => setBtcAddrDraft(e.target.value)}
                      placeholder="bc1q..."
                      className="w-full min-h-[40px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-xs font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-zinc-400">SOL Address</span>
                    <input
                      type="text"
                      value={solAddrDraft}
                      onChange={(e) => setSolAddrDraft(e.target.value)}
                      placeholder="So1..."
                      className="w-full min-h-[40px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-xs font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
                    />
                  </label>
                </div>
                <button
                  type="submit"
                  disabled={
                    busy ||
                    (btcAddrDraft.trim() === String(wallet?.btcDepositAddress || '').trim() &&
                      solAddrDraft.trim() === String(wallet?.solDepositAddress || '').trim())
                  }
                  className="min-h-[40px] px-4 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-xs disabled:opacity-40"
                >
                  Save Deposit Addresses
                </button>
              </form>
            )}

            {/* Adjust Balance Form */}
            <form
              onSubmit={(e) => void handleAdjustBalance(e)}
              className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 space-y-3"
            >
              <div className="flex items-center gap-2 text-sm font-semibold">
                <DollarSign className="w-4 h-4 text-[#AB9FF2]" />
                <span>Adjust or Set Balance</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <select
                  value={balType}
                  onChange={(e) => setBalType(e.target.value === 'profit' ? 'profit' : 'main')}
                  className="min-h-[42px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm text-white"
                >
                  <option value="main">Main Balance</option>
                  <option value="profit">Trade Profit</option>
                </select>
                <select
                  value={balMode}
                  onChange={(e) => setBalMode(e.target.value === 'set' ? 'set' : 'delta')}
                  className="min-h-[42px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm text-white"
                >
                  <option value="delta">Add / Subtract (+/-)</option>
                  <option value="set">Set Exact Amount</option>
                </select>
                <input
                  type="number"
                  step="any"
                  required
                  value={balAmount}
                  onChange={(e) => setBalAmount(e.target.value)}
                  placeholder="Amount USD"
                  className="min-h-[42px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white"
                />
              </div>
              <input
                type="text"
                required
                value={balReason}
                onChange={(e) => setBalReason(e.target.value)}
                placeholder="Mandatory audit reason (e.g. Deposit reconciliation)"
                className="w-full min-h-[42px] rounded-xl bg-[#14141B] border border-[#2C2C3D] px-3 text-sm text-white"
              />
              <button
                type="submit"
                disabled={busy}
                className="min-h-[42px] px-4 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] font-bold text-xs"
              >
                Apply Balance Update
              </button>
            </form>

            {/* Moderation & Role Controls */}
            {selectedUser.role !== 'owner' && selectedUser.uid !== currentAdminUid && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void handleStatusAction(
                      selectedUser,
                      selectedUser.frozen ? 'unfreeze' : 'freeze'
                    )
                  }
                  className="min-h-[40px] px-3.5 rounded-xl bg-amber-500/15 text-amber-300 border border-amber-500/30 text-xs font-semibold flex items-center gap-1.5"
                >
                  {selectedUser.frozen ? (
                    <>
                      <Unlock className="w-3.5 h-3.5" />
                      <span>Unfreeze</span>
                    </>
                  ) : (
                    <>
                      <Lock className="w-3.5 h-3.5" />
                      <span>Freeze</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void handleStatusAction(selectedUser, selectedUser.banned ? 'unban' : 'ban')
                  }
                  className="min-h-[40px] px-3.5 rounded-xl bg-red-500/15 text-red-400 border border-red-500/30 text-xs font-semibold flex items-center gap-1.5"
                >
                  {selectedUser.banned ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Unban</span>
                    </>
                  ) : (
                    <>
                      <Ban className="w-3.5 h-3.5" />
                      <span>Ban Account</span>
                    </>
                  )}
                </button>

                {selectedUser.role !== 'admin' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStatusAction(selectedUser, 'set_role', 'admin')}
                    className="min-h-[40px] px-3.5 rounded-xl bg-[#AB9FF2]/15 text-[#AB9FF2] border border-[#AB9FF2]/30 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Shield className="w-3.5 h-3.5" />
                    <span>Make Site Admin</span>
                  </button>
                )}

                {(selectedUser.role === 'admin' || selectedUser.role === 'community_admin') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStatusAction(selectedUser, 'set_role', 'user')}
                    className="min-h-[40px] px-3.5 rounded-xl bg-amber-500/15 text-amber-300 border border-amber-500/30 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Shield className="w-3.5 h-3.5" />
                    <span>Remove Admin Access</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleStatusAction(selectedUser, 'delete')}
                  className="min-h-[40px] px-3.5 rounded-xl bg-red-500/15 text-red-400 text-xs font-semibold flex items-center gap-1.5 sm:ml-auto"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>
                    {confirmDeleteUid === selectedUser.uid ? 'Confirm Delete' : 'Delete User'}
                  </span>
                </button>
              </div>
            )}
          </>
        )}
      </div>
      </div>
    </div>
  );
};
