import { addDoc, collection, serverTimestamp } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { auth, db } from '../firebase';
import { friendlyErrorMessage } from '../firestoreErrors';

import type { NotificationSeverity, PlatformSettings } from '../../types';

const LEGACY_CRYPTO_ADDR_RE = /^(0x71c|VIRT-)/i;
const LEGACY_CRYPTO_NET_RE = /(erc-20|trc-20|virtual practice|virtual desk)/i;

export const DEFAULT_PLATFORM_SETTINGS: PlatformSettings = {
  minDeposit: 10,
  maxDeposit: 50000,
  minWithdrawal: 20,
  maxWithdrawal: 25000,
  maxProfitPct: 1000,
  maxLossPct: 100,
  minResultPct: 0.5,
  withdrawalFee: 2.5,
  gasFee: 1.5,
  swapFeePct: 5,
  minTradeAmount: 1,
  maxTradeAmount: 500000,
  maxSignalProfitPct: 1000,
  maxSignalLossPct: 100,
  minSignalResultPct: 0.5,
  defaultSignalDurations: [5, 15, 30, 60],
  depositAddress: '',
  depositNetwork: 'Bitcoin (BTC)',
  depositCryptoCoin: 'BTC',
  depositCryptoActive: true,
  btcDepositAddress: '',
  solDepositAddress: '',
  tradeAccountAddress: '',
  solUsdRate: null,
  solRateUpdatedAtMs: null,
  solRateUpdatedBy: '',
  priceRefreshSeconds: 30,
  startingBonus: 0,
  referralBonus: 15,
  maintenanceMode: false,
};

