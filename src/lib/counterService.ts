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
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  COUNTER_PAIRING_TTL_MS,
  VALIDATION,
  normalizeUpiId,
  type CounterDevice,
  type CounterLink,
  type CounterPairing,
  type CounterState,
  type MerchantProfile,
} from '../types';

function generateSixDigitCode(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return String(100000 + (buf[0] % 900000));
  }
  return String(Math.floor(100000 + Math.random() * 900000));
}

export async function generateCounterPairingCode(
  merchantId: string,
  profile: MerchantProfile
): Promise<CounterPairing> {
  const shopName = (profile.shopName || 'My Shop').trim().slice(0, VALIDATION.SHOP_NAME_MAX);
  const upiId = normalizeUpiId(profile.upiId || '').slice(0, VALIDATION.UPI_ID_MAX);

  let code = '';
  let codeId = '';
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const candidate = generateSixDigitCode();
    const candidateId = `PAIR_${candidate}`;
    try {
      const existing = await getDoc(doc(db, 'counterPairings', candidateId));
      if (!existing.exists()) {
        code = candidate;
        codeId = candidateId;
        break;
      }
    } catch {
      code = candidate;
      codeId = candidateId;
      break;
    }
  }
  if (!code || !codeId) {
    throw new Error('Unable to reserve a unique 6-digit pairing code. Please tap Generate again.');
  }

  const expiresAtMs = Date.now() + COUNTER_PAIRING_TTL_MS;
  const path = `counterPairings/${codeId}`;

  try {
    await setDoc(doc(db, 'counterPairings', codeId), {
      code,
      merchantId,
      upiId,
      shopName,
      expiresAtMs,
      used: false,
      usedByUid: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    return {
      id: codeId,
      code,
      merchantId,
      upiId,
      shopName,
      expiresAtMs,
      used: false,
      usedByUid: '',
      createdAt: null,
      updatedAt: null,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function cancelCounterPairingCode(codeId: string): Promise<void> {
  const path = `counterPairings/${codeId}`;
  try {
    await updateDoc(doc(db, 'counterPairings', codeId), {
      used: true,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Ignore if already used or deleted
  }
}

export async function redeemCounterPairingCode(
  rawCode: string,
  counterUid: string,
  counterEmail: string,
  rawDeviceLabel: string
): Promise<CounterLink> {
  const code = rawCode.replace(/\D/g, '').slice(0, 6);
  if (!VALIDATION.PAIRING_CODE_REGEX.test(code)) {
    throw new Error('Enter the 6-digit pairing code shown on the shop owner’s phone.');
  }

  const deviceLabel =
    rawDeviceLabel.trim().slice(0, VALIDATION.DEVICE_LABEL_MAX) || 'Shop Counter Phone';
  const cleanEmail = counterEmail.trim().slice(0, VALIDATION.SELLER_EMAIL_MAX);
  const codeId = `PAIR_${code}`;
  const pairingRef = doc(db, 'counterPairings', codeId);

  let pairingSnap;
  try {
    pairingSnap = await getDoc(pairingRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `counterPairings/${codeId}`);
  }

  if (!pairingSnap.exists()) {
    throw new Error('Invalid pairing code. Ask the shop owner to generate a fresh 6-digit code.');
  }

  const pairing = pairingSnap.data() as Omit<CounterPairing, 'id'>;
  if (pairing.used) {
    throw new Error('This pairing code has already been used. Ask the shop owner for a new code.');
  }
  if (!pairing.expiresAtMs || pairing.expiresAtMs <= Date.now()) {
    throw new Error('This pairing code has expired (codes last 5 minutes). Ask the owner for a new code.');
  }
  if (pairing.merchantId === counterUid) {
    throw new Error(
      'You are already signed in with the shop owner’s Google account—no pairing code needed.'
    );
  }

  const deviceRef = doc(db, 'merchants', pairing.merchantId, 'counterDevices', counterUid);
  const linkRef = doc(db, 'counterLinks', counterUid);

  try {
    const [existingDeviceSnap, existingLinkSnap] = await Promise.all([
      getDoc(deviceRef),
      getDoc(linkRef),
    ]);

    const previousMerchantId = existingLinkSnap.exists()
      ? ((existingLinkSnap.data() as Partial<CounterLink>).merchantId || '')
      : '';

    const batch = writeBatch(db);
    if (existingDeviceSnap.exists()) {
      batch.update(deviceRef, {
        deviceLabel,
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(deviceRef, {
        merchantId: pairing.merchantId,
        counterUid,
        deviceLabel,
        counterEmail: cleanEmail,
        pairingCodeId: codeId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    batch.update(pairingRef, {
      used: true,
      usedByUid: counterUid,
      updatedAt: serverTimestamp(),
    });
    if (existingLinkSnap.exists()) {
      batch.update(linkRef, {
        merchantId: pairing.merchantId,
        shopName: pairing.shopName,
        upiId: pairing.upiId,
        deviceLabel,
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(linkRef, {
        counterUid,
        merchantId: pairing.merchantId,
        shopName: pairing.shopName,
        upiId: pairing.upiId,
        deviceLabel,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();

    // Release the previous shop's counter slot if this phone switched from Shop A to Shop B
    if (previousMerchantId && previousMerchantId !== pairing.merchantId) {
      await deleteDoc(doc(db, 'merchants', previousMerchantId, 'counterDevices', counterUid)).catch(
        () => {}
      );
    }

    return {
      counterUid,
      merchantId: pairing.merchantId,
      shopName: pairing.shopName,
      upiId: pairing.upiId,
      deviceLabel,
      createdAt: null,
      updatedAt: null,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `merchants/${pairing.merchantId}/counterDevices/${counterUid}`);
  }
}

export async function getMyCounterLink(counterUid: string): Promise<CounterLink | null> {
  const path = `counterLinks/${counterUid}`;
  try {
    const snap = await getDoc(doc(db, 'counterLinks', counterUid));
    if (!snap.exists()) return null;
    return snap.data() as CounterLink;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export function subscribeToCounterState(
  merchantId: string,
  onData: (state: CounterState | null) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const path = `merchants/${merchantId}/counterState/live`;
  return onSnapshot(
    doc(db, 'merchants', merchantId, 'counterState', 'live'),
    (snap) => {
      if (snap.exists()) {
        onData(snap.data() as CounterState);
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

export function subscribeToCounterDeviceMembership(
  merchantId: string,
  counterUid: string,
  onExistsChange: (device: CounterDevice | null) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const path = `merchants/${merchantId}/counterDevices/${counterUid}`;
  return onSnapshot(
    doc(db, 'merchants', merchantId, 'counterDevices', counterUid),
    (snap) => {
      if (snap.exists()) {
        onExistsChange({
          id: snap.id,
          ...(snap.data() as Omit<CounterDevice, 'id'>),
        });
      } else {
        onExistsChange(null);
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

export function subscribeToLinkedCounterDevices(
  merchantId: string,
  onData: (devices: CounterDevice[]) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const path = `merchants/${merchantId}/counterDevices`;
  const q = query(
    collection(db, 'merchants', merchantId, 'counterDevices'),
    where('merchantId', '==', merchantId),
    limit(20)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: CounterDevice[] = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<CounterDevice, 'id'>),
      }));
      list.sort((a, b) => {
        const tA = a.createdAt ? a.createdAt.toMillis() : 0;
        const tB = b.createdAt ? b.createdAt.toMillis() : 0;
        return tB - tA;
      });
      onData(list);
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

export async function revokeCounterDevice(
  merchantId: string,
  counterUid: string
): Promise<void> {
  const path = `merchants/${merchantId}/counterDevices/${counterUid}`;
  try {
    await deleteDoc(doc(db, 'merchants', merchantId, 'counterDevices', counterUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function unlinkSelfAsCounterDevice(
  merchantId: string,
  counterUid: string
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'merchants', merchantId, 'counterDevices', counterUid)).catch(() => {});
    await deleteDoc(doc(db, 'counterLinks', counterUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `counterLinks/${counterUid}`);
  }
}

export async function clearStaleCounterLink(counterUid: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'counterLinks', counterUid));
  } catch {
    // Ignore if already deleted
  }
}

export function counterStateToProfileView(state: CounterState): MerchantProfile {
  return {
    ownerId: state.merchantId,
    sellerEmail: '',
    shopName: state.shopName,
    mobileNumber: '',
    upiId: state.upiId,
    registrationComplete: true,
    currency: state.currency,
    language: state.language,
    voiceRate: state.voiceRate,
    voiceVolume: state.voiceVolume,
    chimeStyle: state.chimeStyle,
    announcePayer: state.announcePayer,
    announceMethod: state.announceMethod,
    minAlertAmount: state.minAlertAmount,
    subscriptionStatus: state.subscriptionStatus,
    subscriptionValidUntilMs: state.subscriptionValidUntilMs,
    subscriptionPlanLabel: state.subscriptionPlanLabel,
    updatedAt: state.updatedAt ?? null,
  };
}
