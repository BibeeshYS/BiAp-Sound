import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  DAY_MS,
  FREE_TRIAL_DAYS,
  FREE_TRIAL_PLAN_LABEL,
  VALIDATION,
  type CreatePaymentInput,
  type MerchantProfile,
  type PaymentRecord,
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
  const prefix = method === 'upi' ? 'UTR' : 'RRN';
  const digits = `${Date.now().toString().slice(-8)}${Math.floor(1000 + Math.random() * 9000)}`;
  return `${prefix}${digits}`;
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
  const registrationComplete =
    Boolean(raw.registrationComplete) &&
    mobileNumber.replace(/\D/g, '').length >= 10 &&
    upiId.includes('@');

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

  return {
    ownerId: raw.ownerId || uid,
    sellerEmail: typeof raw.sellerEmail === 'string' ? raw.sellerEmail : '',
    shopName: raw.shopName || 'My Shop',
    mobileNumber,
    upiId,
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

  if (typeof updates.upiId === 'string') {
    const trimmed = updates.upiId.trim().slice(0, VALIDATION.UPI_ID_MAX);
    if (trimmed && !VALIDATION.UPI_ID_REGEX.test(trimmed)) {
      throw new Error('Enter a valid UPI ID such as shopname@okaxis or 9876543210@ybl.');
    }
    sanitized.upiId = trimmed;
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
    await updateDoc(ref, sanitized);
  } catch (error) {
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

  const trimmedUpi = data.upiId.trim().slice(0, VALIDATION.UPI_ID_MAX);
  if (!trimmedUpi || !VALIDATION.UPI_ID_REGEX.test(trimmedUpi)) {
    throw new Error('Enter a valid UPI ID such as shopname@okaxis or 9876543210@ybl.');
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
      language: data.language,
      currency: 'INR',
      registrationComplete: true,
      updatedAt: serverTimestamp(),
    };

    let trialValidUntilMs = existing?.subscriptionValidUntilMs ?? 0;
    if (eligibleForFreeTrial) {
      trialValidUntilMs = Date.now() + FREE_TRIAL_DAYS * DAY_MS;
      payload.subscriptionStatus = 'active';
      payload.subscriptionValidUntilMs = trialValidUntilMs;
      payload.subscriptionPlanLabel = FREE_TRIAL_PLAN_LABEL;
    }

    await updateDoc(ref, payload);
    return {
      trialGranted: eligibleForFreeTrial,
      validUntilMs: trialValidUntilMs,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function recordPayment(uid: string, input: CreatePaymentInput): Promise<string> {
  const paymentId = generateReverseChronoId();
  const path = `merchants/${uid}/payments/${paymentId}`;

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
  const rawRef = (input.referenceId || generateReferenceId(input.method))
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, VALIDATION.REFERENCE_ID_MAX);
  const referenceId =
    rawRef.length >= VALIDATION.REFERENCE_ID_MIN ? rawRef : generateReferenceId(input.method);
  const note = input.note.trim().slice(0, VALIDATION.NOTE_MAX);

  const ref = doc(db, 'merchants', uid, 'payments', paymentId);
  try {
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
      announced: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return paymentId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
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
  uid: string,
  onData: (payments: PaymentRecord[], addedIds: string[], isInitial: boolean) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const path = `merchants/${uid}/payments`;
  const q = query(
    collection(db, 'merchants', uid, 'payments'),
    where('ownerId', '==', uid),
    limit(150)
  );
  let isInitial = true;

  return onSnapshot(
    q,
    (snapshot) => {
      const addedIds: string[] = [];
      if (!isInitial) {
        snapshot.docChanges().forEach((change) => {
          if (change.type === 'added') {
            addedIds.push(change.doc.id);
          }
        });
      }

      const items: PaymentRecord[] = snapshot.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<PaymentRecord, 'id'>),
      }));

      items.sort((a, b) => {
        const tA = a.createdAt ? a.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
        const tB = b.createdAt ? b.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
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