export function normalizePlatformSettings(raw?: Record<string, unknown> | null): PlatformSettings {
  const merged = { ...DEFAULT_PLATFORM_SETTINGS, ...(raw || {}) };
  const rawAddr = String(merged.depositAddress || '').trim();
  const rawNet = String(merged.depositNetwork || '').trim();
  const depositCryptoCoin: 'BTC' | 'SOL' =
    String(merged.depositCryptoCoin || '').toUpperCase() === 'SOL' ? 'SOL' : 'BTC';
  const btcDepositAddress = String(merged.btcDepositAddress || '').trim();
  const solDepositAddress = String(merged.solDepositAddress || '').trim();
  const activeCryptoAddr = depositCryptoCoin === 'SOL' ? solDepositAddress : btcDepositAddress;
  const depositAddress =
    activeCryptoAddr ||
    (!rawAddr || LEGACY_CRYPTO_ADDR_RE.test(rawAddr)
      ? DEFAULT_PLATFORM_SETTINGS.depositAddress
      : rawAddr);
  const depositNetwork =
    depositCryptoCoin === 'SOL'
      ? 'Solana (SOL)'
      : !rawNet || LEGACY_CRYPTO_NET_RE.test(rawNet)
        ? 'Bitcoin (BTC)'
        : rawNet;
  const rawRefresh = Number(merged.priceRefreshSeconds);
  const priceRefreshSeconds = Number.isFinite(rawRefresh)
    ? Math.min(300, Math.max(10, Math.round(rawRefresh)))
    : DEFAULT_PLATFORM_SETTINGS.priceRefreshSeconds;
  const rawSwapFee = Number(merged.swapFeePct);
  const swapFeePct = Number.isFinite(rawSwapFee)
    ? Math.min(50, Math.max(0, Number(rawSwapFee.toFixed(2))))
    : 5;
  const rawGasFee = Number(merged.gasFee);
  const gasFee = Number.isFinite(rawGasFee)
    ? Math.min(5000, Math.max(0, Number(rawGasFee.toFixed(2))))
    : DEFAULT_PLATFORM_SETTINGS.gasFee;
  const rawWithdrawalFee = Number(merged.withdrawalFee);
  const withdrawalFee = Number.isFinite(rawWithdrawalFee)
    ? Math.min(5000, Math.max(0, Number(rawWithdrawalFee.toFixed(2))))
    : DEFAULT_PLATFORM_SETTINGS.withdrawalFee;
  const rawMaxProfit = Number(merged.maxSignalProfitPct ?? merged.maxProfitPct);
  const maxProfitPct =
    Number.isFinite(rawMaxProfit) && rawMaxProfit > 0
      ? rawMaxProfit
      : DEFAULT_PLATFORM_SETTINGS.maxProfitPct;
  const rawMaxLoss = Number(merged.maxSignalLossPct ?? merged.maxLossPct);
  const maxLossPct =
    Number.isFinite(rawMaxLoss) && rawMaxLoss >= 1 && rawMaxLoss <= 100
      ? rawMaxLoss
      : DEFAULT_PLATFORM_SETTINGS.maxLossPct;
  const rawMinResult = Number(merged.minSignalResultPct ?? merged.minResultPct);
  const ceilingMin = Math.min(maxProfitPct, maxLossPct);
  const minResultPct =
    Number.isFinite(rawMinResult) && rawMinResult > 0 && rawMinResult <= ceilingMin
      ? rawMinResult
      : Math.min(DEFAULT_PLATFORM_SETTINGS.minResultPct, ceilingMin);
  const rawMinTrade = Number(merged.minTradeAmount);
  const minTradeAmount =
    Number.isFinite(rawMinTrade) && rawMinTrade > 0
      ? rawMinTrade
      : DEFAULT_PLATFORM_SETTINGS.minTradeAmount;
  const rawMaxTrade = Number(merged.maxTradeAmount);
  const maxTradeAmount =
    Number.isFinite(rawMaxTrade) && rawMaxTrade >= minTradeAmount
      ? rawMaxTrade
      : Math.max(minTradeAmount, DEFAULT_PLATFORM_SETTINGS.maxTradeAmount);
  const rawDurations = Array.isArray(merged.defaultSignalDurations)
    ? merged.defaultSignalDurations
        .map((d) => Math.round(Number(d)))
        .filter((d) => Number.isFinite(d) && d >= 1 && d <= 1440)
    : [];
  const defaultSignalDurations =
    rawDurations.length > 0
      ? Array.from(new Set(rawDurations)).sort((a, b) => a - b)
      : [...DEFAULT_PLATFORM_SETTINGS.defaultSignalDurations];

  const rawSolRate =
    merged.solUsdRate === null ||
    merged.solUsdRate === undefined ||
    String(merged.solUsdRate).trim() === ''
      ? NaN
      : Number(merged.solUsdRate);
  const solUsdRate =
    Number.isFinite(rawSolRate) && rawSolRate > 0 && rawSolRate <= 10_000_000
      ? Number(rawSolRate.toFixed(6))
      : null;
  const rawSolUpdatedAt = merged.solRateUpdatedAtMs === null || merged.solRateUpdatedAtMs === undefined
    ? NaN
    : Number(merged.solRateUpdatedAtMs);
  const solRateUpdatedAtMs =
    solUsdRate !== null && Number.isFinite(rawSolUpdatedAt) && rawSolUpdatedAt > 0
      ? rawSolUpdatedAt
      : null;
  const solRateUpdatedBy =
    solUsdRate !== null && typeof merged.solRateUpdatedBy === 'string'
      ? merged.solRateUpdatedBy.trim().slice(0, 64)
      : '';

  return {
    minDeposit: Number(merged.minDeposit ?? DEFAULT_PLATFORM_SETTINGS.minDeposit),
    maxDeposit: Number(merged.maxDeposit ?? DEFAULT_PLATFORM_SETTINGS.maxDeposit),
    minWithdrawal: Number(merged.minWithdrawal ?? DEFAULT_PLATFORM_SETTINGS.minWithdrawal),
    maxWithdrawal: Number(merged.maxWithdrawal ?? DEFAULT_PLATFORM_SETTINGS.maxWithdrawal),
    maxProfitPct,
    maxLossPct,
    minResultPct,
    withdrawalFee,
    gasFee,
    swapFeePct,
    minTradeAmount,
    maxTradeAmount,
    maxSignalProfitPct: maxProfitPct,
    maxSignalLossPct: maxLossPct,
    minSignalResultPct: minResultPct,
    defaultSignalDurations,
    depositAddress,
    depositNetwork,
    depositCryptoCoin,
    depositCryptoActive: merged.depositCryptoActive !== false,
    btcDepositAddress,
    solDepositAddress,
    tradeAccountAddress: String(merged.tradeAccountAddress || '').trim().slice(0, 128),
    solUsdRate,
    solRateUpdatedAtMs,
    solRateUpdatedBy,
    priceRefreshSeconds,
    startingBonus: Number(merged.startingBonus ?? DEFAULT_PLATFORM_SETTINGS.startingBonus),
    referralBonus: Number(merged.referralBonus ?? DEFAULT_PLATFORM_SETTINGS.referralBonus),
    maintenanceMode: Boolean(merged.maintenanceMode),
  };
}

