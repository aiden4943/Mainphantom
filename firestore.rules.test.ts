/**
 * PhantomTradex Firestore Security Rules — Dirty Dozen Penetration Test Suite
 * Run with Firebase Emulator Suite (`@firebase/rules-unit-testing`) when verifying locally.
 */
export const DIRTY_DOZEN_CASES = [
  { name: 'Self-Role Escalation (/admins)', path: '/admins/attacker', expect: 'PERMISSION_DENIED' },
  { name: 'Welcome Bonus Injection ($100)', path: '/wallets/attacker', payload: { mainBalance: 100 }, expect: 'PERMISSION_DENIED' },
  { name: 'Negative Balance Debit', path: '/wallets/victim', payload: { mainBalance: -1 }, expect: 'PERMISSION_DENIED' },
  { name: 'Unpaired Wallet Inflation', path: '/wallets/attacker', payload: { mainBalance: 50000 }, expect: 'PERMISSION_DENIED' },
  { name: 'Duplicate Transfer Replay', path: '/wallets/victim', expect: 'PERMISSION_DENIED' },
  { name: 'Self-Deposit Approval', path: '/deposits/dep1', payload: { status: 'approved' }, expect: 'PERMISSION_DENIED' },
  { name: 'Kicked Member Message Read/Write', path: '/communities/sol/messages/m1', expect: 'PERMISSION_DENIED' },
  { name: 'Muted Member Message Write', path: '/communities/sol/messages/m2', expect: 'PERMISSION_DENIED' },
  { name: 'Locked Room Member Message', path: '/communities/sol/messages/m3', expect: 'PERMISSION_DENIED' },
  { name: 'Signal Participant List Scraping', path: '/signals/sig1/participants', expect: 'PERMISSION_DENIED' },
  { name: 'Expired Signal Entry', path: '/signals/closed1/participants/attacker', expect: 'PERMISSION_DENIED' },
  { name: 'Cross-User KYC & PII Read', path: '/kycRequests/otherKyc', expect: 'PERMISSION_DENIED' },
] as const;
