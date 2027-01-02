import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  DAY_MS,
  FREE_TRIAL_DAYS,
  FREE_TRIAL_PLAN_LABEL,
  VALIDATION,
  getPaymentRetentionCutoffMs,
  getPaymentTimeMs,
  isOwnerEmail,
  normalizeUpiId,
  toUpiRegistryKey,
  type CreatePaymentInput,
  type MerchantProfile,
  type PaymentRecord,
  type SimSlotFilter,
  type VoiceLanguageCode,
} from '../types';

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function generateReverseChronoId(): string {
  const revTs = String(9999999999999 - Date.now()).padStart(13, '0');
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let suffix = '';
  for (let i = 0; i < 8; i++) {
    suffix += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `p_${revTs}_${suffix}`;
}

export function generateReferenceId(method: 'upi' | 'card'): string {
  const prefix = method === 'upi' ? 'AUTO_UPI_' : 'AUTO_CARD_';
  const digits = `${Date.now().toString().slice(-8)}${Math.floor(1000 + Math.random() * 9000)}`;
  return `${prefix}${digits}`;
}

/**
 * Determines whether a reference ID is a real bank/UPI UTR (not a synthetic fallback ID)
 * and builds the deterministic Firestore document ID (`utr_<NORMALIZED_UTR>`) so two devices
 * or sources can never create duplicate transactions for the same UTR.
 */
export function buildDeterministicPaymentId(
  rawReferenceId: string | undefined,
  method: 'upi' | 'card'
): {
  paymentId: string;
  referenceId: string;
  hasRealUtr: boolean;
} {
  const cleaned = (rawReferenceId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, VALIDATION.REFERENCE_ID_MAX);

  const upperCleaned = cleaned.toUpperCase();
  const isSmsFingerprint = upperCleaned.startsWith('SMS_') && cleaned.length >= 12;
  if (isSmsFingerprint) {
    const normalizedSmsKey = upperCleaned.replace(/[^A-Z0-9_]/g, '');
    return {
      paymentId: `sms_${normalizedSmsKey}`.slice(0, 128),
      referenceId: cleaned,
      hasRealUtr: false,
    };
  }

  const isSynthetic =
    !cleaned ||
    cleaned.length < 8 ||
    upperCleaned.startsWith('AUTO') ||
    upperCleaned.startsWith('VER');

  if (!isSynthetic) {
    const normalizedKey = upperCleaned.replace(/[^A-Z0-9]/g, '');
    if (normalizedKey.length >= 8) {
      return {
        paymentId: `utr_${normalizedKey}`.slice(0, 128),
        referenceId: cleaned,
        hasRealUtr: true,
      };
    }
  }

  const fallbackRef =
    cleaned.length >= VALIDATION.REFERENCE_ID_MIN ? cleaned : generateReferenceId(method);
  return {
    paymentId: generateReverseChronoId(),
    referenceId: fallbackRef,
    hasRealUtr: false,
  };
}

export function normalizeMobileNumber(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '').slice(0, 15);
  return hasPlus ? `+${digits}` : digits;
}

export function normalizeProfile(raw: Partial<MerchantProfile>, uid: string): MerchantProfile {
  const mobileNumber = typeof raw.mobileNumber === 'string' ? raw.mobileNumber : '';
  const upiId = typeof raw.upiId === 'string' ? raw.upiId : '';
  const accountDeleted = Boolean(raw.accountDeleted);
  const deletedAtMs =
    typeof raw.deletedAtMs === 'number' && Number.isFinite(raw.deletedAtMs)
      ? Math.max(0, raw.deletedAtMs)
      : 0;
  const registrationComplete = !accountDeleted && Boolean(raw.registrationComplete);

  const subscriptionStatus =
    raw.subscriptionStatus === 'active' ||
    raw.subscriptionStatus === 'inactive' ||
    raw.subscriptionStatus === 'suspended'
      ? raw.subscriptionStatus
      : 'inactive';

  const subscriptionValidUntilMs =
    typeof raw.subscriptionValidUntilMs === 'number' && Number.isFinite(raw.subscriptionValidUntilMs)
      ? Math.max(0, raw.subscriptionValidUntilMs)
      : 0;

  const simSlotFilter: SimSlotFilter = raw.simSlotFilter === 'sim2' ? 'sim2' : 'sim1';
  const rawAccountLast4 =
    typeof raw.accountLast4 === 'string' ? raw.accountLast4.replace(/\D/g, '').slice(0, 4) : '';
  const accountLast4 = rawAccountLast4.length === 4 ? rawAccountLast4 : '';

  return {
    ownerId: raw.ownerId || uid,
    sellerEmail: typeof raw.sellerEmail === 'string' ? raw.sellerEmail : '',
    shopName: raw.shopName || 'My Shop',
    mobileNumber,
    upiId,
    simSlotFilter,
    accountLast4,
    accountDeleted,
    deletedAtMs,
    registrationComplete,
    currency: raw.currency || 'INR',
    language: raw.language || 'en-IN',
    voiceRate: typeof raw.voiceRate === 'number' ? raw.voiceRate : 1.0,
    voiceVolume: typeof raw.voiceVolume === 'number' ? raw.voiceVolume : 1.0,
    chimeStyle: raw.chimeStyle || 'classic',
    announcePayer: typeof raw.announcePayer === 'boolean' ? raw.announcePayer : true,
    announceMethod: typeof raw.announceMethod === 'boolean' ? raw.announceMethod : true,
    minAlertAmount: typeof raw.minAlertAmount === 'number' ? raw.minAlertAmount : 0,
    subscriptionStatus,
    subscriptionValidUntilMs,
    subscriptionPlanLabel:
      typeof raw.subscriptionPlanLabel === 'string' ? raw.subscriptionPlanLabel : '',
    createdAt: raw.createdAt ?? null,
    updatedAt: raw.updatedAt ?? null,
  };
}

