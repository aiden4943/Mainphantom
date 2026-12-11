import React, { useEffect, useMemo, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
import { useToast } from '../Toast';
import { saveCommunityScreenshotProfitRange } from '../../lib/actions/communityActions';
import { COMMUNITY_CATALOG } from '../../lib/communityCatalog';
import { db } from '../../lib/firebase';
import { formatUsd } from '../../lib/format';
import type { CommunityState } from '../../types';

interface AdminPnlLimitsPanelProps {
  liveRooms: Record<string, CommunityState>;
}

export const AdminPnlLimitsPanel: React.FC<AdminPnlLimitsPanelProps> = ({ liveRooms }) => {
  const { showToast } = useToast();
  const [groupSearch, setGroupSearch] = useState('');
  const [customStateRooms, setCustomStateRooms] = useState<Record<string, CommunityState>>({});
  const [selectedLiveDoc, setSelectedLiveDoc] = useState<CommunityState | null>(null);

  useEffect(() => {
    const unsubCustom = onSnapshot(
      query(
        collection(db, 'communities_state'),
        where('screenshotProfitMin', '>', 0),
        limit(200)
      ),
      (snap) => {
        const next: Record<string, CommunityState> = {};
        snap.forEach((d) => {
          next[d.id] = { id: d.id, ...(d.data() as Omit<CommunityState, 'id'>) };
        });
        setCustomStateRooms(next);
      },
      () => {
        // Fallback smoothly to liveRooms prop if query index/read unavailable
      }
    );
    return unsubCustom;
  }, []);

  const mergedRoomsMap = useMemo(() => ({ ...liveRooms, ...customStateRooms }), [liveRooms, customStateRooms]);

  const rooms = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; coin: string; category: string; description: string; badgeColor: string }
    >();
    for (const c of COMMUNITY_CATALOG) {
      map.set(c.id, c);
    }
    for (const r of Object.values(mergedRoomsMap)) {
      const prev = map.get(r.id);
      map.set(r.id, {
        id: r.id,
        name: r.name || prev?.name || r.id,
        coin: r.coin || prev?.coin || 'BTC',
        category: r.category || prev?.category || 'Majors',
        description: r.description || prev?.description || '',
        badgeColor: r.badgeColor || prev?.badgeColor || '#AB9FF2',
      });
    }
    return Array.from(map.values());
  }, [mergedRoomsMap]);

  const filteredRooms = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    if (!q) return rooms;
    return rooms.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.coin.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q)
    );
  }, [rooms, groupSearch]);

  const [selectedRoomId, setSelectedRoomId] = useState<string>('');
  const [minInput, setMinInput] = useState('');
  const [maxInput, setMaxInput] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!selectedRoomId && rooms.length > 0) {
      setSelectedRoomId(rooms[0].id);
    }
  }, [rooms, selectedRoomId]);

  useEffect(() => {
    if (filteredRooms.length > 0 && !filteredRooms.some((r) => r.id === selectedRoomId)) {
      setSelectedRoomId(filteredRooms[0].id);
    }
  }, [filteredRooms, selectedRoomId]);

  useEffect(() => {
    if (!selectedRoomId) {
      setSelectedLiveDoc(null);
      return;
    }
    const unsubSelected = onSnapshot(
      doc(db, 'communities_state', selectedRoomId),
      (snap) => {
        if (snap.exists()) {
          setSelectedLiveDoc({ id: snap.id, ...(snap.data() as Omit<CommunityState, 'id'>) });
        } else {
          setSelectedLiveDoc(null);
        }
      },
      () => {
        setSelectedLiveDoc(null);
      }
    );
    return unsubSelected;
  }, [selectedRoomId]);

  const selectedMeta = useMemo(
    () => rooms.find((r) => r.id === selectedRoomId) || null,
    [rooms, selectedRoomId]
  );
  const selectedState = selectedLiveDoc || (selectedRoomId ? mergedRoomsMap[selectedRoomId] : undefined);

  useEffect(() => {
    const minVal = selectedState?.screenshotProfitMin;
    const maxVal = selectedState?.screenshotProfitMax;
    setMinInput(typeof minVal === 'number' && Number.isFinite(minVal) ? String(minVal) : '');
    setMaxInput(typeof maxVal === 'number' && Number.isFinite(maxVal) ? String(maxVal) : '');
  }, [selectedRoomId, selectedState?.screenshotProfitMin, selectedState?.screenshotProfitMax]);

  const configuredRooms = useMemo(() => {
    return rooms
      .map((r) => {
        const st = r.id === selectedRoomId ? selectedState : mergedRoomsMap[r.id];
        if (
          typeof st?.screenshotProfitMin === 'number' &&
          typeof st?.screenshotProfitMax === 'number'
        ) {
          return {
            ...r,
            min: st.screenshotProfitMin,
            max: st.screenshotProfitMax,
          };
        }
        return null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [rooms, mergedRoomsMap, selectedRoomId, selectedState]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMeta) return;
    const minNum = Number(minInput);
    const maxNum = Number(maxInput);
    if (
      minInput.trim() === '' ||
      maxInput.trim() === '' ||
      !Number.isFinite(minNum) ||
      !Number.isFinite(maxNum) ||
      minNum < 1 ||
      maxNum > 10_000_000
    ) {
      showToast('Enter valid Min and Max profit amounts between $1 and $10,000,000.', 'error');
      return;
    }
    if (minNum > maxNum) {
      showToast('Min profit cannot be greater than Max profit.', 'error');
      return;
    }

    setBusy(true);
    try {
      const saved = await saveCommunityScreenshotProfitRange({
        communityId: selectedMeta.id,
        minProfitUsd: minNum,
        maxProfitUsd: maxNum,
        name: selectedMeta.name,
        coin: selectedMeta.coin,
        category: selectedMeta.category,
        description: selectedMeta.description,
        badgeColor: selectedMeta.badgeColor,
      });
      showToast(
        `Saved ${selectedMeta.name} PnL limit: ${formatUsd(saved.screenshotProfitMin ?? minNum)} – ${formatUsd(saved.screenshotProfitMax ?? maxNum)}.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save PnL profit limit.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    if (!selectedMeta) return;
    setBusy(true);
    try {
      await saveCommunityScreenshotProfitRange({
        communityId: selectedMeta.id,
        minProfitUsd: null,
        maxProfitUsd: null,
        name: selectedMeta.name,
        coin: selectedMeta.coin,
        category: selectedMeta.category,
        description: selectedMeta.description,
        badgeColor: selectedMeta.badgeColor,
      });
      setMinInput('');
      setMaxInput('');
      showToast(`Reset ${selectedMeta.name} PnL profit limit to default.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to reset PnL profit limit.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const hasCustomLimit =
    typeof selectedState?.screenshotProfitMin === 'number' &&
    typeof selectedState?.screenshotProfitMax === 'number';

  return (
    <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 font-bold text-sm text-white">
            <SlidersHorizontal className="w-4 h-4 text-[#AB9FF2]" />
            <span>Auto-Generated PnL Card Profit Limit (Per Group)</span>
          </div>
          <p className="text-xs text-zinc-400">
            Pick a community group (for example SOL vs BTC) and set the Min and Max USD range shown on auto-generated PnL cards.
          </p>
        </div>

        <span className="text-xs font-mono-tabular px-3 py-1.5 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-[#AB9FF2]">
          {hasCustomLimit
            ? `Active: ${formatUsd(selectedState!.screenshotProfitMin!)} – ${formatUsd(selectedState!.screenshotProfitMax!)}`
            : 'Default: $10,400 – $34,899'}
        </span>
      </div>

      <form onSubmit={(e) => void handleSave(e)} className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="text-xs text-zinc-400 block mb-1">Filter Group</label>
            <input
              type="search"
              value={groupSearch}
              onChange={(e) => setGroupSearch(e.target.value)}
              placeholder="Search group name or coin (e.g. SOL, BTC)..."
              className="w-full min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
            />
          </div>
          <div>
            <label className="text-xs text-zinc-400 block mb-1">Select Group</label>
            <select
              value={selectedRoomId}
              onChange={(e) => setSelectedRoomId(e.target.value)}
              className="w-full min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
            >
              {filteredRooms.map((r) => {
                const st = r.id === selectedRoomId ? selectedState : mergedRoomsMap[r.id];
                const customTag =
                  typeof st?.screenshotProfitMin === 'number' &&
                  typeof st?.screenshotProfitMax === 'number'
                    ? ` [${formatUsd(st.screenshotProfitMin)} – ${formatUsd(st.screenshotProfitMax)}]`
                    : '';
                return (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.coin}){customTag}
                  </option>
                );
              })}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <div>
            <label className="text-xs text-zinc-400 block mb-1">Min Profit ($)</label>
            <input
              type="number"
              step="any"
              min={1}
              max={10000000}
              value={minInput}
              onChange={(e) => setMinInput(e.target.value)}
              placeholder="e.g. 500"
              className="w-full min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
            />
          </div>

          <div>
            <label className="text-xs text-zinc-400 block mb-1">Max Profit ($)</label>
            <input
              type="number"
              step="any"
              min={1}
              max={10000000}
              value={maxInput}
              onChange={(e) => setMaxInput(e.target.value)}
              placeholder="e.g. 600"
              className="w-full min-h-[42px] rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm font-mono-tabular text-white focus:outline-none focus:border-[#AB9FF2]"
            />
          </div>

          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={busy || !selectedMeta}
              className="flex-1 min-h-[42px] px-4 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold disabled:opacity-40"
            >
              {busy ? 'Saving...' : 'Save Limit'}
            </button>
            {hasCustomLimit && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleReset()}
                className="min-h-[42px] px-3 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] text-xs font-semibold text-zinc-300 hover:border-[#AB9FF2]/60 disabled:opacity-40"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </form>

      {configuredRooms.length > 0 && (
        <div className="pt-2 border-t border-[#23232F] space-y-2">
          <div className="text-[11px] font-semibold text-zinc-400">
            Groups with Custom PnL Limits ({configuredRooms.length})
          </div>
          <div className="flex flex-wrap gap-2">
            {configuredRooms.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setGroupSearch('');
                  setSelectedRoomId(item.id);
                }}
                className={`min-h-[34px] px-3 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors ${
                  selectedRoomId === item.id
                    ? 'bg-[#AB9FF2] text-[#0B0B0F] font-bold'
                    : 'bg-[#1C1C26] border border-[#2C2C3D] text-zinc-200 hover:border-[#AB9FF2]'
                }`}
              >
                <span>{item.name}</span>
                <span className="font-mono-tabular font-bold">
                  {formatUsd(item.min)} – {formatUsd(item.max)}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