export const DEFAULT_COINS = [
  { id: 'BTCUSDT', symbol: 'BTC/USDT', name: 'Bitcoin', category: 'crypto', decimals: 2, spreadBps: 4, maxLeverage: 100, basePrice: 94250, change24h: 2.45, high24h: 95400, low24h: 91800, volume24h: 2450000000, active: true, badgeColor: '#F7931A' },
  { id: 'ETHUSDT', symbol: 'ETH/USDT', name: 'Ethereum', category: 'crypto', decimals: 2, spreadBps: 5, maxLeverage: 100, basePrice: 3420, change24h: 1.82, high24h: 3495, low24h: 3310, volume24h: 1180000000, active: true, badgeColor: '#627EEA' },
  { id: 'SOLUSDT', symbol: 'SOL/USDT', name: 'Solana', category: 'crypto', decimals: 2, spreadBps: 6, maxLeverage: 50, basePrice: 214.6, change24h: 4.18, high24h: 221.0, low24h: 204.2, volume24h: 680000000, active: true, badgeColor: '#14F195' },
  { id: 'BNBUSDT', symbol: 'BNB/USDT', name: 'BNB', category: 'crypto', decimals: 2, spreadBps: 6, maxLeverage: 50, basePrice: 685.4, change24h: 0.94, high24h: 694.0, low24h: 672.1, volume24h: 310000000, active: true, badgeColor: '#F3BA2F' },
  { id: 'XRPUSDT', symbol: 'XRP/USDT', name: 'Ripple', category: 'crypto', decimals: 4, spreadBps: 8, maxLeverage: 50, basePrice: 2.38, change24h: 3.12, high24h: 2.45, low24h: 2.26, volume24h: 490000000, active: true, badgeColor: '#3B82F6' },
  { id: 'DOGEUSDT', symbol: 'DOGE/USDT', name: 'Dogecoin', category: 'crypto', decimals: 5, spreadBps: 10, maxLeverage: 25, basePrice: 0.3845, change24h: -1.42, high24h: 0.401, low24h: 0.378, volume24h: 295000000, active: true, badgeColor: '#C2A633' },
  { id: 'AVAXUSDT', symbol: 'AVAX/USDT', name: 'Avalanche', category: 'crypto', decimals: 2, spreadBps: 8, maxLeverage: 50, basePrice: 44.8, change24h: 2.05, high24h: 46.2, low24h: 43.1, volume24h: 145000000, active: true, badgeColor: '#E84142' },
  { id: 'LINKUSDT', symbol: 'LINK/USDT', name: 'Chainlink', category: 'crypto', decimals: 2, spreadBps: 8, maxLeverage: 50, basePrice: 24.15, change24h: 5.2, high24h: 24.9, low24h: 22.8, volume24h: 162000000, active: true, badgeColor: '#2A5ADA' },
  { id: 'EURUSD', symbol: 'EUR/USD', name: 'Euro / US Dollar', category: 'forex', decimals: 5, spreadBps: 2, maxLeverage: 200, basePrice: 1.0542, change24h: 0.18, high24h: 1.0575, low24h: 1.0508, volume24h: 920000000, active: true, badgeColor: '#38BDF8' },
  { id: 'GBPUSD', symbol: 'GBP/USD', name: 'British Pound / USD', category: 'forex', decimals: 5, spreadBps: 2, maxLeverage: 200, basePrice: 1.2738, change24h: -0.14, high24h: 1.2781, low24h: 1.2702, volume24h: 640000000, active: true, badgeColor: '#A855F7' },
  { id: 'USDJPY', symbol: 'USD/JPY', name: 'US Dollar / Yen', category: 'forex', decimals: 3, spreadBps: 2, maxLeverage: 200, basePrice: 151.42, change24h: 0.42, high24h: 151.95, low24h: 150.65, volume24h: 780000000, active: true, badgeColor: '#F43F5E' },
  { id: 'XAUUSD', symbol: 'XAU/USD', name: 'Gold Spot', category: 'metals', decimals: 2, spreadBps: 3, maxLeverage: 100, basePrice: 2664.5, change24h: 0.78, high24h: 2678.0, low24h: 2641.2, volume24h: 890000000, active: true, badgeColor: '#FBBF24' },
  { id: 'XAGUSD', symbol: 'XAG/USD', name: 'Silver Spot', category: 'metals', decimals: 3, spreadBps: 5, maxLeverage: 50, basePrice: 31.42, change24h: 1.15, high24h: 31.88, low24h: 30.94, volume24h: 210000000, active: true, badgeColor: '#94A3B8' },
];