export function buildCounterStateWritePayload(
  merchantId: string,
  profile: Pick<
    MerchantProfile,
    | 'shopName'
    | 'upiId'
    | 'currency'
    | 'language'
    | 'voiceRate'
    | 'voiceVolume'
    | 'chimeStyle'
    | 'announcePayer'
    | 'announceMethod'
    | 'minAlertAmount'
    | 'subscriptionStatus'
    | 'subscriptionValidUntilMs'
    | 'subscriptionPlanLabel'
  >
): Record<string, unknown> {
  return {
    merchantId,
    shopName: (profile.shopName || 'My Shop').trim().slice(0, VALIDATION.SHOP_NAME_MAX) || 'My Shop',
    upiId: normalizeUpiId(profile.upiId || '').slice(0, VALIDATION.UPI_ID_MAX),
    currency: profile.currency || 'INR',
    language: profile.language || 'en-IN',
    voiceRate: Number(clamp(profile.voiceRate || 1.0, VALIDATION.VOICE_RATE_MIN, VALIDATION.VOICE_RATE_MAX).toFixed(2)),
    voiceVolume: Number(clamp(profile.voiceVolume ?? 1.0, 0, 1).toFixed(2)),
    chimeStyle: profile.chimeStyle || 'classic',
    announcePayer: Boolean(profile.announcePayer),
    announceMethod: Boolean(profile.announceMethod),
    minAlertAmount: Math.round(clamp(profile.minAlertAmount || 0, 0, VALIDATION.MIN_ALERT_MAX)),
    subscriptionStatus: profile.subscriptionStatus || 'inactive',
    subscriptionValidUntilMs: Math.max(0, Number(profile.subscriptionValidUntilMs) || 0),
    subscriptionPlanLabel: (profile.subscriptionPlanLabel || '').slice(0, VALIDATION.PLAN_LABEL_MAX),
    updatedAt: serverTimestamp(),
  };
}

export async function checkUpiIdAvailability(
  upiId: string,
  currentUid: string
): Promise<{ available: boolean; ownedBySelf: boolean; existingShopName?: string }> {
  const normalized = normalizeUpiId(upiId).slice(0, VALIDATION.UPI_ID_MAX);
  if (!normalized || !VALIDATION.UPI_ID_REGEX.test(normalized)) {
    return { available: false, ownedBySelf: false };
  }
  const key = toUpiRegistryKey(normalized);
  try {
    const snap = await getDoc(doc(db, 'upiRegistry', key));
    if (!snap.exists()) {
      return { available: true, ownedBySelf: false };
    }
    const data = snap.data() as { ownerUid?: string; shopName?: string };
    if (data.ownerUid === currentUid) {
      return { available: true, ownedBySelf: true, existingShopName: data.shopName };
    }
    return { available: false, ownedBySelf: false, existingShopName: data.shopName };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `upiRegistry/${key}`);
  }
}

/**
 * Ensures already-registered sellers have their UPI uniqueness lock in /upiRegistry
 * and their non-PII /counterState/live mirror populated for linked counter phones.
 */
