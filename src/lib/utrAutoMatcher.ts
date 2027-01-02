import { DAY_MS, getPaymentTimeMs, type PaymentRecord, type RechargeRequest } from '../types';

export interface AutoMatchedRecharge {
  request: RechargeRequest;
  matchedPayment: PaymentRecord;
  normalizedUtr: string;
}

const MIN_UTR_LENGTH = 10;
const MIN_UTR_DIGITS = 8;
const FUTURE_CLOCK_SKEW_MS = 10 * 60 * 1000;

export function normalizeUtrForMatch(raw?: string | null): string {
  if (!raw) return '';
  return raw.trim().replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
}

export function isEligibleUtrForAutoMatch(raw?: string | null): boolean {
  const normalized = normalizeUtrForMatch(raw);
  if (normalized.length < MIN_UTR_LENGTH) return false;
  if (normalized.startsWith('AUTO') || normalized.startsWith('SMS')) return false;
  const digitCount = (normalized.match(/\d/g) || []).length;
  return digitCount >= MIN_UTR_DIGITS;
}

/**
 * Matches pending seller recharge requests against real bank/UPI credits received
 * on the owner's device within the last 24 hours.
 *
 * Works in BOTH timing directions:
 * - Bank SMS arrives first -> user enters UTR later -> instant match on request arrival.
 * - User enters UTR first -> delayed Bank SMS arrives later -> instant match on payment arrival.
 *
 * Security invariants enforced:
 * 1. Exact normalized UTR match (>= 10 chars, >= 8 digits, non-synthetic).
 * 2. Exact/sufficient rupee credit (owner received >= plan price, status === 'received').
 * 3. Fresh credit (received within the last 24 hours).
 * 4. One-time UTR use (blocks reusing any UTR already used on an approved request).
 */
export function findAutoApprovableRechargeMatches(
  allRequests: RechargeRequest[],
  ownerPayments: PaymentRecord[],
  nowMs: number = Date.now(),
  inFlightRequestIds: Set<string> = new Set()
): AutoMatchedRecharge[] {
  if (!allRequests.length || !ownerPayments.length) return [];

  // 1. Collect every UTR already consumed by a previously approved recharge
  const consumedUtrs = new Set<string>();
  for (const req of allRequests) {
    if (req.status === 'approved') {
      const utr = normalizeUtrForMatch(req.utrReference);
      if (utr) consumedUtrs.add(utr);
    }
  }

  // 2. Index eligible owner credits received within the last 24 hours by normalized UTR
  const windowStartMs = nowMs - DAY_MS;
  const windowEndMs = nowMs + FUTURE_CLOCK_SKEW_MS;
  const freshPaymentsByUtr = new Map<string, PaymentRecord>();

  for (const payment of ownerPayments) {
    if (payment.status !== 'received') continue;
    if (!Number.isFinite(payment.amount) || payment.amount <= 0) continue;

    const utr = normalizeUtrForMatch(payment.referenceId);
    if (!isEligibleUtrForAutoMatch(utr)) continue;
    if (consumedUtrs.has(utr)) continue;

    // Treat null createdAt (just-written optimistic local snapshot) as current time
    const paymentMs = getPaymentTimeMs(payment, nowMs);
    if (paymentMs < windowStartMs || paymentMs > windowEndMs) continue;

    const existing = freshPaymentsByUtr.get(utr);
    if (!existing || payment.amount > existing.amount) {
      freshPaymentsByUtr.set(utr, payment);
    }
  }

  if (freshPaymentsByUtr.size === 0) return [];

  // 3. Process pending requests oldest-first so duplicate UTR submissions never double-approve
  const pendingRequests = allRequests
    .filter((req) => req.status === 'pending' && !inFlightRequestIds.has(req.id))
    .sort((a, b) => {
      const tA = a.createdAt ? a.createdAt.toMillis() : nowMs;
      const tB = b.createdAt ? b.createdAt.toMillis() : nowMs;
      if (tA !== tB) return tA - tB;
      return a.id.localeCompare(b.id);
    });

  const matches: AutoMatchedRecharge[] = [];
  const claimedInPass = new Set<string>();

  for (const req of pendingRequests) {
    const utr = normalizeUtrForMatch(req.utrReference);
    if (!isEligibleUtrForAutoMatch(utr)) continue;
    if (consumedUtrs.has(utr) || claimedInPass.has(utr)) continue;

    const matchedPayment = freshPaymentsByUtr.get(utr);
    if (!matchedPayment) continue;

    // Strict amount check: owner must have received at least the requested plan amount
    if (matchedPayment.amount + 0.001 < req.amount) continue;

    claimedInPass.add(utr);
    matches.push({
      request: req,
      matchedPayment,
      normalizedUtr: utr,
    });
  }

  return matches;
}
