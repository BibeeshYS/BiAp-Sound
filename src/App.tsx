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
import {
  completeNewSellerRegistration,
  deletePayment,
  ensureMerchantProfile,
  markPaymentAnnounced,
  recordPayment,
  refundPayment,
  subscribeToMerchantProfile,
  subscribeToPayments,
  updateMerchantProfile,
  updatePaymentNote,
  type MerchantProfileUpdate,
} from './lib/merchantService';
import {
  voiceEngine,
  type ActiveVoiceState,
  type VoicePreferences,
} from './lib/voiceEngine';
import {
  addNativeAuthListener,
  addNativePaymentListener,
  addNativeSpeechFallbackListener,
  consumePendingNativeAuth,
  drainPendingNativePayments,
  getNativeAlertStatus,
  isNativeAndroidApp,
  openNativeGoogleAuth,
  openNotificationAccessSettings,
  requestNativeSmsPermission,
  showAppValidityNotification,
  syncNativeAlertConfig,
  testNativeBackgroundVoice,
  type NativeAlertStatus,
  type NativeAuthCallbackPayload,
  type NativeDetectedPayment,
  type NativeVoiceTestResult,
} from './lib/nativePaymentAlert';
import {
  submitRechargeRequest,
  subscribeToMyRechargeRequests,
  subscribeToSubscriptionConfig,
} from './lib/subscriptionService';
import {
  DEFAULT_SUBSCRIPTION_CONFIG,
  VALIDATION,
  canSellerRecharge,
  formatMoney,
  formatValidityDate,
  getRemainingValidityDays,
  hasActiveValidity,
  isFreeTrialPlan,
  isInExpiryReminderWindow,
  isOwnerEmail,
  type CreatePaymentInput,
  type MerchantProfile,
  type NavSection,
  type PaymentRecord,
  type PrepaidPlanCode,
  type RechargeRequest,
  type SubscriptionConfig,
  type VoiceLanguageCode,
} from './types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SignInView } from './components/SignInView';
import { SellerRegistrationView } from './components/SellerRegistrationView';
import { SoundboxView } from './components/SoundboxView';
import { TransactionsView } from './components/TransactionsView';
import { SettingsView } from './components/SettingsView';
import { PrepaidRechargeView } from './components/PrepaidRechargeView';
import { OwnerAdminView } from './components/OwnerAdminView';
import { ValidityExpiryModal } from './components/ValidityExpiryModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { NativeAuthBridgeView } from './components/NativeAuthBridgeView';

