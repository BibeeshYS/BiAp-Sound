import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Volume2,
  ReceiptText,
  SlidersHorizontal,
  LogOut,
  X,
  VolumeX,
  ShieldCheck,
  CalendarClock,
} from 'lucide-react';
import {
  auth,
  signInWithGoogle,
  signInWithGoogleTokens,
  signOutMerchant,
} from './lib/firebase';
import firebaseConfig from '../firebase-applet-config.json';
import {
  completeNewSellerRegistration,
  deletePayment,
  ensureMerchantProfile,
  markPaymentAnnounced,
  purgeExpiredPayments,
  recordPayment,
  refundPayment,
  subscribeToMerchantProfile,
  subscribeToPayments,
  removeOwnUpiId,
  softDeleteMerchantProfile,
  syncLegacyUpiAndCounterState,
  updateMerchantProfile,
  updatePaymentNote,
  type MerchantProfileUpdate,
} from './lib/merchantService';
import {
  cancelCounterPairingCode,
  clearStaleCounterLink,
  counterStateToProfileView,
  generateCounterPairingCode,
  getMyCounterLink,
  redeemCounterPairingCode,
  revokeCounterDevice,
  subscribeToCounterDeviceMembership,
  subscribeToCounterState,
  subscribeToLinkedCounterDevices,
  unlinkSelfAsCounterDevice,
} from './lib/counterService';
import {
  voiceEngine,
  type ActiveVoiceState,
  type VoicePreferences,
} from './lib/voiceEngine';
import {
  addNativeAuthListener,
  addNativePaymentListener,
  addNativeSpeechFallbackListener,
  consumeNativeCounterSpokenIds,
  consumePendingNativeAuth,
  drainPendingNativePayments,
  getNativeAlertStatus,
  isNativeAndroidApp,
  openNativeAppInfoSettings,
  openNativeGoogleAuth,
  openNotificationAccessSettings,
  requestIgnoreBatteryOptimizations,
  requestNativeNotificationPermission,
  requestNativeSmsPermission,
  scanTodayCreditSms,
  showAppValidityNotification,
  startNativeCounterService,
  stopNativeCounterService,
  syncNativeAlertConfig,
  syncNativeCounterSeenIds,
  testNativeBackgroundVoice,
  type NativeAlertStatus,
  type NativeAuthCallbackPayload,
  type NativeDetectedPayment,
  type NativeVoiceTestResult,
} from './lib/nativePaymentAlert';
import {
  approveRechargeRequest,
  submitRechargeRequest,
  subscribeToAllRechargeRequests,
  subscribeToAppVersionConfig,
  subscribeToMyRechargeRequests,
  subscribeToSubscriptionConfig,
} from './lib/subscriptionService';
import { findAutoApprovableRechargeMatches } from './lib/utrAutoMatcher';
import { matchesAccountLast4 } from './lib/upiSmsParser';
import {
  APP_VERSION_CODE,
  APP_VERSION_NAME,
  DEFAULT_APP_VERSION_CONFIG,
  DEFAULT_SUBSCRIPTION_CONFIG,
  VALIDATION,
  canSellerRecharge,
  formatMoney,
  formatValidityDate,
  getRemainingValidityDays,
  hasActiveValidity,
  isAppVersionBlocked,
  isFreeTrialPlan,
  isInExpiryReminderWindow,
  isOwnerEmail,
  type AppVersionConfig,
  type CounterDevice,
  type CounterLink,
  type CreatePaymentInput,
  type MerchantProfile,
  type NavSection,
  type PaymentRecord,
  type PrepaidPlanCode,
  type RechargeRequest,
  type SimSlotFilter,
  type SubscriptionConfig,
  type VoiceLanguageCode,
} from './types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SignInView } from './components/SignInView';
import { SellerRegistrationView } from './components/SellerRegistrationView';
import { SoundboxView } from './components/SoundboxView';
import { TransactionsView, type SmsSyncStatus } from './components/TransactionsView';
import { SettingsView } from './components/SettingsView';
import { PrepaidRechargeView } from './components/PrepaidRechargeView';
import { OwnerAdminView } from './components/OwnerAdminView';
import { ValidityExpiryModal } from './components/ValidityExpiryModal';
import { AndroidPermissionSetupModal } from './components/AndroidPermissionSetupModal';
import { ForceUpdateView } from './components/ForceUpdateView';
import { OfflineIndicator } from './components/OfflineIndicator';
import { NativeAuthBridgeView } from './components/NativeAuthBridgeView';

const NATIVE_AUTH_HOST = 'https://biapautoalert.ai.studio';
const NATIVE_AUTH_STATE_KEY = 'biapsound_native_auth_state';
const ANDROID_PERM_SETUP_KEY = 'biapsound_android_perm_setup_v1';
const SPEAKER_ENABLED_KEY = 'biapsound_speaker_enabled';
const KEEP_AWAKE_KEY = 'biapsound_keep_awake';
const COUNTER_LANG_KEY = 'biapsound_counter_lang';

function readNativeAuthBridgeParams(): { active: boolean; state: string } {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('native_auth') === '1') {
      return { active: true, state: params.get('state') || '' };
    }
  } catch {
    // Ignore URL parsing errors
  }
  return { active: false, state: '' };
}

function generateAuthNonce(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const BASE_NAV_ITEMS: { id: NavSection; label: string; mobileLabel: string; icon: typeof Volume2 }[] = [
  { id: 'counter', label: 'Alerts & QR', mobileLabel: 'Alerts', icon: Volume2 },
  { id: 'transactions', label: 'History', mobileLabel: 'History', icon: ReceiptText },
  { id: 'settings', label: 'Settings', mobileLabel: 'Settings', icon: SlidersHorizontal },
];

function readIncomingSharedSmsFromUrl(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const text = params.get('sms_text') || params.get('text') || '';
    const title = params.get('sms_title') || params.get('title') || '';
    const combined = [title, text].filter(Boolean).join(' ').trim();
    if (combined) {
      window.history.replaceState({}, document.title, window.location.pathname);
      return combined;
    }
  } catch {
    // Ignore URL parsing errors
  }
  return null;
}

