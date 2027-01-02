import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  buildCounterStateWritePayload,
  checkUpiIdAvailability,
  normalizeMobileNumber,
  normalizeProfile,
} from './merchantService';
import {
  DEFAULT_APP_VERSION_CONFIG,
  DEFAULT_SUBSCRIPTION_CONFIG,
  VALIDATION,
  isOwnerEmail,
  normalizeUpiId,
  toUpiRegistryKey,
  type AppVersionConfig,
  type MerchantProfile,
  type PrepaidPlanCode,
  type RechargeRequest,
  type SimSlotFilter,
  type SubscriptionConfig,
  type SubscriptionStatus,
  type VoiceLanguageCode,
} from '../types';

const CONFIG_DOC_PATH = 'appConfig/subscription';
const VERSION_CONFIG_DOC_PATH = 'appConfig/version';
const DAY_MS = 86_400_000;

function generateRequestId(): string {
  const revTs = String(9999999999999 - Date.now()).padStart(13, '0');
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let suffix = '';
  for (let i = 0; i < 8; i += 1) {
    suffix += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `req_${revTs}_${suffix}`;
}

export function normalizeSubscriptionConfig(
  raw?: Partial<SubscriptionConfig> | null
): SubscriptionConfig {
  return {
    prepaidEnabled:
      typeof raw?.prepaidEnabled === 'boolean'
        ? raw.prepaidEnabled
        : DEFAULT_SUBSCRIPTION_CONFIG.prepaidEnabled,
    upiPaymentEnabled:
      typeof raw?.upiPaymentEnabled === 'boolean'
        ? raw.upiPaymentEnabled
        : DEFAULT_SUBSCRIPTION_CONFIG.upiPaymentEnabled,
    autoApproveUtrEnabled:
      typeof raw?.autoApproveUtrEnabled === 'boolean'
        ? raw.autoApproveUtrEnabled
        : DEFAULT_SUBSCRIPTION_CONFIG.autoApproveUtrEnabled,
    billingUpiId:
      typeof raw?.billingUpiId === 'string'
        ? raw.billingUpiId.trim()
        : DEFAULT_SUBSCRIPTION_CONFIG.billingUpiId,
    billingPayeeName:
      typeof raw?.billingPayeeName === 'string' && raw.billingPayeeName.trim()
        ? raw.billingPayeeName.trim()
        : DEFAULT_SUBSCRIPTION_CONFIG.billingPayeeName,
    billingNote:
      typeof raw?.billingNote === 'string'
        ? raw.billingNote
        : DEFAULT_SUBSCRIPTION_CONFIG.billingNote,
    plan30Days:
      typeof raw?.plan30Days === 'number' && Number.isFinite(raw.plan30Days) && raw.plan30Days >= 1
        ? Math.round(raw.plan30Days)
        : DEFAULT_SUBSCRIPTION_CONFIG.plan30Days,
    plan30Price:
      typeof raw?.plan30Price === 'number' && Number.isFinite(raw.plan30Price) && raw.plan30Price >= 1
        ? Math.round(raw.plan30Price)
        : DEFAULT_SUBSCRIPTION_CONFIG.plan30Price,
    plan90Days:
      typeof raw?.plan90Days === 'number' && Number.isFinite(raw.plan90Days) && raw.plan90Days >= 1
        ? Math.round(raw.plan90Days)
        : DEFAULT_SUBSCRIPTION_CONFIG.plan90Days,
    plan90Price:
      typeof raw?.plan90Price === 'number' && Number.isFinite(raw.plan90Price) && raw.plan90Price >= 1
        ? Math.round(raw.plan90Price)
        : DEFAULT_SUBSCRIPTION_CONFIG.plan90Price,
    updatedAt: raw?.updatedAt ?? null,
  };
}

export function subscribeToSubscriptionConfig(
  onData: (config: SubscriptionConfig) => void,
  onError: (err: Error) => void
): Unsubscribe {
  return onSnapshot(
    doc(db, 'appConfig', 'subscription'),
    (snap) => {
      if (snap.exists()) {
        onData(normalizeSubscriptionConfig(snap.data() as Partial<SubscriptionConfig>));
      } else {
        onData(normalizeSubscriptionConfig(null));
      }
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, CONFIG_DOC_PATH);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function saveSubscriptionConfig(
  input: Omit<SubscriptionConfig, 'updatedAt'>
): Promise<void> {
  const billingUpiId = input.billingUpiId.trim().toLowerCase().slice(0, VALIDATION.UPI_ID_MAX);
  if (billingUpiId && !VALIDATION.UPI_ID_REGEX.test(billingUpiId)) {
    throw new Error('Enter a valid Owner UPI ID such as biap@okaxis or 9876543210@ybl.');
  }
  if (input.upiPaymentEnabled && !billingUpiId) {
    throw new Error('Enter your Owner UPI ID before enabling UPI recharges for sellers.');
  }

  const billingPayeeName =
    input.billingPayeeName.trim().slice(0, VALIDATION.SHOP_NAME_MAX) || 'BiAp Sound Prepaid';
  const billingNote = input.billingNote.trim().slice(0, VALIDATION.BILLING_NOTE_MAX);

  const plan30Days = Math.max(1, Math.min(365, Math.round(Number(input.plan30Days) || 30)));
  const plan30Price = Math.max(1, Math.min(VALIDATION.PLAN_PRICE_MAX, Math.round(Number(input.plan30Price) || 99)));
  const plan90Days = Math.max(1, Math.min(730, Math.round(Number(input.plan90Days) || 90)));
  const plan90Price = Math.max(1, Math.min(VALIDATION.PLAN_PRICE_MAX, Math.round(Number(input.plan90Price) || 249)));

  try {
    await setDoc(doc(db, 'appConfig', 'subscription'), {
      prepaidEnabled: Boolean(input.prepaidEnabled),
      upiPaymentEnabled: Boolean(input.upiPaymentEnabled),
      autoApproveUtrEnabled: Boolean(input.autoApproveUtrEnabled),
      billingUpiId,
      billingPayeeName,
      billingNote,
      plan30Days,
      plan30Price,
      plan90Days,
      plan90Price,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, CONFIG_DOC_PATH);
  }
}

export function normalizeAppVersionConfig(
  raw?: Partial<AppVersionConfig> | null
): AppVersionConfig {
  const minVersionCode =
    typeof raw?.minVersionCode === 'number' &&
    Number.isFinite(raw.minVersionCode) &&
    raw.minVersionCode >= VALIDATION.VERSION_CODE_MIN
      ? Math.min(VALIDATION.VERSION_CODE_MAX, Math.floor(raw.minVersionCode))
      : DEFAULT_APP_VERSION_CONFIG.minVersionCode;

  const latestVersionName =
    typeof raw?.latestVersionName === 'string' && raw.latestVersionName.trim()
      ? raw.latestVersionName.trim().slice(0, VALIDATION.VERSION_NAME_MAX)
      : DEFAULT_APP_VERSION_CONFIG.latestVersionName;

  const updateUrl =
    typeof raw?.updateUrl === 'string'
      ? raw.updateUrl.trim().slice(0, VALIDATION.UPDATE_URL_MAX)
      : DEFAULT_APP_VERSION_CONFIG.updateUrl;

  const updateMessage =
    typeof raw?.updateMessage === 'string'
      ? raw.updateMessage.slice(0, VALIDATION.UPDATE_MESSAGE_MAX)
      : DEFAULT_APP_VERSION_CONFIG.updateMessage;

  return {
    enforceMinVersion:
      typeof raw?.enforceMinVersion === 'boolean'
        ? raw.enforceMinVersion
        : DEFAULT_APP_VERSION_CONFIG.enforceMinVersion,
    minVersionCode,
    latestVersionName,
    updateUrl,
    updateMessage,
    updatedAt: raw?.updatedAt ?? null,
  };
}

export function subscribeToAppVersionConfig(
  onData: (config: AppVersionConfig) => void,
  onError: (err: Error) => void
): Unsubscribe {
  return onSnapshot(
    doc(db, 'appConfig', 'version'),
    (snap) => {
      if (snap.exists()) {
        onData(normalizeAppVersionConfig(snap.data() as Partial<AppVersionConfig>));
      } else {
        onData(normalizeAppVersionConfig(null));
      }
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, VERSION_CONFIG_DOC_PATH);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function saveAppVersionConfig(
  input: Omit<AppVersionConfig, 'updatedAt'>
): Promise<void> {
  const minVersionCode = Math.floor(Number(input.minVersionCode) || 1);
  if (
    !Number.isFinite(minVersionCode) ||
    minVersionCode < VALIDATION.VERSION_CODE_MIN ||
    minVersionCode > VALIDATION.VERSION_CODE_MAX
  ) {
    throw new Error('Minimum required build number must be between 1 and 999999.');
  }

  const latestVersionName = input.latestVersionName.trim().slice(0, VALIDATION.VERSION_NAME_MAX);
  if (!latestVersionName || !VALIDATION.VERSION_NAME_REGEX.test(latestVersionName)) {
    throw new Error('Enter a valid version name such as 1.0.0 or 1.2.0.');
  }

  const updateUrl = input.updateUrl.trim().slice(0, VALIDATION.UPDATE_URL_MAX);
  if (updateUrl && !VALIDATION.UPDATE_URL_REGEX.test(updateUrl)) {
    throw new Error('Update link must start with https:// (for example your Google Play Store link).');
  }

  const updateMessage = input.updateMessage.trim().slice(0, VALIDATION.UPDATE_MESSAGE_MAX);

  try {
    await setDoc(doc(db, 'appConfig', 'version'), {
      enforceMinVersion: Boolean(input.enforceMinVersion),
      minVersionCode,
      latestVersionName,
      updateUrl,
      updateMessage,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, VERSION_CONFIG_DOC_PATH);
  }
}

export interface CreateRechargeRequestInput {
  sellerEmail: string;
  shopName: string;
  mobileNumber: string;
  planCode: PrepaidPlanCode;
  planDays: number;
  amount: number;
  utrReference: string;
}

export async function submitRechargeRequest(
  sellerId: string,
  input: CreateRechargeRequestInput
): Promise<string> {
  const requestId = generateRequestId();
  const path = `rechargeRequests/${requestId}`;

  const shopName = input.shopName.trim().slice(0, VALIDATION.SHOP_NAME_MAX) || 'My Shop';
  const sellerEmail = input.sellerEmail.trim().slice(0, VALIDATION.SELLER_EMAIL_MAX);
  const mobileNumber = normalizeMobileNumber(input.mobileNumber).slice(0, VALIDATION.MOBILE_MAX);
  const utrReference = input.utrReference
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, VALIDATION.REFERENCE_ID_MAX);
  const planDays = Math.max(1, Math.min(730, Math.round(Number(input.planDays) || 30)));
  const amount = Math.max(1, Math.min(VALIDATION.PLAN_PRICE_MAX, Math.round(Number(input.amount) || 99)));

  try {
    await setDoc(doc(db, 'rechargeRequests', requestId), {
      sellerId,
      sellerEmail,
      shopName,
      mobileNumber: VALIDATION.MOBILE_REGEX.test(mobileNumber) ? mobileNumber : '',
      planCode: input.planCode,
      planDays,
      amount,
      paymentMethod: 'upi',
      utrReference,
      status: 'pending',
      adminNote: '',
      reviewedBy: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return requestId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

function sortRequestsDesc(items: RechargeRequest[]): RechargeRequest[] {
  return items.sort((a, b) => {
    const tA = a.createdAt ? a.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
    const tB = b.createdAt ? b.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
    if (tA !== tB) return tB - tA;
    return a.id.localeCompare(b.id);
  });
}

export function subscribeToMyRechargeRequests(
  sellerId: string,
  onData: (requests: RechargeRequest[]) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const q = query(
    collection(db, 'rechargeRequests'),
    where('sellerId', '==', sellerId),
    limit(25)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: RechargeRequest[] = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<RechargeRequest, 'id'>),
      }));
      onData(sortRequestsDesc(list));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'rechargeRequests');
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export function subscribeToAllRechargeRequests(
  onData: (requests: RechargeRequest[]) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const q = query(collection(db, 'rechargeRequests'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const list: RechargeRequest[] = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<RechargeRequest, 'id'>),
      }));
      onData(sortRequestsDesc(list));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'rechargeRequests');
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export function subscribeToAllMerchants(
  onData: (merchants: MerchantProfile[]) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const q = query(collection(db, 'merchants'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) =>
        normalizeProfile(d.data() as Partial<MerchantProfile>, d.id)
      );
      list.sort((a, b) => {
        const tA = a.updatedAt ? a.updatedAt.toMillis() : 0;
        const tB = b.updatedAt ? b.updatedAt.toMillis() : 0;
        return tB - tA;
      });
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'merchants');
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function approveRechargeRequest(
  request: RechargeRequest,
  reviewerEmail: string,
  adminNote = ''
): Promise<number> {
  const merchantRef = doc(db, 'merchants', request.sellerId);
  const reqRef = doc(db, 'rechargeRequests', request.id);
  const stateRef = doc(db, 'merchants', request.sellerId, 'counterState', 'live');
  const path = `rechargeRequests/${request.id}`;

  try {
    const nextValidUntilMs = await runTransaction(db, async (tx) => {
      const [reqSnap, merchantSnap, stateSnap] = await Promise.all([
        tx.get(reqRef),
        tx.get(merchantRef),
        tx.get(stateRef),
      ]);

      if (!reqSnap.exists()) {
        throw new Error('Recharge request no longer exists.');
      }
      const reqData = reqSnap.data() as Partial<RechargeRequest>;
      if (reqData.status !== 'pending') {
        throw new Error(
          reqData.status === 'approved'
            ? 'This recharge request was already approved.'
            : 'This recharge request is no longer pending.'
        );
      }

      if (!merchantSnap.exists()) {
        throw new Error('Seller account not found.');
      }
      const existingMerchant = normalizeProfile(
        merchantSnap.data() as Partial<MerchantProfile>,
        request.sellerId
      );
      const baseMs = Math.max(Date.now(), existingMerchant.subscriptionValidUntilMs || 0);
      const computedValidUntilMs = baseMs + request.planDays * DAY_MS;
      const planLabel = `${request.planDays} Days Prepaid (₹${request.amount})`.slice(
        0,
        VALIDATION.PLAN_LABEL_MAX
      );

      tx.update(reqRef, {
        status: 'approved',
        adminNote: adminNote.trim().slice(0, VALIDATION.NOTE_MAX),
        reviewedBy: reviewerEmail.trim().slice(0, VALIDATION.SELLER_EMAIL_MAX),
        updatedAt: serverTimestamp(),
      });
      tx.update(merchantRef, {
        subscriptionStatus: 'active',
        subscriptionValidUntilMs: computedValidUntilMs,
        subscriptionPlanLabel: planLabel,
        updatedAt: serverTimestamp(),
      });
      if (stateSnap.exists()) {
        tx.update(stateRef, {
          subscriptionStatus: 'active',
          subscriptionValidUntilMs: computedValidUntilMs,
          subscriptionPlanLabel: planLabel,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(
          stateRef,
          buildCounterStateWritePayload(request.sellerId, {
            ...existingMerchant,
            subscriptionStatus: 'active',
            subscriptionValidUntilMs: computedValidUntilMs,
            subscriptionPlanLabel: planLabel,
          })
        );
      }
      return computedValidUntilMs;
    });
    return nextValidUntilMs;
  } catch (error) {
    if (error instanceof Error && (
      error.message.includes('already approved') ||
      error.message.includes('no longer pending') ||
      error.message.includes('no longer exists') ||
      error.message.includes('Seller account not found')
    )) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function rejectRechargeRequest(
  requestId: string,
  reviewerEmail: string,
  adminNote = 'Payment not received or invalid UTR.'
): Promise<void> {
  const path = `rechargeRequests/${requestId}`;
  try {
    await updateDoc(doc(db, 'rechargeRequests', requestId), {
      status: 'rejected',
      adminNote: adminNote.trim().slice(0, VALIDATION.NOTE_MAX),
      reviewedBy: reviewerEmail.trim().slice(0, VALIDATION.SELLER_EMAIL_MAX),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function ownerGrantSellerValidity(
  sellerId: string,
  daysToAdd: number,
  planLabel?: string
): Promise<number> {
  const merchantRef = doc(db, 'merchants', sellerId);
  const path = `merchants/${sellerId}`;
  const safeDays = Math.max(1, Math.min(730, Math.round(daysToAdd)));

  try {
    const snap = await getDoc(merchantRef);
    if (!snap.exists()) {
      throw new Error('Seller account not found.');
    }
    const existingMerchant = normalizeProfile(snap.data() as Partial<MerchantProfile>, sellerId);
    const baseMs = Math.max(Date.now(), existingMerchant.subscriptionValidUntilMs || 0);
    const nextValidUntilMs = baseMs + safeDays * DAY_MS;
    const resolvedLabel = (planLabel || `${safeDays} Days Prepaid`).slice(
      0,
      VALIDATION.PLAN_LABEL_MAX
    );

    const stateRef = doc(db, 'merchants', sellerId, 'counterState', 'live');
    const stateSnap = await getDoc(stateRef);

    const batch = writeBatch(db);
    batch.update(merchantRef, {
      subscriptionStatus: 'active',
      subscriptionValidUntilMs: nextValidUntilMs,
      subscriptionPlanLabel: resolvedLabel,
      updatedAt: serverTimestamp(),
    });
    if (stateSnap.exists()) {
      batch.update(stateRef, {
        subscriptionStatus: 'active',
        subscriptionValidUntilMs: nextValidUntilMs,
        subscriptionPlanLabel: resolvedLabel,
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(
        stateRef,
        buildCounterStateWritePayload(sellerId, {
          ...existingMerchant,
          subscriptionStatus: 'active',
          subscriptionValidUntilMs: nextValidUntilMs,
          subscriptionPlanLabel: resolvedLabel,
        })
      );
    }
    await batch.commit();
    return nextValidUntilMs;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function ownerRevokeSellerValidity(
  sellerId: string,
  mode: 'inactive' | 'suspended' = 'inactive'
): Promise<void> {
  const path = `merchants/${sellerId}`;
  const merchantRef = doc(db, 'merchants', sellerId);
  const nextLabel = mode === 'suspended' ? 'Suspended by Owner' : 'Expired';

  try {
    const snap = await getDoc(merchantRef);
    const existingMerchant = snap.exists()
      ? normalizeProfile(snap.data() as Partial<MerchantProfile>, sellerId)
      : null;
    const stateRef = doc(db, 'merchants', sellerId, 'counterState', 'live');
    const stateSnap = await getDoc(stateRef);

    const batch = writeBatch(db);
    batch.update(merchantRef, {
      subscriptionStatus: mode,
      subscriptionValidUntilMs: 0,
      subscriptionPlanLabel: nextLabel,
      updatedAt: serverTimestamp(),
    });
    if (stateSnap.exists()) {
      batch.update(stateRef, {
        subscriptionStatus: mode,
        subscriptionValidUntilMs: 0,
        subscriptionPlanLabel: nextLabel,
        updatedAt: serverTimestamp(),
      });
    } else if (existingMerchant) {
      batch.set(
        stateRef,
        buildCounterStateWritePayload(sellerId, {
          ...existingMerchant,
          subscriptionStatus: mode,
          subscriptionValidUntilMs: 0,
          subscriptionPlanLabel: nextLabel,
        })
      );
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

const SAFE_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function generateManualSellerId(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `seller_${Date.now()}_${suffix}`;
}

export interface OwnerSellerInput {
  customId?: string;
  shopName: string;
  sellerEmail: string;
  mobileNumber: string;
  upiId: string;
  language: VoiceLanguageCode;
  simSlotFilter: SimSlotFilter;
  accountLast4: string;
  accountDeleted?: boolean;
  registrationComplete: boolean;
  subscriptionStatus: SubscriptionStatus;
  /** Number of validity days from today when status is 'active'. Pass null on edit to keep current expiry. */
  validityDays: number | null;
  subscriptionPlanLabel: string;
}

function validateAndSanitizeOwnerSellerInput(input: OwnerSellerInput) {
  const shopName = input.shopName.trim().slice(0, VALIDATION.SHOP_NAME_MAX);
  if (shopName.length < VALIDATION.SHOP_NAME_MIN) {
    throw new Error('Shop name cannot be empty.');
  }

  const sellerEmail = input.sellerEmail.trim().slice(0, VALIDATION.SELLER_EMAIL_MAX);
  if (sellerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sellerEmail)) {
    throw new Error('Enter a valid seller email address, or leave it blank.');
  }

  const mobileNumber = normalizeMobileNumber(input.mobileNumber).slice(0, VALIDATION.MOBILE_MAX);
  if (mobileNumber && !VALIDATION.MOBILE_REGEX.test(mobileNumber)) {
    throw new Error('Enter a valid 10 to 15 digit mobile number, or leave it blank.');
  }

  const upiId = normalizeUpiId(input.upiId).slice(0, VALIDATION.UPI_ID_MAX);
  if (upiId && !VALIDATION.UPI_ID_REGEX.test(upiId)) {
    throw new Error('Enter a valid UPI ID such as shopname@okaxis or 9876543210@ybl.');
  }

  const simSlotFilter: SimSlotFilter = input.simSlotFilter === 'sim2' ? 'sim2' : 'sim1';

  const accountLast4 = input.accountLast4.replace(/\D/g, '').slice(0, 4);
  if (accountLast4 && !VALIDATION.ACCOUNT_LAST4_REGEX.test(accountLast4)) {
    throw new Error('Enter exactly 4 digits for the bank account number, or leave it blank.');
  }

  const accountDeleted = Boolean(input.accountDeleted);
  const registrationComplete = !accountDeleted && Boolean(input.registrationComplete);
  if (registrationComplete && mobileNumber.replace(/\D/g, '').length < 10) {
    throw new Error('Enter a valid Mobile Number to mark registration as complete.');
  }

  const subscriptionStatus: SubscriptionStatus =
    input.subscriptionStatus === 'active' ||
    input.subscriptionStatus === 'inactive' ||
    input.subscriptionStatus === 'suspended'
      ? input.subscriptionStatus
      : 'inactive';

  const subscriptionPlanLabel = input.subscriptionPlanLabel
    .trim()
    .slice(0, VALIDATION.PLAN_LABEL_MAX);

  return {
    shopName,
    sellerEmail,
    mobileNumber,
    upiId,
    language: input.language || 'en-IN',
    simSlotFilter,
    accountLast4,
    registrationComplete,
    subscriptionStatus,
    subscriptionPlanLabel,
  };
}

export async function ownerCreateSeller(input: OwnerSellerInput): Promise<MerchantProfile> {
  const clean = validateAndSanitizeOwnerSellerInput(input);
  const rawCustomId = (input.customId || '').trim();
  if (rawCustomId && !SAFE_DOC_ID_REGEX.test(rawCustomId)) {
    throw new Error('User ID can only contain letters, numbers, hyphens, and underscores.');
  }
  const sellerId = rawCustomId || generateManualSellerId();
  const path = `merchants/${sellerId}`;
  const merchantRef = doc(db, 'merchants', sellerId);

  let subscriptionValidUntilMs = 0;
  let subscriptionPlanLabel = clean.subscriptionPlanLabel;
  if (clean.subscriptionStatus === 'active') {
    const rawDays = input.validityDays === null ? 30 : Math.round(Number(input.validityDays));
    if (!Number.isFinite(rawDays) || rawDays < 1 || rawDays > 730) {
      throw new Error('Enter validity days between 1 and 730 for an active seller.');
    }
    subscriptionValidUntilMs = Date.now() + rawDays * DAY_MS;
    if (!subscriptionPlanLabel) {
      subscriptionPlanLabel = `${rawDays} Days Owner Added`.slice(0, VALIDATION.PLAN_LABEL_MAX);
    }
  } else if (clean.subscriptionStatus === 'suspended' && !subscriptionPlanLabel) {
    subscriptionPlanLabel = 'Suspended by Owner';
  }

  try {
    const existingSnap = await getDoc(merchantRef);
    if (existingSnap.exists()) {
      throw new Error('A seller with this User ID already exists.');
    }

    let upiAvail: { available: boolean; ownedBySelf: boolean } = {
      available: true,
      ownedBySelf: false,
    };
    if (clean.upiId) {
      upiAvail = await checkUpiIdAvailability(clean.upiId, sellerId);
      if (!upiAvail.available) {
        throw new Error('This UPI ID is already registered to another BiAp Sound account.');
      }
    }

    const batch = writeBatch(db);
    if (clean.upiId) {
      const upiRef = doc(db, 'upiRegistry', toUpiRegistryKey(clean.upiId));
      if (upiAvail.ownedBySelf) {
        batch.update(upiRef, {
          shopName: clean.shopName,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(upiRef, {
          upiId: clean.upiId,
          ownerUid: sellerId,
          shopName: clean.shopName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    const profileData = {
      ownerId: sellerId,
      sellerEmail: clean.sellerEmail,
      shopName: clean.shopName,
      mobileNumber: clean.mobileNumber,
      upiId: clean.upiId,
      simSlotFilter: clean.simSlotFilter,
      accountLast4: clean.accountLast4,
      accountDeleted: false,
      deletedAtMs: 0,
      registrationComplete: clean.registrationComplete,
      currency: 'INR' as const,
      language: clean.language,
      voiceRate: 1.0,
      voiceVolume: 1.0,
      chimeStyle: 'classic' as const,
      announcePayer: true,
      announceMethod: true,
      minAlertAmount: 0,
      subscriptionStatus: clean.subscriptionStatus,
      subscriptionValidUntilMs,
      subscriptionPlanLabel,
    };

    batch.set(merchantRef, {
      ...profileData,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const stateRef = doc(db, 'merchants', sellerId, 'counterState', 'live');
    batch.set(stateRef, buildCounterStateWritePayload(sellerId, profileData));

    await batch.commit();
    return normalizeProfile(profileData, sellerId);
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('already exists') ||
        error.message.includes('already registered'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function ownerUpdateSeller(
  sellerId: string,
  input: OwnerSellerInput
): Promise<void> {
  if (!SAFE_DOC_ID_REGEX.test(sellerId)) {
    throw new Error('Invalid seller ID.');
  }
  const clean = validateAndSanitizeOwnerSellerInput(input);
  const path = `merchants/${sellerId}`;
  const merchantRef = doc(db, 'merchants', sellerId);

  try {
    const existingSnap = await getDoc(merchantRef);
    if (!existingSnap.exists()) {
      throw new Error('Seller account no longer exists.');
    }
    const existing = normalizeProfile(existingSnap.data() as Partial<MerchantProfile>, sellerId);

    let subscriptionValidUntilMs = 0;
    let subscriptionPlanLabel = clean.subscriptionPlanLabel;
    if (clean.subscriptionStatus === 'active') {
      if (input.validityDays !== null) {
        const rawDays = Math.round(Number(input.validityDays));
        if (!Number.isFinite(rawDays) || rawDays < 1 || rawDays > 730) {
          throw new Error('Enter validity days between 1 and 730 for an active seller.');
        }
        subscriptionValidUntilMs = Date.now() + rawDays * DAY_MS;
        if (!subscriptionPlanLabel) {
          subscriptionPlanLabel = `${rawDays} Days Owner Updated`.slice(0, VALIDATION.PLAN_LABEL_MAX);
        }
      } else if (existing.subscriptionValidUntilMs > Date.now()) {
        subscriptionValidUntilMs = existing.subscriptionValidUntilMs;
      } else {
        throw new Error('Enter validity days (1–730) to activate an expired seller.');
      }
    } else if (clean.subscriptionStatus === 'suspended' && !subscriptionPlanLabel) {
      subscriptionPlanLabel = 'Suspended by Owner';
    } else if (clean.subscriptionStatus === 'inactive' && !subscriptionPlanLabel) {
      subscriptionPlanLabel = 'Expired';
    }

    const oldNormalizedUpi = normalizeUpiId(existing.upiId);
    const upiChanged = clean.upiId !== oldNormalizedUpi;

    const batch = writeBatch(db);
    if (upiChanged && clean.upiId) {
      const avail = await checkUpiIdAvailability(clean.upiId, sellerId);
      if (!avail.available) {
        throw new Error('This UPI ID is already registered to another BiAp Sound account.');
      }
      const newKey = toUpiRegistryKey(clean.upiId);
      const newUpiRef = doc(db, 'upiRegistry', newKey);
      if (avail.ownedBySelf) {
        batch.update(newUpiRef, {
          shopName: clean.shopName,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(newUpiRef, {
          upiId: clean.upiId,
          ownerUid: sellerId,
          shopName: clean.shopName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      if (oldNormalizedUpi) {
        const oldKey = toUpiRegistryKey(oldNormalizedUpi);
        if (oldKey !== newKey) {
          const oldSnap = await getDoc(doc(db, 'upiRegistry', oldKey));
          if (oldSnap.exists() && (oldSnap.data() as { ownerUid?: string }).ownerUid === sellerId) {
            batch.delete(doc(db, 'upiRegistry', oldKey));
          }
        }
      }
    } else if (upiChanged && !clean.upiId && oldNormalizedUpi) {
      const oldKey = toUpiRegistryKey(oldNormalizedUpi);
      const oldSnap = await getDoc(doc(db, 'upiRegistry', oldKey));
      if (oldSnap.exists() && (oldSnap.data() as { ownerUid?: string }).ownerUid === sellerId) {
        batch.delete(doc(db, 'upiRegistry', oldKey));
      }
    } else if (clean.upiId) {
      const key = toUpiRegistryKey(clean.upiId);
      const regRef = doc(db, 'upiRegistry', key);
      const regSnap = await getDoc(regRef);
      if (!regSnap.exists()) {
        batch.set(regRef, {
          upiId: clean.upiId,
          ownerUid: sellerId,
          shopName: clean.shopName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else if (
        (regSnap.data() as { ownerUid?: string }).ownerUid === sellerId &&
        clean.shopName !== existing.shopName
      ) {
        batch.update(regRef, {
          shopName: clean.shopName,
          updatedAt: serverTimestamp(),
        });
      }
    }

    const accountDeleted = Boolean(input.accountDeleted);
    const nextDeletedAtMs = accountDeleted
      ? existing.accountDeleted && existing.deletedAtMs
        ? existing.deletedAtMs
        : Date.now()
      : 0;

    const nextSubStatus = accountDeleted ? 'inactive' : clean.subscriptionStatus;
    const nextValidUntilMs = accountDeleted ? 0 : subscriptionValidUntilMs;
    const nextPlanLabel = accountDeleted
      ? subscriptionPlanLabel || 'Removed / Inactive'
      : subscriptionPlanLabel;

    batch.update(merchantRef, {
      sellerEmail: clean.sellerEmail,
      shopName: clean.shopName,
      mobileNumber: clean.mobileNumber,
      upiId: clean.upiId,
      simSlotFilter: clean.simSlotFilter,
      accountLast4: clean.accountLast4,
      accountDeleted,
      deletedAtMs: nextDeletedAtMs,
      registrationComplete: clean.registrationComplete,
      language: clean.language,
      subscriptionStatus: nextSubStatus,
      subscriptionValidUntilMs: nextValidUntilMs,
      subscriptionPlanLabel: nextPlanLabel,
      updatedAt: serverTimestamp(),
    });

    const stateRef = doc(db, 'merchants', sellerId, 'counterState', 'live');
    const stateSnap = await getDoc(stateRef);
    if (stateSnap.exists()) {
      batch.update(stateRef, {
        shopName: clean.shopName,
        upiId: clean.upiId,
        currency: existing.currency,
        language: clean.language,
        subscriptionStatus: nextSubStatus,
        subscriptionValidUntilMs: nextValidUntilMs,
        subscriptionPlanLabel: nextPlanLabel,
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(
        stateRef,
        buildCounterStateWritePayload(sellerId, {
          ...existing,
          shopName: clean.shopName,
          upiId: clean.upiId,
          language: clean.language,
          subscriptionStatus: nextSubStatus,
          subscriptionValidUntilMs: nextValidUntilMs,
          subscriptionPlanLabel: nextPlanLabel,
        })
      );
    }

    await batch.commit();
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('no longer exists') ||
        error.message.includes('already registered'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function ownerDeleteSeller(sellerId: string, upiId?: string): Promise<void> {
  if (!SAFE_DOC_ID_REGEX.test(sellerId)) {
    throw new Error('Invalid seller ID.');
  }
  const path = `merchants/${sellerId}`;
  const merchantRef = doc(db, 'merchants', sellerId);

  try {
    const existingSnap = await getDoc(merchantRef);
    const existing = existingSnap.exists()
      ? normalizeProfile(existingSnap.data() as Partial<MerchantProfile>, sellerId)
      : null;

    if (existing && isOwnerEmail(existing.sellerEmail)) {
      throw new Error('The BiAp Sound owner account cannot be removed.');
    }

    const batch = writeBatch(db);

    // Clean up linked counter devices
    try {
      const devicesSnap = await getDocs(collection(db, 'merchants', sellerId, 'counterDevices'));
      devicesSnap.docs.forEach((d) => batch.delete(d.ref));
    } catch {
      // Ignore if subcollection is empty or inaccessible
    }

    // Clean up counterState/live mirror
    const stateRef = doc(db, 'merchants', sellerId, 'counterState', 'live');
    const stateSnap = await getDoc(stateRef);
    if (stateSnap.exists()) {
      batch.delete(stateRef);
    }

    // Release UPI registry lock(s) owned by this seller
    const upiCandidates = new Set<string>();
    if (existing?.upiId) upiCandidates.add(normalizeUpiId(existing.upiId));
    if (upiId) upiCandidates.add(normalizeUpiId(upiId));

    for (const candidate of upiCandidates) {
      if (!candidate || !VALIDATION.UPI_ID_REGEX.test(candidate)) continue;
      const regRef = doc(db, 'upiRegistry', toUpiRegistryKey(candidate));
      const regSnap = await getDoc(regRef);
      if (regSnap.exists() && (regSnap.data() as { ownerUid?: string }).ownerUid === sellerId) {
        batch.delete(regRef);
      }
    }

    if (existingSnap.exists()) {
      batch.delete(merchantRef);
    }

    await batch.commit();
  } catch (error) {
    if (error instanceof Error && error.message.includes('owner account cannot be removed')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
