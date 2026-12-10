export type UserRole = 'user' | 'community_admin' | 'admin' | 'owner';
export type KycStatus = 'none' | 'pending' | 'approved' | 'rejected';

export interface UserStats {
  totalTrades: number;
  winningTrades: number;
  totalProfit: number;
  bestTrade: number;
}

export interface UserPreferences {
  currency: string;
  notifications: boolean;
  theme: 'dark' | 'midnight';
  language: string;
}

export interface UserProfile {
  uid: string;
  username: string;
  displayName?: string;
  avatar?: string;
  bio?: string;
  role: UserRole;
  kycStatus: KycStatus;
  frozen: boolean;
  banned: boolean;
  referralCode?: string;
  referredBy?: string;
  watchlist?: string[];
  following?: string[];
  stats?: UserStats;
  preferences?: UserPreferences;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface UserWallet {
  uid: string;
  email: string;
  mainBalance: number;
  tradeProfitBalance: number;
  bonusClaimed: boolean;
  totalDeposited: number;
  totalWithdrawn: number;
  lastOpType?: string;
  lastOpRef?: string;
  updatedAt?: unknown;
}

export interface UserMembership {
  communityId: string;
  status: 'pending' | 'approved' | 'kicked' | 'muted' | 'rejected';
  role: 'member' | 'admin';
  joinedAt?: unknown;
  updatedAt?: unknown;
}

export interface PlatformSettings {
  minDeposit: number;
  maxDeposit: number;
  minWithdrawal: number;
  maxWithdrawal: number;
  maxProfitPct: number;
  maxLossPct: number;
  minResultPct: number;
  withdrawalFee: number;
  gasFee: number;
  swapFeePct: number;
  minTradeAmount: number;
  maxTradeAmount: number;
  maxSignalProfitPct: number;
  maxSignalLossPct: number;
  minSignalResultPct: number;
  defaultSignalDurations: number[];
  depositAddress: string;
  depositNetwork: string;
  startingBonus: number;
  referralBonus: number;
  maintenanceMode: boolean;
}

export interface CoinConfig {
  id: string;
  symbol: string;
  name: string;
  category: 'crypto' | 'forex' | 'metals' | 'custom';
  decimals: number;
  spreadBps: number;
  maxLeverage: number;
  basePrice: number;
  customPrice?: number | null;
  priceTarget?: number | null;
  targetAtMs?: number | null;
  change24h: number;
  high24h: number;
  low24h: number;
  volume24h: number;
  active: boolean;
  badgeColor: string;
}

export interface LiveTicker {
  id: string;
  price: number;
  change24h: number;
  high24h: number;
  low24h: number;
  volume24h: number;
  source: 'binance' | 'okx' | 'fx' | 'custom';
  updatedAt: number;
}

export interface TransactionRecord {
  id: string;
  uid: string;
  username: string;
  type: string;
  amount: number;
  fee?: number;
  balanceType: 'main' | 'profit';
  status: 'pending' | 'completed' | 'rejected';
  note: string;
  counterpartyUsername?: string;
  opRef?: string;
  createdAt?: unknown;
}

export interface DepositRequest {
  id: string;
  uid: string;
  username: string;
  email: string;
  amount: number;
  network: string;
  address: string;
  txNote?: string;
  status: 'pending' | 'approved' | 'rejected';
  adminNote?: string;
  createdAt?: unknown;
}

export interface WithdrawalRequest {
  id: string;
  uid: string;
  username: string;
  email: string;
  amount: number;
  fee: number;
  netAmount: number;
  totalHold: number;
  address: string;
  network: string;
  status: 'pending' | 'approved' | 'rejected';
  adminNote?: string;
  createdAt?: unknown;
}

export interface PositionRecord {
  id: string;
  uid: string;
  username: string;
  coinId: string;
  symbol: string;
  side: 'buy' | 'sell';
  orderType: 'market' | 'limit';
  status: 'open' | 'pending_limit' | 'closed' | 'liquidated';
  sizeUsd: number;
  lots: number;
  leverage: number;
  marginUsed: number;
  fee: number;
  entryPrice: number;
  limitPrice?: number | null;
  takeProfit?: number | null;
  stopLoss?: number | null;
  closePrice?: number | null;
  realizedPnl?: number;
  lastSettledPnl?: number;
  signalId?: string;
  isTrainingScenario?: boolean;
  scenarioOutcome?: 'profit' | 'loss';
  scenarioPct?: number;
  signalExpiresAtMs?: number;
  startedAtMs?: number;
  requiredUnits?: number;
  openedAtMs?: number;
  openedAt?: unknown;
  closedAt?: unknown;
}

export interface TradeRecord {
  id: string;
  uid: string;
  username: string;
  coinId: string;
  symbol: string;
  side: 'buy' | 'sell';
  sizeUsd: number;
  leverage: number;
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  fee: number;
  closeReason: string;
  signalId?: string;
  isTrainingScenario?: boolean;
  openedAt?: unknown;
  closedAt?: unknown;
}

export interface NotificationItem {
  id: string;
  uid: string;
  title: string;
  message: string;
  type: string;
  communityId?: string;
  opRef?: string;
  read: boolean;
  link?: string;
  createdAt?: unknown;
}

export interface CommunityCatalogItem {
  id: string;
  name: string;
  category: string;
  coin: string;
  badgeColor: string;
  description: string;
  custom?: boolean;
}

export interface CommunityState {
  id: string;
  name?: string;
  category?: string;
  coin?: string;
  badgeColor?: string;
  description?: string;
  locked: boolean;
  memberBase: number;
  onlineBase: number;
  botCount: number;
  activityLevel: 'low' | 'medium' | 'high';
  rules?: string;
  leaseHolder?: string;
  leaseUntil?: number;
  pinnedMessage?: { id: string; authorUsername: string; text: string } | null;
  custom?: boolean;
}

export interface CommunityMember {
  uid: string;
  username: string;
  avatar?: string;
  status: 'approved' | 'pending' | 'kicked' | 'muted';
  role: 'member' | 'admin';
  joinedAt?: unknown;
}

export interface SignalData {
  id: string;
  communityId: string;
  communityName: string;
  coinId: string;
  pair: string;
  direction: 'buy' | 'sell';
  entry: number;
  takeProfit: number;
  stopLoss: number;
  leverage: number;
  requiredUnits: number;
  requiredBalanceUsd: number;
  durationMinutes: number;
  scenarioOutcome: 'profit' | 'loss';
  scenarioPct: number;
  status: 'active' | 'closed';
  participantsCount: number;
  createdAtMs: number;
  expiresAtMs: number;
  expiresAt?: unknown;
  closedAt?: unknown;
  note?: string;
  authorId: string;
  authorUsername: string;
  active?: boolean;
  createdAt?: unknown;
}

export interface SignalParticipant {
  uid: string;
  username: string;
  signalId: string;
  positionId: string;
  stakeUsd: number;
  side: 'buy' | 'sell';
  entryPrice: number;
  settled: boolean;
  pnl: number;
  joinedAt?: unknown;
}

export interface CommunityMessage {
  id: string;
  authorId: string;
  authorUsername: string;
  authorAvatar?: string;
  isAdmin: boolean;
  isBot: boolean;
  text: string;
  imageData?: string;
  replyTo?: { id: string; authorUsername: string; text: string } | null;
  reactions?: Record<string, string[]>;
  signalData?: SignalData | null;
  visibleAt: number;
  cancelled: boolean;
  createdAt?: unknown;
  optimistic?: boolean;
  failed?: boolean;
}

export interface KycRequest {
  id: string;
  uid: string;
  username: string;
  email: string;
  fullName: string;
  country: string;
  idType: string;
  idNumber: string;
  idPhotoData: string;
  selfiePhotoData: string;
  communityId: string;
  communityName: string;
  status: 'pending' | 'approved' | 'rejected';
  adminNote?: string;
  createdAt?: unknown;
}

export interface SupportTicket {
  id: string;
  uid: string;
  username: string;
  subject: string;
  status: 'open' | 'answered' | 'closed';
  lastMessage?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}
