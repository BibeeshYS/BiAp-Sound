import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Volume2,
  ArrowRight,
  ArrowLeft,
  LogOut,
  CheckCircle2,
  AlertCircle,
  ClipboardPaste,
  ShieldCheck,
  Settings,
  ExternalLink,
  Smartphone,
  Link2,
} from 'lucide-react';
import {
  VALIDATION,
  VOICE_LANGUAGES,
  type MerchantProfile,
  type SimSlotFilter,
  type VoiceLanguageCode,
} from '../types';
import { voiceEngine } from '../lib/voiceEngine';
import { checkUpiIdAvailability } from '../lib/merchantService';
import { matchesAccountLast4, verifyReceivedSms } from '../lib/upiSmsParser';
import {
  addNativePaymentListener,
  drainPendingNativePayments,
  isNativeAndroidApp,
  openNativeExternalUrl,
  pickSimPhoneNumber,
  syncNativeAlertConfig,
  type NativeAlertStatus,
  type NativeDetectedPayment,
} from '../lib/nativePaymentAlert';

interface SellerRegistrationViewProps {
  profile: MerchantProfile;
  userEmail?: string | null;
  nativeStatus: NativeAlertStatus;
  revokedNotice?: string | null;
  onOpenNotificationAccess: () => Promise<void>;
  onRequestSmsPermission: () => Promise<void>;
  onCompleteRegistration: (data: {
    shopName: string;
    mobileNumber: string;
    upiId: string;
    language: VoiceLanguageCode;
    simSlotFilter: SimSlotFilter;
    accountLast4: string;
  }) => Promise<void>;
  onLinkCounterPhone: (code: string, deviceLabel: string) => Promise<void>;
  onSignOut: () => Promise<void>;
}

const UPI_HANDLES = ['@ybl', '@okaxis', '@okhdfcbank', '@paytm', '@upi'] as const;

function createVerifyCode(): string {
  return String(1000 + Math.floor(Math.random() * 9000));
}

