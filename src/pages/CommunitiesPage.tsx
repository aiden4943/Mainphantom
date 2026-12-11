import React, { useEffect, useMemo, useState } from 'react';
import { Check, Clock, Lock, Search, ShieldCheck } from 'lucide-react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { useNavigate } from 'react-router-dom';
import { CoinBadge } from '../components/Avatar';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { requestCommunityJoin } from '../lib/actions/kycSupportActions';
import { COMMUNITY_CATALOG, COMMUNITY_CATEGORIES } from '../lib/communityCatalog';
import { getCommunityCounts } from '../lib/communityCounts';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import type { CommunityCatalogItem, CommunityState } from '../types';

const PAGE_SIZE = 24;

export const CommunitiesPage: React.FC = () => {
  const { memberships, isSiteAdmin } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [category, setCategory] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [customRooms, setCustomRooms] = useState<CommunityCatalogItem[]>([]);
  const [liveStates, setLiveStates] = useState<Record<string, CommunityState>>({});
  const [joiningId, setJoiningId] = useState<string | null>(null);

  // Load any custom admin-created communities (bounded small query)
  useEffect(() => {
    const unsub = onSnapshot(
      query(collection(db, 'communities_state'), where('custom', '==', true)),
      (snap) => {
        const customs: CommunityCatalogItem[] = [];
        const states: Record<string, CommunityState> = {};
        snap.forEach((d) => {
          const data = d.data() as CommunityState;
          states[d.id] = { ...data, id: d.id };
          customs.push({
            id: d.id,
            name: data.name || d.id,
            category: data.category || 'Signals',
            coin: data.coin || 'BTC',
            badgeColor: data.badgeColor || '#AB9FF2',
            description: data.description || 'Trading community desk.',
            custom: true,
          });
        });
        setCustomRooms(customs);
        setLiveStates((prev) => ({ ...prev, ...states }));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'communities_state/custom')
    );
    return unsub;
  }, []);

  const allCommunities = useMemo(() => {
    const existingIds = new Set(COMMUNITY_CATALOG.map((c) => c.id));
    const extras = customRooms.filter((c) => !existingIds.has(c.id));
    return [...extras, ...COMMUNITY_CATALOG];
  }, [customRooms]);

  const joinedIds = useMemo(() => {
    const set = new Set<string>();
    for (const [id, m] of Object.entries(memberships)) {
      if (m.status === 'approved' || m.status === 'muted') {
        set.add(id);
      }
    }
    return set;
  }, [memberships]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allCommunities.filter((c) => {
      if (category === 'Joined' && !joinedIds.has(c.id)) return false;
      if (category !== 'All' && category !== 'Joined' && c.category !== category) return false;
      if (
        q &&
        !c.name.toLowerCase().includes(q) &&
        !c.coin.toLowerCase().includes(q) &&
        !c.description.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [allCommunities, category, search, joinedIds]);

  const pinnedJoined = useMemo(
    () => allCommunities.filter((c) => joinedIds.has(c.id)),
    [allCommunities, joinedIds]
  );

  const visibleList = useMemo(
    () => filtered.slice(0, visibleCount),
    [filtered, visibleCount]
  );

  const handleJoinAction = async (c: CommunityCatalogItem) => {
    const mem = memberships[c.id];
    if (isSiteAdmin || mem?.status === 'approved' || mem?.status === 'muted') {
      navigate(`/communities/${c.id}`);
      return;
    }
    if (mem?.status === 'pending') {
      showToast(`Your request to join ${c.name} is pending admin approval.`, 'info');
      return;
    }
    if (mem?.status === 'kicked') {
      showToast(`You were removed from ${c.name} by an administrator.`, 'error');
      return;
    }

    setJoiningId(c.id);
    try {
      const res = await requestCommunityJoin({
        communityId: c.id,
        communityName: c.name,
      });
      if (res.status === 'approved' || res.status === 'muted') {
        showToast(`You are already an approved member of ${c.name}.`, 'success');
        navigate(`/communities/${c.id}`);
      } else {
        showToast(`Join request submitted for ${c.name}. Pending approval.`, 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to submit join request.', 'error');
    } finally {
      setJoiningId(null);
    }
  };

  const renderCard = (c: CommunityCatalogItem) => {
    const mem = memberships[c.id];
    const isJoined = isSiteAdmin || mem?.status === 'approved' || mem?.status === 'muted';
    const isPending = !isSiteAdmin && mem?.status === 'pending';
    const isKicked = !isSiteAdmin && mem?.status === 'kicked';
    const isRejected = !isSiteAdmin && mem?.status === 'rejected';
    const counts = getCommunityCounts(c.id, liveStates[c.id]);
    const isLocked = liveStates[c.id]?.locked;

    return (
      <div
        key={c.id}
        className="rounded-3xl bg-[#14141B] border border-[#23232F] p-4 sm:p-5 flex flex-col justify-between gap-4 hover:border-[#323246] transition-colors"
      >
        <div className="space-y-3">
          <div className="flex items-start gap-3">
            <CoinBadge coin={c.coin} color={c.badgeColor} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <h3 className="text-base font-bold text-white truncate">{c.name}</h3>
                {isLocked && <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
              </div>
              <div className="text-xs text-zinc-400 font-mono-tabular">
                {c.category} · {counts.membersCount} members
              </div>
            </div>
          </div>

          <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed line-clamp-2">
            {c.description}
          </p>
        </div>

        <div className="flex items-center justify-between gap-3 pt-1">
          <span className="text-xs font-mono-tabular text-[#22C55E] font-medium">
            {counts.onlineCount} online now
          </span>

          {isJoined ? (
            <div className="flex items-center gap-2 shrink-0">
              <span className="min-h-[32px] px-2.5 rounded-lg bg-[#22C55E]/15 border border-[#22C55E]/30 text-[#4ADE80] text-[11px] font-bold whitespace-nowrap inline-flex items-center gap-1">
                <Check className="w-3 h-3" />
                <span>Joined</span>
              </span>
              <button
                type="button"
                onClick={() => navigate(`/communities/${c.id}`)}
                className="min-h-[40px] px-4 rounded-xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] text-xs font-bold transition-colors whitespace-nowrap shrink-0"
              >
                Open Chat
              </button>
            </div>
          ) : isPending ? (
            <span className="min-h-[40px] px-3.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-semibold whitespace-nowrap shrink-0 inline-flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              <span>Pending Approval</span>
            </span>
          ) : isKicked ? (
            <span className="min-h-[40px] px-3.5 rounded-xl bg-red-500/15 border border-red-500/30 text-red-300 text-xs font-semibold whitespace-nowrap shrink-0 inline-flex items-center">
              Removed
            </span>
          ) : (
            <button
              type="button"
              disabled={joiningId === c.id}
              onClick={() => void handleJoinAction(c)}
              className="min-h-[40px] px-4 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-white hover:border-[#AB9FF2] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              {joiningId === c.id
                ? 'Submitting...'
                : isRejected
                  ? 'Request Again'
                  : 'Join Community'}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="max-w-7xl mx-auto p-4 lg:p-6 space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Trading Communities</h1>
        <p className="text-sm text-zinc-400">
          {allCommunities.length} live trading desks · Click Join Community to request access to chats &amp; signals
        </p>
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="w-4 h-4 text-zinc-400 absolute left-4 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setVisibleCount(PAGE_SIZE);
          }}
          placeholder={`Search ${allCommunities.length} communities...`}
          className="w-full min-h-[48px] rounded-2xl bg-[#14141B] border border-[#23232F] pl-11 pr-4 text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#AB9FF2]"
        />
      </div>

      {/* Category Filter Chips with smooth scroll fade */}
      <div className="flex items-center gap-2 scroll-x-fade pb-1">
        {COMMUNITY_CATEGORIES.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => {
              setCategory(cat);
              setVisibleCount(PAGE_SIZE);
            }}
            className={`min-h-[40px] px-4 rounded-2xl text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
              category === cat
                ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                : 'bg-[#14141B] border border-[#23232F] text-zinc-300 hover:text-white'
            }`}
          >
            {cat}
            {cat === 'Joined' && pinnedJoined.length > 0 ? ` (${pinnedJoined.length})` : ''}
          </button>
        ))}
      </div>

      {/* Pinned Joined Shelf when on All */}
      {category === 'All' && !search && pinnedJoined.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-[#AB9FF2]">
            <ShieldCheck className="w-4 h-4" />
            <span>Your Joined Desks ({pinnedJoined.length})</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {pinnedJoined.map(renderCard)}
          </div>
        </section>
      )}

      {/* Community Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {visibleList.map(renderCard)}
      </div>

      {filtered.length === 0 && (
        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-10 text-center text-sm text-zinc-400">
          No communities match your filter.
        </div>
      )}

      {visibleCount < filtered.length && (
        <div className="flex justify-center pt-2">
          <button
            type="button"
            onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
            className="min-h-[44px] px-6 rounded-2xl bg-[#14141B] border border-[#23232F] hover:border-[#AB9FF2] text-sm font-semibold text-white"
          >
            Load more ({filtered.length - visibleCount} remaining)
          </button>
        </div>
      )}
    </div>
  );
};
