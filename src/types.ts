import type { Timestamp } from 'firebase/firestore';

export type CurrencyCode = 'INR' | 'USD' | 'GBP' | 'EUR';

export type VoiceLanguageCode =
  | 'en-IN'
  | 'hi-IN'
  | 'ta-IN'
  | 'te-IN'
  | 'kn-IN'
  | 'ml-IN'
  | 'mr-IN'
  | 'bn-IN'
  | 'gu-IN';

export type ChimeStyle = 'classic' | 'marimba' | 'crisp' | 'none';

export type PaymentMethod = 'upi' | 'card';

export type PaymentStatus = 'received' | 'refunded';

export type NavSection = 'counter' | 'transactions' | 'settings';

export interface MerchantProfile {
  ownerId: string;
  shopName: string;
  mobileNumber: string;
  upiId: string;
  registrationComplete: boolean;
  currency: CurrencyCode;
  language: VoiceLanguageCode;
  voiceRate: number;
  voiceVolume: number;
  chimeStyle: ChimeStyle;
  announcePayer: boolean;
  announceMethod: boolean;
  minAlertAmount: number;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface PaymentRecord {
  id: string;
  merchantId: string;
  ownerId: string;
  amount: number;
  currency: CurrencyCode;
  method: PaymentMethod;
  provider: string;
  payerName: string;
  cardLast4: string;
  referenceId: string;
  note: string;
  status: PaymentStatus;
  announced: boolean;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface CreatePaymentInput {
  amount: number;
  currency: CurrencyCode;
  method: PaymentMethod;
  provider: string;
  payerName: string;
  cardLast4: string;
  referenceId?: string;
  note: string;
}

// Validation constants synchronized verbatim with firebase-blueprint.json & firestore.rules
export const VALIDATION = {
  SHOP_NAME_MIN: 1,
  SHOP_NAME_MAX: 80,
  MOBILE_MAX: 20,
  MOBILE_REGEX: /^(\+?[0-9]{10,15})?$/,
  UPI_ID_MAX: 100,
  UPI_ID_REGEX: /^([a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32})?$/,
  PROVIDER_MIN: 1,
  PROVIDER_MAX: 40,
  PAYER_NAME_MAX: 60,
  CARD_LAST4_REGEX: /^([0-9]{4})?$/,
  REFERENCE_ID_MIN: 4,
  REFERENCE_ID_MAX: 40,
  REFERENCE_ID_REGEX: /^[a-zA-Z0-9_-]+$/,
  NOTE_MAX: 140,
  AMOUNT_MAX: 10000000,
  MIN_ALERT_MAX: 1000000,
  VOICE_RATE_MIN: 0.6,
  VOICE_RATE_MAX: 1.5,
} as const;

export const CURRENCY_META: Record<
  CurrencyCode,
  { symbol: string; locale: string; majorSingular: string; majorPlural: string; minorPlural: string }
> = {
  INR: { symbol: '₹', locale: 'en-IN', majorSingular: 'rupee', majorPlural: 'rupees', minorPlural: 'paise' },
  USD: { symbol: '$', locale: 'en-US', majorSingular: 'dollar', majorPlural: 'dollars', minorPlural: 'cents' },
  GBP: { symbol: '£', locale: 'en-GB', majorSingular: 'pound', majorPlural: 'pounds', minorPlural: 'pence' },
  EUR: { symbol: '€', locale: 'de-DE', majorSingular: 'euro', majorPlural: 'euros', minorPlural: 'cents' },
};

export const VOICE_LANGUAGES: { code: VoiceLanguageCode; label: string; nativeLabel: string }[] = [
  { code: 'en-IN', label: 'English (India)', nativeLabel: 'English' },
  { code: 'hi-IN', label: 'Hindi', nativeLabel: 'हिन्दी' },
  { code: 'ta-IN', label: 'Tamil', nativeLabel: 'தமிழ்' },
  { code: 'te-IN', label: 'Telugu', nativeLabel: 'తెలుగు' },
  { code: 'kn-IN', label: 'Kannada', nativeLabel: 'ಕನ್ನಡ' },
  { code: 'ml-IN', label: 'Malayalam', nativeLabel: 'മലയാളം' },
  { code: 'mr-IN', label: 'Marathi', nativeLabel: 'मराठी' },
  { code: 'bn-IN', label: 'Bengali', nativeLabel: 'বাংলা' },
  { code: 'gu-IN', label: 'Gujarati', nativeLabel: 'ગુજરાતી' },
];

export const UPI_PROVIDERS = ['Google Pay', 'PhonePe', 'Paytm', 'BHIM UPI', 'Amazon Pay', 'CRED UPI'] as const;
export const CARD_PROVIDERS = ['Visa Contactless', 'Mastercard Tap', 'RuPay Card', 'Amex Chip', 'Visa Chip'] as const;

export function formatMoney(amount: number, currency: CurrencyCode = 'INR'): string {
  const meta = CURRENCY_META[currency] || CURRENCY_META.INR;
  const formatted = new Intl.NumberFormat(meta.locale, {
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
  return `${meta.symbol}${formatted}`;
}

export function formatTimestamp(ts?: Timestamp | null): string {
  if (!ts) return 'Just now';
  const date = ts.toDate();
  return new Intl.DateTimeFormat('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(date);
}

export function formatDateAndTime(ts?: Timestamp | null): string {
  if (!ts) return 'Just now';
  const date = ts.toDate();
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}
