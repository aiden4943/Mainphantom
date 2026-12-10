# PhantomTradex Build Progress

## Architecture Status
- **Pure Client Firebase SDK + Hardened `firestore.rules` (Starter Tier Compatible)**:
  - Eliminated `firebase-admin` and `FIREBASE_SERVICE_ACCOUNT` completely across all code paths so both AI Studio preview and Vercel run identically without IAM or billing upgrades.
  - Kept `/api/bot-reply.ts` as the sole stateless serverless endpoint (verifies Firebase ID tokens via Google public x509 certs, invokes Gemini `gemini-4-hydrogen`, returns text for the client to persist).

## Completed Phases
- **Phase 1 — Project Setup, Auth, Layout**:
  - Configured `metadata.json`, `index.html`, `src/index.css`, PWA icons & manifest (`vite.config.ts`), `vercel.json`, `.env.example`, `ErrorBoundary`, `Toast`, `Skeleton`, `Avatar`, `Layout` (`SignInScreen` + responsive desktop sidebar + mobile bottom tabs).
  - Implemented client-side Google sign-in bootstrap (`src/lib/actions/authActions.ts`) with `$0.00` zero-bonus starting balance and `janny.will19@gmail.com` Owner elevation.
- **Phase 2 — Firestore Model, Rules & Indexes**:
  - Updated `firebase-blueprint.json`, `firestore.indexes.json`, `security_spec.md`, `eslint.config.mjs`, and `firestore.rules`.
  - Enforced paired balance transfers with `getAfter()` conservation checks, zero-negative balance constraints, `$0.00` wallet creation rule, kicked-member read/write blocks, locked-room admin-only enforcement, and lease-gated bot chatter.
  - Verified `npx eslint firestore.rules` (0 errors) and deployed rules live to Firebase.
- **Phase 3 — Wallet & Transactions**:
  - Migrated `WalletPage.tsx` and `TransactionsPage.tsx` to `src/lib/actions/walletActions.ts` (`runTransaction` / `writeBatch`) supporting deposits, withdrawal holds/refunds, P2P username transfers, and Main/Trade Profit transfers.
- **Phase 4 — Live Markets, Charts & Trading**:
  - Migrated `MarketsPage.tsx`, `TradePage.tsx`, and `PositionsPage.tsx` to `src/lib/actions/tradeActions.ts` with `lightweight-charts` v5 candlestick charting, live feeds, TP/SL updates, and candle-replay offline settlement.
- **Phase 5 — Communities, Chat, Bots & Signals**:
  - Implemented `src/lib/actions/communityActions.ts` and `src/lib/botContent.ts` with 508 desks, staggered `visibleAt` bot drop scheduling, Firestore-lease-coordinated ambient chatter, Lucide reaction icons, and full-screen mobile chat header polish.
- **Phase 6 — KYC, Notifications & User Pages**:
  - Migrated `KycPage.tsx`, `SupportPage.tsx`, `NotificationsPage.tsx`, `LeaderboardPage.tsx`, `ReferralsPage.tsx`, `ProfilePage.tsx`, and `SettingsPage.tsx` to `src/lib/actions/kycSupportActions.ts`.
- **Phase 7 — Full Admin Panel**:
  - Migrated `AdminPage.tsx`, `AdminRoomsManager.tsx`, and `AdminUsersPanel.tsx` to `src/lib/actions/adminActions.ts` supporting deposit/withdrawal reviews, KYC approvals, user balance/status management, force-closing positions, coin/screenshot managers, room locking, bot drops, and broadcasts.
- **Phase 8 — UI Polish, Documentation & Verification**:
  - Applied consistent `#0B0B0F` / `#14141B` / `#AB9FF2` / `#22C55E` styling, 4/8px spacing, Lucide vector icons (no emojis in UI controls), clean professional trading copy, and updated `README.md` + `PROGRESS.md`.
  - Upgraded community room admin triggers (`Say Active`, `Drop Screenshot` in thousands USD, 1-tap `Congratulate`, `Welcome User`), chronological `visibleAt` message sorting, brisk staggered bot pacing, and unified member roster/mentions without bot badges.
- **Phase 9 — Admin Role Removal, Exchange Terminal & Universal Mobile Responsiveness**:
  - Added full Site Admin demotion (`Remove Admin Access`) in `adminActions.ts` and `AdminUsersPanel.tsx`, resetting `/users/{uid}.role` to `'user'`, removing `/admins/{uid}`, and resetting any `'admin'` room memberships back to `'member'`.
  - Upgraded `TradePage.tsx`, `OrderBookPanel.tsx`, `HomePage.tsx`, `MarketsPage.tsx`, `WalletPage.tsx`, and `PositionsPage.tsx` with a live Binance-style order book & fills depth panel, 24h telemetry ribbon, margin allocation presets (`25%`–`100%`), market pulse ticker, net equity summary, and responsive mobile layouts across all viewports.
  - Enhanced `CommunityRoomPage.tsx`, `AdminRoomsManager.tsx`, and `AdminPage.tsx` with a live desk ticker bar, real-time bot typing indicator, `@mention` highlighting, clickable PnL screenshot lightbox, smooth message entrance animations, and overflow-safe mobile widths.
- **Phase 10 — Virtual Practice Platform, Timed Training Signals, Balance/Swap Rules & Final Replication**:
  - **Timed Signals & Single Entry**: Signals store server-synced `expiresAt`, `durationMinutes`, `requiredUnits`, `requiredBalanceUsd`, `scenarioOutcome` (`profit` | `loss`), `scenarioPct`, `status`, and `participantsCount`, plus `/signals/{signalId}/participants/{uid}` single-entry docs. `SignalCard.tsx` shows live synced countdowns, `"Training scenario"` tags, `"Closed"` badges with participant results, and Main Balance stake validation.
  - **Scripted Scenario Charting & Auto-Settlement**: Added `src/lib/signalScenario.ts` and `SignalAutoSettler.tsx` so active training scenarios render natural two-way price action before smoothly resolving toward the target outcome at expiry across `TradePage.tsx`, `CandlestickChart.tsx`, and `PositionsPage.tsx`, while automatically settling participant positions into `tradeProfitBalance`. Hardened `CandlestickChart.tsx` cleanup against `Object is disposed` race conditions.
  - **Main-Only Staking & Swap Fee Rules**: Enforced Main Balance–only margin staking for both normal and signal trades. Swapping from `Trade Profit Balance` to `Main Balance` deducts the configurable `swapFeePct`% fee from `Main Balance` atomically in `walletActions.ts` and `firestore.rules` (showing `"Add funds to your main balance to cover the swap fee"` when `mainBalance < fee`).
  - **508 Communities, Owner & Firebase Alignment**: Configured 508 pre-seeded communities in `communityCatalog.ts`, preserved AI Studio Firebase config (`gen-lang-client-0171844980` / `ai-studio-1fae43ed-5120-42ae-ac53-24b8928655c8`), and set Site Owner strictly to `janny.will19@gmail.com`.
