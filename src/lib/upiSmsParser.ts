import type { CreatePaymentInput } from '../types';
import { formatPayerNameForSpeech } from './voiceEngine';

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
  /\b(credited|crdtd\.?|crdt\.?|received|recd\.?|recvd\.?|credit\s*(?:alert|by|of|for|to|with|in|:|rs\.?|inr\.?|₹)|has\s+a\s+credit|deposited|paid\s+you|paid\s+to\s+you|sent\s+you|sent\s+to\s+you|added\s+to\s+your|settled\s+to\s+your|transferred\s+to\s+your|cr\.?(?:\s*(?:by|to|of|with|for|in|rs\.?|inr\.?|₹|\d|[:\-]))|upi[\s\-/]*cr\b|imps[\s\-/]*cr\b|money\s+transfer\s*[:\-]\s*(?:rs\.?|inr\.?|₹))/i;

const HARD_DEBIT_KEYWORDS =
  /\b(debited|withdrawn|spent|purchase\s+of|deducted|you\s+paid|you\s+sent|dr\.?\s+from|auto-?pay\s+debited|collect\s+request|has\s+requested|requesting\s+money|payment\s+declined|transaction\s+declined|payment\s+failed|transaction\s+failed|has\s+been\s+reversed|is\s+reversed|was\s+reversed)\b/i;

const DISCLAIMER_TAIL_PATTERN =
  /\b(?:if\s+(?:not\s+(?:done|initiated|authorized)|this\s+was\s+not|debited\s+(?:in\s+error|wrongly|by\s+mistake)|you\s+have\s+not)|in\s+case\s+(?:not\s+done|of\s+dispute|you\s+did\s+not)|not\s+you\s*\?|to\s+report\s+(?:unauthorized|fraud)|for\s+(?:dispute|queries|any\s+issue)).*$/i;

const SOFT_OUTGOING_KEYWORDS =
  /\b(?:paid\s+to|sent\s+to|transferred\s+to)\s+(?!your\b|you\b|a\/c\b|acct\b)/i;

const STRICT_OTP_KEYWORDS =
  /\b(one[\s-]+time\s+password|verification\s+code|login\s+code|passcode|your\s+otp\s+(?:is|for)|otp\s+(?:is|for|to)\b|\bis\s+your\s+otp\b|use\s+otp\b|enter\s+otp\b|otp\s*[:\-]\s*\d{4,8}|pin\s+is\s+\d|cvv\s+is)\b/i;

const SOFT_OTP_KEYWORDS = /\b(otp|do\s+not\s+share|never\s+share|pin\s+is|cvv)\b/i;

const UPI_SIGNALS = /\b(upi|vpa|utr|gpay|google\s*pay|phonepe|paytm|bhim|cred|imps|neft)\b|@[a-z]{2,}/i;

const BALANCE_TAIL_PATTERN =
  /(?:\b(?:avl\.?|avail\.?|available|total|clear|closing|curr(?:ent)?)\s*bal(?:ance)?|\bavlbal|\bbal(?:ance)?\s*(?:is|:|-|rs\.?|inr\.?|₹)).*$/i;

