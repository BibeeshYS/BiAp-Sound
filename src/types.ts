import type { Timestamp } from 'firebase/firestore';
import appVersionManifest from '../app-version.json';

export const OWNER_ADMIN_EMAIL = 'bibeeshys@gmail.com';
export const FREE_TRIAL_DAYS = 15;
export const FREE_TRIAL_PLAN_LABEL = '15 Days Free Trial';
export const EXPIRY_REMINDER_DAYS = 3;
export const PAYMENT_RETENTION_DAYS = 3;
export const DAY_MS = 86_400_000;
export const APP_VERSION_CODE: number = Number(appVersionManifest.versionCode) || 1;
export const APP_VERSION_NAME: string = String(appVersionManifest.versionName || '1.0.0');
export const DEFAULT_PLAY_STORE_URL =
  'https://play.google.com/store/apps/details?id=com.biapsound.upialert';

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

export type SubscriptionStatus = 'active' | 'inactive' | 'suspended';

export type PrepaidPlanCode = 'plan_30' | 'plan_90';

export type RechargeRequestStatus = 'pending' | 'approved' | 'rejected';

export type NavSection = 'counter' | 'transactions' | 'settings' | 'owner';

export type SimSlotFilter = 'sim1' | 'sim2';

export type SellerAccountState = 'inactive' | 'active-no-upi' | 'active-upi';