export function getOwnerEmails(): string[] {
  const raw =
    import.meta.env.VITE_OWNER_EMAIL ||
    import.meta.env.VITE_FIRST_ADMIN_EMAIL ||
    'goal51510@gmail.com';
  return String(raw)
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isOwnerEmail(email?: string | null): boolean {
  if (!email) return false;
  return getOwnerEmails().includes(email.trim().toLowerCase());
}

export function requireAuthUser(): User {
  const u = auth.currentUser;
  if (!u) {
    throw new Error('Please sign in first.');
  }
  return u;
}

export function sanitizeId(val: unknown, label = 'identifier'): string {
  if (typeof val !== 'string') throw new Error(`Invalid ${label}`);
  const cleaned = val.trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleaned)) {
    throw new Error(`Invalid ${label}`);
  }
  return cleaned;
}

export function sanitizeText(val: unknown, maxLen: number, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  return val.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen) || fallback;
}

export function safeNum(val: unknown, min: number, max: number, label = 'value'): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new Error(`Invalid ${label} (must be between ${min} and ${max}).`);
  }
  return num;
}

export function asActionError(err: unknown): Error {
  return new Error(friendlyErrorMessage(err));
}

export async function createNotification(params: {
  uid: string;
  title: string;
  message: string;
  type: string;
  severity?: NotificationSeverity;
  isPopup?: boolean;
  link?: string;
  communityId?: string;
  opRef?: string;
  fromLabel?: string;
  senderRole?: 'admin' | 'system';
  senderUsername?: string;
  adminUid?: string;
}): Promise<void> {
  await addDoc(collection(db, 'notifications'), {
    uid: params.uid,
    title: params.title.slice(0, 120),
    message: params.message.slice(0, 500),
    type: params.type.slice(0, 48),
    ...(params.severity ? { severity: params.severity } : {}),
    ...(typeof params.isPopup === 'boolean' ? { isPopup: params.isPopup } : {}),
    ...(params.communityId ? { communityId: params.communityId } : {}),
    ...(params.opRef ? { opRef: params.opRef } : {}),
    ...(params.fromLabel ? { fromLabel: params.fromLabel.slice(0, 64) } : {}),
    ...(params.senderRole ? { senderRole: params.senderRole } : {}),
    ...(params.senderUsername ? { senderUsername: params.senderUsername.slice(0, 64) } : {}),
    ...(params.adminUid ? { adminUid: params.adminUid } : {}),
    read: false,
    link: params.link || '/',
    createdAt: serverTimestamp(),
  }).catch(() => {});
}

export async function pushAdminFeed(params: {
  category: string;
  actorUid: string;
  actorUsername?: string;
  summary: string;
}): Promise<void> {
  await addDoc(collection(db, 'admin_feed'), {
    category: params.category.slice(0, 32),
    actorUid: params.actorUid,
    actorUsername: params.actorUsername || '',
    summary: params.summary.slice(0, 300),
    createdAt: serverTimestamp(),
  }).catch(() => {});
}

export async function pushAuditLog(params: {
  adminUid: string;
  adminUsername: string;
  action: string;
  targetId: string;
  details: string;
}): Promise<void> {
  await addDoc(collection(db, 'audit_log'), {
    adminUid: params.adminUid,
    adminUsername: params.adminUsername,
    action: params.action.slice(0, 80),
    targetId: params.targetId.slice(0, 128),
    details: params.details.slice(0, 400),
    createdAt: serverTimestamp(),
  }).catch(() => {});
}