const AMOUNT_PATTERNS = [
  /(?:\bre\.?|rs\.?|inr\.?|₹)[:\s]*([0-9]+(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?)/i,
  /(?:credited|received|recd\.?|recvd\.?|deposited|paid\s+you|sent\s+you|cr\.?)\s+(?:(?:by|with|of|for)\s+)?(?:\bre\.?|rs\.?|inr\.?|₹)?[:\s]*([0-9]+(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?)/i,
  /(?:^|[\s:])([0-9]+(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?)\s+(?:has\s+been\s+|is\s+)?(?:credited|deposited|received|recd\.?|cr\.?\s*(?:to|in|by))\b/i,
  /([0-9]+(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?)\s*(?:rs\.?|inr\.?|rupees?|₹)/i,
];

const UTR_PATTERNS = [
  /(?:utr|upi\s*ref(?:\.?\s*(?:no|id)\.?)?|ref(?:\.?\s*(?:no|id)\.?)?|refno|rrn|txn\s*(?:id|ref))[:\s#\-]*([a-zA-Z0-9]{8,24})/i,
  /\b(?:upi|imps)(?:[/\-:]+(?:p2a|p2m|p2p|cr|dr))?[/\-:]+([0-9]{10,20})\b/i,
  /\b([0-9]{12})\b/,
];

const HELPLINE_BEFORE_PATTERN = /(?:call|dial|helpline|toll[\s-]?free|sms|contact|ph|tel|\+91)\s*[:\-]?\s*$/i;

const PAYER_GLOBAL_PATTERNS = [
  /\bfrom\s+(?:vpa\s+)?([a-zA-Z][a-zA-Z\s.]{1,36}?)(?:\s+(?:on|via|ref|refno|utr|upi|to|in|at|for|using|with)\b|[.,\n]|$)/gi,
  /\bby\s+(?:vpa\s+)?([a-zA-Z][a-zA-Z\s.]{1,36}?)(?:\s+(?:from|on|via|ref|refno|utr|upi|to|in|at|for|using|with)\b|[.,\n]|$)/gi,
  /vpa\s+([a-zA-Z0-9._-]+)@/gi,
];

const INVALID_PAYER_TOKENS =
  /^(rs\.?|inr|rupee|rupees|upi|imps|neft|rtgs|transfer|cash|cheque|bank|ac|a\/c|acct|account|your\s+account|vpa|your|ref|refno|utr)$|^(rs[\s.]|inr\s|a\/c|acct)/i;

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

function extractAmountFromText(slice: string): number {
  for (const regex of AMOUNT_PATTERNS) {
    const match = slice.match(regex);
    if (match?.[1]) {
      const parsed = Number(match[1].replace(/,/g, ''));
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 10_000_000) {
        return Math.round(parsed * 100) / 100;
      }
    }
  }
  return 0;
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

  const coreText = text.replace(DISCLAIMER_TAIL_PATTERN, '').trim() || text;

  if (STRICT_OTP_KEYWORDS.test(coreText)) {
    return {
      status: 'rejected',
      reason: 'OTP / verification SMS detected — not a received payment.',
    };
  }

  if (HARD_DEBIT_KEYWORDS.test(coreText)) {
    return {
      status: 'rejected',
      reason: 'This SMS is a DEBIT, failed transaction, or collect request — not a received credit.',
    };
  }

  const hasCredit = CREDIT_KEYWORDS.test(coreText);
  const hasSoftOutgoing = SOFT_OUTGOING_KEYWORDS.test(coreText);

  if (hasSoftOutgoing && !/\b(credited|received|recd)\b/i.test(coreText)) {
    return {
      status: 'rejected',
      reason: 'This SMS is an outgoing payment, not a received credit.',
    };
  }

  if (!hasCredit) {
    if (SOFT_OTP_KEYWORDS.test(text)) {
      return {
        status: 'rejected',
        reason: 'OTP / verification SMS detected — not a received payment.',
      };
    }
    return {
      status: 'rejected',
      reason: 'Could not verify credit confirmation (missing "credited" or "received").',
    };
  }

  const withoutBalance = text.replace(BALANCE_TAIL_PATTERN, '').trim();
  const amount = extractAmountFromText(withoutBalance) || extractAmountFromText(text);

  if (amount <= 0) {
    if (SOFT_OTP_KEYWORDS.test(text)) {
      return {
        status: 'rejected',
        reason: 'OTP / verification SMS detected — not a received payment.',
      };
    }
    return {
      status: 'rejected',
      reason: 'No valid rupee amount found in this SMS.',
    };
  }

  let payerName = '';
  for (const regex of PAYER_GLOBAL_PATTERNS) {
    for (const match of text.matchAll(regex)) {
      if (match[1]) {
        const cleaned = match[1].replace(/\s+/g, ' ').trim();
        if (cleaned.length >= 2 && !INVALID_PAYER_TOKENS.test(cleaned)) {
          payerName = formatPayerNameForSpeech(cleaned).slice(0, 60);
          break;
        }
      }
    }
    if (payerName) break;
  }

  let referenceId = '';
  for (let i = 0; i < UTR_PATTERNS.length; i++) {
    const regex = UTR_PATTERNS[i];
    const match = text.match(regex);
    if (match?.[1] && /\d/.test(match[1])) {
      if (i === UTR_PATTERNS.length - 1 && typeof match.index === 'number') {
        const prefix = text.slice(Math.max(0, match.index - 20), match.index);
        if (HELPLINE_BEFORE_PATTERN.test(prefix)) {
          continue;
        }
      }
      referenceId = match[1].replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
      break;
    }
  }

  if (
    referenceId &&
    (existingReferenceIds.has(referenceId) || existingReferenceIds.has(referenceId.toUpperCase()))
  ) {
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

const EXPLICIT_ACCOUNT_SUFFIX_PATTERN =
  /(?:\ba\/c(?:\s*no\.?)?|\bacct(?:\s*no\.?)?|\baccount(?:\s*(?:no\.?|number))?|\bac(?:\s*no\.?)?)(?:\s*(?:no\.?|number|ending(?:\s+(?:with|in))?))?[\s:.\-#x*•]*([0-9]{3,18})/gi;

const MASKED_ACCOUNT_SUFFIX_PATTERN = /(?:[x*•]{2,}|\.{3})([0-9]{4})\b/gi;

export function extractAccountSuffixes(smsText: string): string[] {
  const found: string[] = [];
  if (!smsText) return found;
  for (const match of smsText.matchAll(EXPLICIT_ACCOUNT_SUFFIX_PATTERN)) {
    if (match[1]) found.push(match[1]);
  }
  if (found.length === 0) {
    for (const match of smsText.matchAll(MASKED_ACCOUNT_SUFFIX_PATTERN)) {
      if (match[1]) found.push(match[1]);
    }
  }
  return found;
}

/**
 * Checks whether an SMS's bank account suffix matches the registered last 4 digits.
 * If the SMS contains no masked/explicit account digits, allows it so banks that omit A/c digits aren't dropped.
 */
export function matchesAccountLast4(
  smsText: string,
  expectedLast4?: string | null
): { ok: boolean; foundSuffix?: string } {
  const expected = (expectedLast4 || '').replace(/\D/g, '').slice(0, 4);
  if (expected.length !== 4) {
    return { ok: true };
  }
  const suffixes = extractAccountSuffixes(smsText);
  if (suffixes.length === 0) {
    return { ok: true };
  }
  for (const raw of suffixes) {
    if (raw.endsWith(expected) || (raw.length === 3 && expected.endsWith(raw))) {
      return { ok: true, foundSuffix: raw.slice(-4) };
    }
  }
  return { ok: false, foundSuffix: suffixes[0].slice(-4) };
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
