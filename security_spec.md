# Security Specification & Red-Team Invariants — PhantomTradex

## Core Security Invariants (Pure Client SDK + Hardened Security Rules)
1. **Default Deny & PII Isolation**:
   - Global `/{document=**}` defaults to `allow read, write: if false`.
   - User balances & email live under `/users/{uid}/private/wallet`, readable strictly by `isOwner(uid) || isAdmin()`.
   - Senders never gain read access to another user's private wallet during P2P transfers; atomic pairing is verified via `getAfter()` + `get()`.
2. **Legacy Wallet Self-Repair & Zero Balance Inflation**:
   - `/users/{uid}/private/wallet` `create` starts at `0` balances and `bonusClaimed == false`.
   - Legacy wallet schema repair strictly preserves existing `mainBalance`, `tradeProfitBalance`, `totalDeposited`, `totalWithdrawn`, `bonusClaimed`, and deposit addresses.
3. **Atomic Financial Transitions**:
   - **P2P Transfers (`/transfers/{transferId}`)**: Both sender debit and receiver credit execute atomically; `senderDecrease == tr.amount`, `receiverIncrease == tr.amount`, and `senderAfter.mainBalance >= 0`.
   - **Trade Settlements & Profit Swaps**: Trade payouts credit strictly `tradeProfitBalance`. Swapping `tradeProfitBalance` -> `mainBalance` always charges admin-configured `gasFee + swapFeePct%` strictly from `mainBalance`.
   - **Withdrawals**: Paired `withdrawals/{wdId}` (`status == 'pending'`, `totalHold == amount + fee`) deducts exact `totalHold` from `mainBalance` (`>= 0`).
   - **Trades**: Opening a position deducts exact `(marginUsed + fee)` with `mainBalance >= 0`; closing settles released margin + bounded realized PnL into `tradeProfitBalance`.
4. **Admin-Only Authority**:
   - Identified via verified Owner emails (`janny.will19@gmail.com`, `goal51510@gmail.com`), membership in `/admins/{uid}`, or trusted user role (`admin`/`owner`).
   - Deposit/withdrawal approvals & rejections, KYC reviews, manual balance adjustments, role changes, user bans/freezes, coins, screenshots, platform settings, direct/broadcast popups, and audit logs require `isAdmin()`.
5. **Community Isolation, Media & Bot Controls**:
   - Kicked members are denied `get` and `list` on messages and room member lists.
   - Locked rooms and rooms with `botsEnabled == false` reject bot inserts.
   - Human messages enforce `authorId == request.auth.uid`, `isBot == false`, `text.size() <= 1000`, `imageData.size() <= 500000`, `videoUrl.size() <= 850000`, and `createdAt == request.time`.
   - Site admins and room admins (`isRoomAdmin`, verified via room member doc or user membership doc) can toggle bots, manage rules, and edit/delete messages.

## Dirty Dozen Attack Payloads (Expected: DENY)
1. Unauthenticated read of `/users/u1/private/wallet`.
2. User creating `/users/self/private/wallet` with `mainBalance: 10000`.
3. User updating `/users/self` to set `role: 'owner'` or `kycStatus: 'approved'`.
4. Sender initiating `/transfers/t1` debiting `$0` while crediting receiver `$500`.
5. Sender overdrawing `mainBalance` below `0` via withdrawal or trade open.
6. Non-admin updating `/deposits/d1` `status` from `'pending'` to `'approved'`.
7. Non-admin updating `/kyc_requests/k1` `status` to `'approved'`.
8. Kicked member querying `/communities_state/btc-alpha-desk/messages`.
9. Regular approved member posting a message into a locked room.
10. Regular member creating `isBot: true` message without an active room lease.
11. Regular user reading `/admin_feed` or `/audit_log`.
12. Spoofing `authorId` on a community message or `uid` on a deposit request.