function ConsoleApp() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [profile, setProfile] = useState<MerchantProfile | null>(null);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [loadingPayments, setLoadingPayments] = useState(true);
  const [subscriptionConfig, setSubscriptionConfig] = useState<SubscriptionConfig>(
    DEFAULT_SUBSCRIPTION_CONFIG
  );
  const [appVersionConfig, setAppVersionConfig] = useState<AppVersionConfig>(
    DEFAULT_APP_VERSION_CONFIG
  );
  const [configLoaded, setConfigLoaded] = useState(false);
  const [myRechargeRequests, setMyRechargeRequests] = useState<RechargeRequest[]>([]);
  const [ownerRechargeRequests, setOwnerRechargeRequests] = useState<RechargeRequest[]>([]);
  const [autoApprovedNotice, setAutoApprovedNotice] = useState<string | null>(null);
  const [showRenewScreen, setShowRenewScreen] = useState(false);
  const [showExpiryPopup, setShowExpiryPopup] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [runtimeError, setRuntimeError] = useState<Error | null>(null);

  const [activeNav, setActiveNav] = useState<NavSection>('counter');
  const [incomingSharedSms, setIncomingSharedSms] = useState<string | null>(() =>
    readIncomingSharedSmsFromUrl()
  );

  const [counterLink, setCounterLink] = useState<CounterLink | null>(null);
  const [counterLinkResolved, setCounterLinkResolved] = useState<boolean>(false);
  const [revokedNotice, setRevokedNotice] = useState<string | null>(null);
  const [linkedCounterDevices, setLinkedCounterDevices] = useState<CounterDevice[]>([]);
  const [counterLocalLanguage, setCounterLocalLanguage] = useState<VoiceLanguageCode | null>(() => {
    try {
      const saved = window.localStorage.getItem(COUNTER_LANG_KEY);
      return saved ? (saved as VoiceLanguageCode) : null;
    } catch {
      return null;
    }
  });

  const [speakerEnabled, setSpeakerEnabled] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(SPEAKER_ENABLED_KEY);
      return saved === null ? true : saved !== '0';
    } catch {
      return true;
    }
  });
  const [keepAwake, setKeepAwake] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(KEEP_AWAKE_KEY);
      return saved === '1';
    } catch {
      return false;
    }
  });
  const wakeLockSupported =
    typeof navigator !== 'undefined' &&
    'wakeLock' in navigator &&
    typeof (navigator as Navigator & { wakeLock?: { request?: unknown } }).wakeLock?.request === 'function';
  const [preferredVoiceURI, setPreferredVoiceURI] = useState<string>(() => {
    try {
      return (
        window.localStorage.getItem('biapsound_voice_uri') ||
        window.localStorage.getItem('dhvanipay_voice_uri') ||
        ''
      );
    } catch {
      return '';
    }
  });
  const [voiceState, setVoiceState] = useState<ActiveVoiceState>(voiceEngine.getState());
  const [mutedArrivalBanner, setMutedArrivalBanner] = useState<PaymentRecord | null>(null);
  const [nativeStatus, setNativeStatus] = useState<NativeAlertStatus>(() => ({
    isNativeAndroid: isNativeAndroidApp(),
    hasPermission: false,
    hasSmsPermission: false,
    hasNotificationPermission: false,
    enabled: true,
    allowUpiApps: true,
    allowBankSms: true,
    pendingCount: 0,
  }));
  const [nativeStatusReady, setNativeStatusReady] = useState<boolean>(() => !isNativeAndroidApp());
  const [androidPermSetupDone, setAndroidPermSetupDone] = useState<boolean>(() => {
    if (!isNativeAndroidApp()) return true;
    try {
      return window.localStorage.getItem(ANDROID_PERM_SETUP_KEY) === 'done';
    } catch {
      return false;
    }
  });
  const [smsSyncStatus, setSmsSyncStatus] = useState<SmsSyncStatus>({
    syncing: false,
    message: null,
    needsPermission: false,
    error: null,
  });

  const isCounterDevice = Boolean(counterLink);
  const effectiveProfile: MerchantProfile | null =
    profile && isCounterDevice && counterLocalLanguage
      ? { ...profile, language: counterLocalLanguage }
      : profile;

  const isOwner = !isCounterDevice && isOwnerEmail(user?.email);
  const installedVersionCode =
    nativeStatus.isNativeAndroid &&
    typeof nativeStatus.appVersionCode === 'number' &&
    nativeStatus.appVersionCode >= 1
      ? Math.floor(nativeStatus.appVersionCode)
      : APP_VERSION_CODE;
  const installedVersionName =
    nativeStatus.isNativeAndroid && nativeStatus.appVersionName?.trim()
      ? nativeStatus.appVersionName.trim()
      : APP_VERSION_NAME;
  const isVersionBlocked = Boolean(
    !isOwner && isAppVersionBlocked(installedVersionCode, appVersionConfig)
  );
  const isValidityActive = hasActiveValidity(effectiveProfile, nowMs);
  const remainingValidityDays = getRemainingValidityDays(
    effectiveProfile?.subscriptionValidUntilMs ?? 0,
    nowMs
  );
  const isPrepaidLocked = Boolean(
    effectiveProfile?.registrationComplete &&
      !isOwner &&
      subscriptionConfig.prepaidEnabled &&
      !isValidityActive
  );
  const isInReminderWindow = Boolean(
    !isCounterDevice &&
      effectiveProfile?.registrationComplete &&
      !isOwner &&
      subscriptionConfig.prepaidEnabled &&
      isInExpiryReminderWindow(effectiveProfile, nowMs)
  );
  const canRechargeNow = Boolean(
    !isCounterDevice &&
      effectiveProfile?.registrationComplete &&
      !isOwner &&
      subscriptionConfig.prepaidEnabled &&
      canSellerRecharge(effectiveProfile, nowMs)
  );
  const onFreeTrial = isFreeTrialPlan(effectiveProfile);

  const announcedIdsRef = useRef<Set<string>>(new Set());
  const recentSpokenAmountsRef = useRef<Map<number, { ts: number; ref: string }>>(new Map());
  const suppressWebVoiceRefsRef = useRef<Set<string>>(new Set());
  const paymentsRef = useRef<PaymentRecord[]>(payments);
  const speakerEnabledRef = useRef<boolean>(speakerEnabled);
  const profileRef = useRef<MerchantProfile | null>(effectiveProfile);
  const voiceUriRef = useRef<string>(preferredVoiceURI);
  const isPrepaidLockedRef = useRef<boolean>(isPrepaidLocked || isVersionBlocked);
  const expiryPopupShownForUidRef = useRef<string | null>(null);
  const processedAutoApproveIdsRef = useRef<Set<string>>(new Set());
  const legacySyncedUidRef = useRef<string | null>(null);
  const purgedDayKeyRef = useRef<string | null>(null);
  const smsSyncedSessionKeyRef = useRef<string | null>(null);
  const smsSyncInFlightRef = useRef<boolean>(false);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);

  useEffect(() => {
    paymentsRef.current = payments;
  }, [payments]);

  useEffect(() => {
    speakerEnabledRef.current = speakerEnabled;
  }, [speakerEnabled]);

  useEffect(() => {
    profileRef.current = effectiveProfile;
  }, [effectiveProfile]);

  useEffect(() => {
    voiceUriRef.current = preferredVoiceURI;
  }, [preferredVoiceURI]);

  useEffect(() => {
    const blocked = isPrepaidLocked || isVersionBlocked;
    isPrepaidLockedRef.current = blocked;
    if (blocked) {
      voiceEngine.stop();
    }
  }, [isPrepaidLocked, isVersionBlocked]);

  // Default Keep Screen Awake to ON for newly linked Counter Phones unless user already chose
  useEffect(() => {
    if (!isCounterDevice) return;
    try {
      if (window.localStorage.getItem(KEEP_AWAKE_KEY) === null) {
        setKeepAwake(true);
      }
    } catch {
      // Ignore storage error
    }
  }, [isCounterDevice]);

  // Manage Screen Wake Lock so counter phones stay awake to announce live payments
  useEffect(() => {
    if (!wakeLockSupported) return;
    const shouldHold = Boolean(
      keepAwake && user && effectiveProfile?.registrationComplete && !isPrepaidLocked && !isVersionBlocked
    );

    const releaseLock = async () => {
      if (wakeLockRef.current) {
        try {
          await wakeLockRef.current.release();
        } catch {
          // Ignore release failure
        }
        wakeLockRef.current = null;
      }
    };

    const requestLock = async () => {
      if (!shouldHold || document.visibilityState !== 'visible') return;
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        };
        if (nav.wakeLock) {
          const sentinel = await nav.wakeLock.request('screen');
          wakeLockRef.current = sentinel;
        }
      } catch {
        // Ignore wake lock rejection (e.g. low battery mode)
      }
    };

    if (shouldHold) {
      void requestLock();
    } else {
      void releaseLock();
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && shouldHold) {
        void requestLock();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      void releaseLock();
    };
  }, [wakeLockSupported, keepAwake, user, effectiveProfile?.registrationComplete, isPrepaidLocked, isVersionBlocked]);

  // Listen to owner-controlled minimum required app version even before login
  useEffect(() => {
    const unsub = subscribeToAppVersionConfig(
      (nextVersionConfig) => {
        setAppVersionConfig(nextVersionConfig);
      },
      () => {
        // Keep default non-blocking policy if offline or unreachable
      }
    );
    return unsub;
  }, []);

  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    const intervalId = window.setInterval(tick, 60_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        tick();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useEffect(() => {
    return voiceEngine.subscribe(setVoiceState);
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setCounterLink(null);
        setCounterLinkResolved(false);
        setRevokedNotice(null);
        setLinkedCounterDevices([]);
        setProfile(null);
        setPayments([]);
        setLoadingPayments(true);
        setConfigLoaded(false);
        setMyRechargeRequests([]);
        setOwnerRechargeRequests([]);
        setAutoApprovedNotice(null);
        setMutedArrivalBanner(null);
        setAuthError(null);
        setSigningIn(false);
        setShowRenewScreen(false);
        setShowExpiryPopup(false);
        setActiveNav('counter');
        expiryPopupShownForUidRef.current = null;
        legacySyncedUidRef.current = null;
        purgedDayKeyRef.current = null;
        smsSyncedSessionKeyRef.current = null;
        smsSyncInFlightRef.current = false;
        setSmsSyncStatus({ syncing: false, message: null, needsPermission: false, error: null });
        processedAutoApproveIdsRef.current.clear();
        announcedIdsRef.current.clear();
        recentSpokenAmountsRef.current.clear();
        suppressWebVoiceRefsRef.current.clear();
        voiceEngine.stop();
        void syncNativeAlertConfig({ enabled: false });
        void drainPendingNativePayments();
      }
    });
    return unsubscribe;
  }, []);

  const buildVoicePrefs = useCallback((p: MerchantProfile): VoicePreferences => {
    return {
      language: p.language,
      voiceRate: p.voiceRate,
      voiceVolume: p.voiceVolume,
      chimeStyle: p.chimeStyle,
      announcePayer: p.announcePayer,
      announceMethod: p.announceMethod,
      voiceURI: voiceUriRef.current || undefined,
    };
  }, []);

  const uid = user?.uid ?? null;
  const displayName = user?.displayName ?? null;
  const userEmail = user?.email ?? null;

  // Step 1 on sign-in: check if this account is linked as a shop Counter Phone
  useEffect(() => {
    if (!authReady || !uid) return;
    let cancelled = false;
    setCounterLinkResolved(false);

    void getMyCounterLink(uid)
      .then((link) => {
        if (cancelled) return;
        setCounterLink(link);
        setCounterLinkResolved(true);
      })
      .catch(() => {
        if (cancelled) return;
        setCounterLink(null);
        setCounterLinkResolved(true);
      });

    return () => {
      cancelled = true;
    };
  }, [authReady, uid]);

  // Step 2: subscribe either as a linked Counter Phone OR as a Shop Owner Phone
  useEffect(() => {
    if (!authReady || !uid || !counterLinkResolved) return;

    let unsubProfile: (() => void) | undefined;
    let unsubMembership: (() => void) | undefined;
    let unsubPayments: (() => void) | undefined;
    let unsubConfig: (() => void) | undefined;
    let unsubMyRequests: (() => void) | undefined;
    let unsubLinkedDevices: (() => void) | undefined;
    let cancelled = false;

    announcedIdsRef.current.clear();

    const handleIncomingPayments = (
      nextPayments: PaymentRecord[],
      addedIds: string[],
      isInitial: boolean
    ) => {
      setPayments(nextPayments);
      setLoadingPayments(false);

      if (isInitial) {
        nextPayments.forEach((item) => announcedIdsRef.current.add(item.id));
        return;
      }

      const currentProfile = profileRef.current;
      if (!currentProfile || addedIds.length === 0 || isPrepaidLockedRef.current) return;

      addedIds.forEach((addedId) => {
        if (announcedIdsRef.current.has(addedId)) return;
        announcedIdsRef.current.add(addedId);

        const payment = nextPayments.find((p) => p.id === addedId);
        if (!payment || payment.status !== 'received') return;
        if (payment.amount < currentProfile.minAlertAmount) return;

        // Skip speaking if already marked announced (e.g. AUTO_ doc upgraded to official Bank UTR)
        if (payment.announced) return;

        // Skip duplicate browser speech when Android background TTS already spoke it
        if (
          payment.referenceId &&
          suppressWebVoiceRefsRef.current.has(payment.referenceId)
        ) {
          suppressWebVoiceRefsRef.current.delete(payment.referenceId);
          return;
        }

        // Prevent rapid double-speaking if an AUTO_ notification and Bank SMS UTR arrive seconds apart
        // for the SAME payment, while ALWAYS speaking two different real-UTR payments of the same amount.
        const now = Date.now();
        const incomingRef = (payment.referenceId || '').trim().toUpperCase();
        const incomingIsRealUtr = Boolean(incomingRef && !incomingRef.startsWith('AUTO'));
        const lastSpoken = recentSpokenAmountsRef.current.get(payment.amount);
        if (lastSpoken && now - lastSpoken.ts < 20_000) {
          const prevIsRealUtr = Boolean(lastSpoken.ref && !lastSpoken.ref.startsWith('AUTO'));
          const isDistinctRealPayment =
            incomingIsRealUtr && prevIsRealUtr && incomingRef !== lastSpoken.ref;
          if (!isDistinctRealPayment) {
            return;
          }
        }

        if (speakerEnabledRef.current) {
          recentSpokenAmountsRef.current.set(payment.amount, { ts: now, ref: incomingRef });
          voiceEngine.enqueue(
            {
              id: payment.id,
              amount: payment.amount,
              currency: payment.currency,
              method: payment.method,
              provider: payment.provider,
              payerName: payment.payerName,
              cardLast4: payment.cardLast4,
            },
            buildVoicePrefs(currentProfile)
          );
        } else {
          setMutedArrivalBanner(payment);
        }
      });
    };

    const boot = async () => {
      try {
        unsubConfig = subscribeToSubscriptionConfig(
          (nextCfg) => {
            setSubscriptionConfig(nextCfg);
            setConfigLoaded(true);
          },
          () => {
            setConfigLoaded(true);
          }
        );

        if (counterLink) {
          // Counter Phone Mode: read non-PII counterState + read-only payments; monitor revocation live
          const merchantId = counterLink.merchantId;
          setLoadingPayments(true);

          unsubMembership = subscribeToCounterDeviceMembership(
            merchantId,
            uid,
            (device) => {
              if (cancelled) return;
              if (!device) {
                void stopNativeCounterService();
                void clearStaleCounterLink(uid);
                voiceEngine.stop();
                setCounterLink(null);
                setProfile(null);
                setPayments([]);
                setActiveNav('counter');
                setRevokedNotice(
                  'This counter phone was unlinked by the shop owner. Enter a new 6-digit pairing code to reconnect.'
                );
              }
            },
            () => {
              // Permission error occurs immediately after owner revokes counterDevices/{uid}
              if (cancelled) return;
              void stopNativeCounterService();
              void clearStaleCounterLink(uid);
              voiceEngine.stop();
              setCounterLink(null);
              setProfile(null);
              setPayments([]);
              setActiveNav('counter');
              setRevokedNotice(
                'This counter phone was unlinked by the shop owner. Enter a new 6-digit pairing code to reconnect.'
              );
            }
          );

          unsubProfile = subscribeToCounterState(
            merchantId,
            (state) => {
              if (cancelled) return;
              if (state) {
                setProfile(counterStateToProfileView(state));
              }
            },
            () => {
              // Handled by membership revocation listener if access was revoked
            }
          );

          unsubPayments = subscribeToPayments(
            merchantId,
            handleIncomingPayments,
            () => {
              // Handled by membership revocation listener if access was revoked
            }
          );
          return;
        }

        // Owner Phone Mode
        const ensured = await ensureMerchantProfile(uid, displayName, userEmail);
        if (cancelled) return;
        setProfile(ensured);
        if (ensured.registrationComplete && legacySyncedUidRef.current !== uid) {
          legacySyncedUidRef.current = uid;
          void syncLegacyUpiAndCounterState(uid, ensured).catch(() => {});
        }

        unsubMyRequests = subscribeToMyRechargeRequests(
          uid,
          (reqs) => {
            setMyRechargeRequests(reqs);
          },
          () => {
            // Keep existing requests on transient error
          }
        );

        unsubLinkedDevices = subscribeToLinkedCounterDevices(
          uid,
          (devices) => {
            setLinkedCounterDevices(devices);
          },
          () => {
            // Keep existing device list on transient error
          }
        );

        unsubProfile = subscribeToMerchantProfile(
          uid,
          (nextProfile) => {
            if (!nextProfile) return;
            setProfile(nextProfile);
            if (nextProfile.registrationComplete && legacySyncedUidRef.current !== uid) {
              legacySyncedUidRef.current = uid;
              void syncLegacyUpiAndCounterState(uid, nextProfile).catch(() => {});
            }
          },
          (err) => setRuntimeError(err)
        );

        unsubPayments = subscribeToPayments(
          uid,
          handleIncomingPayments,
          (err) => setRuntimeError(err)
        );
      } catch (err) {
        if (!cancelled) {
          setRuntimeError(err instanceof Error ? err : new Error(String(err)));
        }
      }
    };

    void boot();

    return () => {
      cancelled = true;
      unsubProfile?.();
      unsubMembership?.();
      unsubPayments?.();
      unsubConfig?.();
      unsubMyRequests?.();
      unsubLinkedDevices?.();
    };
  }, [authReady, uid, displayName, userEmail, counterLinkResolved, counterLink, buildVoicePrefs]);

  // Owner-only live subscription to all seller recharge requests so auto-UTR verification works on every tab
  useEffect(() => {
    if (!authReady || !uid || !isOwner) {
      setOwnerRechargeRequests([]);
      return;
    }
    const unsub = subscribeToAllRechargeRequests(
      (reqs) => setOwnerRechargeRequests(reqs),
      () => {
        // Keep existing state on transient read error
      }
    );
    return unsub;
  }, [authReady, uid, isOwner]);

  // Bidirectional Auto-Approve Matching UTR (works whether Bank SMS arrives first OR Seller submits UTR first)
  useEffect(() => {
    if (!isOwner || !userEmail || !subscriptionConfig.autoApproveUtrEnabled) return;
    if (ownerRechargeRequests.length === 0 || payments.length === 0) return;

    const matches = findAutoApprovableRechargeMatches(
      ownerRechargeRequests,
      payments,
      Date.now(),
      processedAutoApproveIdsRef.current
    );
    if (matches.length === 0) return;

    let cancelled = false;
    matches.forEach(({ request, matchedPayment, normalizedUtr }) => {
      if (processedAutoApproveIdsRef.current.has(request.id)) return;
      // Lock immediately so overlapping snapshot updates can never double-approve
      processedAutoApproveIdsRef.current.add(request.id);

      const note = `Auto-approved · Matched UTR ${normalizedUtr} (₹${matchedPayment.amount})`;
      void approveRechargeRequest(request, userEmail, note)
        .then(() => {
          if (cancelled) return;
          setAutoApprovedNotice(
            `Auto-approved ₹${request.amount} (+${request.planDays}d) for ${request.shopName} · UTR ${normalizedUtr}`
          );
          window.setTimeout(() => {
            setAutoApprovedNotice((prev) =>
              prev && prev.includes(normalizedUtr) ? null : prev
            );
          }, 7000);
        })
        .catch(() => {
          // Release lock on transient write error so next snapshot can retry safely
          processedAutoApproveIdsRef.current.delete(request.id);
        });
    });

    return () => {
      cancelled = true;
    };
  }, [isOwner, userEmail, subscriptionConfig.autoApproveUtrEnabled, ownerRechargeRequests, payments]);

  // Refresh Android NotificationListenerService status on load and when returning from Android Settings
  const refreshNativeStatus = useCallback(async () => {
    const next = await getNativeAlertStatus();
    setNativeStatus(next);
    setNativeStatusReady(true);
    if (
      next.isNativeAndroid &&
      next.hasPermission &&
      next.hasSmsPermission &&
      next.hasNotificationPermission
    ) {
      try {
        window.localStorage.setItem(ANDROID_PERM_SETUP_KEY, 'done');
      } catch {
        // Ignore storage error
      }
      setAndroidPermSetupDone(true);
    }
  }, []);

  useEffect(() => {
    void refreshNativeStatus();
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshNativeStatus();
      }
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refreshNativeStatus]);

  // Mirror seller voice settings & prepaid expiry into Android SharedPreferences for background TTS
  // Automatically pauses native background alerts on linked Counter Phones, expired plans, or blocked versions
  useEffect(() => {
    if (!authReady || (user && !counterLinkResolved)) return;
    if (!user || isVersionBlocked || isCounterDevice) {
      void syncNativeAlertConfig({ enabled: false });
      return;
    }
    if (!effectiveProfile) return;
    void syncNativeAlertConfig({
      enabled: speakerEnabled && !isPrepaidLocked,
      language: effectiveProfile.language,
      voiceRate: effectiveProfile.voiceRate,
      voiceVolume: effectiveProfile.voiceVolume,
      minAlertAmount: effectiveProfile.minAlertAmount,
      announcePayer: effectiveProfile.announcePayer,
      announceMethod: effectiveProfile.announceMethod,
      prepaidEnforced: Boolean(
        !isOwner && subscriptionConfig.prepaidEnabled && effectiveProfile.registrationComplete
      ),
      validUntilMs: effectiveProfile.subscriptionValidUntilMs,
      simSlotFilter: effectiveProfile.simSlotFilter === 'sim2' ? 'sim2' : 'sim1',
      accountLast4: effectiveProfile.accountLast4 || '',
    });
  }, [authReady, counterLinkResolved, user, effectiveProfile, speakerEnabled, isPrepaidLocked, isVersionBlocked, isCounterDevice, isOwner, subscriptionConfig.prepaidEnabled]);

  // Keep linked Counter Phones announcing incoming UPI payments even when the phone is locked
  useEffect(() => {
    if (!nativeStatus.isNativeAndroid || !authReady || (user && !counterLinkResolved)) return;
    const shouldRunCounterService = Boolean(
      user &&
        isCounterDevice &&
        counterLink &&
        effectiveProfile &&
        speakerEnabled &&
        !isPrepaidLocked &&
        !isVersionBlocked
    );

    if (!shouldRunCounterService || !user || !counterLink || !effectiveProfile) {
      void stopNativeCounterService();
      return;
    }

    let cancelled = false;
    const startService = async () => {
      try {
        const idToken = await user.getIdToken();
        if (cancelled) return;
        const refreshToken = (user as User & { refreshToken?: string }).refreshToken || '';
        const started = await startNativeCounterService({
          merchantId: counterLink.merchantId,
          shopName: effectiveProfile.shopName,
          idToken,
          refreshToken,
          firebaseApiKey: firebaseConfig.apiKey,
          firebaseProjectId: firebaseConfig.projectId,
          firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
          language: effectiveProfile.language,
          voiceRate: effectiveProfile.voiceRate,
          voiceVolume: effectiveProfile.voiceVolume,
          announcePayer: effectiveProfile.announcePayer,
          announceMethod: effectiveProfile.announceMethod,
          minAlertAmount: effectiveProfile.minAlertAmount,
          prepaidEnforced: Boolean(!isOwner && subscriptionConfig.prepaidEnabled),
          validUntilMs: effectiveProfile.subscriptionValidUntilMs,
          seenIds: Array.from(announcedIdsRef.current),
          seenIdsInitialized: !loadingPayments,
        });
        if (!cancelled && started) {
          void refreshNativeStatus();
        }
      } catch {
        // Ignore transient token fetch error; retries when deps update
      }
    };

    void startService();
    return () => {
      cancelled = true;
    };
  }, [
    nativeStatus.isNativeAndroid,
    user,
    isCounterDevice,
    counterLink,
    effectiveProfile,
    speakerEnabled,
    isPrepaidLocked,
    isVersionBlocked,
    isOwner,
    subscriptionConfig.prepaidEnabled,
    loadingPayments,
    refreshNativeStatus,
  ]);

  // Keep native Counter Phone seen-ID list synced with WebView & suppress replay of locked-screen alerts
  useEffect(() => {
    if (!nativeStatus.isNativeAndroid || !isCounterDevice || !counterLink || loadingPayments) return;
    const ids = new Set<string>(announcedIdsRef.current);
    payments.forEach((p) => ids.add(p.id));
    void syncNativeCounterSeenIds(Array.from(ids), true);
  }, [nativeStatus.isNativeAndroid, isCounterDevice, counterLink, loadingPayments, payments]);

  useEffect(() => {
    if (!nativeStatus.isNativeAndroid || !isCounterDevice) return;
    const syncSpokenOnResume = () => {
      if (document.visibilityState !== 'visible') return;
      void consumeNativeCounterSpokenIds().then((spokenIds) => {
        spokenIds.forEach((id) => announcedIdsRef.current.add(id));
      });
    };
    syncSpokenOnResume();
    document.addEventListener('visibilitychange', syncSpokenOnResume);
    window.addEventListener('focus', syncSpokenOnResume);
    return () => {
      document.removeEventListener('visibilitychange', syncSpokenOnResume);
      window.removeEventListener('focus', syncSpokenOnResume);
    };
  }, [nativeStatus.isNativeAndroid, isCounterDevice]);

  // Show expiry popup ONCE per login session and send daily app notification during the 3-day pre-expiry window
  useEffect(() => {
    if (!uid || !profile || !configLoaded || !isInReminderWindow) {
      setShowExpiryPopup(false);
      return;
    }

    if (expiryPopupShownForUidRef.current !== uid) {
      expiryPopupShownForUidRef.current = uid;
      setShowExpiryPopup(true);
    }

    const todayKey = new Date().toISOString().slice(0, 10);
    const notifStorageKey = `biapsound_expiry_notif_${uid}_${todayKey}`;
    let alreadyNotifiedToday = false;
    try {
      alreadyNotifiedToday = window.localStorage.getItem(notifStorageKey) === '1';
    } catch {
      alreadyNotifiedToday = false;
    }

    if (!alreadyNotifiedToday) {
      const days = getRemainingValidityDays(profile.subscriptionValidUntilMs, Date.now());
      const planWord = isFreeTrialPlan(profile) ? '15-day free trial' : 'prepaid validity';
      const title =
        days <= 1
          ? `BiAp Sound ${planWord} expires today`
          : `BiAp Sound ${planWord} expires in ${days} days`;
      const body = `Valid until ${formatValidityDate(
        profile.subscriptionValidUntilMs
      )}. Open BiAp Sound to recharge and keep UPI voice alerts active.`;

      void showAppValidityNotification(title, body).then((shown) => {
        if (shown) {
          try {
            window.localStorage.setItem(notifStorageKey, '1');
          } catch {
            // Ignore localStorage quota restrictions
          }
        }
      });
    }
  }, [uid, profile, configLoaded, isInReminderWindow]);

  // Ingest verified background/live notifications from Android NotificationListenerService
  const ingestNativePayment = useCallback(
    async (detected: NativeDetectedPayment) => {
      if (!uid || !profileRef.current?.registrationComplete || isPrepaidLockedRef.current) return;
      if (!Number.isFinite(detected.amount) || detected.amount <= 0) return;

      if (
        detected.sourceType === 'bank_sms' &&
        detected.rawText &&
        !matchesAccountLast4(detected.rawText, profileRef.current.accountLast4).ok
      ) {
        return;
      }

      const cleanRef = (detected.referenceId || `AUTO${detected.timestamp || Date.now()}`)
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, VALIDATION.REFERENCE_ID_MAX);

      // Avoid recording duplicate UTRs already in history
      if (
        detected.referenceId &&
        paymentsRef.current.some(
          (p) => p.referenceId.toLowerCase() === cleanRef.toLowerCase()
        )
      ) {
        return;
      }

      if (detected.alreadySpoken) {
        suppressWebVoiceRefsRef.current.add(cleanRef);
      }

      try {
        await recordPayment(uid, {
          amount: detected.amount,
          currency: 'INR',
          method: 'upi',
          provider: detected.provider || 'Bank UPI',
          payerName: detected.payerName || '',
          cardLast4: '',
          referenceId: cleanRef,
          note:
            detected.sourceType === 'bank_sms'
              ? 'Auto-verified from bank SMS notification'
              : 'Auto-verified from UPI app notification',
          receivedAtMs:
            typeof detected.timestamp === 'number' && detected.timestamp > 0
              ? detected.timestamp
              : undefined,
          announced: Boolean(detected.alreadySpoken),
        });
      } catch {
        suppressWebVoiceRefsRef.current.delete(cleanRef);
      }
    },
    [uid]
  );

  // Enforce 3-day payment history retention in Firestore (runs once per session / calendar day for owner)
  const localTodayKey = (() => {
    const d = new Date(nowMs);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();

  useEffect(() => {
    if (!authReady || !uid || isCounterDevice || !effectiveProfile?.registrationComplete || loadingPayments) {
      return;
    }
    const key = `${uid}_${localTodayKey}`;
    if (purgedDayKeyRef.current === key) return;
    purgedDayKeyRef.current = key;

    void purgeExpiredPayments(uid).catch(() => {
      // Allow retry on next session/day if offline
      if (purgedDayKeyRef.current === key) {
        purgedDayKeyRef.current = null;
      }
    });
  }, [authReady, uid, isCounterDevice, effectiveProfile?.registrationComplete, loadingPayments, localTodayKey]);

  // Read all today's verified bank credit SMS from Android inbox on relogin / new day and update history silently
  const syncTodayCreditSms = useCallback(async () => {
    if (!uid || isCounterDevice || !profileRef.current?.registrationComplete) return;
    if (!nativeStatus.isNativeAndroid || smsSyncInFlightRef.current) return;

    smsSyncInFlightRef.current = true;
    setSmsSyncStatus({ syncing: true, message: null, needsPermission: false, error: null });

    try {
      const scan = await scanTodayCreditSms();
      if (!scan.supported) {
        setSmsSyncStatus({ syncing: false, message: null, needsPermission: false, error: null });
        return;
      }
      if (!scan.permissionGranted) {
        setSmsSyncStatus({
          syncing: false,
          message: null,
          needsPermission: true,
          error: scan.error || null,
        });
        return;
      }

      const existingRefs = new Set<string>(
        paymentsRef.current.map((p) => p.referenceId.trim().toUpperCase())
      );
      let addedCount = 0;

      for (const sms of scan.payments) {
        if (!Number.isFinite(sms.amount) || sms.amount <= 0) continue;
        if (
          sms.rawText &&
          !matchesAccountLast4(sms.rawText, profileRef.current?.accountLast4).ok
        ) {
          continue;
        }
        const cleanRef = (sms.referenceId || '')
          .trim()
          .replace(/[^a-zA-Z0-9_-]/g, '')
          .slice(0, VALIDATION.REFERENCE_ID_MAX);
        if (!cleanRef) continue;
        if (existingRefs.has(cleanRef.toUpperCase())) continue;

        existingRefs.add(cleanRef.toUpperCase());
        suppressWebVoiceRefsRef.current.add(cleanRef);

        try {
          await recordPayment(uid, {
            amount: sms.amount,
            currency: 'INR',
            method: 'upi',
            provider: sms.provider || 'Bank UPI SMS',
            payerName: sms.payerName || '',
            cardLast4: '',
            referenceId: cleanRef,
            note: 'Synced from today’s bank credit SMS',
            receivedAtMs:
              typeof sms.timestamp === 'number' && sms.timestamp > 0 ? sms.timestamp : undefined,
            announced: true,
          });
          addedCount += 1;
        } catch {
          suppressWebVoiceRefsRef.current.delete(cleanRef);
        }
      }

      const msg =
        scan.matchedCount === 0
          ? `Checked ${scan.scannedCount} SMS today · No bank credits found`
          : addedCount === 0
            ? `Up to date · ${scan.matchedCount} credit ${scan.matchedCount === 1 ? 'SMS' : 'SMS'} verified`
            : `Synced ${addedCount} new ${addedCount === 1 ? 'payment' : 'payments'} from today's SMS`;

      setSmsSyncStatus({
        syncing: false,
        message: msg,
        needsPermission: false,
        error: scan.error || null,
      });
    } catch (err) {
      setSmsSyncStatus({
        syncing: false,
        message: null,
        needsPermission: false,
        error: err instanceof Error ? err.message : 'Unable to sync today’s SMS.',
      });
    } finally {
      smsSyncInFlightRef.current = false;
    }
  }, [uid, isCounterDevice, nativeStatus.isNativeAndroid]);

  useEffect(() => {
    if (
      !authReady ||
      !uid ||
      isCounterDevice ||
      !nativeStatus.isNativeAndroid ||
      !effectiveProfile?.registrationComplete ||
      loadingPayments ||
      isPrepaidLocked ||
      isVersionBlocked
    ) {
      return;
    }
    const sessionKey = `${uid}_${localTodayKey}`;
    if (smsSyncedSessionKeyRef.current === sessionKey) return;
    smsSyncedSessionKeyRef.current = sessionKey;

    void syncTodayCreditSms();
  }, [
    authReady,
    uid,
    isCounterDevice,
    nativeStatus.isNativeAndroid,
    effectiveProfile?.registrationComplete,
    loadingPayments,
    isPrepaidLocked,
    isVersionBlocked,
    localTodayKey,
    syncTodayCreditSms,
  ]);

  useEffect(() => {
    if (!uid || isCounterDevice || !effectiveProfile?.registrationComplete || isPrepaidLocked) return;

    const drain = async () => {
      if (isPrepaidLockedRef.current) return;
      const pending = await drainPendingNativePayments();
      for (const item of pending) {
        await ingestNativePayment(item);
      }
    };

    void drain();
    const removeListener = addNativePaymentListener((item) => {
      void ingestNativePayment(item);
    });
    const removeFallbackListener = addNativeSpeechFallbackListener((item) => {
      const currentProfile = profileRef.current;
      if (!currentProfile || !speakerEnabledRef.current || isPrepaidLockedRef.current) return;
      if (!Number.isFinite(item.amount) || item.amount <= 0) return;
      voiceEngine.enqueue(
        {
          id: item.referenceId || `fallback-${item.timestamp || Date.now()}`,
          amount: item.amount,
          currency: 'INR',
          method: 'upi',
          provider: item.provider || 'UPI',
          payerName: item.payerName || '',
        },
        buildVoicePrefs(currentProfile)
      );
    });

    const onResume = () => {
      if (document.visibilityState === 'visible') {
        void drain();
      }
    };
    document.addEventListener('visibilitychange', onResume);

    return () => {
      removeListener();
      removeFallbackListener();
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [uid, isCounterDevice, effectiveProfile?.registrationComplete, isPrepaidLocked, ingestNativePayment, buildVoicePrefs]);

  // Handle Google Sign-In callback returning from Chrome Custom Tab into the Android APK
  const completeNativeAuthCallback = useCallback(
    async (payload: NativeAuthCallbackPayload) => {
      if (!payload) return;
      if (payload.error) {
        setAuthError(payload.error);
        setSigningIn(false);
        return;
      }
      if (!payload.idToken && !payload.accessToken) return;

      try {
        const expectedState = window.sessionStorage.getItem(NATIVE_AUTH_STATE_KEY) || '';
        window.sessionStorage.removeItem(NATIVE_AUTH_STATE_KEY);
        if (expectedState && payload.state && expectedState !== payload.state) {
          setAuthError('Sign-in session check failed. Please try logging in again.');
          setSigningIn(false);
          return;
        }
      } catch {
        // Ignore sessionStorage restrictions
      }

      setSigningIn(true);
      setAuthError(null);
      try {
        await signInWithGoogleTokens(payload.idToken, payload.accessToken);
      } catch (err) {
        setAuthError(
          err instanceof Error ? err.message : 'Unable to finish Gmail sign-in in the app.'
        );
      } finally {
        setSigningIn(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!isNativeAndroidApp()) return;

    const checkPendingAuth = async () => {
      const pending = await consumePendingNativeAuth();
      if (pending) {
        await completeNativeAuthCallback(pending);
      }
    };

    void checkPendingAuth();
    const removeAuthListener = addNativeAuthListener((payload) => {
      void completeNativeAuthCallback(payload);
    });

    const onResumeAuth = () => {
      if (document.visibilityState === 'visible') {
        void checkPendingAuth();
        // Release loading state if user backed out of Chrome Custom Tab without signing in
        window.setTimeout(() => {
          setSigningIn(false);
        }, 1200);
      }
    };
    document.addEventListener('visibilitychange', onResumeAuth);

    return () => {
      removeAuthListener();
      document.removeEventListener('visibilitychange', onResumeAuth);
    };
  }, [completeNativeAuthCallback]);

  if (runtimeError) {
    throw runtimeError;
  }

  const handleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    voiceEngine.unlockAudio();

    if (isNativeAndroidApp()) {
      try {
        const state = generateAuthNonce();
        try {
          window.sessionStorage.setItem(NATIVE_AUTH_STATE_KEY, state);
        } catch {
          // Ignore storage error
        }
        const authUrl = `${NATIVE_AUTH_HOST}/?native_auth=1&state=${encodeURIComponent(state)}`;
        const opened = await openNativeGoogleAuth(authUrl);
        if (!opened) {
          throw new Error('Unable to open Chrome for Gmail sign-in.');
        }
      } catch (err) {
        setAuthError(
          err instanceof Error ? err.message : 'Unable to launch Gmail sign-in.'
        );
        setSigningIn(false);
      }
      return;
    }

    try {
      await signInWithGoogle();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to sign in with Gmail.';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    voiceEngine.stop();
    await stopNativeCounterService().catch(() => {});
    await syncNativeAlertConfig({ enabled: false }).catch(() => {});
    await drainPendingNativePayments().catch(() => {});
    await signOutMerchant();
  };

  const handleCompleteRegistration = async (data: {
    shopName: string;
    mobileNumber: string;
    upiId: string;
    language: VoiceLanguageCode;
    simSlotFilter: SimSlotFilter;
    accountLast4: string;
  }) => {
    if (!uid) return;
    await completeNewSellerRegistration(uid, {
      shopName: data.shopName,
      mobileNumber: data.mobileNumber,
      upiId: data.upiId,
      language: data.language,
      simSlotFilter: data.simSlotFilter,
      accountLast4: data.accountLast4,
    });
    legacySyncedUidRef.current = uid;
  };

  const handleLinkCounterPhone = async (code: string, deviceLabel: string) => {
    if (!uid) return;
    voiceEngine.unlockAudio();
    const link = await redeemCounterPairingCode(code, uid, user?.email || '', deviceLabel);
    setRevokedNotice(null);
    setProfile(null);
    setPayments([]);
    setLoadingPayments(true);
    setActiveNav('counter');
    setCounterLink(link);
  };

  const handleUnlinkCounterDevice = async () => {
    if (!uid || !counterLink) return;
    voiceEngine.stop();
    await stopNativeCounterService().catch(() => {});
    await unlinkSelfAsCounterDevice(counterLink.merchantId, uid);
    setCounterLink(null);
    setProfile(null);
    setPayments([]);
    setActiveNav('counter');
    setRevokedNotice(null);
  };

  const handleGeneratePairingCode = async () => {
    if (!uid || !effectiveProfile) {
      throw new Error('Shop profile is not ready yet.');
    }
    await syncLegacyUpiAndCounterState(uid, effectiveProfile);
    return generateCounterPairingCode(uid, effectiveProfile);
  };

  const handleCancelPairingCode = async (codeId: string) => {
    await cancelCounterPairingCode(codeId);
  };

  const handleRevokeCounterDevice = async (counterUid: string) => {
    if (!uid) return;
    await revokeCounterDevice(uid, counterUid);
  };

  const handleToggleSpeaker = () => {
    voiceEngine.unlockAudio();
    setSpeakerEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SPEAKER_ENABLED_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage error
      }
      if (!next) {
        voiceEngine.stop();
      } else {
        setMutedArrivalBanner(null);
      }
      return next;
    });
  };

  const handleToggleKeepAwake = () => {
    setKeepAwake((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(KEEP_AWAKE_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage error
      }
      return next;
    });
  };

  const handleChangeVoiceURI = (uri: string) => {
    setPreferredVoiceURI(uri);
    try {
      window.localStorage.setItem('biapsound_voice_uri', uri);
    } catch {
      // Ignore storage quota issues
    }
  };

  const handleRecordPayment = useCallback(
    async (input: CreatePaymentInput) => {
      if (!uid || isCounterDevice) return;
      voiceEngine.unlockAudio();
      await recordPayment(uid, input);
    },
    [uid, isCounterDevice]
  );

  const handleReplayPayment = (payment: PaymentRecord) => {
    if (!effectiveProfile) return;
    voiceEngine.unlockAudio();
    voiceEngine.speakImmediate(
      {
        id: payment.id,
        amount: payment.amount,
        currency: payment.currency,
        method: payment.method,
        provider: payment.provider,
        payerName: payment.payerName,
        cardLast4: payment.cardLast4,
      },
      buildVoicePrefs(effectiveProfile)
    );
  };

  const handleTestAlert = () => {
    if (!effectiveProfile) return;
    voiceEngine.unlockAudio();
    voiceEngine.speakImmediate(
      {
        id: 'test-voice-alert',
        amount: 340,
        currency: 'INR',
        method: 'upi',
        provider: 'Google Pay',
        payerName: 'Ananya',
      },
      buildVoicePrefs(effectiveProfile)
    );
  };

  const handleQuickLanguageChange = async (lang: VoiceLanguageCode) => {
    if (isCounterDevice) {
      setCounterLocalLanguage(lang);
      try {
        window.localStorage.setItem(COUNTER_LANG_KEY, lang);
      } catch {
        // Ignore storage error
      }
      return;
    }
    if (!uid) return;
    await updateMerchantProfile(uid, { language: lang });
  };

  const handleSaveProfile = async (updates: MerchantProfileUpdate) => {
    if (!uid || isCounterDevice) return;
    await updateMerchantProfile(uid, updates);
  };

  const handleRemoveUpiId = async () => {
    if (!uid || isCounterDevice) return;
    await removeOwnUpiId(uid);
  };

  const handleSoftDeleteProfile = async () => {
    if (!uid || isCounterDevice || !effectiveProfile) return;
    await softDeleteMerchantProfile(uid, effectiveProfile);
    if (nativeStatus.isNativeAndroid) {
      await syncNativeAlertConfig({ enabled: false }).catch(() => {});
    }
    await handleSignOut();
  };

  const handleUpdateNote = async (paymentId: string, note: string) => {
    if (!uid || isCounterDevice) return;
    await updatePaymentNote(uid, paymentId, note);
  };

  const handleRefundPayment = async (paymentId: string) => {
    if (!uid || isCounterDevice) return;
    await refundPayment(uid, paymentId);
  };

  const handleDeletePayment = async (paymentId: string) => {
    if (!uid || isCounterDevice) return;
    await deletePayment(uid, paymentId);
  };

  const handleClearSharedSms = useCallback(() => {
    setIncomingSharedSms(null);
  }, []);

  const handleOpenNotificationAccess = useCallback(async () => {
    await openNotificationAccessSettings();
  }, []);

  const handleOpenAppInfoSettings = useCallback(async () => {
    await openNativeAppInfoSettings();
  }, []);

  const handleRequestNotificationPermission = useCallback(async (): Promise<void> => {
    await requestNativeNotificationPermission();
    await refreshNativeStatus();
  }, [refreshNativeStatus]);

  const handleRequestSmsPermission = useCallback(async (): Promise<void> => {
    await requestNativeSmsPermission();
    await refreshNativeStatus();
  }, [refreshNativeStatus]);

  const handleCompleteAndroidPermSetup = useCallback(() => {
    try {
      window.localStorage.setItem(ANDROID_PERM_SETUP_KEY, 'done');
    } catch {
      // Ignore storage error
    }
    setAndroidPermSetupDone(true);
  }, []);

  const handleToggleNativeSource = useCallback(
    async (key: 'allowUpiApps' | 'allowBankSms', value: boolean) => {
      setNativeStatus((prev) => ({ ...prev, [key]: value }));
      await syncNativeAlertConfig({ [key]: value });
    },
    []
  );

  const handleTestNativeVoice = useCallback(async (): Promise<NativeVoiceTestResult | null> => {
    const result = await testNativeBackgroundVoice();
    if (!result) {
      handleTestAlert();
    }
    return result;
  }, [handleTestAlert]);

  const handleSubmitRechargeRequest = async (input: {
    planCode: PrepaidPlanCode;
    planDays: number;
    amount: number;
    utrReference: string;
  }) => {
    if (!uid || !profile) return;
    await submitRechargeRequest(uid, {
      sellerEmail: user?.email || profile.sellerEmail || '',
      shopName: profile.shopName,
      mobileNumber: profile.mobileNumber,
      planCode: input.planCode,
      planDays: input.planDays,
      amount: input.amount,
      utrReference: input.utrReference,
    });
  };

  if (!authReady || !nativeStatusReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <p className="text-sm font-medium text-slate-500">Loading BiAp Sound...</p>
      </div>
    );
  }

  if (isVersionBlocked) {
    return (
      <>
        <ForceUpdateView
          installedVersionCode={installedVersionCode}
          installedVersionName={installedVersionName}
          versionConfig={appVersionConfig}
          userEmail={user?.email}
          onRecheck={async () => {
            if (nativeStatus.isNativeAndroid) {
              await refreshNativeStatus();
            } else {
              window.location.reload();
            }
          }}
          onSignOut={user ? handleSignOut : undefined}
        />
        <OfflineIndicator />
      </>
    );
  }

  if (
    nativeStatus.isNativeAndroid &&
    !androidPermSetupDone &&
    (!nativeStatus.hasNotificationPermission ||
      !nativeStatus.hasSmsPermission ||
      !nativeStatus.hasPermission)
  ) {
    return (
      <>
        <AndroidPermissionSetupModal
          nativeStatus={nativeStatus}
          onRequestNotificationPermission={handleRequestNotificationPermission}
          onRequestSmsPermission={handleRequestSmsPermission}
          onOpenAppInfoSettings={handleOpenAppInfoSettings}
          onOpenNotificationAccess={handleOpenNotificationAccess}
          onComplete={handleCompleteAndroidPermSetup}
        />
        <OfflineIndicator />
      </>
    );
  }

  if (!user) {
    return (
      <>
        <SignInView
          onSignIn={handleSignIn}
          signingIn={signingIn}
          authError={authError}
        />
        <OfflineIndicator />
      </>
    );
  }

  if (!counterLinkResolved || !effectiveProfile || !configLoaded) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6 gap-4 text-center">
        <p className="text-sm font-medium text-slate-600">
          {isCounterDevice ? 'Connecting to shop soundbox...' : 'Loading your UPI account...'}
        </p>
        {isCounterDevice && (
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleUnlinkCounterDevice()}
              className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Unlink Counter Phone
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="px-3.5 py-2 text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              Sign out
            </button>
          </div>
        )}
      </div>
    );
  }

  if (effectiveProfile.accountDeleted && !isOwner && !isCounterDevice) {
    return (
      <>
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 space-y-5 text-center">
            <img
              src="/biap-logo.png"
              alt="BiAp Sound logo"
              referrerPolicy="no-referrer"
              className="w-12 h-12 rounded-2xl object-cover mx-auto"
            />
            <div className="space-y-1.5">
              <h1 className="text-xl font-bold text-slate-900">Profile Deleted</h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                Your profile has been deleted. Contact support if you need help restoring it.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-xl hover:bg-slate-800 cursor-pointer min-h-[44px]"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign out ({user.email})</span>
            </button>
          </div>
        </div>
        <OfflineIndicator />
      </>
    );
  }

  if (!effectiveProfile.registrationComplete) {
    return (
      <>
        <SellerRegistrationView
          profile={effectiveProfile}
          userEmail={user.email}
          nativeStatus={nativeStatus}
          revokedNotice={revokedNotice}
          onOpenNotificationAccess={handleOpenNotificationAccess}
          onRequestSmsPermission={handleRequestSmsPermission}
          onCompleteRegistration={handleCompleteRegistration}
          onLinkCounterPhone={handleLinkCounterPhone}
          onSignOut={handleSignOut}
        />
        <OfflineIndicator />
      </>
    );
  }

  if (isPrepaidLocked) {
    if (isCounterDevice) {
      return (
        <>
          <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
            <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
              <div className="flex items-center gap-3">
                <img
                  src="/biap-logo.png"
                  alt="BiAp Sound logo"
                  referrerPolicy="no-referrer"
                  className="w-10 h-10 rounded-xl object-cover shrink-0"
                />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-amber-700">Shop Plan Expired</p>
                  <h1 className="text-lg font-bold text-slate-900 truncate">
                    {effectiveProfile.shopName}
                  </h1>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-1.5 leading-relaxed">
                <p className="font-semibold">
                  Counter voice alerts are paused for <span className="font-mono">{effectiveProfile.upiId}</span>.
                </p>
                <p>
                  Ask the shop owner to renew BiAp Sound on the owner&apos;s phone. Alerts on this counter phone will resume automatically as soon as the plan is renewed.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleUnlinkCounterDevice()}
                  className="w-full sm:flex-1 px-4 py-2.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors cursor-pointer min-h-[44px]"
                >
                  Unlink Counter Phone
                </button>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="w-full sm:flex-1 px-4 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl transition-colors cursor-pointer min-h-[44px]"
                >
                  Sign out
                </button>
              </div>
            </div>
          </div>
          <OfflineIndicator />
        </>
      );
    }

    return (
      <>
        <PrepaidRechargeView
          mode="locked"
          profile={effectiveProfile}
          userEmail={user.email}
          config={subscriptionConfig}
          myRequests={myRechargeRequests}
          onSubmitRequest={handleSubmitRechargeRequest}
          onSignOut={handleSignOut}
        />
        <OfflineIndicator />
      </>
    );
  }

  if (showRenewScreen && canRechargeNow) {
    return (
      <>
        <PrepaidRechargeView
          mode="renew"
          profile={effectiveProfile}
          userEmail={user.email}
          config={subscriptionConfig}
          myRequests={myRechargeRequests}
          onSubmitRequest={handleSubmitRechargeRequest}
          onSignOut={handleSignOut}
          onCloseRenew={() => setShowRenewScreen(false)}
        />
        <OfflineIndicator />
      </>
    );
  }

  const navItems = isCounterDevice
    ? BASE_NAV_ITEMS.filter((item) => item.id !== 'settings')
    : isOwner
      ? [
          ...BASE_NAV_ITEMS,
          { id: 'owner' as NavSection, label: 'Owner Panel', mobileLabel: 'Owner', icon: ShieldCheck },
        ]
      : BASE_NAV_ITEMS;

  const resolvedNav: NavSection =
    (activeNav === 'owner' && !isOwner) || (activeNav === 'settings' && isCounterDevice)
      ? 'counter'
      : activeNav;
  const currentNavMeta = navItems.find((item) => item.id === resolvedNav) || navItems[0];

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Sidebar (256px) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-white border-r border-slate-200 z-20">
        <div className="h-16 px-6 flex items-center gap-2.5 border-b border-slate-200">
          <img
            src="/biap-logo.png"
            alt="BiAp Sound logo"
            referrerPolicy="no-referrer"
            className="w-8 h-8 rounded-lg object-cover shrink-0"
          />
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
            BiAp Sound
          </span>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1" aria-label="Primary navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = resolvedNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-xl transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-3">
          <div className="px-2">
            <p className="text-xs font-semibold text-slate-900 truncate">
              {effectiveProfile.shopName}
            </p>
            <p className="font-mono text-xs text-slate-500 truncate mt-0.5">
              {effectiveProfile.upiId}
            </p>
            {isCounterDevice && counterLink && (
              <p className="mt-1 text-[11px] font-medium text-emerald-700 truncate">
                Counter Speaker · {counterLink.deviceLabel}
              </p>
            )}
            {!isOwner && subscriptionConfig.prepaidEnabled && isValidityActive && (
              canRechargeNow ? (
                <button
                  type="button"
                  onClick={() => setShowRenewScreen(true)}
                  className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-700 hover:text-amber-800 cursor-pointer"
                >
                  <CalendarClock className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {remainingValidityDays}d left · Recharge now
                  </span>
                </button>
              ) : (
                <p className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700">
                  <CalendarClock className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {isCounterDevice ? 'Shared · ' : onFreeTrial ? 'Trial · ' : ''}
                    {remainingValidityDays}d left (till {formatValidityDate(effectiveProfile.subscriptionValidUntilMs)})
                  </span>
                </p>
              )
            )}
          </div>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0 pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-0">
        {/* Compact Top Bar (48px mobile / 64px desktop — keeps mobile sticky under 15%) */}
        <header className="h-12 lg:h-16 bg-white/95 backdrop-blur-md border-b border-slate-200 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-2 text-sm min-w-0">
            <img
              src="/biap-logo.png"
              alt="BiAp Sound logo"
              referrerPolicy="no-referrer"
              className="w-6 h-6 rounded-md object-cover shrink-0 lg:hidden"
            />
            <span className="font-bold text-slate-900 lg:hidden whitespace-nowrap">
              BiAp Sound
            </span>
            <span className="text-slate-300 lg:hidden" aria-hidden="true">/</span>
            <span className="text-slate-500 hidden lg:inline truncate">
              {effectiveProfile.shopName}
            </span>
            <span className="text-slate-300 hidden lg:inline" aria-hidden="true">/</span>
            <h1 className="font-semibold text-slate-900 truncate text-sm lg:text-base">
              {currentNavMeta.label}
            </h1>
          </div>
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {!isOwner && subscriptionConfig.prepaidEnabled && isValidityActive && (
              canRechargeNow ? (
                <button
                  type="button"
                  onClick={() => setShowRenewScreen(true)}
                  className="text-xs font-semibold text-amber-700 hover:text-amber-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {remainingValidityDays}d left · Recharge
                </button>
              ) : (
                <span className="text-xs font-medium text-emerald-700 whitespace-nowrap shrink-0">
                  {isCounterDevice
                    ? `Counter · ${remainingValidityDays}d left`
                    : onFreeTrial
                      ? `Trial · ${remainingValidityDays}d left`
                      : `${remainingValidityDays}d left`}
                </span>
              )
            )}
            <button
              type="button"
              onClick={() => void handleSignOut()}
              aria-label="Sign out"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-[34px]"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              <span>Sign out</span>
            </button>
          </div>
        </header>

        {autoApprovedNotice && isOwner && (
          <div
            role="status"
            className="bg-emerald-50 border-b border-emerald-200 px-4 sm:px-6 lg:px-8 py-2.5 flex items-center justify-between gap-3 text-xs text-emerald-950"
          >
            <div className="flex items-center gap-2 min-w-0">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
              <span className="font-medium truncate">{autoApprovedNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setAutoApprovedNotice(null)}
              aria-label="Dismiss auto-approval notice"
              className="p-1 text-emerald-800 hover:text-emerald-950 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {isInReminderWindow && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 sm:px-6 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950">
            <div className="flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                {onFreeTrial ? 'Your 15-day free trial' : 'Prepaid validity'}{' '}
                {remainingValidityDays <= 1 ? (
                  <strong>expires today</strong>
                ) : (
                  <>
                    expires in <strong>{remainingValidityDays} days</strong>
                  </>
                )}{' '}
                ({formatValidityDate(effectiveProfile.subscriptionValidUntilMs)}).
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowRenewScreen(true)}
              className="px-3 py-1 font-semibold text-amber-950 bg-amber-200/80 hover:bg-amber-200 rounded-md cursor-pointer whitespace-nowrap"
            >
              Recharge Now
            </button>
          </div>
        )}

        {mutedArrivalBanner && !speakerEnabled && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 sm:px-6 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950">
            <div className="flex items-center gap-2">
              <VolumeX className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                Verified{' '}
                <strong className="font-mono tabular-nums">
                  {formatMoney(mutedArrivalBanner.amount, mutedArrivalBanner.currency)}
                </strong>{' '}
                while muted.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setSpeakerEnabled(true);
                  try {
                    window.localStorage.setItem(SPEAKER_ENABLED_KEY, '1');
                  } catch {
                    // Ignore storage error
                  }
                  handleReplayPayment(mutedArrivalBanner);
                  if (
                    uid &&
                    !isCounterDevice &&
                    !mutedArrivalBanner.announced &&
                    mutedArrivalBanner.status === 'received'
                  ) {
                    void markPaymentAnnounced(uid, mutedArrivalBanner.id).catch(() => {});
                  }
                  setMutedArrivalBanner(null);
                }}
                className="px-3 py-1 font-semibold text-amber-950 bg-amber-200/70 hover:bg-amber-200 rounded-md cursor-pointer whitespace-nowrap"
              >
                Unmute &amp; Play
              </button>
              <button
                type="button"
                onClick={() => setMutedArrivalBanner(null)}
                aria-label="Dismiss muted notification"
                className="p-1 text-amber-800 hover:text-amber-950 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-5 lg:py-8">
          {resolvedNav === 'counter' ? (
            <SoundboxView
              profile={effectiveProfile}
              payments={payments}
              loadingPayments={loadingPayments}
              speakerEnabled={speakerEnabled}
              voiceState={voiceState}
              incomingSharedSms={incomingSharedSms}
              nativeStatus={nativeStatus}
              onClearSharedSms={handleClearSharedSms}
              onOpenNotificationAccess={handleOpenNotificationAccess}
              onOpenAppInfoSettings={handleOpenAppInfoSettings}
              onRequestSmsPermission={handleRequestSmsPermission}
              onToggleNativeSource={handleToggleNativeSource}
              onTestNativeVoice={async () => {
                const res = await handleTestNativeVoice();
                await refreshNativeStatus();
                return res;
              }}
              onToggleSpeaker={handleToggleSpeaker}
              onQuickLanguageChange={handleQuickLanguageChange}
              onRecordPayment={handleRecordPayment}
              onReplayPayment={handleReplayPayment}
              onTestAlert={handleTestAlert}
              onStopAudio={() => voiceEngine.stop()}
              onOpenTransactions={() => setActiveNav('transactions')}
              isOwner={isOwner}
              subscriptionConfig={subscriptionConfig}
              onOpenRecharge={!isCounterDevice ? () => setShowRenewScreen(true) : undefined}
              isCounterDevice={isCounterDevice}
              counterDeviceLabel={counterLink?.deviceLabel}
              onUnlinkCounterDevice={isCounterDevice ? handleUnlinkCounterDevice : undefined}
              keepAwake={keepAwake}
              onToggleKeepAwake={handleToggleKeepAwake}
              wakeLockSupported={wakeLockSupported}
              onRequestBatteryOptimization={async () => {
                await requestIgnoreBatteryOptimizations();
                window.setTimeout(() => {
                  void refreshNativeStatus();
                }, 600);
              }}
              onRefreshNativeStatus={refreshNativeStatus}
            />
          ) : resolvedNav === 'transactions' ? (
            <TransactionsView
              profile={effectiveProfile}
              payments={payments}
              loadingPayments={loadingPayments}
              readOnly={isCounterDevice}
              isNativeAndroid={nativeStatus.isNativeAndroid}
              smsSyncStatus={smsSyncStatus}
              onSyncTodaySms={syncTodayCreditSms}
              onRequestSmsPermission={handleRequestSmsPermission}
              onReplayPayment={handleReplayPayment}
              onUpdateNote={handleUpdateNote}
              onRefundPayment={handleRefundPayment}
              onDeletePayment={handleDeletePayment}
              onGoToSoundbox={() => setActiveNav('counter')}
            />
          ) : resolvedNav === 'owner' && isOwner ? (
            <OwnerAdminView
              ownerEmail={user.email || ''}
              config={subscriptionConfig}
              versionConfig={appVersionConfig}
              installedVersionCode={installedVersionCode}
              installedVersionName={installedVersionName}
            />
          ) : (
            <div className="space-y-6">
              <SettingsView
                profile={effectiveProfile}
                preferredVoiceURI={preferredVoiceURI}
                onChangePreferredVoiceURI={handleChangeVoiceURI}
                onSaveProfile={handleSaveProfile}
                isOwner={isOwner}
                subscriptionConfig={subscriptionConfig}
                onOpenRecharge={() => setShowRenewScreen(true)}
                installedVersionCode={installedVersionCode}
                installedVersionName={installedVersionName}
                linkedCounterDevices={linkedCounterDevices}
                onGeneratePairingCode={handleGeneratePairingCode}
                onCancelPairingCode={handleCancelPairingCode}
                onRevokeCounterDevice={handleRevokeCounterDevice}
                onLinkCounterPhone={handleLinkCounterPhone}
                nativeStatus={nativeStatus}
                onOpenNotificationAccess={handleOpenNotificationAccess}
                onRequestSmsPermission={handleRequestSmsPermission}
                onRemoveUpiId={handleRemoveUpiId}
                onSoftDeleteProfile={handleSoftDeleteProfile}
              />
              <div className="max-w-4xl lg:hidden pt-2">
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-100 cursor-pointer min-h-[44px]"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Sign out ({user.email})</span>
                </button>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Android Mobile Bottom Tab Bar (Thumb-Zone Navigation, 56px + safe-area inset) */}
      <nav
        aria-label="Mobile bottom navigation"
        className="fixed bottom-0 left-0 right-0 z-30 lg:hidden bg-white/95 backdrop-blur-md border-t border-slate-200 pb-[env(safe-area-inset-bottom)]"
      >
        <div
          className={`grid ${
            navItems.length === 4 ? 'grid-cols-4' : navItems.length === 2 ? 'grid-cols-2' : 'grid-cols-3'
          } h-14 max-w-lg mx-auto`}
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = resolvedNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                className={`flex flex-col items-center justify-center min-h-[44px] transition-colors cursor-pointer ${
                  active ? 'text-emerald-700 font-semibold' : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <Icon className="w-5 h-5 shrink-0" />
                <span className="text-[11px] leading-none mt-1">{item.mobileLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {showExpiryPopup && isInReminderWindow && (
        <ValidityExpiryModal
          profile={effectiveProfile}
          config={subscriptionConfig}
          onRechargeNow={() => {
            setShowExpiryPopup(false);
            setShowRenewScreen(true);
          }}
          onDismiss={() => setShowExpiryPopup(false)}
        />
      )}

      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  const nativeBridge = readNativeAuthBridgeParams();
  if (nativeBridge.active) {
    return (
      <ErrorBoundary>
        <NativeAuthBridgeView authState={nativeBridge.state} />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <ConsoleApp />
    </ErrorBoundary>
  );
}
