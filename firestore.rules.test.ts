/**
 * PhantomTradex Firestore Security Rules — Penetration Test Suite
 * Run with Firebase Emulator Suite (`@firebase/rules-unit-testing`) when verifying locally.
 */
export const DIRTY_DOZEN_CASES = [
  { name: 'Self-Role Escalation (/admins)', path: '/admins/attacker', expect: 'PERMISSION_DENIED' },
  { name: 'Welcome Bonus Injection ($100)', path: '/users/attacker/private/wallet', payload: { mainBalance: 100, bonusClaimed: false }, expect: 'PERMISSION_DENIED' },
  { name: 'Negative Balance Debit', path: '/users/victim/private/wallet', payload: { mainBalance: -1 }, expect: 'PERMISSION_DENIED' },
  { name: 'Unpaired Wallet Inflation', path: '/users/attacker/private/wallet', payload: { mainBalance: 50000 }, expect: 'PERMISSION_DENIED' },
  { name: 'Profit-to-Main Swap Fee Bypass', path: '/users/attacker/private/wallet', payload: { mainBalance: 100, tradeProfitBalance: 0, lastOpType: 'profit_swap' }, expect: 'PERMISSION_DENIED' },
  { name: 'Legacy Wallet Repair Balance Tampering', path: '/users/attacker/private/wallet', payload: { mainBalance: 9999, tradeProfitBalance: 500 }, expect: 'PERMISSION_DENIED' },
  { name: 'Duplicate Transfer Replay', path: '/users/victim/private/wallet', expect: 'PERMISSION_DENIED' },
  { name: 'Self-Deposit Approval', path: '/deposits/dep1', payload: { status: 'approved' }, expect: 'PERMISSION_DENIED' },
  { name: 'Kicked Member Message Read/Write', path: '/communities_state/sol/messages/m1', expect: 'PERMISSION_DENIED' },
  { name: 'Muted Member Message Write', path: '/communities_state/sol/messages/m2', expect: 'PERMISSION_DENIED' },
  { name: 'Locked Room or Paused-Bot Message Write', path: '/communities_state/sol/messages/m3', payload: { isBot: true }, expect: 'PERMISSION_DENIED' },
  { name: 'Admin Popup Notification Spoofing', path: '/notifications/notif1', payload: { uid: 'ALL', type: 'admin_direct', isPopup: true }, expect: 'PERMISSION_DENIED' },
  { name: 'Signal Participant List Scraping', path: '/signals/sig1/participants', expect: 'PERMISSION_DENIED' },
  { name: 'Expired Signal Entry', path: '/signals/closed1/participants/attacker', expect: 'PERMISSION_DENIED' },
  { name: 'Cross-User KYC & PII Read', path: '/kyc_requests/otherKyc', expect: 'PERMISSION_DENIED' },
] as const;
