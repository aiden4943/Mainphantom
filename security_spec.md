# Security Specification & Red-Team Invariants — TomXTrade

## Core Security Invariants (Pure Client SDK + Hardened Security Rules)
1. **Default Deny & PII Isolation**:
   - Global `/{document=**}` defaults to `allow read, write: if false`.
   - User balances & email live under `/users/{uid}/private/wallet`, readable strictly by `isOwner(uid) || isAdmin()`.
   - Senders never gain read access to another user's private wallet during P2P transfers; atomic pairing is verified via `getAfter()` + `get()`.
2. **One-Time $100 Starting Bonus**:
   - `/users/{uid}/private/wallet` `create` is allowed once only when `!exists(wallet)` and forces exact values: `mainBalance == 100`, `tradeProfitBalance == 0`, `bonusClaimed == true`, `totalDeposited == 0`, `totalWithdrawn == 0`, paired with `/users/{uid}` `existsAfter`.
   - Subsequent logins never overwrite balances or re-trigger the bonus.
3. **Atomic Financial Transitions**:
   - **P2P Transfers (`/transfers/{transferId}`)**: Both sender debit and receiver credit must execute inside the same transaction/batch; `senderDecrease == tr.amount`, `receiverIncrease == tr.amount`, and `senderAfter.mainBalance >= 0`.
   - **Main <-> Profit Swap**: Total `(mainBalance + tradeProfitBalance)` stays strictly constant and both sides stay `>= 0`.
   - **Withdrawals**: Paired `withdrawals/{wdId}` (`status == 'pending'`, `totalHold == amount + fee`) deducts exact `totalHold` from `mainBalance` (`>= 0`).
   - **Trades**: Opening a position deducts exact `(marginUsed + fee)` with `mainBalance >= 0`; closing settles released margin + bounded realized PnL; editing TP/SL cannot mutate entryPrice, sizeUsd, or marginUsed.
4. **Admin-Only Authority**:
   - Identified via verified Owner email (`matteower54@gmail.com`) or membership in `/admins/{uid}`.
   - Deposit/withdrawal approvals & rejections, KYC reviews, manual balance adjustments, role changes, user bans/freezes, coins, screenshots, platform settings, broadcasts, and audit logs require `isAdmin()`.
5. **Community Isolation & Bot Lease Controls**:
   - Kicked members are denied `get` and `list` on messages and room member lists.
   - Locked rooms reject non-admin messages and reject bot inserts.
   - Human messages enforce `authorId == request.auth.uid`, `isBot == false`, `text.size() <= 1000`, `imageData.size() <= 350000`, and `createdAt == request.time`.
   - Bot-authored messages (`authorId` matching `^bot_[a-zA-Z0-9_]+$`, `isBot == true`) are permitted ONLY from site admins, room admins, or the active single-client `leaseHolder` while `leaseUntil >= request.time.toMillis()`.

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
