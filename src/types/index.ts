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
  btcDepositAddress?: string;
  solDepositAddress?: string;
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

export type DepositCryptoCoin = 'BTC' | 'SOL';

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
  depositCryptoCoin: DepositCryptoCoin;
  depositCryptoActive: boolean;
  btcDepositAddress: string;
  solDepositAddress: string;
  tradeAccountAddress?: string;
  solUsdRate?: number | null;
  solRateUpdatedAtMs?: number | null;
  solRateUpdatedBy?: string;
  priceRefreshSeconds: number;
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
  delta?: number;
  requestedAmount?: number;
  mode?: 'add' | 'subtract' | 'set' | string;
  previousBalance?: number;
  newBalance?: number;
  fee?: number;
  balanceType: 'main' | 'profit';
  status: 'pending' | 'completed' | 'rejected';
  note: string;
  reason?: string;
  counterpartyUsername?: string;
  adminUid?: string;
  adminUsername?: string;
  opRef?: string;
  createdAt?: unknown;
}

export type DepositStatus = 'pending' | 'under_review' | 'confirmed' | 'approved' | 'rejected';

export interface DepositTxVerification {
  verified: boolean;
  recommendedStatus: 'confirmed' | 'under_review' | 'rejected';
  confirmations: number;
  receivedCrypto: number;
  expectedCrypto: number;
  matchedAddress: boolean;
  amountMatched: boolean;
  provider: string;
  explorerUrl: string;
  checkedAtMs: number;
  note: string;
}

export interface DepositRequest {
  id: string;
  uid: string;
  username: string;
  email: string;
  amount: number;
  network: string;
  address: string;
  coin?: DepositCryptoCoin;
  usdAmount?: number;
  quotedPriceUsd?: number;
  cryptoAmount?: number;
  quoteId?: string;
  quoteExpiresAtMs?: number;
  priceUpdatedAtMs?: number;
  priceProvider?: string;
  quoteSignature?: string;
  txHash?: string;
  txClaimId?: string;
  txSubmittedAtMs?: number;
  txVerification?: DepositTxVerification | null;
  txNote?: string;
  status: DepositStatus;
  adminNote?: string;
  reviewedBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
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

export type NotificationSeverity = 'info' | 'warning' | 'alert' | 'critical';

export interface NotificationItem {
  id: string;
  uid: string;
  title: string;
  message: string;
  type: string;
  severity?: NotificationSeverity;
  isPopup?: boolean;
  communityId?: string;
  opRef?: string;
  fromLabel?: string;
  senderRole?: 'admin' | 'system';
  senderUsername?: string;
  adminUid?: string;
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

export interface CommunityRuleItem {
  id: string;
  title: string;
  body: string;
  updatedAtMs: number;
}

export type BotChatStyle =
  | 'casual_friendly'
  | 'market_analysis'
  | 'trade_banter'
  | 'signals_hype'
  | 'newbie_qa';

export interface CommunityState {
  id: string;
  name?: string;
  category?: string;
  coin?: string;
  badgeColor?: string;
  description?: string;
  locked: boolean;
  botsEnabled?: boolean;
  botChatStyle?: BotChatStyle;
  memberBase: number;
  onlineBase: number;
  botCount: number;
  activityLevel: 'low' | 'medium' | 'high';
  rules?: string;
  rulesList?: CommunityRuleItem[];
  leaseHolder?: string;
  leaseUntil?: number;
  pinnedMessage?: { id: string; authorUsername: string; text: string } | null;
  pendingJoinCount?: number;
  screenshotProfitMin?: number | null;
  screenshotProfitMax?: number | null;
  custom?: boolean;
}

export interface CommunityMember {
  uid: string;
  username: string;
  displayName?: string;
  avatar?: string;
  status: 'approved' | 'pending' | 'kicked' | 'muted' | 'rejected';
  role: 'member' | 'admin';
  isBot?: boolean;
  botStyle?: string;
  joinedAt?: unknown;
  updatedAt?: unknown;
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

export type CommunitySystemEvent =
  | 'member_join'
  | 'bot_join'
  | 'member_remove'
  | 'rules_updated'
  | 'admin_updated';

export interface CommunityMessage {
  id: string;
  authorId: string;
  authorUsername: string;
  authorAvatar?: string;
  isAdmin: boolean;
  isBot: boolean;
  isSystem?: boolean;
  systemEvent?: CommunitySystemEvent;
  mediaType?: 'text' | 'image' | 'video' | 'signal' | 'system';
  text: string;
  imageData?: string;
  videoUrl?: string;
  videoName?: string;
  replyTo?: { id: string; authorUsername: string; text: string } | null;
  reactions?: Record<string, string[]>;
  signalData?: SignalData | null;
  visibleAt: number;
  cancelled: boolean;
  createdAt?: unknown;
  editedAt?: unknown;
  optimistic?: boolean;
  failed?: boolean;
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
