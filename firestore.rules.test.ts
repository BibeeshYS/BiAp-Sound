/**
 * Security Rules Specification Verification Suite (Dirty Dozen Payloads)
 * Verifies one-time 15-day free trial, 3-day recharge window, and owner RBAC invariants.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'create' | 'update' | 'list' | 'get';
  path: string;
  authUid: string | null;
  email?: string;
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
    name: 'Self-Granted Prepaid Validity on Merchant Create',
    operation: 'create',
    path: '/merchants/attacker_uid',
    authUid: 'attacker_uid',
    emailVerified: true,
    payload: {
      ownerId: 'attacker_uid',
      registrationComplete: true,
      subscriptionStatus: 'active',
      subscriptionValidUntilMs: 9999999999999,
    },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Forged Trial Duration (>15 Days) During Registration',
    operation: 'update',
    path: '/merchants/new_seller_uid',
    authUid: 'new_seller_uid',
    emailVerified: true,
    payload: {
      registrationComplete: true,
      subscriptionStatus: 'active',
      subscriptionPlanLabel: '15 Days Free Trial',
      subscriptionValidUntilMs: Date.now() + 90 * 86_400_000,
    },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Re-Triggering Free Trial or Reverting registrationComplete',
    operation: 'update',
    path: '/merchants/registered_seller_uid',
    authUid: 'registered_seller_uid',
    emailVerified: true,
    payload: {
      registrationComplete: false,
      subscriptionStatus: 'active',
      subscriptionValidUntilMs: Date.now() + 15 * 86_400_000,
    },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Early Recharge Request Submitted More Than 3 Days Before Expiry',
    operation: 'create',
    path: '/rechargeRequests/req_early_001',
    authUid: 'active_trial_seller_12d_left',
    emailVerified: true,
    payload: {
      sellerId: 'active_trial_seller_12d_left',
      planCode: 'plan_30',
      planDays: 30,
      amount: 99,
      status: 'pending',
    },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Non-Admin Seller Listing All Merchants (PII Scrape)',
    operation: 'list',
    path: '/merchants',
    authUid: 'seller_uid',
    emailVerified: true,
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Seller Modifying Global Subscription Config or UPI ID',
    operation: 'update',
    path: '/appConfig/subscription',
    authUid: 'seller_uid',
    emailVerified: true,
    payload: { prepaidEnabled: false, billingUpiId: 'attacker@upi' },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Seller Self-Approving Own Recharge Request',
    operation: 'update',
    path: '/rechargeRequests/req_001',
    authUid: 'seller_uid',
    emailVerified: true,
    payload: { status: 'approved' },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Unverified Owner Admin Email Spoofing',
    operation: 'update',
    path: '/appConfig/subscription',
    authUid: 'spoof_uid',
    email: 'bibeeshys@gmail.com',
    emailVerified: false,
    payload: { prepaidEnabled: false },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Immutable Financial Field Mutation & Terminal Reversal',
    operation: 'update',
    path: '/merchants/user_uid/payments/pay_005',
    authUid: 'user_uid',
    emailVerified: true,
    payload: { amount: 50000, status: 'received' },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Path ID Poisoning & Oversized Note String',
    operation: 'create',
    path: '/rechargeRequests/req$invalid!id',
    authUid: 'user_uid',
    emailVerified: true,
    payload: { adminNote: 'X'.repeat(10000) },
    expectedOutcome: 'PERMISSION_DENIED',
  },
];
