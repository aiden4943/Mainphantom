import type { CommunityCatalogItem } from '../types';

export const COMMUNITY_CATEGORIES = [
  'All',
  'Joined',
  'Majors',
  'Signals',
  'Trending',
  'Memes',
  'Forex',
  'Metals',
  'DeFi',
  'Macro',
] as const;

const FEATURED_COMMUNITIES: CommunityCatalogItem[] = [
  {
    id: 'btc-alpha-desk',
    name: 'Bitcoin Alpha Desk',
    category: 'Majors',
    coin: 'BTC',
    badgeColor: '#F7931A',
    description: 'Real-time BTC spot & perp signals, macro liquidity levels, and 24/7 trader orderflow.',
  },
  {
    id: 'sol-perps-club',
    name: 'Solana Perps Club',
    category: 'Majors',
    coin: 'SOL',
    badgeColor: '#14F195',
    description: 'High-speed SOL momentum setups, DEX breakout tracking, and community signals.',
  },
  {
    id: 'phantomx-vip-signals',
    name: 'PhantomX VIP Signals',
    category: 'Signals',
    coin: 'PHNX',
    badgeColor: '#AB9FF2',
    description: 'Flagship signal desk with structured 5m-1h setups, liquidity tracking, and trade reviews.',
  },
  {
    id: 'zcash-privacy-guild',
    name: 'Zcash Privacy Guild',
    category: 'Trending',
    coin: 'ZEC',
    badgeColor: '#F4B728',
    description: 'Zero-knowledge asset research, ZEC breakout setups, and chart discussions.',
  },
  {
    id: 'base-noice-trenchers',
    name: 'Base & Noice Trenchers',
    category: 'Memes',
    coin: 'NOIC',
    badgeColor: '#3B82F6',
    description: 'Base ecosystem tokens, high-momentum meme launches, and live volume scanners.',
  },
  {
    id: 'ethereum-institutional',
    name: 'Ethereum Institutional',
    category: 'Majors',
    coin: 'ETH',
    badgeColor: '#627EEA',
    description: 'ETH/BTC rotation calls, L2 ecosystem flows, and funding rate arbitrage.',
  },
  {
    id: 'pumpfun-momentum-room',
    name: 'Pump.fun Momentum Room',
    category: 'Memes',
    coin: 'PUMP',
    badgeColor: '#22C55E',
    description: 'Fast-moving Solana launchpad setups, liquidity traps, and real-time chat.',
  },
  {
    id: 'starpower-syndicate',
    name: 'Starpower Syndicate',
    category: 'Trending',
    coin: 'STAR',
    badgeColor: '#EAB308',
    description: 'Altcoin rotation desk, breakout alerts, and intraday momentum structure.',
  },
];

const COIN_POOL = [
  { coin: 'BTC', color: '#F7931A' },
  { coin: 'ETH', color: '#627EEA' },
  { coin: 'SOL', color: '#14F195' },
  { coin: 'BNB', color: '#F3BA2F' },
  { coin: 'XRP', color: '#3B82F6' },
  { coin: 'AVAX', color: '#E84142' },
  { coin: 'LINK', color: '#2A5ADA' },
  { coin: 'DOGE', color: '#C2A633' },
  { coin: 'ARB', color: '#28A0F0' },
  { coin: 'SUI', color: '#4DA2FF' },
  { coin: 'TON', color: '#0098EA' },
  { coin: 'PEPE', color: '#22C55E' },
  { coin: 'EUR', color: '#38BDF8' },
  { coin: 'GBP', color: '#A855F7' },
  { coin: 'JPY', color: '#F43F5E' },
  { coin: 'XAU', color: '#FBBF24' },
  { coin: 'XAG', color: '#94A3B8' },
  { coin: 'INJ', color: '#8B5CF6' },
  { coin: 'TIA', color: '#AB9FF2' },
  { coin: 'NEAR', color: '#10B981' },
];

const DESK_PREFIXES = [
  'Apex', 'Vanguard', 'Vertex', 'Obsidian', 'Horizon', 'Meridian', 'Prime', 'Quantum',
  'Kestrel', 'Citadel', 'Atlas', 'Aurora', 'Cobalt', 'Vector', 'Strata', 'Summit',
  'Frontier', 'Kinetic', 'Veloce', 'Delta', 'Gamma', 'Sigma', 'Omega', 'Beacon',
  'Solstice', 'Pulse', 'Catalyst', 'Helios', 'Monarch', 'Trident', 'Pinnacle', 'Northstar',
];

const DESK_SUFFIXES = [
  'Orderflow', 'Scalp Desk', 'Liquidity Hub', 'Swing Room', 'VIP Desk', 'Tape Readers',
  'Perps Floor', 'Chart Lab', 'Breakout Room', 'Macro Desk', 'Execution Pod', 'Alpha Room',
  'Quant Club', 'Precision Desk', 'Momentum Guild', 'Market Makers',
];

const CATEGORIES_CYCLE = ['Majors', 'Signals', 'Trending', 'Memes', 'Forex', 'Metals', 'DeFi', 'Macro'];

function buildCatalog(): CommunityCatalogItem[] {
  const items: CommunityCatalogItem[] = [...FEATURED_COMMUNITIES];
  let idx = 0;
  while (items.length < 508) {
    const p = DESK_PREFIXES[idx % DESK_PREFIXES.length];
    const s = DESK_SUFFIXES[Math.floor(idx / DESK_PREFIXES.length) % DESK_SUFFIXES.length];
    const coinItem = COIN_POOL[(idx * 3 + Math.floor(idx / 7)) % COIN_POOL.length];
    const cat =
      coinItem.coin === 'EUR' || coinItem.coin === 'GBP' || coinItem.coin === 'JPY'
        ? 'Forex'
        : coinItem.coin === 'XAU' || coinItem.coin === 'XAG'
          ? 'Metals'
          : CATEGORIES_CYCLE[idx % CATEGORIES_CYCLE.length];

    const numSuffix = Math.floor(idx / (DESK_PREFIXES.length * DESK_SUFFIXES.length));
    const name = `${p} ${coinItem.coin} ${s}${numSuffix > 0 ? ` ${numSuffix + 1}` : ''}`;
    const id = `${p.toLowerCase()}-${coinItem.coin.toLowerCase()}-${idx + 1}`;
    items.push({
      id,
      name,
      category: cat,
      coin: coinItem.coin,
      badgeColor: coinItem.color,
      description: `Live ${coinItem.coin} intraday setups, liquidity zones, and real-time ${cat.toLowerCase()} execution commentary.`,
    });
    idx++;
  }
  return items;
}

export const COMMUNITY_CATALOG: CommunityCatalogItem[] = buildCatalog();

export function findCatalogCommunity(id: string): CommunityCatalogItem | undefined {
  return COMMUNITY_CATALOG.find((c) => c.id === id);
}
