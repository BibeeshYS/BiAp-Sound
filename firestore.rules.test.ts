/**
 * Security Rules Specification Verification Suite (Dirty Dozen Payloads)
 * Verifies client-side defensive payload guards & security invariants defined in security_spec.md
 * that mirror firestore.rules verbatim.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'create' | 'update' | 'list' | 'get';
  path: string;
  authUid: string | null;
  emailVerified: boolean;
  payload?: Record<string, unknown>;
  expectedOutcome: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Identity Spoofing on Merchant Creation',
    operation: 'create',
    path: '/merchants/victim_uid',
    authUid: 'attacker_uid',
    emailVerified: true,
    payload: { ownerId: 'victim_uid', shopName: 'Spoof Shop' },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Shadow Field Injection on Merchant',
    operation: 'create',
    path: '/merchants/attacker_uid',
    authUid: 'attacker_uid',
    emailVerified: true,
    payload: { ownerId: 'attacker_uid', shopName: 'Shop', isAdmin: true },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Unverified Email Write Attempt',
    operation: 'create',
    path: '/merchants/user_uid',
    authUid: 'user_uid',
    emailVerified: false,
    payload: { ownerId: 'user_uid', shopName: 'Unverified Shop' },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Orphaned Payment Write (Missing Parent Merchant)',
    operation: 'create',
    path: '/merchants/attacker_uid/payments/pay_001',
    authUid: 'attacker_uid',
    emailVerified: true,
    payload: { merchantId: 'attacker_uid', ownerId: 'attacker_uid', amount: 250 },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Cross-Tenant Payment List Scrape',
    operation: 'list',
    path: '/merchants/victim_uid/payments',
    authUid: 'attacker_uid',
    emailVerified: true,
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Negative Payment Amount',
    operation: 'create',
    path: '/merchants/user_uid/payments/pay_002',
    authUid: 'user_uid',
    emailVerified: true,
    payload: { merchantId: 'user_uid', ownerId: 'user_uid', amount: -500 },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Invalid Payment Method Poisoning',
    operation: 'create',
    path: '/merchants/user_uid/payments/pay_003',
    authUid: 'user_uid',
    emailVerified: true,
    payload: { merchantId: 'user_uid', ownerId: 'user_uid', method: 'crypto' },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Client-Forged Timestamp Backdating',
    operation: 'create',
    path: '/merchants/user_uid/payments/pay_004',
    authUid: 'user_uid',
    emailVerified: true,
    payload: { createdAt: '2020-01-01T00:00:00.000Z' },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Immutable Financial Field Mutation (amount)',
    operation: 'update',
    path: '/merchants/user_uid/payments/pay_005',
    authUid: 'user_uid',
    emailVerified: true,
    payload: { amount: 50000 },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Terminal State Reversal (refunded -> received)',
    operation: 'update',
    path: '/merchants/user_uid/payments/pay_006',
    authUid: 'user_uid',
    emailVerified: true,
    payload: { status: 'received' },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Path ID Poisoning (Invalid Chars)',
    operation: 'create',
    path: '/merchants/user_uid/payments/pay$invalid!id',
    authUid: 'user_uid',
    emailVerified: true,
    payload: { merchantId: 'user_uid', ownerId: 'user_uid', amount: 100 },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Denial-of-Wallet Oversized Note String',
    operation: 'update',
    path: '/merchants/user_uid/payments/pay_007',
    authUid: 'user_uid',
    emailVerified: true,
    payload: { note: 'X'.repeat(10000) },
    expectedOutcome: 'PERMISSION_DENIED',
  },
];