const NATIVE_AUTH_HOST = 'https://biapautoalert.ai.studio';
const NATIVE_AUTH_STATE_KEY = 'biapsound_native_auth_state';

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
  const [configLoaded, setConfigLoaded] = useState(false);
  const [myRechargeRequests, setMyRechargeRequests] = useState<RechargeRequest[]>([]);
  const [showRenewScreen, setShowRenewScreen] = useState(false);
  const [showExpiryPopup, setShowExpiryPopup] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [runtimeError, setRuntimeError] = useState<Error | null>(null);

  const [activeNav, setActiveNav] = useState<NavSection>('counter');
  const [incomingSharedSms, setIncomingSharedSms] = useState<string | null>(() =>
    readIncomingSharedSmsFromUrl()
  );

  const [speakerEnabled, setSpeakerEnabled] = useState<boolean>(true);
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
    enabled: true,
    allowUpiApps: true,
    allowBankSms: true,
    pendingCount: 0,
  }));

  const isOwner = isOwnerEmail(user?.email);
  const isValidityActive = hasActiveValidity(profile, nowMs);
  const remainingValidityDays = getRemainingValidityDays(
    profile?.subscriptionValidUntilMs ?? 0,
    nowMs
  );
  const isPrepaidLocked = Boolean(
    profile?.registrationComplete &&
      !isOwner &&
      subscriptionConfig.prepaidEnabled &&
      !isValidityActive
  );
  const isInReminderWindow = Boolean(
    profile?.registrationComplete &&
      !isOwner &&
      subscriptionConfig.prepaidEnabled &&
      isInExpiryReminderWindow(profile, nowMs)
  );
  const canRechargeNow = Boolean(
    profile?.registrationComplete &&
      !isOwner &&
      subscriptionConfig.prepaidEnabled &&
      canSellerRecharge(profile, nowMs)
  );
  const onFreeTrial = isFreeTrialPlan(profile);

  const announcedIdsRef = useRef<Set<string>>(new Set());
  const suppressWebVoiceRefsRef = useRef<Set<string>>(new Set());
  const paymentsRef = useRef<PaymentRecord[]>(payments);
  const speakerEnabledRef = useRef<boolean>(speakerEnabled);
  const profileRef = useRef<MerchantProfile | null>(profile);
  const voiceUriRef = useRef<string>(preferredVoiceURI);
  const isPrepaidLockedRef = useRef<boolean>(isPrepaidLocked);
  const expiryPopupShownForUidRef = useRef<string | null>(null);

  useEffect(() => {
    paymentsRef.current = payments;
  }, [payments]);

  useEffect(() => {
    speakerEnabledRef.current = speakerEnabled;
  }, [speakerEnabled]);

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  useEffect(() => {
    voiceUriRef.current = preferredVoiceURI;
  }, [preferredVoiceURI]);

  useEffect(() => {
    isPrepaidLockedRef.current = isPrepaidLocked;
    if (isPrepaidLocked) {
      voiceEngine.stop();
    }
  }, [isPrepaidLocked]);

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
        setProfile(null);
        setPayments([]);
        setLoadingPayments(true);
        setConfigLoaded(false);
        setMyRechargeRequests([]);
        setShowRenewScreen(false);
        setShowExpiryPopup(false);
        setActiveNav('counter');
        expiryPopupShownForUidRef.current = null;
        announcedIdsRef.current.clear();
        voiceEngine.stop();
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

  useEffect(() => {
    if (!authReady || !uid) return;

    let unsubProfile: (() => void) | undefined;
    let unsubPayments: (() => void) | undefined;
    let unsubConfig: (() => void) | undefined;
    let unsubMyRequests: (() => void) | undefined;
    let cancelled = false;

    const boot = async () => {
      try {
        const ensured = await ensureMerchantProfile(uid, displayName, userEmail);
        if (cancelled) return;
        setProfile(ensured);

        unsubConfig = subscribeToSubscriptionConfig(
          (nextCfg) => {
            setSubscriptionConfig(nextCfg);
            setConfigLoaded(true);
          },
          () => {
            setConfigLoaded(true);
          }
        );

        unsubMyRequests = subscribeToMyRechargeRequests(
          uid,
          (reqs) => {
            setMyRechargeRequests(reqs);
          },
          () => {
            // Keep existing requests on transient error
          }
        );

        unsubProfile = subscribeToMerchantProfile(
          uid,
          (nextProfile) => {
            if (nextProfile) setProfile(nextProfile);
          },
          (err) => setRuntimeError(err)
        );

        unsubPayments = subscribeToPayments(
          uid,
          (nextPayments, addedIds, isInitial) => {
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

              // Skip duplicate browser speech when Android background TTS already spoke it
              if (
                payment.referenceId &&
                suppressWebVoiceRefsRef.current.has(payment.referenceId)
              ) {
                suppressWebVoiceRefsRef.current.delete(payment.referenceId);
                return;
              }

              if (speakerEnabledRef.current) {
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
          },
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
      unsubPayments?.();
      unsubConfig?.();
      unsubMyRequests?.();
    };
  }, [authReady, uid, displayName, userEmail, buildVoicePrefs]);

  // Refresh Android NotificationListenerService status on load and when returning from Android Settings
  const refreshNativeStatus = useCallback(async () => {
    const next = await getNativeAlertStatus();
    setNativeStatus(next);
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
  // Automatically pauses native background alerts when seller prepaid validity is expired
  useEffect(() => {
    if (!profile) return;
    void syncNativeAlertConfig({
      enabled: speakerEnabled && !isPrepaidLocked,
      language: profile.language,
      voiceRate: profile.voiceRate,
      voiceVolume: profile.voiceVolume,
      minAlertAmount: profile.minAlertAmount,
      announcePayer: profile.announcePayer,
      announceMethod: profile.announceMethod,
      prepaidEnforced: Boolean(!isOwner && subscriptionConfig.prepaidEnabled && profile.registrationComplete),
      validUntilMs: profile.subscriptionValidUntilMs,
    });
  }, [profile, speakerEnabled, isPrepaidLocked, isOwner, subscriptionConfig.prepaidEnabled]);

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
        });
      } catch {
        suppressWebVoiceRefsRef.current.delete(cleanRef);
      }
    },
    [uid]
  );

  useEffect(() => {
    if (!uid || !profile?.registrationComplete || isPrepaidLocked) return;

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
  }, [uid, profile?.registrationComplete, isPrepaidLocked, ingestNativePayment, buildVoicePrefs]);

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
    await signOutMerchant();
  };

  const handleCompleteRegistration = async (data: {
    shopName: string;
    mobileNumber: string;
    upiId: string;
    language: VoiceLanguageCode;
  }) => {
    if (!uid) return;
    await completeNewSellerRegistration(uid, {
      shopName: data.shopName,
      mobileNumber: data.mobileNumber,
      upiId: data.upiId,
      language: data.language,
    });
  };

  const handleToggleSpeaker = () => {
    voiceEngine.unlockAudio();
    setSpeakerEnabled((prev) => {
      const next = !prev;
      if (!next) {
        voiceEngine.stop();
      } else {
        setMutedArrivalBanner(null);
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
      if (!uid) return;
      voiceEngine.unlockAudio();
      await recordPayment(uid, input);
    },
    [uid]
  );

  const handleReplayPayment = (payment: PaymentRecord) => {
    if (!profile) return;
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
      buildVoicePrefs(profile)
    );
  };

  const handleTestAlert = () => {
    if (!profile) return;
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
      buildVoicePrefs(profile)
    );
  };

  const handleQuickLanguageChange = async (lang: VoiceLanguageCode) => {
    if (!uid) return;
    await updateMerchantProfile(uid, { language: lang });
  };

  const handleSaveProfile = async (updates: MerchantProfileUpdate) => {
    if (!uid) return;
    await updateMerchantProfile(uid, updates);
  };

  const handleUpdateNote = async (paymentId: string, note: string) => {
    if (!uid) return;
    await updatePaymentNote(uid, paymentId, note);
  };

  const handleRefundPayment = async (paymentId: string) => {
    if (!uid) return;
    await refundPayment(uid, paymentId);
  };

  const handleDeletePayment = async (paymentId: string) => {
    if (!uid) return;
    await deletePayment(uid, paymentId);
  };

  const handleClearSharedSms = useCallback(() => {
    setIncomingSharedSms(null);
  }, []);

  const handleOpenNotificationAccess = useCallback(async () => {
    await openNotificationAccessSettings();
  }, []);

  const handleRequestSmsPermission = useCallback(async () => {
    await requestNativeSmsPermission();
    await refreshNativeStatus();
  }, [refreshNativeStatus]);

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

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <p className="text-sm font-medium text-slate-500">Loading BiAp Sound...</p>
      </div>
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

  if (!profile || !configLoaded) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <p className="text-sm font-medium text-slate-500">Loading your UPI account...</p>
      </div>
    );
  }

  if (!profile.registrationComplete) {
    return (
      <>
        <SellerRegistrationView
          profile={profile}
          userEmail={user.email}
          nativeStatus={nativeStatus}
          onOpenNotificationAccess={handleOpenNotificationAccess}
          onRequestSmsPermission={handleRequestSmsPermission}
          onCompleteRegistration={handleCompleteRegistration}
          onSignOut={handleSignOut}
        />
        <OfflineIndicator />
      </>
    );
  }

  if (isPrepaidLocked) {
    return (
      <>
        <PrepaidRechargeView
          mode="locked"
          profile={profile}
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
          profile={profile}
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

  const navItems = isOwner
    ? [
        ...BASE_NAV_ITEMS,
        { id: 'owner' as NavSection, label: 'Owner Panel', mobileLabel: 'Owner', icon: ShieldCheck },
      ]
    : BASE_NAV_ITEMS;

  const resolvedNav: NavSection = activeNav === 'owner' && !isOwner ? 'counter' : activeNav;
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
              {profile.shopName}
            </p>
            <p className="font-mono text-xs text-slate-500 truncate mt-0.5">
              {profile.upiId}
            </p>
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
                    {onFreeTrial ? 'Trial · ' : ''}
                    {remainingValidityDays}d left (till {formatValidityDate(profile.subscriptionValidUntilMs)})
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
              {profile.shopName}
            </span>
            <span className="text-slate-300 hidden lg:inline" aria-hidden="true">/</span>
            <h1 className="font-semibold text-slate-900 truncate text-sm lg:text-base">
              {currentNavMeta.label}
            </h1>
          </div>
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
                {onFreeTrial ? `Trial · ${remainingValidityDays}d left` : `${remainingValidityDays}d left`}
              </span>
            )
          )}
        </header>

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
                ({formatValidityDate(profile.subscriptionValidUntilMs)}).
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
                  handleReplayPayment(mutedArrivalBanner);
                  if (uid && !mutedArrivalBanner.announced && mutedArrivalBanner.status === 'received') {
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
              profile={profile}
              payments={payments}
              loadingPayments={loadingPayments}
              speakerEnabled={speakerEnabled}
              voiceState={voiceState}
              incomingSharedSms={incomingSharedSms}
              nativeStatus={nativeStatus}
              onClearSharedSms={handleClearSharedSms}
              onOpenNotificationAccess={handleOpenNotificationAccess}
              onRequestSmsPermission={handleRequestSmsPermission}
              onToggleNativeSource={handleToggleNativeSource}
              onTestNativeVoice={handleTestNativeVoice}
              onToggleSpeaker={handleToggleSpeaker}
              onQuickLanguageChange={handleQuickLanguageChange}
              onRecordPayment={handleRecordPayment}
              onReplayPayment={handleReplayPayment}
              onTestAlert={handleTestAlert}
              onStopAudio={() => voiceEngine.stop()}
              onOpenTransactions={() => setActiveNav('transactions')}
            />
          ) : resolvedNav === 'transactions' ? (
            <TransactionsView
              profile={profile}
              payments={payments}
              loadingPayments={loadingPayments}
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
            />
          ) : (
            <div className="space-y-6">
              <SettingsView
                profile={profile}
                preferredVoiceURI={preferredVoiceURI}
                onChangePreferredVoiceURI={handleChangeVoiceURI}
                onSaveProfile={handleSaveProfile}
                isOwner={isOwner}
                subscriptionConfig={subscriptionConfig}
                onOpenRecharge={() => setShowRenewScreen(true)}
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
          className={`grid ${isOwner ? 'grid-cols-4' : 'grid-cols-3'} h-14 max-w-lg mx-auto`}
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
          profile={profile}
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
