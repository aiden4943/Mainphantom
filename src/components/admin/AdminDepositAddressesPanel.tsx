import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Layers,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import { UserAvatar } from '../Avatar';
import { useToast } from '../Toast';
import {
  adminAssignUserDepositAddress,
  adminBulkAssignDepositAddresses,
  validateCryptoDepositAddress,
} from '../../lib/actions/adminActions';
import type { DepositCryptoCoin, UserProfile, UserWallet } from '../../types';

interface AdminDepositAddressesPanelProps {
  users: UserProfile[];
  walletsByUid: Record<string, UserWallet | null>;
  activeCoin: DepositCryptoCoin;
  onWalletUpdated: (uid: string, wallet: UserWallet | null) => void;
  onBulkWalletsUpdated?: (wallets: Record<string, UserWallet>) => void;
}

type FilterMode = 'all' | 'missing_active' | 'missing_any' | 'assigned';

interface DraftAddresses {
  btc?: string;
  sol?: string;
}

export const AdminDepositAddressesPanel: React.FC<AdminDepositAddressesPanelProps> = ({
  users,
  walletsByUid,
  activeCoin,
  onWalletUpdated,
  onBulkWalletsUpdated,
}) => {
  const { showToast } = useToast();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [drafts, setDrafts] = useState<Record<string, DraftAddresses>>({});
  const [savingUid, setSavingUid] = useState<string | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Bulk paste tool state
  const [showBulk, setShowBulk] = useState(false);
  const [bulkCoin, setBulkCoin] = useState<DepositCryptoCoin>(activeCoin);
  const [bulkInput, setBulkInput] = useState('');
  const [bulkNotify, setBulkNotify] = useState(true);
  const [bulkBusy, setBulkBusy] = useState(false);

  const humanUsers = useMemo(
    () => users.filter((u) => !u.uid.startsWith('bot_')),
    [users]
  );

  const getSavedBtc = (uid: string) => String(walletsByUid[uid]?.btcDepositAddress || '').trim();
  const getSavedSol = (uid: string) => String(walletsByUid[uid]?.solDepositAddress || '').trim();

  const getCurrentBtc = (uid: string) =>
    drafts[uid]?.btc !== undefined ? drafts[uid]!.btc! : getSavedBtc(uid);
  const getCurrentSol = (uid: string) =>
    drafts[uid]?.sol !== undefined ? drafts[uid]!.sol! : getSavedSol(uid);

  const stats = useMemo(() => {
    let assignedActive = 0;
    let missingActive = 0;
    let assignedBoth = 0;
    for (const u of humanUsers) {
      const btc = getSavedBtc(u.uid);
      const sol = getSavedSol(u.uid);
      const hasActive = activeCoin === 'SOL' ? Boolean(sol) : Boolean(btc);
      if (hasActive) assignedActive += 1;
      else missingActive += 1;
      if (btc && sol) assignedBoth += 1;
    }
    return {
      total: humanUsers.length,
      assignedActive,
      missingActive,
      assignedBoth,
    };
  }, [humanUsers, walletsByUid, activeCoin]);

  // Duplicate address map across all human users (using current edited values)
  const duplicateMaps = useMemo(() => {
    const btcOwners = new Map<string, string[]>();
    const solOwners = new Map<string, string[]>();
    for (const u of humanUsers) {
      const btc = getCurrentBtc(u.uid).trim().toLowerCase();
      const sol = getCurrentSol(u.uid).trim();
      if (btc) {
        btcOwners.set(btc, [...(btcOwners.get(btc) || []), u.uid]);
      }
      if (sol) {
        solOwners.set(sol, [...(solOwners.get(sol) || []), u.uid]);
      }
    }
    return { btcOwners, solOwners };
  }, [humanUsers, walletsByUid, drafts]);

  const filteredUsers = useMemo(() => {
    const raw = search.trim().toLowerCase();
    const q = raw.replace(/^@/, '');
    return humanUsers.filter((u) => {
      const w = walletsByUid[u.uid];
      const btc = getSavedBtc(u.uid);
      const sol = getSavedSol(u.uid);
      const hasActive = activeCoin === 'SOL' ? Boolean(sol) : Boolean(btc);
      const hasBoth = Boolean(btc && sol);

      if (filter === 'missing_active' && hasActive) return false;
      if (filter === 'missing_any' && hasBoth) return false;
      if (filter === 'assigned' && !hasActive) return false;

      if (!q) return true;
      const email = String(w?.email || '').toLowerCase();
      return (
        u.username.toLowerCase().includes(q) ||
        String(u.displayName || '').toLowerCase().includes(q) ||
        u.uid.toLowerCase().includes(q) ||
        email.includes(raw) ||
        btc.toLowerCase().includes(q) ||
        sol.toLowerCase().includes(q)
      );
    });
  }, [humanUsers, walletsByUid, activeCoin, filter, search]);

  const dirtyUserIds = useMemo(() => {
    const ids: string[] = [];
    for (const u of humanUsers) {
      const d = drafts[u.uid];
      if (!d) continue;
      const btcDirty = d.btc !== undefined && d.btc.trim() !== getSavedBtc(u.uid);
      const solDirty = d.sol !== undefined && d.sol.trim() !== getSavedSol(u.uid);
      if (btcDirty || solDirty) ids.push(u.uid);
    }
    return ids;
  }, [humanUsers, drafts, walletsByUid]);

  // Parse bulk paste preview
  const bulkPlan = useMemo(() => {
    const lines = bulkInput
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      return {
        assignments: [] as Array<{ uid: string; username: string; address: string }>,
        errors: [] as string[],
      };
    }

    const userByHandle = new Map<string, UserProfile>();
    const userByEmail = new Map<string, UserProfile>();
    const userByUid = new Map<string, UserProfile>();
    for (const u of humanUsers) {
      userByHandle.set(u.username.toLowerCase(), u);
      userByUid.set(u.uid.toLowerCase(), u);
      const em = String(walletsByUid[u.uid]?.email || '').trim().toLowerCase();
      if (em) userByEmail.set(em, u);
    }

    const existingOwnerMap = new Map<string, string>();
    for (const u of humanUsers) {
      const existingAddr = bulkCoin === 'SOL' ? getSavedSol(u.uid) : getSavedBtc(u.uid);
      if (existingAddr) {
        existingOwnerMap.set(
          bulkCoin === 'BTC' ? existingAddr.toLowerCase() : existingAddr,
          u.username
        );
      }
    }

    const unassignedQueue = humanUsers.filter((u) => {
      const cur = bulkCoin === 'SOL' ? getSavedSol(u.uid) : getSavedBtc(u.uid);
      return !cur;
    });
    let queueCursor = 0;

    const seenInBatch = new Set<string>();
    const seenUids = new Set<string>();
    const assignments: Array<{ uid: string; username: string; address: string }> = [];
    const errors: string[] = [];

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const lineNum = idx + 1;

      // Check for "user, address" or "user: address" or "user address"
      const splitMatch = line.match(/^([^,\s:;]+)\s*[,:;\t ]+\s*([^\s,]+)$/);
      let targetUser: UserProfile | undefined;
      let rawAddr = line;

      if (splitMatch) {
        const key = splitMatch[1].trim().replace(/^@/, '').toLowerCase();
        rawAddr = splitMatch[2].trim();
        targetUser = userByHandle.get(key) || userByEmail.get(key) || userByUid.get(key);
        if (!targetUser) {
          errors.push(`Line ${lineNum}: User "${splitMatch[1]}" not found.`);
          continue;
        }
      } else {
        while (queueCursor < unassignedQueue.length && seenUids.has(unassignedQueue[queueCursor].uid)) {
          queueCursor += 1;
        }
        targetUser = unassignedQueue[queueCursor];
        if (!targetUser) {
          errors.push(`Line ${lineNum}: No more unassigned users left for sequential assignment.`);
          continue;
        }
        queueCursor += 1;
      }

      try {
        const validated = validateCryptoDepositAddress(bulkCoin, rawAddr);
        if (!validated) {
          errors.push(`Line ${lineNum}: Empty address.`);
          continue;
        }
        const dedupKey = bulkCoin === 'BTC' ? validated.toLowerCase() : validated;
        if (seenInBatch.has(dedupKey)) {
          errors.push(`Line ${lineNum}: Duplicate ${bulkCoin} address in pasted list.`);
          continue;
        }
        const existingOwner = existingOwnerMap.get(dedupKey);
        if (existingOwner && existingOwner !== targetUser.username) {
          errors.push(
            `Line ${lineNum}: Address is already assigned to @${existingOwner}.`
          );
          continue;
        }
        if (seenUids.has(targetUser.uid)) {
          errors.push(`Line ${lineNum}: Multiple addresses targeted for @${targetUser.username}.`);
          continue;
        }
        seenInBatch.add(dedupKey);
        seenUids.add(targetUser.uid);
        assignments.push({
          uid: targetUser.uid,
          username: targetUser.username,
          address: validated,
        });
      } catch (err) {
        errors.push(
          `Line ${lineNum}: ${err instanceof Error ? err.message : 'Invalid address'}`
        );
      }
    }

    return { assignments, errors };
  }, [bulkInput, bulkCoin, humanUsers, walletsByUid]);

  const setDraftField = (uid: string, coin: 'btc' | 'sol', val: string) => {
    setDrafts((prev) => ({
      ...prev,
      [uid]: {
        ...prev[uid],
        [coin]: val,
      },
    }));
  };

  const clearDraftUid = (uid: string) => {
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[uid];
      return next;
    });
  };

  const copyAddress = async (addr: string, key: string) => {
    try {
      await navigator.clipboard.writeText(addr);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      showToast('Copy failed — copy manually.', 'error');
    }
  };

  const handleSaveRow = async (u: UserProfile) => {
    const btcVal = getCurrentBtc(u.uid).trim();
    const solVal = getCurrentSol(u.uid).trim();

    if (btcVal && (duplicateMaps.btcOwners.get(btcVal.toLowerCase())?.length || 0) > 1) {
      showToast('That BTC address is already assigned to another user. Each user needs a unique address.', 'error');
      return;
    }
    if (solVal && (duplicateMaps.solOwners.get(solVal)?.length || 0) > 1) {
      showToast('That SOL address is already assigned to another user. Each user needs a unique address.', 'error');
      return;
    }

    setSavingUid(u.uid);
    try {
      const res = await adminAssignUserDepositAddress({
        targetUid: u.uid,
        btcDepositAddress: btcVal,
        solDepositAddress: solVal,
        notifyUser: true,
      });
      onWalletUpdated(u.uid, res.wallet);
      clearDraftUid(u.uid);
      showToast(`Saved personal deposit address for @${res.targetUsername}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save deposit address.', 'error');
    } finally {
      setSavingUid(null);
    }
  };

  const handleSaveAllDirty = async () => {
    if (dirtyUserIds.length === 0) return;

    for (const uid of dirtyUserIds) {
      const btcVal = getCurrentBtc(uid).trim();
      const solVal = getCurrentSol(uid).trim();
      if (btcVal && (duplicateMaps.btcOwners.get(btcVal.toLowerCase())?.length || 0) > 1) {
        showToast('Duplicate BTC address detected across users. Use a unique address per user.', 'error');
        return;
      }
      if (solVal && (duplicateMaps.solOwners.get(solVal)?.length || 0) > 1) {
        showToast('Duplicate SOL address detected across users. Use a unique address per user.', 'error');
        return;
      }
    }

    setSavingAll(true);
    try {
      const assignments = dirtyUserIds.map((uid) => ({
        targetUid: uid,
        btcDepositAddress: getCurrentBtc(uid).trim(),
        solDepositAddress: getCurrentSol(uid).trim(),
      }));
      const res = await adminBulkAssignDepositAddresses({
        assignments,
        notifyUsers: true,
      });
      if (onBulkWalletsUpdated) {
        onBulkWalletsUpdated(res.wallets);
      } else {
        for (const [uid, w] of Object.entries(res.wallets)) {
          onWalletUpdated(uid, w);
        }
      }
      setDrafts({});
      showToast(`Updated deposit addresses for ${res.updatedCount} user(s).`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Bulk save failed.', 'error');
    } finally {
      setSavingAll(false);
    }
  };

  const handleApplyBulkPaste = async () => {
    if (bulkPlan.assignments.length === 0 || bulkPlan.errors.length > 0) return;
    setBulkBusy(true);
    try {
      const payload = bulkPlan.assignments.map((item) => ({
        targetUid: item.uid,
        ...(bulkCoin === 'SOL'
          ? { solDepositAddress: item.address }
          : { btcDepositAddress: item.address }),
      }));
      const res = await adminBulkAssignDepositAddresses({
        assignments: payload,
        notifyUsers: bulkNotify,
      });
      if (onBulkWalletsUpdated) {
        onBulkWalletsUpdated(res.wallets);
      } else {
        for (const [uid, w] of Object.entries(res.wallets)) {
          onWalletUpdated(uid, w);
        }
      }
      setBulkInput('');
      setShowBulk(false);
      showToast(`Assigned ${bulkCoin} deposit addresses to ${res.updatedCount} user(s).`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to apply bulk assignment.', 'error');
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Summary */}
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <KeyRound className="w-5 h-5 text-[#AB9FF2]" />
              <h2 className="text-lg font-bold text-white">User Deposit Wallet Addresses</h2>
            </div>
            <p className="text-xs text-zinc-400 mt-1">
              Assign a dedicated BTC and SOL deposit address to each trader. Every user only sees their own assigned address on the Deposit page.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {dirtyUserIds.length > 0 && (
              <button
                type="button"
                disabled={savingAll}
                onClick={() => void handleSaveAllDirty()}
                className="min-h-[40px] px-4 rounded-xl bg-[#22C55E] hover:bg-[#16A34A] text-[#0B0B0F] text-xs font-bold flex items-center gap-1.5 disabled:opacity-60 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingAll ? 'Saving...' : `Save ${dirtyUserIds.length} Modified`}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowBulk((v) => !v)}
              className={`min-h-[40px] px-4 rounded-xl text-xs font-bold flex items-center gap-1.5 border transition-colors whitespace-nowrap ${
                showBulk
                  ? 'bg-[#AB9FF2] border-[#AB9FF2] text-[#0B0B0F]'
                  : 'bg-[#1C1C26] border-[#2C2C3D] hover:border-[#AB9FF2] text-white'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>{showBulk ? 'Hide Bulk Assign' : 'Bulk Assign List'}</span>
            </button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3.5">
            <div className="text-[11px] text-zinc-400">Total Traders</div>
            <div className="text-2xl font-bold font-mono-tabular text-white mt-0.5">
              {stats.total}
            </div>
          </div>
          <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3.5">
            <div className="text-[11px] text-zinc-400">Assigned ({activeCoin})</div>
            <div className="text-2xl font-bold font-mono-tabular text-[#22C55E] mt-0.5">
              {stats.assignedActive}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setFilter('missing_active')}
            className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-amber-500/40 p-3.5 text-left transition-colors"
          >
            <div className="text-[11px] text-zinc-400">Missing ({activeCoin})</div>
            <div
              className={`text-2xl font-bold font-mono-tabular mt-0.5 ${
                stats.missingActive > 0 ? 'text-amber-400' : 'text-zinc-300'
              }`}
            >
              {stats.missingActive}
            </div>
          </button>
          <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3.5">
            <div className="text-[11px] text-zinc-400">Both BTC &amp; SOL Set</div>
            <div className="text-2xl font-bold font-mono-tabular text-[#AB9FF2] mt-0.5">
              {stats.assignedBoth}
            </div>
          </div>
        </div>
      </div>

      {/* Bulk Assign Drawer */}
      {showBulk && (
        <div className="rounded-3xl bg-[#14141B] border border-[#AB9FF2]/40 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white">Bulk Assign Deposit Addresses</h3>
              <p className="text-xs text-zinc-400 mt-0.5">
                Paste one {bulkCoin} address per line to auto-assign sequentially to unassigned traders, or use <code className="text-[#AB9FF2]">@username, address</code> / <code className="text-[#AB9FF2]">email, address</code> per line.
              </p>
            </div>
            <div className="flex items-center gap-1.5 bg-[#1C1C26] p-1 rounded-xl border border-[#2C2C3D]">
              {(['BTC', 'SOL'] as const).map((coinOpt) => (
                <button
                  key={coinOpt}
                  type="button"
                  onClick={() => setBulkCoin(coinOpt)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                    bulkCoin === coinOpt
                      ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  {coinOpt}
                </button>
              ))}
            </div>
          </div>

          <textarea
            rows={5}
            value={bulkInput}
            onChange={(e) => setBulkInput(e.target.value)}
            placeholder={
              bulkCoin === 'BTC'
                ? 'bc1q...\nbc1q...\n— or —\n@trader1, bc1q...'
                : 'So111...\n7xK9...\n— or —\n@trader1, 7xK9...'
            }
            className="w-full rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3.5 text-xs font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
          />

          {bulkPlan.errors.length > 0 && (
            <div className="rounded-2xl bg-red-500/10 border border-red-500/30 p-3 space-y-1 text-xs text-red-300">
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>Fix these lines before applying:</span>
              </div>
              {bulkPlan.errors.slice(0, 6).map((err, idx) => (
                <div key={idx}>• {err}</div>
              ))}
              {bulkPlan.errors.length > 6 && (
                <div>• +{bulkPlan.errors.length - 6} more issue(s)</div>
              )}
            </div>
          )}

          {bulkPlan.assignments.length > 0 && bulkPlan.errors.length === 0 && (
            <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3 space-y-1.5">
              <div className="text-xs font-semibold text-[#4ADE80]">
                Ready to assign {bulkPlan.assignments.length} {bulkCoin} address(es):
              </div>
              <div className="max-h-32 overflow-y-auto space-y-1 text-[11px] font-mono-tabular text-zinc-300">
                {bulkPlan.assignments.map((a) => (
                  <div key={a.uid} className="flex items-center justify-between gap-3">
                    <span className="text-white font-semibold">@{a.username}</span>
                    <span className="text-[#AB9FF2] truncate">{a.address}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={bulkNotify}
                onChange={(e) => setBulkNotify(e.target.checked)}
                className="accent-[#AB9FF2]"
              />
              <span>Send notification to each assigned user</span>
            </label>

            <button
              type="button"
              disabled={
                bulkBusy ||
                bulkPlan.assignments.length === 0 ||
                bulkPlan.errors.length > 0
              }
              onClick={() => void handleApplyBulkPaste()}
              className="min-h-[42px] px-5 rounded-xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] text-xs font-bold disabled:opacity-50"
            >
              {bulkBusy
                ? 'Assigning...'
                : `Assign ${bulkPlan.assignments.length} ${bulkCoin} Address(es)`}
            </button>
          </div>
        </div>
      )}

      {/* Search & Filter Controls */}
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search @username, email, UID, or address..."
              className="w-full min-h-[42px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] pl-10 pr-3 text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: `All (${humanUsers.length})` },
                { id: 'missing_active', label: `Missing ${activeCoin} (${stats.missingActive})` },
                { id: 'missing_any', label: 'Missing Any' },
                { id: 'assigned', label: `Assigned ${activeCoin}` },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className={`min-h-[36px] px-3 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap ${
                  filter === f.id
                    ? 'bg-[#AB9FF2] border-[#AB9FF2] text-[#0B0B0F]'
                    : 'bg-[#1C1C26] border-[#2C2C3D] text-zinc-300 hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {/* Users List */}
        {filteredUsers.length === 0 ? (
          <div className="py-12 text-center text-sm text-zinc-400">
            No traders match your current filter.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredUsers.map((u) => {
              const w = walletsByUid[u.uid];
              const savedBtc = getSavedBtc(u.uid);
              const savedSol = getSavedSol(u.uid);
              const curBtc = getCurrentBtc(u.uid);
              const curSol = getCurrentSol(u.uid);
              const isDirty =
                curBtc.trim() !== savedBtc || curSol.trim() !== savedSol;
              const isSaving = savingUid === u.uid;

              const btcDup =
                Boolean(curBtc.trim()) &&
                (duplicateMaps.btcOwners.get(curBtc.trim().toLowerCase())?.length || 0) > 1;
              const solDup =
                Boolean(curSol.trim()) &&
                (duplicateMaps.solOwners.get(curSol.trim())?.length || 0) > 1;

              return (
                <div
                  key={u.uid}
                  className={`rounded-2xl bg-[#1C1C26] border p-4 space-y-3 transition-colors ${
                    isDirty ? 'border-[#AB9FF2]/60' : 'border-[#2C2C3D]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <UserAvatar
                        src={u.avatar}
                        name={u.displayName || u.username}
                        size="sm"
                        color="#AB9FF2"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-white truncate">
                            @{u.username}
                          </span>
                          <span className="text-[11px] text-zinc-500">·</span>
                          <span className="text-[11px] text-zinc-400 truncate">
                            {w?.email || u.uid.slice(0, 10)}
                          </span>
                        </div>
                        <div className="text-[11px] text-zinc-500 font-mono-tabular">
                          BTC: {savedBtc ? 'Assigned' : 'Unassigned'} · SOL:{' '}
                          {savedSol ? 'Assigned' : 'Unassigned'}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {isDirty && (
                        <button
                          type="button"
                          onClick={() => clearDraftUid(u.uid)}
                          className="min-h-[36px] px-3 rounded-xl bg-[#14141B] border border-[#2C2C3D] text-xs text-zinc-400 hover:text-white"
                        >
                          Reset
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isSaving || !isDirty || btcDup || solDup}
                        onClick={() => void handleSaveRow(u)}
                        className="min-h-[36px] px-4 rounded-xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] text-xs font-bold flex items-center gap-1.5 disabled:opacity-40 whitespace-nowrap"
                      >
                        <Save className="w-3.5 h-3.5" />
                        <span>{isSaving ? 'Saving...' : 'Save'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    {/* BTC Address Field */}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span
                          className={
                            activeCoin === 'BTC'
                              ? 'font-semibold text-[#AB9FF2]'
                              : 'text-zinc-400'
                          }
                        >
                          Bitcoin (BTC) Address{activeCoin === 'BTC' ? ' · Active Coin' : ''}
                        </span>
                        {btcDup && (
                          <span className="text-red-400 font-semibold">
                            Duplicate with another user
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={curBtc}
                          onChange={(e) => setDraftField(u.uid, 'btc', e.target.value)}
                          placeholder="Assign unique BTC address (bc1...)"
                          className={`flex-1 min-h-[40px] rounded-xl bg-[#14141B] border px-3 text-xs font-mono-tabular text-white focus:outline-none ${
                            btcDup
                              ? 'border-red-500/70'
                              : 'border-[#2C2C3D] focus:border-[#AB9FF2]'
                          }`}
                        />
                        {curBtc.trim() && (
                          <>
                            <button
                              type="button"
                              title="Copy BTC address"
                              onClick={() => void copyAddress(curBtc.trim(), `${u.uid}-btc`)}
                              className="min-h-[40px] px-2.5 rounded-xl bg-[#14141B] border border-[#2C2C3D] text-zinc-400 hover:text-white"
                            >
                              {copiedKey === `${u.uid}-btc` ? (
                                <Check className="w-3.5 h-3.5 text-[#22C55E]" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              title="Clear BTC address"
                              onClick={() => setDraftField(u.uid, 'btc', '')}
                              className="min-h-[40px] px-2.5 rounded-xl bg-[#14141B] border border-[#2C2C3D] text-zinc-400 hover:text-red-400"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* SOL Address Field */}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span
                          className={
                            activeCoin === 'SOL'
                              ? 'font-semibold text-[#AB9FF2]'
                              : 'text-zinc-400'
                          }
                        >
                          Solana (SOL) Address{activeCoin === 'SOL' ? ' · Active Coin' : ''}
                        </span>
                        {solDup && (
                          <span className="text-red-400 font-semibold">
                            Duplicate with another user
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={curSol}
                          onChange={(e) => setDraftField(u.uid, 'sol', e.target.value)}
                          placeholder="Assign unique SOL address"
                          className={`flex-1 min-h-[40px] rounded-xl bg-[#14141B] border px-3 text-xs font-mono-tabular text-white focus:outline-none ${
                            solDup
                              ? 'border-red-500/70'
                              : 'border-[#2C2C3D] focus:border-[#AB9FF2]'
                          }`}
                        />
                        {curSol.trim() && (
                          <>
                            <button
                              type="button"
                              title="Copy SOL address"
                              onClick={() => void copyAddress(curSol.trim(), `${u.uid}-sol`)}
                              className="min-h-[40px] px-2.5 rounded-xl bg-[#14141B] border border-[#2C2C3D] text-zinc-400 hover:text-white"
                            >
                              {copiedKey === `${u.uid}-sol` ? (
                                <Check className="w-3.5 h-3.5 text-[#22C55E]" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              title="Clear SOL address"
                              onClick={() => setDraftField(u.uid, 'sol', '')}
                              className="min-h-[40px] px-2.5 rounded-xl bg-[#14141B] border border-[#2C2C3D] text-zinc-400 hover:text-red-400"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