export async function syncLegacyUpiAndCounterState(
  uid: string,
  profile: MerchantProfile
): Promise<void> {
  if (!profile.registrationComplete || !profile.upiId) return;
  const normalizedUpi = normalizeUpiId(profile.upiId);
  if (!normalizedUpi || !VALIDATION.UPI_ID_REGEX.test(normalizedUpi)) return;

  try {
    const upiKey = toUpiRegistryKey(normalizedUpi);
    const upiRef = doc(db, 'upiRegistry', upiKey);
    const upiSnap = await getDoc(upiRef);
    if (!upiSnap.exists()) {
      await setDoc(upiRef, {
        upiId: normalizedUpi,
        ownerUid: uid,
        shopName: profile.shopName.trim().slice(0, VALIDATION.SHOP_NAME_MAX) || 'My Shop',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const stateRef = doc(db, 'merchants', uid, 'counterState', 'live');
    await setDoc(stateRef, buildCounterStateWritePayload(uid, profile));
  } catch {
    // Non-blocking background sync for legacy accounts
  }
}

export function createDefaultProfileData(
  uid: string,
  displayName?: string | null,
  email?: string | null
): Omit<MerchantProfile, 'createdAt' | 'updatedAt'> {
  const cleanShop = (displayName?.trim() || 'My Shop').slice(0, VALIDATION.SHOP_NAME_MAX);
  const cleanEmail = (email?.trim() || '').slice(0, VALIDATION.SELLER_EMAIL_MAX);

  return {
    ownerId: uid,
    sellerEmail: cleanEmail,
    shopName: cleanShop,
    mobileNumber: '',
    upiId: '',
    simSlotFilter: 'sim1',
    accountLast4: '',
    accountDeleted: false,
    deletedAtMs: 0,
    registrationComplete: false,
    currency: 'INR',
    language: 'en-IN',
    voiceRate: 1.0,
    voiceVolume: 1.0,
    chimeStyle: 'classic',
    announcePayer: true,
    announceMethod: true,
    minAlertAmount: 0,
    subscriptionStatus: 'inactive',
    subscriptionValidUntilMs: 0,
    subscriptionPlanLabel: '',
  };
}

export async function ensureMerchantProfile(
  uid: string,
  displayName?: string | null,
  email?: string | null
): Promise<MerchantProfile> {
  const path = `merchants/${uid}`;
  const ref = doc(db, 'merchants', uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const normalized = normalizeProfile(snap.data() as Partial<MerchantProfile>, uid);
      const cleanEmail = (email?.trim() || '').slice(0, VALIDATION.SELLER_EMAIL_MAX);
      if (cleanEmail && !normalized.sellerEmail) {
        await updateDoc(ref, {
          sellerEmail: cleanEmail,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
        return { ...normalized, sellerEmail: cleanEmail };
      }
      return normalized;
    }
    const defaults = createDefaultProfileData(uid, displayName, email);
    await setDoc(ref, {
      ...defaults,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return {
      ...defaults,
      createdAt: null,
      updatedAt: null,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export type MerchantProfileUpdate = Partial<
  Pick<
    MerchantProfile,
    | 'sellerEmail'
    | 'shopName'
    | 'mobileNumber'
    | 'upiId'
    | 'simSlotFilter'
    | 'accountLast4'
    | 'registrationComplete'
    | 'currency'
    | 'language'
    | 'voiceRate'
    | 'voiceVolume'
    | 'chimeStyle'
    | 'announcePayer'
    | 'announceMethod'
    | 'minAlertAmount'
  >
>;

export async function updateMerchantProfile(
  uid: string,
  updates: MerchantProfileUpdate
): Promise<void> {
  const path = `merchants/${uid}`;
  const ref = doc(db, 'merchants', uid);

  const sanitized: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };

  if (typeof updates.sellerEmail === 'string') {
    sanitized.sellerEmail = updates.sellerEmail.trim().slice(0, VALIDATION.SELLER_EMAIL_MAX);
  }

  if (typeof updates.shopName === 'string') {
    const trimmed = updates.shopName.trim().slice(0, VALIDATION.SHOP_NAME_MAX);
    if (trimmed.length < VALIDATION.SHOP_NAME_MIN) {
      throw new Error('Shop name cannot be empty.');
    }
    sanitized.shopName = trimmed;
  }

  if (typeof updates.mobileNumber === 'string') {
    const normalized = normalizeMobileNumber(updates.mobileNumber).slice(0, VALIDATION.MOBILE_MAX);
    if (normalized && !VALIDATION.MOBILE_REGEX.test(normalized)) {
      throw new Error('Enter a valid 10 to 15 digit mobile number.');
    }
    sanitized.mobileNumber = normalized;
  }

  let normalizedNextUpi: string | null = null;
  if (typeof updates.upiId === 'string') {
    const trimmed = normalizeUpiId(updates.upiId).slice(0, VALIDATION.UPI_ID_MAX);
    if (trimmed && !VALIDATION.UPI_ID_REGEX.test(trimmed)) {
      throw new Error('Enter a valid UPI ID such as shopname@okaxis or 9876543210@ybl.');
    }
    sanitized.upiId = trimmed;
    normalizedNextUpi = trimmed;
  }

  if (updates.simSlotFilter === 'sim1' || updates.simSlotFilter === 'sim2') {
    sanitized.simSlotFilter = updates.simSlotFilter;
  }

  if (typeof updates.accountLast4 === 'string') {
    const cleanLast4 = updates.accountLast4.replace(/\D/g, '').slice(0, 4);
    if (cleanLast4 && !VALIDATION.ACCOUNT_LAST4_REGEX.test(cleanLast4)) {
      throw new Error('Enter exactly 4 digits for the bank account number, or leave it blank.');
    }
    sanitized.accountLast4 = cleanLast4;
  }

  if (typeof updates.registrationComplete === 'boolean') {
    sanitized.registrationComplete = updates.registrationComplete;
  }

  if (updates.currency) sanitized.currency = updates.currency;
  if (updates.language) sanitized.language = updates.language;
  if (typeof updates.voiceRate === 'number' && Number.isFinite(updates.voiceRate)) {
    sanitized.voiceRate = Number(
      clamp(updates.voiceRate, VALIDATION.VOICE_RATE_MIN, VALIDATION.VOICE_RATE_MAX).toFixed(2)
    );
  }
  if (typeof updates.voiceVolume === 'number' && Number.isFinite(updates.voiceVolume)) {
    sanitized.voiceVolume = Number(clamp(updates.voiceVolume, 0, 1).toFixed(2));
  }
  if (updates.chimeStyle) sanitized.chimeStyle = updates.chimeStyle;
  if (typeof updates.announcePayer === 'boolean') sanitized.announcePayer = updates.announcePayer;
  if (typeof updates.announceMethod === 'boolean') sanitized.announceMethod = updates.announceMethod;
  if (typeof updates.minAlertAmount === 'number' && Number.isFinite(updates.minAlertAmount)) {
    sanitized.minAlertAmount = Math.round(clamp(updates.minAlertAmount, 0, VALIDATION.MIN_ALERT_MAX));
  }

  try {
    const currentSnap = await getDoc(ref);
    if (!currentSnap.exists()) {
      await updateDoc(ref, sanitized);
      return;
    }

    const existing = normalizeProfile(currentSnap.data() as Partial<MerchantProfile>, uid);
    const oldNormalizedUpi = normalizeUpiId(existing.upiId);
    const finalUpi = normalizedNextUpi !== null ? normalizedNextUpi : oldNormalizedUpi;
    const upiChanged = normalizedNextUpi !== null && normalizedNextUpi !== oldNormalizedUpi;

    const batch = writeBatch(db);

    if (upiChanged && finalUpi) {
      const avail = await checkUpiIdAvailability(finalUpi, uid);
      if (!avail.available) {
        throw new Error(
          'This UPI ID is already registered to another BiAp Sound account. To add a counter phone for an existing UPI ID, use a 6-digit Counter Pairing Code.'
        );
      }
      const newKey = toUpiRegistryKey(finalUpi);
      const newUpiRef = doc(db, 'upiRegistry', newKey);
      const shopLabel = (typeof sanitized.shopName === 'string' ? sanitized.shopName : existing.shopName)
        .trim()
        .slice(0, VALIDATION.SHOP_NAME_MAX) || 'My Shop';
      if (avail.ownedBySelf) {
        batch.update(newUpiRef, {
          shopName: shopLabel,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(newUpiRef, {
          upiId: finalUpi,
          ownerUid: uid,
          shopName: shopLabel,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      if (oldNormalizedUpi) {
        const oldKey = toUpiRegistryKey(oldNormalizedUpi);
        if (oldKey !== newKey) {
          const oldSnap = await getDoc(doc(db, 'upiRegistry', oldKey));
          if (oldSnap.exists() && (oldSnap.data() as { ownerUid?: string }).ownerUid === uid) {
            batch.delete(doc(db, 'upiRegistry', oldKey));
          }
        }
      }
    } else if (upiChanged && !finalUpi && oldNormalizedUpi) {
      const oldKey = toUpiRegistryKey(oldNormalizedUpi);
      const oldSnap = await getDoc(doc(db, 'upiRegistry', oldKey));
      if (oldSnap.exists() && (oldSnap.data() as { ownerUid?: string }).ownerUid === uid) {
        batch.delete(doc(db, 'upiRegistry', oldKey));
      }
    } else if (finalUpi) {
      const key = toUpiRegistryKey(finalUpi);
      const regRef = doc(db, 'upiRegistry', key);
      const regSnap = await getDoc(regRef);
      const shopLabel = (typeof sanitized.shopName === 'string' ? sanitized.shopName : existing.shopName)
        .trim()
        .slice(0, VALIDATION.SHOP_NAME_MAX) || 'My Shop';
      if (!regSnap.exists()) {
        batch.set(regRef, {
          upiId: finalUpi,
          ownerUid: uid,
          shopName: shopLabel,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else if (
        (regSnap.data() as { ownerUid?: string }).ownerUid === uid &&
        typeof sanitized.shopName === 'string' &&
        sanitized.shopName !== existing.shopName
      ) {
        batch.update(regRef, {
          shopName: shopLabel,
          updatedAt: serverTimestamp(),
        });
      }
    }

    batch.update(ref, sanitized);

    const mergedProfile: MerchantProfile = {
      ...existing,
      shopName: typeof sanitized.shopName === 'string' ? sanitized.shopName : existing.shopName,
      upiId: finalUpi,
      currency: (sanitized.currency as MerchantProfile['currency']) || existing.currency,
      language: (sanitized.language as MerchantProfile['language']) || existing.language,
      voiceRate: typeof sanitized.voiceRate === 'number' ? sanitized.voiceRate : existing.voiceRate,
      voiceVolume: typeof sanitized.voiceVolume === 'number' ? sanitized.voiceVolume : existing.voiceVolume,
      chimeStyle: (sanitized.chimeStyle as MerchantProfile['chimeStyle']) || existing.chimeStyle,
      announcePayer:
        typeof sanitized.announcePayer === 'boolean' ? sanitized.announcePayer : existing.announcePayer,
      announceMethod:
        typeof sanitized.announceMethod === 'boolean' ? sanitized.announceMethod : existing.announceMethod,
      minAlertAmount:
        typeof sanitized.minAlertAmount === 'number' ? sanitized.minAlertAmount : existing.minAlertAmount,
    };

    const stateRef = doc(db, 'merchants', uid, 'counterState', 'live');
    batch.set(stateRef, buildCounterStateWritePayload(uid, mergedProfile));

    await batch.commit();
  } catch (error) {
    if (error instanceof Error && error.message.includes('already registered')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function completeNewSellerRegistration(
  uid: string,
  data: {
    shopName: string;
    mobileNumber: string;
    upiId: string;
    language: VoiceLanguageCode;
    simSlotFilter?: SimSlotFilter;
    accountLast4?: string;
  }
): Promise<{ trialGranted: boolean; validUntilMs: number }> {
  const path = `merchants/${uid}`;
  const ref = doc(db, 'merchants', uid);

  const trimmedShop = data.shopName.trim().slice(0, VALIDATION.SHOP_NAME_MAX);
  if (trimmedShop.length < VALIDATION.SHOP_NAME_MIN) {
    throw new Error('Shop name cannot be empty.');
  }

  const normalizedMobile = normalizeMobileNumber(data.mobileNumber).slice(0, VALIDATION.MOBILE_MAX);
  if (!normalizedMobile || !VALIDATION.MOBILE_REGEX.test(normalizedMobile)) {
    throw new Error('Enter a valid 10 to 15 digit mobile number.');
  }

  const trimmedUpi = normalizeUpiId(data.upiId).slice(0, VALIDATION.UPI_ID_MAX);
  if (!trimmedUpi || !VALIDATION.UPI_ID_REGEX.test(trimmedUpi)) {
    throw new Error('Enter a valid UPI ID such as shopname@okaxis or 9876543210@ybl.');
  }

  const availability = await checkUpiIdAvailability(trimmedUpi, uid);
  if (!availability.available) {
    throw new Error(
      'This UPI ID is already registered to another BiAp Sound account. If you are setting up a shop counter phone, tap "Link as Counter Phone" and enter the 6-digit code from the shop owner.'
    );
  }

  const cleanSimSlot: SimSlotFilter = data.simSlotFilter === 'sim2' ? 'sim2' : 'sim1';
  const cleanAccountLast4 = (data.accountLast4 || '').replace(/\D/g, '').slice(0, 4);
  if (cleanAccountLast4 && !VALIDATION.ACCOUNT_LAST4_REGEX.test(cleanAccountLast4)) {
    throw new Error('Enter exactly 4 digits for the bank account number, or leave it blank.');
  }

  try {
    const snap = await getDoc(ref);
    const existing = snap.exists()
      ? normalizeProfile(snap.data() as Partial<MerchantProfile>, uid)
      : null;

    const eligibleForFreeTrial =
      Boolean(existing) &&
      existing!.registrationComplete === false &&
      existing!.subscriptionStatus === 'inactive' &&
      existing!.subscriptionValidUntilMs === 0;

    const payload: Record<string, unknown> = {
      shopName: trimmedShop,
      mobileNumber: normalizedMobile,
      upiId: trimmedUpi,
      simSlotFilter: cleanSimSlot,
      accountLast4: cleanAccountLast4,
      language: data.language,
      currency: 'INR',
      registrationComplete: true,
      updatedAt: serverTimestamp(),
    };

    let trialValidUntilMs = existing?.subscriptionValidUntilMs ?? 0;
    let nextSubStatus: MerchantProfile['subscriptionStatus'] = existing?.subscriptionStatus ?? 'inactive';
    let nextSubLabel = existing?.subscriptionPlanLabel ?? '';
    if (eligibleForFreeTrial) {
      trialValidUntilMs = Date.now() + FREE_TRIAL_DAYS * DAY_MS;
      nextSubStatus = 'active';
      nextSubLabel = FREE_TRIAL_PLAN_LABEL;
      payload.subscriptionStatus = nextSubStatus;
      payload.subscriptionValidUntilMs = trialValidUntilMs;
      payload.subscriptionPlanLabel = nextSubLabel;
    }

    const upiKey = toUpiRegistryKey(trimmedUpi);
    const upiRef = doc(db, 'upiRegistry', upiKey);
    const stateRef = doc(db, 'merchants', uid, 'counterState', 'live');

    const batch = writeBatch(db);
    if (availability.ownedBySelf) {
      batch.update(upiRef, {
        shopName: trimmedShop,
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(upiRef, {
        upiId: trimmedUpi,
        ownerUid: uid,
        shopName: trimmedShop,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    batch.update(ref, payload);
    batch.set(
      stateRef,
      buildCounterStateWritePayload(uid, {
        shopName: trimmedShop,
        upiId: trimmedUpi,
        currency: 'INR',
        language: data.language,
        voiceRate: existing?.voiceRate ?? 1.0,
        voiceVolume: existing?.voiceVolume ?? 1.0,
        chimeStyle: existing?.chimeStyle ?? 'classic',
        announcePayer: existing?.announcePayer ?? true,
        announceMethod: existing?.announceMethod ?? true,
        minAlertAmount: existing?.minAlertAmount ?? 0,
        subscriptionStatus: nextSubStatus,
        subscriptionValidUntilMs: trialValidUntilMs,
        subscriptionPlanLabel: nextSubLabel,
      })
    );

    await batch.commit();
    return {
      trialGranted: eligibleForFreeTrial,
      validUntilMs: trialValidUntilMs,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeOwnUpiId(uid: string): Promise<void> {
  await updateMerchantProfile(uid, { upiId: '' });
}

export async function softDeleteMerchantProfile(
  uid: string,
  profile: MerchantProfile
): Promise<void> {
  if (isOwnerEmail(profile.sellerEmail)) {
    throw new Error('The BiAp Sound owner account cannot be removed.');
  }
  const path = `merchants/${uid}`;
  const merchantRef = doc(db, 'merchants', uid);

  try {
    const batch = writeBatch(db);

    // Clean up any linked counter speaker devices owned by this user
    try {
      const devicesSnap = await getDocs(collection(db, 'merchants', uid, 'counterDevices'));
      devicesSnap.docs.forEach((d) => batch.delete(d.ref));
    } catch {
      // Ignore if empty
    }

    // Release the user's UPI registry lock so it can be reused later
    const oldNormalizedUpi = normalizeUpiId(profile.upiId || '');
    if (oldNormalizedUpi && VALIDATION.UPI_ID_REGEX.test(oldNormalizedUpi)) {
      const regRef = doc(db, 'upiRegistry', toUpiRegistryKey(oldNormalizedUpi));
      const regSnap = await getDoc(regRef);
      if (regSnap.exists() && (regSnap.data() as { ownerUid?: string }).ownerUid === uid) {
        batch.delete(regRef);
      }
    }

    const deletedAtMs = Date.now();
    batch.update(merchantRef, {
      accountDeleted: true,
      deletedAtMs,
      upiId: '',
      registrationComplete: false,
      subscriptionStatus: 'inactive',
      subscriptionValidUntilMs: 0,
      subscriptionPlanLabel: 'Removed by User',
      updatedAt: serverTimestamp(),
    });

    const stateRef = doc(db, 'merchants', uid, 'counterState', 'live');
    const stateSnap = await getDoc(stateRef);
    if (stateSnap.exists()) {
      batch.update(stateRef, {
        upiId: '',
        subscriptionStatus: 'inactive',
        subscriptionValidUntilMs: 0,
        subscriptionPlanLabel: 'Removed by User',
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (error) {
    if (error instanceof Error && error.message.includes('owner account cannot be removed')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function recordPayment(uid: string, input: CreatePaymentInput): Promise<string> {
  const amount = Math.round(Number(input.amount) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0 || amount > VALIDATION.AMOUNT_MAX) {
    throw new Error('Amount must be greater than 0 and up to 10,000,000.');
  }

  const provider =
    input.provider.trim().slice(0, VALIDATION.PROVIDER_MAX) ||
    (input.method === 'upi' ? 'UPI' : 'Card');
  const payerName = input.payerName.trim().slice(0, VALIDATION.PAYER_NAME_MAX);
  const rawLast4 = input.method === 'card' ? input.cardLast4.replace(/\D/g, '').slice(0, 4) : '';
  const cardLast4 = rawLast4.length === 4 ? rawLast4 : '';
  const { paymentId, referenceId, hasRealUtr } = buildDeterministicPaymentId(
    input.referenceId,
    input.method
  );
  const note = input.note.trim().slice(0, VALIDATION.NOTE_MAX);
  const announced = Boolean(input.announced);
  const hasValidReceivedAtMs =
    typeof input.receivedAtMs === 'number' &&
    Number.isFinite(input.receivedAtMs) &&
    input.receivedAtMs > 0 &&
    input.receivedAtMs <= Date.now() + 10 * 60 * 1000;
  const receivedAtMsField = hasValidReceivedAtMs
    ? { receivedAtMs: Math.floor(input.receivedAtMs!) }
    : {};
  const isDeterministicSmsId = paymentId.startsWith('sms_');

  const path = `merchants/${uid}/payments/${paymentId}`;
  const ref = doc(db, 'merchants', uid, 'payments', paymentId);

  try {
    // 1. Deterministic deduplication: if this exact UTR or SMS fingerprint already exists, skip duplicate write
    if (hasRealUtr || isDeterministicSmsId) {
      const existingSnap = await getDoc(ref);
      if (existingSnap.exists()) {
        return paymentId;
      }

      // 2. If a temporary no-UTR banner (e.g. GPay notification) arrived seconds earlier for the
      //    exact same amount, replace it cleanly with the canonical UTR-keyed doc so both Owner
      //    and Counter phones see strictly ONE transaction with the official UTR.
      let replacedRecentTempDocId: string | null = null;
      let replacedTempData: Partial<PaymentRecord> | null = null;
      if (hasRealUtr) {
        try {
          const recentQ = query(
            collection(db, 'merchants', uid, 'payments'),
            where('ownerId', '==', uid),
            where('amount', '==', amount),
            limit(5)
          );
          const recentSnaps = await getDocs(recentQ);
          const anchorMs = hasValidReceivedAtMs ? Math.floor(input.receivedAtMs!) : Date.now();
          for (const d of recentSnaps.docs) {
            const data = d.data() as Partial<PaymentRecord>;
            const createdMs = getPaymentTimeMs(data, 0);
            const isTempAuto =
              d.id.startsWith('p_') &&
              typeof data.referenceId === 'string' &&
              data.referenceId.toUpperCase().startsWith('AUTO');
            if (isTempAuto && createdMs > 0 && Math.abs(anchorMs - createdMs) <= 90_000) {
              replacedRecentTempDocId = d.id;
              replacedTempData = data;
              break;
            }
          }
        } catch {
          // Proceed with standard UTR creation if lookup fails
        }
      }

      if (replacedRecentTempDocId) {
        const isGenericProvider = /^(bank upi|bank upi sms|upi)$/i.test(provider);
        const mergedProvider =
          isGenericProvider && replacedTempData?.provider && replacedTempData.provider.trim()
            ? replacedTempData.provider.trim().slice(0, VALIDATION.PROVIDER_MAX)
            : provider;
        const mergedPayerName =
          payerName || (replacedTempData?.payerName || '').trim().slice(0, VALIDATION.PAYER_NAME_MAX);

        const batch = writeBatch(db);
        batch.delete(doc(db, 'merchants', uid, 'payments', replacedRecentTempDocId));
        batch.set(ref, {
          merchantId: uid,
          ownerId: uid,
          amount,
          currency: input.currency,
          method: input.method,
          provider: mergedProvider,
          payerName: mergedPayerName,
          cardLast4,
          referenceId,
          note,
          status: 'received',
          announced: true,
          ...receivedAtMsField,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
        return paymentId;
      }
    }

    await setDoc(ref, {
      merchantId: uid,
      ownerId: uid,
      amount,
      currency: input.currency,
      method: input.method,
      provider,
      payerName,
      cardLast4,
      referenceId,
      note,
      status: 'received',
      announced,
      ...receivedAtMsField,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return paymentId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

/**
 * Enforces the 3-day payment history retention policy by deleting any payment
 * documents older than Today, Yesterday, and 2 days ago (local calendar days).
 */
export async function purgeExpiredPayments(uid: string): Promise<number> {
  const path = `merchants/${uid}/payments`;
  const cutoffMs = getPaymentRetentionCutoffMs();
  let deletedCount = 0;

  try {
    const q = query(
      collection(db, 'merchants', uid, 'payments'),
      where('ownerId', '==', uid),
      limit(300)
    );
    const snap = await getDocs(q);
    const expiredRefs = snap.docs
      .filter((d) => {
        const data = d.data() as Partial<PaymentRecord>;
        const ms = getPaymentTimeMs(data, 0);
        return ms > 0 && ms < cutoffMs;
      })
      .map((d) => d.ref);

    const chunkSize = 400;
    for (let i = 0; i < expiredRefs.length; i += chunkSize) {
      const batch = writeBatch(db);
      const chunk = expiredRefs.slice(i, i + chunkSize);
      chunk.forEach((docRef) => batch.delete(docRef));
      await batch.commit();
      deletedCount += chunk.length;
    }
    return deletedCount;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function markPaymentAnnounced(uid: string, paymentId: string): Promise<void> {
  const path = `merchants/${uid}/payments/${paymentId}`;
  try {
    await updateDoc(doc(db, 'merchants', uid, 'payments', paymentId), {
      announced: true,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updatePaymentNote(
  uid: string,
  paymentId: string,
  note: string
): Promise<void> {
  const path = `merchants/${uid}/payments/${paymentId}`;
  const cleanNote = note.trim().slice(0, VALIDATION.NOTE_MAX);
  try {
    await updateDoc(doc(db, 'merchants', uid, 'payments', paymentId), {
      note: cleanNote,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function refundPayment(uid: string, paymentId: string): Promise<void> {
  const path = `merchants/${uid}/payments/${paymentId}`;
  try {
    await updateDoc(doc(db, 'merchants', uid, 'payments', paymentId), {
      status: 'refunded',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deletePayment(uid: string, paymentId: string): Promise<void> {
  const path = `merchants/${uid}/payments/${paymentId}`;
  try {
    await deleteDoc(doc(db, 'merchants', uid, 'payments', paymentId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeToMerchantProfile(
  uid: string,
  onData: (profile: MerchantProfile | null) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const path = `merchants/${uid}`;
  return onSnapshot(
    doc(db, 'merchants', uid),
    (snap) => {
      if (snap.exists()) {
        onData(normalizeProfile(snap.data() as Partial<MerchantProfile>, uid));
      } else {
        onData(null);
      }
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export function subscribeToPayments(
  merchantId: string,
  onData: (payments: PaymentRecord[], addedIds: string[], isInitial: boolean) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const path = `merchants/${merchantId}/payments`;
  const q = query(
    collection(db, 'merchants', merchantId, 'payments'),
    where('ownerId', '==', merchantId),
    limit(250)
  );
  let isInitial = true;

  return onSnapshot(
    q,
    (snapshot) => {
      const cutoffMs = getPaymentRetentionCutoffMs();
      const addedIds: string[] = [];
      if (!isInitial) {
        snapshot.docChanges().forEach((change) => {
          if (change.type === 'added') {
            const data = change.doc.data() as Partial<PaymentRecord>;
            const ms = getPaymentTimeMs(data, Number.MAX_SAFE_INTEGER);
            if (ms >= cutoffMs) {
              addedIds.push(change.doc.id);
            }
          }
        });
      }

      const items: PaymentRecord[] = snapshot.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<PaymentRecord, 'id'>),
        }))
        .filter((item) => getPaymentTimeMs(item, Number.MAX_SAFE_INTEGER) >= cutoffMs);

      items.sort((a, b) => {
        const tA = getPaymentTimeMs(a, Number.MAX_SAFE_INTEGER);
        const tB = getPaymentTimeMs(b, Number.MAX_SAFE_INTEGER);
        if (tA !== tB) return tB - tA;
        return a.id.localeCompare(b.id);
      });

      const currentInitial = isInitial;
      isInitial = false;
      onData(items, addedIds, currentInitial);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}