export interface MerchantProfile {
  ownerId: string;
  sellerEmail: string;
  shopName: string;
  mobileNumber: string;
  upiId: string;
  simSlotFilter?: SimSlotFilter;
  accountLast4?: string;
  accountDeleted?: boolean;
  deletedAtMs?: number;
  registrationComplete: boolean;
  currency: CurrencyCode;
  language: VoiceLanguageCode;
  voiceRate: number;
  voiceVolume: number;
  chimeStyle: ChimeStyle;
  announcePayer: boolean;
  announceMethod: boolean;
  minAlertAmount: number;
  subscriptionStatus: SubscriptionStatus;
  subscriptionValidUntilMs: number;
  subscriptionPlanLabel: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface SubscriptionConfig {
  prepaidEnabled: boolean;
  upiPaymentEnabled: boolean;
  autoApproveUtrEnabled: boolean;
  billingUpiId: string;
  billingPayeeName: string;
  billingNote: string;
  plan30Days: number;
  plan30Price: number;
  plan90Days: number;
  plan90Price: number;
  updatedAt?: Timestamp | null;
}

export const DEFAULT_SUBSCRIPTION_CONFIG: Omit<SubscriptionConfig, 'updatedAt'> = {
  prepaidEnabled: true,
  upiPaymentEnabled: false,
  autoApproveUtrEnabled: true,
  billingUpiId: '',
  billingPayeeName: 'BiAp Sound Prepaid',
  billingNote: 'Pay via UPI and submit your 12-digit UTR reference to activate your validity.',
  plan30Days: 30,
  plan30Price: 99,
  plan90Days: 90,
  plan90Price: 249,
};

export interface AppVersionConfig {
  enforceMinVersion: boolean;
  minVersionCode: number;
  latestVersionName: string;
  updateUrl: string;
  updateMessage: string;
  updatedAt?: Timestamp | null;
}

export const DEFAULT_APP_VERSION_CONFIG: Omit<AppVersionConfig, 'updatedAt'> = {
  enforceMinVersion: true,
  minVersionCode: APP_VERSION_CODE,
  latestVersionName: APP_VERSION_NAME,
  updateUrl: DEFAULT_PLAY_STORE_URL,
  updateMessage:
    'A newer version of BiAp Sound is available with important payment and voice updates. Please update the app to continue.',
};

export interface RechargeRequest {
  id: string;
  sellerId: string;
  sellerEmail: string;
  shopName: string;
  mobileNumber: string;
  planCode: PrepaidPlanCode;
  planDays: number;
  amount: number;
  paymentMethod: 'upi';
  utrReference: string;
  status: RechargeRequestStatus;
  adminNote: string;
  reviewedBy: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export const COUNTER_PAIRING_TTL_MS = 5 * 60 * 1000;
export const MAX_COUNTER_DEVICES = 3;

export interface CounterState {
  merchantId: string;
  shopName: string;
  upiId: string;
  currency: CurrencyCode;
  language: VoiceLanguageCode;
  voiceRate: number;
  voiceVolume: number;
  chimeStyle: ChimeStyle;
  announcePayer: boolean;
  announceMethod: boolean;
  minAlertAmount: number;
  subscriptionStatus: SubscriptionStatus;
  subscriptionValidUntilMs: number;
  subscriptionPlanLabel: string;
  updatedAt?: Timestamp | null;
}

export interface CounterPairing {
  id: string;
  code: string;
  merchantId: string;
  upiId: string;
  shopName: string;
  expiresAtMs: number;
  used: boolean;
  usedByUid: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface CounterDevice {
  id: string;
  merchantId: string;
  counterUid: string;
  deviceLabel: string;
  counterEmail: string;
  pairingCodeId: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface CounterLink {
  counterUid: string;
  merchantId: string;
  shopName: string;
  upiId: string;
  deviceLabel: string;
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
  receivedAtMs?: number;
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
  receivedAtMs?: number;
  announced?: boolean;
}

// Validation constants synchronized verbatim with firebase-blueprint.json & firestore.rules
export const VALIDATION = {
  SHOP_NAME_MIN: 1,
  SHOP_NAME_MAX: 80,
  SELLER_EMAIL_MAX: 120,
  MOBILE_MAX: 20,
  MOBILE_REGEX: /^(\+?[0-9]{10,15})?$/,
  UPI_ID_MAX: 100,
  UPI_ID_REGEX: /^([a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32})?$/,
  PROVIDER_MIN: 1,
  PROVIDER_MAX: 40,
  PAYER_NAME_MAX: 60,
  CARD_LAST4_REGEX: /^([0-9]{4})?$/,
  ACCOUNT_LAST4_REGEX: /^([0-9]{4})?$/,
  REFERENCE_ID_MIN: 4,
  REFERENCE_ID_MAX: 40,
  REFERENCE_ID_REGEX: /^[a-zA-Z0-9_-]+$/,
  UTR_OPTIONAL_REGEX: /^[a-zA-Z0-9_-]*$/,
  NOTE_MAX: 140,
  BILLING_NOTE_MAX: 200,
  PLAN_LABEL_MAX: 60,
  DEVICE_LABEL_MAX: 60,
  PAIRING_CODE_REGEX: /^[0-9]{6}$/,
  AMOUNT_MAX: 10000000,
  PLAN_PRICE_MAX: 100000,
  MIN_ALERT_MAX: 1000000,
  VOICE_RATE_MIN: 0.6,
  VOICE_RATE_MAX: 1.5,
  VERSION_CODE_MIN: 1,
  VERSION_CODE_MAX: 999999,
  VERSION_NAME_MAX: 32,
  VERSION_NAME_REGEX: /^[0-9A-Za-z._\-+]+$/,
  UPDATE_URL_MAX: 300,
  UPDATE_URL_REGEX: /^(https:\/\/.*)?$/,
  UPDATE_MESSAGE_MAX: 240,
} as const;

export function normalizeUpiId(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Deterministic Firestore document ID matching firestore.rules upiKeyOf(upiId). */
export function toUpiRegistryKey(upiId: string): string {
  return normalizeUpiId(upiId).replace(/@/g, '__at__').replace(/\./g, '__dot__');
}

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

export function isOwnerEmail(email?: string | null): boolean {
  return Boolean(email && email.trim().toLowerCase() === OWNER_ADMIN_EMAIL.toLowerCase());
}

/** True when owner has enabled minimum version enforcement and installed build is older than required. */
export function isAppVersionBlocked(
  installedVersionCode: number,
  versionConfig: AppVersionConfig | null | undefined
): boolean {
  if (!versionConfig || !versionConfig.enforceMinVersion) return false;
  const current = Number.isFinite(installedVersionCode) && installedVersionCode > 0
    ? Math.floor(installedVersionCode)
    : APP_VERSION_CODE;
  const required = Number.isFinite(versionConfig.minVersionCode) && versionConfig.minVersionCode >= 1
    ? Math.floor(versionConfig.minVersionCode)
    : 1;
  return current < required;
}

export function getSellerAccountState(
  profile: MerchantProfile | null | undefined
): SellerAccountState {
  if (!profile || profile.accountDeleted) return 'inactive';
  const cleanUpi = normalizeUpiId(profile.upiId || '');
  if (!cleanUpi || !VALIDATION.UPI_ID_REGEX.test(cleanUpi)) return 'active-no-upi';
  return 'active-upi';
}

export function hasActiveValidity(
  profile: MerchantProfile | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!profile || profile.accountDeleted) return false;
  return (
    profile.subscriptionStatus === 'active' &&
    typeof profile.subscriptionValidUntilMs === 'number' &&
    profile.subscriptionValidUntilMs > nowMs
  );
}

export function getRemainingValidityDays(
  validUntilMs: number,
  nowMs: number = Date.now()
): number {
  if (!Number.isFinite(validUntilMs) || validUntilMs <= nowMs) return 0;
  return Math.ceil((validUntilMs - nowMs) / DAY_MS);
}

/** True when validity is active AND within 3 days of expiring (3, 2, or 1 day left). */
export function isInExpiryReminderWindow(
  profile: MerchantProfile | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!profile || !hasActiveValidity(profile, nowMs)) return false;
  const remainingMs = profile.subscriptionValidUntilMs - nowMs;
  return remainingMs > 0 && remainingMs <= EXPIRY_REMINDER_DAYS * DAY_MS;
}

/** Sellers can recharge/pay ONLY when expired/inactive OR within 3 days prior to expiry. */
export function canSellerRecharge(
  profile: MerchantProfile | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!profile) return false;
  if (!hasActiveValidity(profile, nowMs)) return true;
  return isInExpiryReminderWindow(profile, nowMs);
}

export function getRechargeWindowOpenMs(validUntilMs: number): number {
  if (!Number.isFinite(validUntilMs) || validUntilMs <= 0) return 0;
  return Math.max(0, validUntilMs - EXPIRY_REMINDER_DAYS * DAY_MS);
}

export function isFreeTrialPlan(profile: MerchantProfile | null | undefined): boolean {
  return Boolean(profile?.subscriptionPlanLabel?.toLowerCase().includes('trial'));
}

export function formatValidityDate(validUntilMs: number): string {
  if (!Number.isFinite(validUntilMs) || validUntilMs <= 0) return 'Not active';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(validUntilMs));
}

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

/** Local midnight timestamp of the oldest retained day (keeps Today, Yesterday, and Day Before). */
export function getPaymentRetentionCutoffMs(nowMs: number = Date.now()): number {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime() - (PAYMENT_RETENTION_DAYS - 1) * DAY_MS;
}

/** Returns authoritative timestamp in ms for a payment (prefers SMS receivedAtMs when recorded). */
export function getPaymentTimeMs(
  payment: Pick<PaymentRecord, 'createdAt' | 'receivedAtMs'>,
  fallbackMs: number = Date.now()
): number {
  if (
    typeof payment.receivedAtMs === 'number' &&
    Number.isFinite(payment.receivedAtMs) &&
    payment.receivedAtMs > 0
  ) {
    return payment.receivedAtMs;
  }
  return payment.createdAt ? payment.createdAt.toMillis() : fallbackMs;
}

export function formatPaymentDateAndTime(
  payment: Pick<PaymentRecord, 'createdAt' | 'receivedAtMs'>
): string {
  if (
    typeof payment.receivedAtMs === 'number' &&
    Number.isFinite(payment.receivedAtMs) &&
    payment.receivedAtMs > 0
  ) {
    return new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(payment.receivedAtMs));
  }
  return formatDateAndTime(payment.createdAt);
}