export function SellerRegistrationView({
  profile,
  userEmail,
  nativeStatus,
  revokedNotice,
  onOpenNotificationAccess,
  onRequestSmsPermission,
  onCompleteRegistration,
  onLinkCounterPhone,
  onSignOut,
}: SellerRegistrationViewProps) {
  const [setupMode, setSetupMode] = useState<'owner' | 'counter'>('owner');
  const [step, setStep] = useState<'details' | 'verify'>('details');
  const [mobileNumber, setMobileNumber] = useState(profile.mobileNumber || '');
  const [upiId, setUpiId] = useState((profile.upiId || '').toLowerCase());
  const [simSlotFilter, setSimSlotFilter] = useState<SimSlotFilter>(
    profile.simSlotFilter === 'sim2' ? 'sim2' : 'sim1'
  );
  const isSingleSimPhone = nativeStatus.activeSimCount === 1;
  const isAccountLast4Required = !isSingleSimPhone;
  const [accountLast4, setAccountLast4] = useState(profile.accountLast4 || '');
  const [shopName, setShopName] = useState(profile.shopName || '');
  const [language, setLanguage] = useState<VoiceLanguageCode>(profile.language || 'en-IN');

  const [pairingCode, setPairingCode] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('Shop Counter Phone');
  const [checkingUpi, setCheckingUpi] = useState(false);
  const [linkingCounter, setLinkingCounter] = useState(false);

  const [verifyCode] = useState<string>(() => createVerifyCode());
  const [qrPreviewUrl, setQrPreviewUrl] = useState<string>('');
  const [verifyQrUrl, setVerifyQrUrl] = useState<string>('');

  const [smsText, setSmsText] = useState<string>('');
  const [verifiedInfo, setVerifiedInfo] = useState<{
    provider: string;
    referenceId: string;
    sourceLabel: string;
  } | null>(null);
  const [pickingSim, setPickingSim] = useState(false);
  const [simPickedNote, setSimPickedNote] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isAndroidPickerAvailable = nativeStatus.isNativeAndroid || isNativeAndroidApp();

  const normalizedMobile = useMemo(() => {
    const trimmed = mobileNumber.trim();
    if (!trimmed) return '';
    const hasPlus = trimmed.startsWith('+');
    const digits = trimmed.replace(/\D/g, '').slice(0, 15);
    return hasPlus ? `+${digits}` : digits;
  }, [mobileNumber]);

  const isMobileValid =
    normalizedMobile.length >= 10 && VALIDATION.MOBILE_REGEX.test(normalizedMobile);

  const trimmedUpi = upiId.trim().toLowerCase();
  const isUpiValid = trimmedUpi.length > 0 && VALIDATION.UPI_ID_REGEX.test(trimmedUpi);
  const cleanAccountLast4 = accountLast4.replace(/\D/g, '').slice(0, 4);
  const isAccountLast4Valid = isAccountLast4Required
    ? cleanAccountLast4.length === 4
    : cleanAccountLast4 === '' || cleanAccountLast4.length === 4;
  const resolvedShopName = shopName.trim() || trimmedUpi.split('@')[0] || 'My Shop';

  // Standard shop UPI QR preview for Step 1
  useEffect(() => {
    let cancelled = false;
    if (!isUpiValid) {
      setQrPreviewUrl('');
      return;
    }
    const params = new URLSearchParams({
      pa: trimmedUpi,
      pn: resolvedShopName,
      cu: 'INR',
    });
    QRCode.toDataURL(`upi://pay?${params.toString()}`, {
      width: 260,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (!cancelled) setQrPreviewUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrPreviewUrl('');
      });

    return () => {
      cancelled = true;
    };
  }, [isUpiValid, trimmedUpi, resolvedShopName]);

  // Fixed ₹1.00 Live Verification UPI URI for Step 2
  const verifyUpiUri = useMemo(() => {
    if (!isUpiValid) return '';
    const params = new URLSearchParams({
      pa: trimmedUpi,
      pn: resolvedShopName,
      am: '1.00',
      cu: 'INR',
      tn: `BiApVerify-${verifyCode}`,
    });
    return `upi://pay?${params.toString()}`;
  }, [isUpiValid, trimmedUpi, resolvedShopName, verifyCode]);

  useEffect(() => {
    let cancelled = false;
    if (step !== 'verify' || !verifyUpiUri) {
      setVerifyQrUrl('');
      return;
    }
    QRCode.toDataURL(verifyUpiUri, {
      width: 300,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (!cancelled) setVerifyQrUrl(url);
      })
      .catch(() => {
        if (!cancelled) setVerifyQrUrl('');
      });

    return () => {
      cancelled = true;
    };
  }, [step, verifyUpiUri]);

  const submittingRef = useRef(false);
  const [launchingVerifyUpi, setLaunchingVerifyUpi] = useState(false);

  const handleOpenVerifyUpiApp = async () => {
    if (!verifyUpiUri) return;
    setLaunchingVerifyUpi(true);
    setError(null);
    try {
      const opened = await openNativeExternalUrl(verifyUpiUri);
      if (!opened) {
        setError('No UPI app could be opened automatically. Please scan the ₹1 QR code from another phone or UPI app.');
      }
    } catch {
      setError('No UPI app could be opened automatically. Please scan the ₹1 QR code from another phone or UPI app.');
    } finally {
      setLaunchingVerifyUpi(false);
    }
  };

  const finalizeRegistration = useCallback(
    async (
      provider: string,
      referenceId: string,
      sourceLabel: string,
      alreadySpoken: boolean
    ) => {
      if (submittingRef.current) return;
      submittingRef.current = true;
      setError(null);
      setVerifiedInfo({ provider, referenceId, sourceLabel });
      setSubmitting(true);

      if (!alreadySpoken) {
        voiceEngine.unlockAudio();
        voiceEngine.speakImmediate(
          {
            id: `verify-1rs-${verifyCode}`,
            amount: 1,
            currency: 'INR',
            method: 'upi',
            provider: provider || 'UPI',
            payerName: '',
          },
          {
            language,
            voiceRate: 1.0,
            voiceVolume: 1.0,
            chimeStyle: 'classic',
            announcePayer: false,
            announceMethod: true,
          }
        );
      }

      try {
        await onCompleteRegistration({
          shopName: resolvedShopName,
          mobileNumber: normalizedMobile,
          upiId: trimmedUpi,
          language,
          simSlotFilter,
          accountLast4: cleanAccountLast4,
        });
      } catch (err) {
        submittingRef.current = false;
        setVerifiedInfo(null);
        setError(err instanceof Error ? err.message : 'Unable to save verified registration.');
      } finally {
        setSubmitting(false);
      }
    },
    [
      verifyCode,
      language,
      onCompleteRegistration,
      resolvedShopName,
      normalizedMobile,
      trimmedUpi,
      simSlotFilter,
      cleanAccountLast4,
    ]
  );

  // Listen for live ₹1 credit notification in Android APK during Step 2
  useEffect(() => {
    if (setupMode !== 'owner' || step !== 'verify' || verifiedInfo) {
      if (!verifiedInfo) {
        void syncNativeAlertConfig({ enabled: false });
      }
      return;
    }

    void syncNativeAlertConfig({
      enabled: true,
      language,
      minAlertAmount: 1,
      allowUpiApps: true,
      allowBankSms: true,
      simSlotFilter,
      accountLast4: cleanAccountLast4,
    });

    const handleNativeDetected = (item: NativeDetectedPayment) => {
      if (Math.abs(item.amount - 1) > 0.01) return;
      const sourceLabel =
        item.sourceType === 'bank_sms'
          ? 'Auto-verified via Bank SMS notification'
          : `Auto-verified via ${item.provider || 'UPI'} notification`;
      void finalizeRegistration(
        item.provider || 'UPI',
        item.referenceId || `VER${verifyCode}`,
        sourceLabel,
        Boolean(item.alreadySpoken)
      );
    };

    const checkPending = async () => {
      const pending = await drainPendingNativePayments();
      const match = pending.find((p) => Math.abs(p.amount - 1) <= 0.01);
      if (match) {
        handleNativeDetected(match);
      }
    };

    void checkPending();
    const removeListener = addNativePaymentListener(handleNativeDetected);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void checkPending();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      removeListener();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [
    setupMode,
    step,
    verifiedInfo,
    language,
    simSlotFilter,
    cleanAccountLast4,
    verifyCode,
    finalizeRegistration,
  ]);

  const smsVerification = useMemo(() => {
    if (!smsText.trim()) return null;
    const result = verifyReceivedSms(smsText, new Set());
    if (result.status === 'rejected') return result;
    if (Math.abs(result.payment.amount - 1) > 0.01) {
      return {
        status: 'rejected' as const,
        reason: `This SMS is for ₹${result.payment.amount}, not the ₹1 verification payment.`,
      };
    }
    const acctCheck = matchesAccountLast4(smsText, cleanAccountLast4);
    if (!acctCheck.ok) {
      return {
        status: 'rejected' as const,
        reason: `Account mismatch — SMS is for A/c ••${acctCheck.foundSuffix}, not ••${cleanAccountLast4}.`,
      };
    }
    return result;
  }, [smsText, cleanAccountLast4]);

  const handlePickSimNumber = async () => {
    setError(null);
    setSimPickedNote(null);
    setPickingSim(true);
    try {
      const result = await pickSimPhoneNumber();
      if (!result.cancelled && result.phoneNumber) {
        setMobileNumber(result.phoneNumber);
        setSimPickedNote('Selected from your phone SIM');
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to read SIM phone number. Ensure an active SIM is inserted and tap Pick SIM again.'
      );
    } finally {
      setPickingSim(false);
    }
  };

  const handleApplyHandle = (handle: string) => {
    const existingBase = upiId.split('@')[0].trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
    const mobileDigits = mobileNumber.replace(/\D/g, '').slice(-10);
    const base = existingBase || mobileDigits || 'myshop';
    setUpiId(`${base}${handle.toLowerCase()}`);
  };

  const handleTestVoice = () => {
    voiceEngine.unlockAudio();
    voiceEngine.speakImmediate(
      {
        id: 'reg-voice-test',
        amount: 250,
        currency: 'INR',
        method: 'upi',
        provider: 'UPI',
        payerName: 'Rohan',
      },
      {
        language,
        voiceRate: 1.0,
        voiceVolume: 1.0,
        chimeStyle: 'classic',
        announcePayer: true,
        announceMethod: true,
      }
    );
  };

  const handleProceedToVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!isMobileValid) {
      setError(
        isAndroidPickerAvailable
          ? 'Tap Pick SIM to select your mobile number from your phone SIM.'
          : 'Enter a valid 10-digit mobile number (e.g. 9876543210 or +919876543210).'
      );
      return;
    }

    if (!isUpiValid) {
      setError('Enter a valid UPI ID such as yourshop@okaxis or 9876543210@ybl.');
      return;
    }

    if (!isAccountLast4Valid) {
      setError(
        isAccountLast4Required
          ? 'Enter the last 4 digits of your bank account number for your dual-SIM phone.'
          : 'Enter all 4 digits of your bank account number, or leave it blank.'
      );
      return;
    }

    setCheckingUpi(true);
    try {
      const availability = await checkUpiIdAvailability(trimmedUpi, profile.ownerId);
      if (!availability.available) {
        setError(
          'This UPI ID is already registered to another shop account. To use this phone as a shop counter speaker, switch to "Link as Counter Phone" above and enter the 6-digit pairing code from the shop owner.'
        );
        return;
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to verify UPI ID availability. Please try again.'
      );
      return;
    } finally {
      setCheckingUpi(false);
    }

    voiceEngine.unlockAudio();
    setSmsText('');
    setVerifiedInfo(null);
    setStep('verify');
  };

  const handleSubmitCounterLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanCode = pairingCode.replace(/\D/g, '').slice(0, 6);
    if (!VALIDATION.PAIRING_CODE_REGEX.test(cleanCode)) {
      setError('Enter the 6-digit pairing code generated on the shop owner’s phone.');
      return;
    }
    setLinkingCounter(true);
    try {
      voiceEngine.unlockAudio();
      await onLinkCounterPhone(cleanCode, deviceLabel.trim() || 'Shop Counter Phone');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to link counter phone.');
    } finally {
      setLinkingCounter(false);
    }
  };

  const verifyManualSms = async (raw: string) => {
    setError(null);
    const result = verifyReceivedSms(raw, new Set());
    if (result.status === 'rejected') {
      setError(result.reason);
      return;
    }
    if (Math.abs(result.payment.amount - 1) > 0.01) {
      setError(`Expected a ₹1 credit SMS, but this message shows ₹${result.payment.amount}.`);
      return;
    }
    const acctCheck = matchesAccountLast4(raw, cleanAccountLast4);
    if (!acctCheck.ok) {
      setError(
        `Account mismatch — this SMS is for A/c ••${acctCheck.foundSuffix}, not your entered account ••${cleanAccountLast4}.`
      );
      return;
    }

    await finalizeRegistration(
      result.payment.provider,
      result.payment.referenceId || `VER${verifyCode}`,
      'Verified from ₹1 bank credit SMS',
      false
    );
  };

  const handlePasteSms = async () => {
    setError(null);
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip || !clip.trim()) {
        setError('Clipboard is empty. Copy the ₹1 credit SMS first, then tap again.');
        return;
      }
      setSmsText(clip);
      await verifyManualSms(clip);
    } catch {
      setError('Paste the ₹1 credit SMS into the text box below and tap Verify ₹1 SMS.');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="w-full border-b border-slate-200 bg-white">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 shrink-0">
            <img
              src="/biap-logo.png"
              alt="BiAp Sound logo"
              referrerPolicy="no-referrer"
              className="w-7 h-7 rounded-lg object-cover shrink-0"
            />
            <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
              BiAp Sound
            </span>
          </div>
          <span className="hidden sm:inline text-xs text-slate-500 truncate">
            {userEmail}
          </span>
          <button
            type="button"
            onClick={() => void onSignOut()}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer min-h-[40px]"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 pt-8 pb-[calc(2.5rem+env(safe-area-inset-bottom))] lg:py-12">
        {revokedNotice && (
          <div
            role="status"
            className="mb-6 flex items-start gap-2.5 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900"
          >
            <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <span>{revokedNotice}</span>
          </div>
        )}

        {step === 'details' && (
          <div className="mb-6 flex flex-wrap items-center gap-2 border-b border-slate-200 pb-4">
            <button
              type="button"
              onClick={() => {
                setSetupMode('owner');
                setError(null);
              }}
              className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer min-h-[44px] ${
                setupMode === 'owner'
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <Smartphone className="w-4 h-4 shrink-0" />
              <span>Register Shop (Owner Phone)</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSetupMode('counter');
                setError(null);
              }}
              className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer min-h-[44px] ${
                setupMode === 'counter'
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <Link2 className="w-4 h-4 shrink-0" />
              <span>Link as Counter Phone</span>
            </button>
          </div>
        )}

        {setupMode === 'counter' && step === 'details' ? (
          <div className="max-w-xl bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-5">
            <div>
              <p className="text-xs font-semibold text-emerald-700 mb-1.5">
                Counter Speaker Mode · No Bank SIM Needed
              </p>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 mb-2">
                Link this phone to your shop
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                Ask the shop owner to open <strong>BiAp Sound → Settings → Linked Counter Phones</strong> and tap <strong>Generate 6-Digit Code</strong>. Once linked, this phone shares the shop&apos;s UPI QR, live voice alerts, and subscription validity.
              </p>
            </div>

            <form onSubmit={(e) => void handleSubmitCounterLink(e)} className="space-y-4">
              <div>
                <label
                  htmlFor="counter-pairing-code"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  6-Digit Owner Pairing Code
                </label>
                <input
                  id="counter-pairing-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  maxLength={6}
                  value={pairingCode}
                  onChange={(e) => setPairingCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                  className="w-full px-4 py-3 font-mono text-2xl tracking-[0.35em] text-center font-bold text-slate-900 bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-emerald-600 min-h-[54px]"
                />
                <p className="text-xs text-slate-500 mt-1.5">
                  One-time code valid for 5 minutes. The shop owner can unlink this device anytime.
                </p>
              </div>

              <div>
                <label
                  htmlFor="counter-device-label"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Counter Device Name
                </label>
                <input
                  id="counter-device-label"
                  type="text"
                  required
                  maxLength={VALIDATION.DEVICE_LABEL_MAX}
                  value={deviceLabel}
                  onChange={(e) => setDeviceLabel(e.target.value)}
                  placeholder="e.g. Main Counter Phone or Billing Desk"
                  className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600 min-h-[44px]"
                />
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 leading-relaxed"
                >
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={linkingCounter || pairingCode.length !== 6}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 disabled:opacity-60 transition-colors cursor-pointer min-h-[48px]"
              >
                <Link2 className="w-4 h-4 shrink-0" />
                <span>{linkingCounter ? 'Linking Counter Phone...' : 'Link Counter Phone & Start Speaker'}</span>
              </button>
            </form>
          </div>
        ) : (
        <>
        {/* Clean 2-step indicator (unboxed text, zero pills) */}
        <div className="flex items-center gap-2.5 text-xs text-slate-500 mb-6">
          <span className={step === 'details' ? 'font-semibold text-slate-900' : 'text-emerald-700 font-medium'}>
            01. Mobile &amp; UPI ID
          </span>
          <span aria-hidden="true">/</span>
          <span className={step === 'verify' ? 'font-semibold text-slate-900' : 'text-slate-400'}>
            02. Live ₹1 QR Verification
          </span>
        </div>

        {step === 'details' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-stretch">
            <section className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 flex flex-col justify-between">
              <div>
                <p className="text-xs font-semibold text-emerald-700 mb-1.5">
                  Step 1 of 2 · Includes 15-Day Free Trial
                </p>
                <h1 className="text-2xl font-bold tracking-tight text-slate-900 mb-2">
                  Register your Mobile Number &amp; UPI ID
                </h1>
                <p className="text-sm text-slate-600 leading-relaxed mb-6">
                  Complete verification with a live ₹1 QR check to activate your <strong>15-day free trial</strong> of instant UPI voice alerts.
                </p>

                <form onSubmit={(e) => void handleProceedToVerify(e)} className="space-y-4">
                  <div>
                    <label htmlFor="reg-mobile" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Mobile Number
                    </label>
                    <div className="flex items-stretch gap-2">
                      <input
                        id="reg-mobile"
                        type="tel"
                        inputMode={isAndroidPickerAvailable ? 'none' : 'tel'}
                        required
                        readOnly={isAndroidPickerAvailable}
                        maxLength={VALIDATION.MOBILE_MAX}
                        value={mobileNumber}
                        onClick={() => {
                          if (isAndroidPickerAvailable && !pickingSim) {
                            void handlePickSimNumber();
                          }
                        }}
                        onChange={(e) => {
                          if (isAndroidPickerAvailable) return;
                          setMobileNumber(e.target.value);
                          setSimPickedNote(null);
                        }}
                        placeholder={
                          isAndroidPickerAvailable
                            ? 'Tap Pick SIM to select your mobile number'
                            : 'e.g. 9876543210 or +919876543210'
                        }
                        className={`flex-1 min-w-0 px-3.5 py-3 font-mono text-base text-slate-900 border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600 ${
                          isAndroidPickerAvailable
                            ? 'bg-slate-100 cursor-pointer select-none'
                            : 'bg-slate-50 focus:bg-white'
                        }`}
                      />
                      {isAndroidPickerAvailable && (
                        <button
                          type="button"
                          disabled={pickingSim}
                          onClick={() => void handlePickSimNumber()}
                          className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 rounded-xl hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-[48px]"
                        >
                          <Smartphone className="w-4 h-4 text-emerald-400 shrink-0" />
                          <span>
                            {pickingSim
                              ? 'Loading...'
                              : isMobileValid
                                ? 'Change SIM'
                                : 'Pick SIM'}
                          </span>
                        </button>
                      )}
                    </div>
                    {simPickedNote ? (
                      <p className="text-xs text-emerald-700 font-medium mt-1.5">
                        {simPickedNote}
                      </p>
                    ) : isAndroidPickerAvailable ? (
                      <p className="text-xs text-slate-500 mt-1.5">
                        Selected directly from your phone&apos;s SIM card. Manual typing is disabled.
                      </p>
                    ) : null}
                  </div>

                  <div>
                    <label htmlFor="reg-upi" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Your UPI ID
                    </label>
                    <input
                      id="reg-upi"
                      type="text"
                      required
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      maxLength={VALIDATION.UPI_ID_MAX}
                      value={upiId}
                      onChange={(e) => setUpiId(e.target.value.toLowerCase())}
                      placeholder="e.g. 9876543210@ybl or myshop@okaxis"
                      className="w-full px-3.5 py-3 font-mono text-base lowercase text-slate-900 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-emerald-600"
                    />
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      {UPI_HANDLES.map((handle) => (
                        <button
                          key={handle}
                          type="button"
                          onClick={() => handleApplyHandle(handle)}
                          className="px-2.5 py-1.5 text-xs font-mono text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors cursor-pointer min-h-[34px]"
                        >
                          {handle}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                    <div>
                      <span className="block text-xs font-medium text-slate-700 mb-1.5">
                        SIM Slot for Bank SMS
                      </span>
                      {isSingleSimPhone ? (
                        <div className="px-3.5 py-2.5 text-xs font-semibold text-slate-800 bg-slate-100 border border-slate-200 rounded-xl min-h-[44px] flex items-center">
                          SIM 1 (Single-SIM phone)
                        </div>
                      ) : (
                        <div
                          role="radiogroup"
                          aria-label="SIM slot for bank credit SMS"
                          className="grid grid-cols-2 gap-1.5"
                        >
                          {(
                            [
                              { id: 'sim1', label: 'SIM 1' },
                              { id: 'sim2', label: 'SIM 2' },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              role="radio"
                              aria-checked={simSlotFilter === opt.id}
                              onClick={() => setSimSlotFilter(opt.id)}
                              className={`px-2 py-2.5 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap cursor-pointer min-h-[44px] ${
                                simSlotFilter === opt.id
                                  ? 'bg-slate-900 text-white border-slate-900'
                                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="reg-account-last4"
                        className="block text-xs font-medium text-slate-700 mb-1.5"
                      >
                        {isAccountLast4Required
                          ? 'Bank A/c Last 4 Digits *'
                          : 'Bank A/c Last 4 Digits (optional)'}
                      </label>
                      <input
                        id="reg-account-last4"
                        type="text"
                        inputMode="numeric"
                        maxLength={4}
                        aria-required={isAccountLast4Required}
                        value={accountLast4}
                        onChange={(e) =>
                          setAccountLast4(e.target.value.replace(/\D/g, '').slice(0, 4))
                        }
                        placeholder="e.g. 4821"
                        className="w-full px-3.5 py-2.5 font-mono tabular-nums tracking-[0.2em] text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600 min-h-[44px]"
                      />
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-500 -mt-2 leading-relaxed">
                    {isSingleSimPhone
                      ? 'Single-SIM phone detected — using SIM 1 automatically. Add bank account last 4 digits if needed.'
                      : 'Each UPI ID maps to one SIM slot (SIM 1 or SIM 2). Bank account last 4 digits are required on dual-SIM phones to ignore SMS from another bank account.'}
                  </p>

                  <div>
                    <label htmlFor="reg-shop-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Shop Name (shown on QR)
                    </label>
                    <input
                      id="reg-shop-name"
                      type="text"
                      maxLength={VALIDATION.SHOP_NAME_MAX}
                      value={shopName}
                      onChange={(e) => setShopName(e.target.value)}
                      placeholder="e.g. Lakshmi Stores"
                      className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label htmlFor="reg-lang" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Voice Alert Language
                    </label>
                    <div className="flex items-center gap-2.5">
                      <select
                        id="reg-lang"
                        value={language}
                        onChange={(e) => setLanguage(e.target.value as VoiceLanguageCode)}
                        className="flex-1 px-3.5 py-2.5 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600 min-h-[44px]"
                      >
                        {VOICE_LANGUAGES.map((l) => (
                          <option key={l.code} value={l.code}>
                            {l.label} ({l.nativeLabel})
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={handleTestVoice}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold text-slate-800 bg-slate-100 rounded-xl hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-[44px]"
                      >
                        <Volume2 className="w-4 h-4 text-emerald-600" />
                        <span>Test</span>
                      </button>
                    </div>
                  </div>

                  {error && (
                    <p className="text-xs text-red-700" role="alert">
                      {error}
                    </p>
                  )}

                  <div className="pt-2">
                    <button
                      type="submit"
                      disabled={checkingUpi}
                      className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer min-h-[48px]"
                    >
                      <span>{checkingUpi ? 'Checking UPI ID...' : 'Verify UPI ID with ₹1 QR'}</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                </form>
              </div>
            </section>

            <section className="lg:col-span-5 bg-slate-900 text-white rounded-2xl border border-slate-800 p-6 sm:p-7 flex flex-col items-center justify-center text-center">
              <p className="text-xs font-medium text-emerald-400 mb-1">Your Scannable UPI QR</p>
              <h2 className="text-lg font-bold text-white mb-5 truncate max-w-full">
                {shopName.trim() || 'Your Shop'}
              </h2>

              {qrPreviewUrl ? (
                <div className="bg-white p-3.5 rounded-2xl">
                  <img
                    src={qrPreviewUrl}
                    alt="Preview of seller UPI QR code"
                    referrerPolicy="no-referrer"
                    className="w-48 h-48 block"
                  />
                </div>
              ) : (
                <div className="w-52 h-52 bg-slate-800/80 border border-slate-700 rounded-2xl flex flex-col items-center justify-center p-5">
                  <p className="text-sm font-medium text-slate-200 mb-1">Type your UPI ID</p>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Your buyer QR code appears here automatically.
                  </p>
                </div>
              )}

              <p className="font-mono text-xs text-slate-300 mt-4">
                {isUpiValid ? trimmedUpi : 'yourname@upi'}
              </p>
              {isMobileValid && (
                <p className="font-mono text-xs text-slate-400 mt-1">
                  {normalizedMobile}
                </p>
              )}
              <p className="font-mono text-[11px] text-emerald-300 mt-1.5">
                {[
                  simSlotFilter === 'sim2' ? 'SIM 2' : 'SIM 1',
                  cleanAccountLast4.length === 4 ? `A/c ••${cleanAccountLast4}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </section>
          </div>
        ) : (
          /* Step 2: Live ₹1 QR Verification */
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-stretch">
            {/* Left: Live ₹1 QR Code Card */}
            <section className="lg:col-span-5 bg-slate-900 text-white rounded-2xl border border-slate-800 p-6 sm:p-7 flex flex-col items-center justify-between text-center">
              <div className="w-full">
                <p className="text-xs font-medium text-emerald-400 mb-1">
                  Live ₹1 Verification QR
                </p>
                <h2 className="text-xl font-bold text-white mb-1 truncate">
                  {resolvedShopName}
                </h2>
                <p className="font-mono text-xs text-slate-300 mb-5 break-all">
                  {trimmedUpi}
                </p>
              </div>

              <div className="bg-white p-4 rounded-2xl">
                {verifyQrUrl ? (
                  <img
                    src={verifyQrUrl}
                    alt={`Live ₹1 verification QR code for ${trimmedUpi}`}
                    referrerPolicy="no-referrer"
                    className="w-52 h-52 block"
                  />
                ) : (
                  <div className="w-52 h-52 flex items-center justify-center text-xs text-slate-500">
                    Generating ₹1 QR...
                  </div>
                )}
              </div>

              <div className="w-full mt-5 space-y-3">
                <div className="flex items-center justify-center gap-3 text-xs text-slate-300 font-mono tabular-nums">
                  <span>Amount: ₹1.00</span>
                  <span aria-hidden="true">·</span>
                  <span>Ref: {verifyCode}</span>
                </div>

                {isNativeAndroidApp() ? (
                  <button
                    type="button"
                    disabled={launchingVerifyUpi}
                    onClick={() => void handleOpenVerifyUpiApp()}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-slate-950 bg-emerald-400 rounded-xl hover:bg-emerald-300 disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer min-h-[46px]"
                  >
                    <ExternalLink className="w-4 h-4 shrink-0" />
                    <span>{launchingVerifyUpi ? 'Opening UPI App...' : 'Open UPI App to Pay ₹1'}</span>
                  </button>
                ) : (
                  <a
                    href={verifyUpiUri}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-slate-950 bg-emerald-400 rounded-xl hover:bg-emerald-300 transition-colors whitespace-nowrap min-h-[46px]"
                  >
                    <ExternalLink className="w-4 h-4 shrink-0" />
                    <span>Open UPI App to Pay ₹1</span>
                  </a>
                )}

                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Scan from another phone or a second UPI app. Confirm your bank-registered name appears before paying ₹1 into your own account.
                </p>
              </div>
            </section>

            {/* Right: Live Verification Status & SMS Fallback */}
            <section className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 flex flex-col justify-between space-y-6">
              <div className="space-y-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-emerald-700 mb-1">Step 2 of 2</p>
                    <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                      Confirm ₹1 Received
                    </h1>
                    <p className="text-sm text-slate-600 mt-1 leading-relaxed">
                      Once ₹1 lands in <span className="font-mono text-slate-900">{trimmedUpi}</span>, BiAp Sound verifies your UPI ID and activates voice alerts.
                    </p>
                  </div>
                  <ShieldCheck className="w-6 h-6 text-emerald-600 shrink-0 mt-1" />
                </div>

                {verifiedInfo ? (
                  <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-1.5">
                    <div className="flex items-center gap-2 text-sm font-semibold text-emerald-900">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                      <span>₹1.00 Received — UPI ID Verified</span>
                    </div>
                    <p className="text-xs text-emerald-800">
                      {verifiedInfo.sourceLabel} · Saving your seller account...
                    </p>
                  </div>
                ) : nativeStatus.isNativeAndroid ? (
                  <div className="space-y-3">
                    {!nativeStatus.hasSmsPermission && (
                      <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 space-y-3">
                        <p className="text-xs font-medium text-amber-950 leading-relaxed">
                          Allow <strong>Direct Bank SMS Reader</strong> so BiAp Sound auto-detects the ₹1 bank credit SMS immediately in real time.
                        </p>
                        <button
                          type="button"
                          onClick={() => void onRequestSmsPermission()}
                          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 transition-colors whitespace-nowrap cursor-pointer min-h-[44px]"
                        >
                          <ShieldCheck className="w-4 h-4 shrink-0" />
                          <span>Allow Real-Time Bank SMS Access</span>
                        </button>
                      </div>
                    )}

                    {nativeStatus.hasSmsPermission || nativeStatus.hasPermission ? (
                      <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-1">
                        <p className="text-xs font-semibold text-emerald-900">
                          Waiting for live ₹1 UPI / Bank credit...
                        </p>
                        <p className="text-xs text-emerald-800 leading-relaxed">
                          Send ₹1 using the QR code. This screen will verify automatically the moment your bank SMS or UPI notification arrives.
                        </p>
                      </div>
                    ) : (
                      <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                        <p className="text-xs font-medium text-slate-700 leading-relaxed">
                          You can also turn on <strong>Notification Access</strong> for UPI apps (GPay, PhonePe, Paytm), or paste the ₹1 credit SMS below.
                        </p>
                        <button
                          type="button"
                          onClick={() => void onOpenNotificationAccess()}
                          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 rounded-xl hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer min-h-[44px]"
                        >
                          <Settings className="w-4 h-4 shrink-0" />
                          <span>Enable Notification Access</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 leading-relaxed">
                    Scan the ₹1 QR code from any UPI app. After ₹1 is credited to your bank account, paste the received bank credit SMS below to finish verification.
                  </div>
                )}

                {!verifiedInfo && (
                  <div className="space-y-3 pt-2 border-t border-slate-100">
                    <p className="text-xs font-semibold text-slate-700">
                      Verify with received ₹1 bank credit SMS
                    </p>

                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handlePasteSms()}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer min-h-[48px]"
                    >
                      <ClipboardPaste className="w-4 h-4 shrink-0" />
                      <span>{submitting ? 'Verifying...' : '1-Tap Paste ₹1 Credit SMS'}</span>
                    </button>

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void verifyManualSms(smsText);
                      }}
                      className="space-y-2.5"
                    >
                      <label htmlFor="verify-1rs-sms" className="sr-only">
                        Paste ₹1 bank credit SMS
                      </label>
                      <textarea
                        id="verify-1rs-sms"
                        rows={2}
                        value={smsText}
                        onChange={(e) => {
                          setSmsText(e.target.value);
                          setError(null);
                        }}
                        placeholder='Paste the ₹1 credit SMS, e.g. "Rs.1.00 credited to A/c XX4821 by UPI Ref 436512894501"'
                        className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-emerald-600"
                      />

                      {smsVerification && (
                        <p
                          className={`text-xs font-medium flex items-center gap-1.5 ${
                            smsVerification.status === 'verified'
                              ? 'text-emerald-700'
                              : 'text-red-700'
                          }`}
                        >
                          {smsVerification.status === 'verified' ? (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              <span>Valid ₹1.00 credit SMS detected — ready to confirm</span>
                            </>
                          ) : (
                            <>
                              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                              <span>{smsVerification.reason}</span>
                            </>
                          )}
                        </p>
                      )}

                      <button
                        type="submit"
                        disabled={submitting || smsVerification?.status !== 'verified'}
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 rounded-xl hover:bg-slate-800 disabled:opacity-40 transition-colors whitespace-nowrap cursor-pointer min-h-[44px]"
                      >
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>Verify ₹1 SMS &amp; Complete Setup</span>
                      </button>
                    </form>
                  </div>
                )}

                {error && (
                  <p className="text-xs text-red-700 flex items-center gap-1.5" role="alert">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{error}</span>
                  </p>
                )}
              </div>

              <div className="pt-4 border-t border-slate-100 flex items-center justify-between gap-3">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setStep('details');
                    setError(null);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer min-h-[40px]"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Edit Mobile / UPI ID</span>
                </button>

                <span className="font-mono text-xs text-slate-400">
                  {normalizedMobile}
                </span>
              </div>
            </section>
          </div>
        )}
        </>
        )}
      </main>
    </div>
  );
}
