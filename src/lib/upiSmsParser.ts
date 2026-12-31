import type { CreatePaymentInput } from '../types';

export interface ParsedUpiNotification {
  amount: number;
  payerName: string;
  provider: string;
  referenceId: string;
  note: string;
  isUpiDetected: boolean;
}

export type SmsVerificationResult =
  | {
      status: 'verified';
      payment: ParsedUpiNotification;
      confidenceLabel: string;
    }
  | {
      status: 'rejected';
      reason: string;
    };

const CREDIT_KEYWORDS =
  /\b(credited|received|credit\s+alert|deposited|paid\s+you|sent\s+you|added\s+to\s+your|cr\.?\s+to)\b/i;

const DEBIT_KEYWORDS =
  /\b(debited|withdrawn|spent|paid\s+to|sent\s+to|purchase\s+of|deducted|dr\.?\s+from|auto-?pay\s+debited)\b/i;

const OTP_KEYWORDS = /\b(otp|one\s+time\s+password|verification\s+code|do\s+not\s+share|login\s+code)\b/i;

const UPI_SIGNALS = /\b(upi|vpa|utr|gpay|google\s*pay|phonepe|paytm|bhim|cred|imps|neft)\b|@[a-z]{2,}/i;

const AMOUNT_PATTERNS = [
  /(?:rs\.?|inr|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
  /(?:credited|received|deposited|paid\s+you|sent\s+you)\s+(?:with\s+)?(?:rs\.?|inr|₹)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
  /([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:rs\.?|inr|rupees|₹)/i,
];

const UTR_PATTERNS = [
  /(?:utr|ref(?:\s*no\.?|\s*id)?|upi\s*ref|txn\s*id)[:\s#\-]*([a-zA-Z0-9]{8,22})/i,
  /\b([0-9]{12})\b/,
];

const PAYER_PATTERNS = [
  /(?:from|by)\s+([a-zA-Z][a-zA-Z\s.]{1,36}?)(?:\s+(?:on|via|ref|utr|upi|to|in|at|for|using|with)\b|[.,\n]|$)/i,
  /vpa\s+([a-zA-Z0-9._-]+)@/i,
];

function detectProvider(text: string): string {
  const lower = text.toLowerCase();
  if (lower.includes('google pay') || lower.includes('gpay') || lower.includes('@ok')) return 'Google Pay';
  if (lower.includes('phonepe') || lower.includes('@ybl') || lower.includes('@ibl')) return 'PhonePe';
  if (lower.includes('paytm') || lower.includes('@paytm')) return 'Paytm';
  if (lower.includes('bhim')) return 'BHIM UPI';
  if (lower.includes('amazon')) return 'Amazon Pay';
  if (lower.includes('cred')) return 'CRED UPI';
  return 'Bank UPI SMS';
}

/**
 * Strictly verifies whether an incoming SMS represents a genuine UPI/Bank CREDIT
 * (and blocks debit alerts, OTPs, promotional messages, or duplicate UTR replays).
 */
export function verifyReceivedSms(
  rawText: string,
  existingReferenceIds: Set<string> = new Set()
): SmsVerificationResult {
  const text = rawText.trim();
  if (!text) {
    return { status: 'rejected', reason: 'Paste or share a received bank or UPI SMS to verify.' };
  }

  if (OTP_KEYWORDS.test(text)) {
    return {
      status: 'rejected',
      reason: 'OTP / verification SMS detected — not a received payment.',
    };
  }

  const hasCredit = CREDIT_KEYWORDS.test(text);
  const hasDebit = DEBIT_KEYWORDS.test(text);

  if (hasDebit && !hasCredit) {
    return {
      status: 'rejected',
      reason: 'This SMS is a DEBIT (money sent), not a received credit.',
    };
  }

  if (!hasCredit) {
    return {
      status: 'rejected',
      reason: 'Could not verify credit confirmation (missing "credited" or "received").',
    };
  }

  let amount = 0;
  for (const regex of AMOUNT_PATTERNS) {
    const match = text.match(regex);
    if (match?.[1]) {
      const parsed = Number(match[1].replace(/,/g, ''));
      if (Number.isFinite(parsed) && parsed > 0) {
        amount = Math.round(parsed * 100) / 100;
        break;
      }
    }
  }

  if (amount <= 0) {
    return {
      status: 'rejected',
      reason: 'No valid rupee amount found in this SMS.',
    };
  }

  let payerName = '';
  for (const regex of PAYER_PATTERNS) {
    const match = text.match(regex);
    if (match?.[1]) {
      const cleaned = match[1].replace(/\s+/g, ' ').trim();
      if (cleaned && !/^(upi|bank|ac|a\/c|account|vpa|your)$/i.test(cleaned)) {
        payerName = cleaned
          .split(' ')
          .map((part) => (part ? part[0].toUpperCase() + part.slice(1).toLowerCase() : ''))
          .join(' ')
          .slice(0, 60);
        break;
      }
    }
  }

  let referenceId = '';
  for (const regex of UTR_PATTERNS) {
    const match = text.match(regex);
    if (match?.[1]) {
      referenceId = match[1].replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
      break;
    }
  }

  if (referenceId && existingReferenceIds.has(referenceId)) {
    return {
      status: 'rejected',
      reason: `Duplicate SMS blocked — UTR ${referenceId} was already verified and announced.`,
    };
  }

  const isUpiDetected = UPI_SIGNALS.test(text);

  return {
    status: 'verified',
    payment: {
      amount,
      payerName,
      provider: detectProvider(text),
      referenceId,
      note: text.slice(0, 140),
      isUpiDetected,
    },
    confidenceLabel: referenceId
      ? `Verified UPI Credit · UTR ${referenceId}`
      : isUpiDetected
        ? 'Verified UPI Credit SMS'
        : 'Verified Bank Credit SMS',
  };
}

export function toCreatePaymentInput(parsed: ParsedUpiNotification): CreatePaymentInput {
  return {
    amount: parsed.amount,
    currency: 'INR',
    method: 'upi',
    provider: parsed.provider,
    payerName: parsed.payerName,
    cardLast4: '',
    referenceId: parsed.referenceId || undefined,
    note: parsed.note,
  };
}

export const SAMPLE_UPI_SMS_MESSAGES = [
  {
    label: 'HDFC Credit ₹340',
    text: 'Rs.340.00 credited to A/c XX4821 on 31-12-26 by UPI from ANANYA NAIR via Google Pay Ref No 436512894501',
  },
  {
    label: 'SBI Credit ₹850',
    text: 'Dear UPI user, Rs 850 credited to your A/c from ROHAN VERMA on PhonePe. UPI Ref 436599104218',
  },
  {
    label: 'Fake Debit Test',
    text: 'Rs.500.00 debited from A/c XX4821 paid to SHOP via UPI Ref 436500001111',
  },
] as const;
