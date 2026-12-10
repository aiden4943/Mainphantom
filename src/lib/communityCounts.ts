import type { CommunityState } from '../types';

export function getSeededCommunityCounts(communityId: string): { memberBase: number; onlineBase: number } {
  let hash = 0;
  for (let i = 0; i < communityId.length; i++) {
    hash = (hash * 31 + communityId.charCodeAt(i)) >>> 0;
  }
  const memberBase = 160 + (hash % 180);
  const onlineBase = Math.max(40, Math.round(memberBase * (0.62 + ((hash % 15) / 100))));
  return { memberBase, onlineBase };
}

/**
 * Single shared source of truth for member & online counts across:
 * - Community list card
 * - Chat room header
 * - Members drawer/panel
 * Uses stored base (when liveState exists) or deterministic catalog seed + synchronized 60s drift.
 */
export function getCommunityCounts(
  communityId: string,
  liveState?: Partial<CommunityState> | null
): { membersCount: number; onlineCount: number } {
  const seed = getSeededCommunityCounts(communityId);
  const memberBase =
    typeof liveState?.memberBase === 'number' && liveState.memberBase > 0
      ? liveState.memberBase
      : seed.memberBase;
  const onlineBase =
    typeof liveState?.onlineBase === 'number' && liveState.onlineBase > 0
      ? liveState.onlineBase
      : seed.onlineBase;

  // Deterministic synchronized slow drift so every device/card/header reads the exact same number
  const timeBucket = Math.floor(Date.now() / 60_000);
  let h = timeBucket;
  for (let i = 0; i < communityId.length; i++) {
    h = (h * 33 + communityId.charCodeAt(i)) >>> 0;
  }
  const onlineDrift = (h % 9) - 4; // -4 .. +4
  const membersCount = Math.max(1, Math.round(memberBase));
  const onlineCount = Math.min(membersCount, Math.max(12, Math.round(onlineBase + onlineDrift)));

  return { membersCount, onlineCount };
}
