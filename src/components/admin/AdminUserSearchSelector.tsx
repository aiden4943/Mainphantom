import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Search, UserCheck } from 'lucide-react';
import { UserAvatar } from '../Avatar';
import { adminLookupUserRecord } from '../../lib/actions/adminActions';
import type { UserProfile, UserWallet } from '../../types';

interface AdminUserSearchSelectorProps {
  users: UserProfile[];
  walletsByUid: Record<string, UserWallet | null>;
  selectedUid: string | null;
  onSelectUser: (user: UserProfile, wallet: UserWallet | null) => void;
  onUserDiscovered?: (user: UserProfile, wallet: UserWallet | null) => void;
  excludeBots?: boolean;
  title?: string;
}

export const AdminUserSearchSelector: React.FC<AdminUserSearchSelectorProps> = ({
  users,
  walletsByUid,
  selectedUid,
  onSelectUser,
  onUserDiscovered,
  excludeBots = true,
  title = 'Find User',
}) => {
  const [search, setSearch] = useState('');
  const [lookingUpUid, setLookingUpUid] = useState(false);

  const visiblePool = useMemo(() => {
    const base = excludeBots ? users.filter((u) => !u.uid.startsWith('bot_')) : users;
    return [...base].sort((a, b) => {
      const aBot = a.uid.startsWith('bot_') ? 1 : 0;
      const bBot = b.uid.startsWith('bot_') ? 1 : 0;
      if (aBot !== bBot) return aBot - bBot;
      return a.username.localeCompare(b.username);
    });
  }, [users, excludeBots]);

  const filtered = useMemo(() => {
    const raw = search.trim().toLowerCase();
    const q = raw.replace(/^@/, '');
    if (!q) return visiblePool;
    return visiblePool.filter((u) => {
      const w = walletsByUid[u.uid];
      const email = (w?.email || '').toLowerCase();
      return (
        u.username.toLowerCase().includes(q) ||
        (u.displayName || '').toLowerCase().includes(q) ||
        u.uid.toLowerCase().includes(q) ||
        email.includes(raw)
      );
    });
  }, [visiblePool, walletsByUid, search]);

  useEffect(() => {
    const candidate = search.trim();
    if (!candidate || filtered.length > 0) return;
    if (!/^[a-zA-Z0-9_-]{12,128}$/.test(candidate)) return;

    let cancelled = false;
    setLookingUpUid(true);
    void adminLookupUserRecord(candidate)
      .then((res) => {
        if (cancelled || !res) return;
        onUserDiscovered?.(res.profile, res.wallet);
      })
      .finally(() => {
        if (!cancelled) setLookingUpUid(false);
      });

    return () => {
      cancelled = true;
    };
  }, [search, filtered.length, onUserDiscovered]);

  return (
    <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-4 space-y-3">
      <div className="flex items-center justify-between px-1">
        <span className="text-xs font-semibold text-zinc-400">
          {title} ({filtered.length})
        </span>
        {search.trim() && (
          <span className="text-[11px] text-zinc-500">
            Matches from {visiblePool.length} accounts
          </span>
        )}
      </div>

      <div className="relative">
        <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by username, email, or user ID..."
          className="w-full min-h-[42px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] pl-10 pr-9 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#AB9FF2]"
        />
        {lookingUpUid && (
          <Loader2 className="w-4 h-4 text-[#AB9FF2] animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
        )}
      </div>

      <div className="max-h-[460px] overflow-y-auto space-y-2 pr-1">
        {filtered.length === 0 ? (
          <div className="py-10 text-center text-xs text-zinc-500">
            No matching user found for &ldquo;{search.trim()}&rdquo;.
          </div>
        ) : (
          filtered.map((u) => {
            const w = walletsByUid[u.uid] || null;
            const selected = selectedUid === u.uid;
            return (
              <button
                key={u.uid}
                type="button"
                onClick={() => onSelectUser(u, w)}
                className={`w-full text-left rounded-2xl p-3 border flex items-center justify-between gap-2.5 transition-colors ${
                  selected
                    ? 'bg-[#1C1C26] border-[#AB9FF2]'
                    : 'bg-[#1C1C26]/50 border-[#23232F] hover:border-[#2C2C3D]'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <UserAvatar
                    src={u.avatar}
                    name={u.displayName || u.username}
                    size="sm"
                    color="#AB9FF2"
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-semibold text-white truncate">
                        @{u.username}
                      </span>
                      {u.role !== 'user' && (
                        <span className="px-1.5 py-0.5 rounded bg-[#AB9FF2]/15 text-[#AB9FF2] text-[10px] font-semibold uppercase">
                          {u.role}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-zinc-400 truncate">
                      {w?.email ? w.email : u.uid}
                    </div>
                    {w?.email && (
                      <div className="text-[10px] font-mono-tabular text-zinc-500 truncate">
                        ID: {u.uid}
                      </div>
                    )}
                  </div>
                </div>

                <div className="text-right shrink-0">
                  {selected ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#AB9FF2]">
                      <UserCheck className="w-3.5 h-3.5" />
                      Selected
                    </span>
                  ) : (
                    <span className="text-[11px] font-semibold text-zinc-400">
                      {u.banned ? (
                        <span className="text-[#EF4444]">Banned</span>
                      ) : u.frozen ? (
                        <span className="text-amber-400">Frozen</span>
                      ) : (
                        <span className="text-[#22C55E]">Active</span>
                      )}
                    </span>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};
