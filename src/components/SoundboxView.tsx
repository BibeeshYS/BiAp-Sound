import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Volume2,
  VolumeX,
  RotateCcw,
  Square,
  CheckCircle2,
  AlertCircle,
  ArrowUpRight,
  Copy,
  Check,
  Download,
  ClipboardPaste,
  ShieldCheck,
  Share2,
  BellRing,
  Settings,
  CalendarClock,
  Smartphone,
  Unlink,
  Sun,
  BatteryCharging,
} from 'lucide-react';
import {
  VOICE_LANGUAGES,
  canSellerRecharge,
  formatMoney,
  formatTimestamp,
  formatValidityDate,
  getRemainingValidityDays,
  hasActiveValidity,
  isFreeTrialPlan,
  type CreatePaymentInput,
  type MerchantProfile,
  type PaymentRecord,
  type SubscriptionConfig,
  type VoiceLanguageCode,
} from '../types';
import {
  SAMPLE_UPI_SMS_MESSAGES,
  toCreatePaymentInput,
  verifyReceivedSms,
} from '../lib/upiSmsParser';
import { buildAnnouncementPhrase, type ActiveVoiceState } from '../lib/voiceEngine';
import type {
  NativeAlertStatus,
  NativeVoiceTestResult,
} from '../lib/nativePaymentAlert';

interface SoundboxViewProps {
  profile: MerchantProfile;
  payments: PaymentRecord[];
  loadingPayments: boolean;
  speakerEnabled: boolean;
  voiceState: ActiveVoiceState;
  incomingSharedSms: string | null;
  nativeStatus: NativeAlertStatus;
  onClearSharedSms: () => void;
  onOpenNotificationAccess: () => Promise<void>;
  onOpenAppInfoSettings?: () => Promise<void>;
  onRequestSmsPermission: () => Promise<void>;
  onToggleNativeSource: (key: 'allowUpiApps' | 'allowBankSms', value: boolean) => Promise<void>;
  onTestNativeVoice: () => Promise<NativeVoiceTestResult | null>;
  onToggleSpeaker: () => void;
  onQuickLanguageChange: (lang: VoiceLanguageCode) => Promise<void>;
  onRecordPayment: (input: CreatePaymentInput) => Promise<void>;
  onReplayPayment: (payment: PaymentRecord) => void;
  onTestAlert: () => void;
  onStopAudio: () => void;
  onOpenTransactions: () => void;
  isOwner?: boolean;
  subscriptionConfig?: SubscriptionConfig;
  onOpenRecharge?: () => void;
  isCounterDevice?: boolean;
  counterDeviceLabel?: string;
  onUnlinkCounterDevice?: () => Promise<void>;
  keepAwake?: boolean;
  onToggleKeepAwake?: () => void;
  wakeLockSupported?: boolean;
  onRequestBatteryOptimization?: () => Promise<void>;
  onRefreshNativeStatus?: () => Promise<void>;
}

function describeNativeSmsEvent(raw?: string): string {
  const value = (raw || '').trim();
  if (!value || value === 'waiting') {
    return 'Waiting for next bank SMS (none received by app yet)';
  }
  if (value === 'received_broadcast') {
    return 'SMS received by app (checking bank sender & amount)';
  }
  if (value.startsWith('matched:')) return `Matched payment ${value.slice(8)}`;
  if (value.startsWith('ignored_sender:')) {
    return `Skipped sender "${value.slice(15)}" (not a recognized bank header)`;
  }
  if (value.startsWith('ignored_sim:')) {
    const slot = value.slice(12).toUpperCase().replace('SIM', 'SIM ');
    return `Skipped SMS on ${slot} (different from selected SIM in Settings)`;
  }
  if (value.startsWith('ignored_account:')) {
    return `Skipped SMS for A/c ••${value.slice(16)} (different from registered account digits)`;
  }
  if (value === 'no_credit_keyword') return 'Skipped last SMS (no credit/received word found)';
  if (value === 'no_amount_found') return 'Skipped last SMS (could not find rupee amount)';
  if (value === 'blocked_debit') return 'Blocked last SMS (detected as debit/failed/request)';
  if (value === 'blocked_otp') return 'Blocked last SMS (detected as OTP/security alert)';
  if (value === 'blocked_outgoing') return 'Blocked last SMS (outgoing payment)';
  if (value.startsWith('below_min_amount:')) {
    return `Skipped ₹${value.slice(17)} (below minimum alert amount in Settings)`;
  }
  if (value.startsWith('duplicate:')) return `Skipped ₹${value.slice(10)} (duplicate alert)`;
  if (value.startsWith('utr_captured:')) return `Linked bank UTR for ₹${value.slice(13)} (no double voice)`;
  if (value === 'paused_speaker_muted') return 'Paused — speaker is muted';
  if (value === 'paused_validity_expired') return 'Paused — prepaid validity expired';
  if (value === 'paused_bank_sms_off') return 'Paused — Bank SMS Only is unchecked';
  return value;
}

function describeNativeTtsEvent(raw?: string): string {
  const value = (raw || '').trim();
  if (!value || value === 'waiting') return 'No voice alert played yet';
  if (value.startsWith('spoken_vol0_')) return `Triggered at 0% volume (${value.slice(12)})`;
  if (value.startsWith('spoken_')) return `Spoke OK (${value.slice(7)})`;
  if (value === 'no_voice_pack_installed') return 'Voice pack missing — check Google Speech Services';
  if (value === 'tts_init_timeout') return 'Speech engine timed out — open Google Speech Services';
  if (value.startsWith('tts_init_failed_')) return `Speech engine failed (${value})`;
  if (value.startsWith('speak_error_')) return `Speech playback error (${value})`;
  return value;
}

function describeNativeReaderEvent(raw?: string): string {
  const value = (raw || '').trim();
  if (!value || value === 'waiting') return 'Waiting for notification';
  if (value === 'connected') return 'Connected';
  if (value === 'disconnected') return 'Disconnected — toggle Notification Access off/on';
  if (value.startsWith('matched_')) return `Matched payment ₹${value.slice(8)}`;
  if (value.startsWith('utr_captured_')) return `Linked UTR for ₹${value.slice(13)}`;
  if (value.startsWith('below_min_amount:')) return `Skipped ₹${value.slice(17)} (below minimum)`;
  if (value.startsWith('ignored_sender:')) return `Skipped sender "${value.slice(15)}"`;
  if (value.startsWith('ignored_sim:')) {
    const slot = value.slice(12).toUpperCase().replace('SIM', 'SIM ');
    return `Skipped (${slot} filtered out)`;
  }
  if (value.startsWith('ignored_account:')) {
    return `Skipped (A/c ••${value.slice(16)} mismatch)`;
  }
  if (value === 'no_credit_keyword') return 'Skipped (no credit word)';
  if (value === 'no_amount_found') return 'Skipped (no rupee amount)';
  if (value === 'blocked_debit') return 'Blocked (debit/failed/request)';
  if (value === 'blocked_otp') return 'Blocked (OTP/security)';
  if (value === 'blocked_outgoing') return 'Blocked (outgoing)';
  if (value === 'paused_speaker_muted') return 'Paused — speaker muted';
  if (value === 'paused_validity_expired') return 'Paused — validity expired';
  return value;
}

const WAVE_BARS = [30, 58, 86, 44, 96, 64, 78, 36, 92, 54, 72, 40, 84, 50, 68, 34];

export function SoundboxView({
  profile,
  payments,
  loadingPayments,
  speakerEnabled,
  voiceState,
  incomingSharedSms,
  nativeStatus,
  onClearSharedSms,
  onOpenNotificationAccess,
  onOpenAppInfoSettings,
  onRequestSmsPermission,
  onToggleNativeSource,
  onTestNativeVoice,
  onToggleSpeaker,
  onQuickLanguageChange,
  onRecordPayment,
  onReplayPayment,
  onTestAlert,
  onStopAudio,
  onOpenTransactions,
  isOwner = false,
  subscriptionConfig,
  onOpenRecharge,
  isCounterDevice = false,
  counterDeviceLabel = 'Shop Counter Phone',
  onUnlinkCounterDevice,
  keepAwake = false,
  onToggleKeepAwake,
  wakeLockSupported = false,
  onRequestBatteryOptimization,
  onRefreshNativeStatus,
}: SoundboxViewProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedUpi, setCopiedUpi] = useState<boolean>(false);
  const [confirmUnlink, setConfirmUnlink] = useState<boolean>(false);
  const [unlinking, setUnlinking] = useState<boolean>(false);

  const [smsText, setSmsText] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [testingNativeVoice, setTestingNativeVoice] = useState<boolean>(false);
  const [nativeVoiceDiag, setNativeVoiceDiag] = useState<NativeVoiceTestResult | null>(null);
  const [smsPermPromptTried, setSmsPermPromptTried] = useState<boolean>(false);

  const existingRefs = useMemo(() => {
    const set = new Set<string>();
    payments.forEach((p) => {
      if (p.referenceId) set.add(p.referenceId.toUpperCase());
    });
    return set;
  }, [payments]);

  // Direct UPI intent URI (no payment gateway)
  const upiUri = useMemo(() => {
    const upi = profile.upiId.trim();
    if (!upi) return '';
    const params = new URLSearchParams({
      pa: upi,
      pn: profile.shopName,
      cu: 'INR',
    });
    return `upi://pay?${params.toString()}`;
  }, [profile.upiId, profile.shopName]);

  useEffect(() => {
    let cancelled = false;
    if (!upiUri) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(upiUri, {
      width: 300,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });

    return () => {
      cancelled = true;
    };
  }, [upiUri]);

  // Live verification preview of typed/pasted SMS
  const verification = useMemo(
    () => (smsText.trim() ? verifyReceivedSms(smsText, existingRefs) : null),
    [smsText, existingRefs]
  );

  // Handle SMS shared from Android Messages via PWA Share Target (owner phone only)
  useEffect(() => {
    if (!incomingSharedSms) return;
    if (isCounterDevice) {
      onClearSharedSms();
      return;
    }
    setSmsText(incomingSharedSms);
    const result = verifyReceivedSms(incomingSharedSms, existingRefs);
    onClearSharedSms();

    if (result.status === 'verified') {
      void (async () => {
        setSubmitting(true);
        try {
          await onRecordPayment(toCreatePaymentInput(result.payment));
          setSmsText('');
          setStatusMessage({
            type: 'success',
            text: `Verified shared SMS (${formatMoney(result.payment.amount, 'INR')}) and played voice alert.`,
          });
        } catch (err) {
          setStatusMessage({
            type: 'error',
            text: err instanceof Error ? err.message : 'Unable to save verified SMS.',
          });
        } finally {
          setSubmitting(false);
        }
      })();
    } else {
      setStatusMessage({ type: 'error', text: result.reason });
    }
  }, [incomingSharedSms, isCounterDevice, existingRefs, onClearSharedSms, onRecordPayment]);

  const todayStats = useMemo(() => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayMs = startOfToday.getTime();
    let total = 0;
    let count = 0;
    payments.forEach((p) => {
      if (p.status === 'refunded') return;
      const ms = p.createdAt ? p.createdAt.toMillis() : Date.now();
      if (ms >= todayMs) {
        total += p.amount;
        count += 1;
      }
    });
    return { total, count };
  }, [payments]);

  const latestPayment = payments[0] || null;
  const displayedAlert = voiceState.currentAlert || latestPayment;

  const verifyAndPlaySms = async (rawSms: string) => {
    setStatusMessage(null);
    const result = verifyReceivedSms(rawSms, existingRefs);
    if (result.status === 'rejected') {
      setStatusMessage({ type: 'error', text: result.reason });
      return;
    }

    setSubmitting(true);
    try {
      await onRecordPayment(toCreatePaymentInput(result.payment));
      setSmsText('');
      setStatusMessage({
        type: 'success',
        text: `Verified ${formatMoney(result.payment.amount, 'INR')} UPI credit — voice alert played.`,
      });
      window.setTimeout(() => setStatusMessage(null), 4000);
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to record verified payment.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handlePasteFromClipboard = async () => {
    setStatusMessage(null);
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip || !clip.trim()) {
        setStatusMessage({
          type: 'error',
          text: 'Clipboard is empty. Copy a bank UPI credit SMS first, then tap again.',
        });
        return;
      }
      setSmsText(clip);
      await verifyAndPlaySms(clip);
    } catch {
      setStatusMessage({
        type: 'error',
        text: 'Tap inside the SMS box below and paste the received bank SMS manually.',
      });
    }
  };

  const handleSubmitSms = async (e: React.FormEvent) => {
    e.preventDefault();
    await verifyAndPlaySms(smsText);
  };

  const handleCopyUpi = async () => {
    if (!profile.upiId) return;
    try {
      await navigator.clipboard.writeText(profile.upiId);
      setCopiedUpi(true);
      window.setTimeout(() => setCopiedUpi(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleDownloadQr = () => {
    if (!qrDataUrl) return;
    const canvas = document.createElement('canvas');
    canvas.width = 760;
    canvas.height = 940;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, canvas.width, 180);

    ctx.fillStyle = '#34d399';
    ctx.font = '600 22px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('SCAN & PAY VIA UPI', canvas.width / 2, 68);

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 42px sans-serif';
    ctx.fillText(profile.shopName.slice(0, 28), canvas.width / 2, 130);

    const img = new Image();
    img.onload = () => {
      ctx.drawImage(img, (canvas.width - 480) / 2, 220, 480, 480);

      ctx.fillStyle = '#0f172a';
      ctx.font = '600 28px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(profile.upiId, canvas.width / 2, 760);

      ctx.fillStyle = '#64748b';
      ctx.font = '500 22px sans-serif';
      ctx.fillText(
        'Google Pay · PhonePe · Paytm · BHIM · Any UPI App',
        canvas.width / 2,
        850
      );

      const link = document.createElement('a');
      link.download = `${profile.shopName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-upi-qr.png`;
      link.href = canvas.toDataURL('image/png');
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    };
    img.src = qrDataUrl;
  };

  const isValidityActive = hasActiveValidity(profile);
  const remainingDays = getRemainingValidityDays(profile.subscriptionValidUntilMs);
  const rechargeAllowedNow = canSellerRecharge(profile);
  const onFreeTrial = isFreeTrialPlan(profile);

  return (
    <div className="space-y-5">
      {/* Compact Today Summary Strip: Verified Today + Your UPI ID + Valid Till */}
      <section
        aria-label="Today's verified UPI summary and subscription validity"
        className="bg-white border border-slate-200 rounded-2xl grid grid-cols-2 sm:grid-cols-3"
      >
        <div className="col-span-2 sm:col-span-1 p-4 sm:p-5 border-b sm:border-b-0 sm:border-r border-slate-200">
          <p className="text-xs font-medium text-slate-500">Verified Today</p>
          <p className="font-mono tabular-nums text-2xl sm:text-3xl font-bold text-slate-900 mt-1">
            {formatMoney(todayStats.total, 'INR')}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">
            {todayStats.count} {todayStats.count === 1 ? 'SMS alert' : 'SMS alerts'}
          </p>
        </div>

        <div className="p-4 sm:p-5 min-w-0 border-r border-slate-200">
          <p className="text-xs font-medium text-slate-500">Your UPI ID</p>
          <p className="font-mono text-sm sm:text-base font-semibold text-slate-900 truncate mt-1.5">
            {profile.upiId}
          </p>
          <button
            type="button"
            onClick={() => void handleCopyUpi()}
            className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:text-emerald-800 mt-1.5 cursor-pointer"
          >
            {copiedUpi ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedUpi ? 'Copied' : 'Copy UPI ID'}</span>
          </button>
        </div>

        <div className="p-4 sm:p-5 min-w-0">
          <p className="text-xs font-medium text-slate-500 flex items-center gap-1">
            <CalendarClock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>Valid Till</span>
          </p>
          {isOwner ? (
            <>
              <p className="text-sm sm:text-base font-semibold text-emerald-700 truncate mt-1.5">
                Unlimited
              </p>
              <p className="text-xs text-slate-500 mt-1 truncate">Owner account</p>
            </>
          ) : subscriptionConfig && !subscriptionConfig.prepaidEnabled ? (
            <>
              <p className="text-sm sm:text-base font-semibold text-emerald-700 truncate mt-1.5">
                Active
              </p>
              <p className="text-xs text-slate-500 mt-1 truncate">Free access enabled</p>
            </>
          ) : isValidityActive ? (
            <>
              <p className="font-mono text-sm sm:text-base font-semibold text-slate-900 truncate mt-1.5">
                {formatValidityDate(profile.subscriptionValidUntilMs)}
              </p>
              {!isCounterDevice && rechargeAllowedNow && onOpenRecharge ? (
                <button
                  type="button"
                  onClick={onOpenRecharge}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 hover:text-amber-800 mt-1.5 cursor-pointer"
                >
                  <span>
                    {remainingDays}d left · Recharge
                  </span>
                </button>
              ) : (
                <p className="text-xs text-emerald-700 font-medium mt-1 truncate">
                  {isCounterDevice
                    ? `Shared plan · ${remainingDays}d left`
                    : `${onFreeTrial ? 'Trial · ' : ''}${remainingDays} ${remainingDays === 1 ? 'day' : 'days'} left`}
                </p>
              )}
            </>
          ) : (
            <>
              <p className="text-sm sm:text-base font-semibold text-amber-700 truncate mt-1.5">
                Expired
              </p>
              {!isCounterDevice && onOpenRecharge ? (
                <button
                  type="button"
                  onClick={onOpenRecharge}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 hover:text-amber-800 mt-1.5 cursor-pointer"
                >
                  <span>Recharge now</span>
                </button>
              ) : (
                <p className="text-xs text-slate-500 mt-1 truncate">
                  {isCounterDevice ? 'Ask owner to renew' : 'Recharge required'}
                </p>
              )}
            </>
          )}
        </div>
      </section>

      {/* Main Responsive Grid: Voice Soundbox + SMS Verification + UPI QR */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Left Column (7 cols desktop): Voice Soundbox + SMS Verification */}
        <div className="lg:col-span-7 flex flex-col gap-5">
          {/* Live Voice Soundbox Display */}
          <section
            aria-label="Live UPI voice soundbox"
            className="bg-slate-900 text-slate-100 rounded-2xl border border-slate-800 p-5 sm:p-6 flex flex-col justify-between"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800">
              <div className="min-w-0">
                <p className="text-xs text-slate-400">
                  {speakerEnabled ? 'Voice alerts active' : 'Speaker muted'}
                </p>
                <h2 className="text-base font-semibold text-white truncate">
                  {profile.shopName}
                </h2>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <label className="sr-only" htmlFor="mobile-lang-select">
                  Voice language
                </label>
                <select
                  id="mobile-lang-select"
                  value={profile.language}
                  onChange={(e) => void onQuickLanguageChange(e.target.value as VoiceLanguageCode)}
                  className="bg-slate-800 border border-slate-700 text-slate-100 text-xs font-medium rounded-xl px-2.5 py-2 cursor-pointer min-h-[44px]"
                >
                  {VOICE_LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={onToggleSpeaker}
                  aria-label={speakerEnabled ? 'Mute speaker' : 'Activate speaker'}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-[44px] ${
                    speakerEnabled
                      ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                      : 'bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700'
                  }`}
                >
                  {speakerEnabled ? (
                    <>
                      <Volume2 className="w-4 h-4 shrink-0" />
                      <span>On</span>
                    </>
                  ) : (
                    <>
                      <VolumeX className="w-4 h-4 shrink-0" />
                      <span>Muted</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="py-5">
              {displayedAlert ? (
                <>
                  <div className="flex items-center justify-between gap-2 text-xs mb-1.5">
                    <span className="font-semibold text-emerald-400">
                      {displayedAlert.provider}
                      {displayedAlert.payerName ? ` · ${displayedAlert.payerName}` : ''}
                    </span>
                    <span className="font-mono tabular-nums text-slate-400">
                      {voiceState.isSpeaking
                        ? 'Speaking...'
                        : latestPayment
                          ? formatTimestamp(latestPayment.createdAt)
                          : 'Ready'}
                    </span>
                  </div>

                  <div className="font-mono tabular-nums text-5xl font-bold tracking-tight text-white mb-4">
                    {formatMoney(displayedAlert.amount, displayedAlert.currency)}
                  </div>

                  <div className="h-10 flex items-center gap-1.5 mb-4" aria-hidden="true">
                    {WAVE_BARS.map((height, idx) => (
                      <div
                        key={idx}
                        style={{
                          height: `${height}%`,
                          animationDelay: `${idx * 55}ms`,
                        }}
                        className={`w-1.5 rounded-full transition-colors duration-150 ${
                          voiceState.isSpeaking
                            ? 'bg-emerald-400 voice-bar'
                            : 'bg-slate-700 opacity-50'
                        }`}
                      />
                    ))}
                  </div>

                  <p className="text-xs sm:text-sm text-slate-200 bg-slate-950/70 border border-slate-800 rounded-xl px-3.5 py-2.5">
                    &ldquo;
                    {voiceState.currentPhrase ||
                      buildAnnouncementPhrase(
                        {
                          id: displayedAlert.id,
                          amount: displayedAlert.amount,
                          currency: displayedAlert.currency,
                          method: displayedAlert.method,
                          provider: displayedAlert.provider,
                          payerName: displayedAlert.payerName,
                          cardLast4: displayedAlert.cardLast4,
                        },
                        {
                          language: profile.language,
                          voiceRate: profile.voiceRate,
                          voiceVolume: profile.voiceVolume,
                          chimeStyle: profile.chimeStyle,
                          announcePayer: profile.announcePayer,
                          announceMethod: profile.announceMethod,
                        }
                      )}
                    &rdquo;
                  </p>
                  {voiceState.fallbackNotice && (
                    <p className="mt-2 text-xs text-amber-300 leading-relaxed">
                      {voiceState.fallbackNotice}
                    </p>
                  )}
                </>
              ) : (
                <div className="py-3">
                  <p className="font-mono tabular-nums text-4xl font-bold text-slate-300 mb-2">
                    ₹0
                  </p>
                  <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                    {isCounterDevice
                      ? 'Linked to shop owner’s UPI ID. Verified payments received on the owner’s phone will sync and announce here live.'
                      : 'Ready to announce verified UPI payments. Verify a received bank SMS below to play an instant voice alert.'}
                  </p>
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-slate-800 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!latestPayment}
                onClick={() => latestPayment && onReplayPayment(latestPayment)}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-slate-800 border border-slate-700 rounded-xl hover:bg-slate-700 disabled:opacity-40 transition-colors cursor-pointer min-h-[44px]"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                <span>Replay Last</span>
              </button>

              <button
                type="button"
                onClick={onTestAlert}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-200 bg-slate-800 border border-slate-700 rounded-xl hover:bg-slate-700 transition-colors cursor-pointer min-h-[44px]"
              >
                <Volume2 className="w-3.5 h-3.5 shrink-0" />
                <span>Test Voice</span>
              </button>

              {wakeLockSupported && onToggleKeepAwake && (
                <button
                  type="button"
                  onClick={onToggleKeepAwake}
                  aria-pressed={keepAwake}
                  title="Prevent screen from sleeping while counter alerts are open"
                  className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap cursor-pointer min-h-[44px] ${
                    keepAwake
                      ? 'bg-emerald-900/60 border-emerald-600/60 text-emerald-200 hover:bg-emerald-900'
                      : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  <Sun className="w-3.5 h-3.5 shrink-0" />
                  <span>{keepAwake ? 'Awake On' : 'Keep Awake'}</span>
                </button>
              )}

              {voiceState.isSpeaking && (
                <button
                  type="button"
                  onClick={onStopAudio}
                  aria-label="Stop speaking"
                  className="inline-flex items-center justify-center px-3.5 py-2 text-xs font-semibold text-red-300 bg-slate-800 border border-slate-700 rounded-xl hover:bg-slate-700 transition-colors cursor-pointer min-h-[44px]"
                >
                  <Square className="w-4 h-4" />
                </button>
              )}
            </div>
          </section>

          {isCounterDevice ? (
            <section
              aria-label="Linked counter speaker details"
              className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Counter Speaker Mode
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                    Synced live with <strong>{profile.shopName}</strong> ({profile.upiId}). No bank SIM is needed on this phone.
                  </p>
                </div>
                <Smartphone className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              </div>

              <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 space-y-1.5 text-xs text-emerald-950">
                <p className="font-semibold flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span>Linked device: {counterDeviceLabel}</span>
                </p>
                <p className="text-emerald-900 leading-relaxed pl-6">
                  Each UTR is saved once across all shop phones. You can mute or change spoken language on this phone independently without affecting the shop owner&apos;s phone.
                </p>
              </div>

              {nativeStatus.isNativeAndroid && (
                <div
                  className={`flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl border text-xs ${
                    nativeStatus.batteryOptimizationIgnored
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                      : 'bg-amber-50 border-amber-200 text-amber-950'
                  }`}
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <BatteryCharging className="w-4 h-4 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="font-semibold">
                        {nativeStatus.counterServiceRunning
                          ? 'Locked-screen alerts active'
                          : 'Locked-screen background speaker'}
                      </p>
                      <p className="mt-0.5 opacity-90 leading-relaxed">
                        {nativeStatus.batteryOptimizationIgnored
                          ? 'Battery optimization is off — payments will announce even while the phone is locked.'
                          : 'Allow unrestricted battery so Android does not pause alerts when the screen is locked.'}
                      </p>
                    </div>
                  </div>
                  {!nativeStatus.batteryOptimizationIgnored && onRequestBatteryOptimization && (
                    <button
                      type="button"
                      onClick={() => void onRequestBatteryOptimization()}
                      className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap cursor-pointer min-h-[38px]"
                    >
                      Allow Unrestricted
                    </button>
                  )}
                </div>
              )}

              {onUnlinkCounterDevice && (
                <div className="pt-2 border-t border-slate-100">
                  {!confirmUnlink ? (
                    <button
                      type="button"
                      onClick={() => setConfirmUnlink(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-red-50 hover:text-red-700 rounded-xl transition-colors cursor-pointer min-h-[40px]"
                    >
                      <Unlink className="w-3.5 h-3.5" />
                      <span>Unlink Counter Phone</span>
                    </button>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2.5 p-3 rounded-xl bg-red-50 border border-red-200">
                      <p className="text-xs font-medium text-red-900">
                        Stop receiving alerts for {profile.shopName} on this phone?
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={unlinking}
                          onClick={async () => {
                            setUnlinking(true);
                            try {
                              await onUnlinkCounterDevice();
                            } finally {
                              setUnlinking(false);
                              setConfirmUnlink(false);
                            }
                          }}
                          className="px-3 py-1.5 text-xs font-semibold text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                        >
                          {unlinking ? 'Unlinking...' : 'Confirm Unlink'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmUnlink(false)}
                          className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          ) : (
            <>
              {/* Automatic Android Background Payment Alerts (NotificationListenerService) */}
              <section
                aria-label="Automatic background payment alerts"
                className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4"
              >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Auto Background Voice Alerts
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                  Reads incoming credit notifications from UPI apps and official bank SMS headers only—ignores personal messages and debits.
                </p>
              </div>
              <BellRing className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            </div>

            {nativeStatus.isNativeAndroid ? (
              <div className="space-y-4">
                {nativeStatus.hasSmsPermission ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200">
                    <div className="flex items-center gap-2 text-xs font-semibold text-emerald-900">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                      <span>Direct Bank SMS Reader active — reads real-time bank credit SMS immediately</span>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3 p-4 rounded-xl bg-amber-50 border border-amber-200">
                    <p className="text-xs font-medium text-amber-950 leading-relaxed">
                      Allow <strong>Direct Bank SMS Reader</strong> so BiAp Sound reads incoming bank UPI credit SMS immediately in real time—even if SMS notifications are hidden or muted.
                    </p>
                    <button
                      type="button"
                      onClick={async () => {
                        setSmsPermPromptTried(true);
                        await onRequestSmsPermission();
                      }}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 transition-colors whitespace-nowrap cursor-pointer min-h-[48px]"
                    >
                      <BellRing className="w-4 h-4 shrink-0" />
                      <span>Allow Real-Time Bank SMS Access</span>
                    </button>
                    {smsPermPromptTried && onOpenAppInfoSettings && (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-amber-950">
                        <span>Popup didn&apos;t appear? Enable SMS in App Info → Permissions → SMS.</span>
                        <button
                          type="button"
                          onClick={() => void onOpenAppInfoSettings()}
                          className="inline-flex items-center gap-1 px-3 py-1.5 font-semibold text-amber-950 bg-amber-200/80 hover:bg-amber-200 rounded-lg cursor-pointer"
                        >
                          <Settings className="w-3.5 h-3.5 shrink-0" />
                          <span>Open App Info</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {nativeStatus.hasPermission ? (
                  <div className="space-y-2.5">
                    {nativeStatus.serviceConnected === false && (
                      <div className="space-y-2.5 p-3.5 rounded-xl bg-amber-50 border border-amber-200">
                        <p className="text-xs font-medium text-amber-950 leading-relaxed">
                          Android paused the background notification reader after reinstalling. Tap below, turn <strong>BiAp Sound</strong> <strong>OFF</strong> and back <strong>ON</strong> once to reconnect live alerts.
                        </p>
                        <button
                          type="button"
                          onClick={() => void onOpenNotificationAccess()}
                          className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-semibold text-white bg-slate-900 rounded-xl hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer min-h-[42px]"
                        >
                          <Settings className="w-3.5 h-3.5 shrink-0" />
                          <span>Reconnect Notification Access</span>
                        </button>
                      </div>
                    )}

                    <div className="flex items-center gap-2 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-900">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                      <span>
                        {nativeStatus.serviceConnected === false
                          ? 'Notification Access allowed — waiting for Android to reconnect reader'
                          : 'Notification Access active — speaks automatically even when screen is off'}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3 p-4 rounded-xl bg-amber-50 border border-amber-200">
                    <p className="text-xs font-medium text-amber-950 leading-relaxed">
                      Turn on <strong>Notification Access</strong> for <strong>BiAp Sound</strong> once so the app can speak UPI &amp; bank payments automatically in the background.
                    </p>
                    <button
                      type="button"
                      onClick={() => void onOpenNotificationAccess()}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-slate-900 rounded-xl hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer min-h-[48px]"
                    >
                      <Settings className="w-4 h-4 shrink-0" />
                      <span>Enable Notification Access</span>
                    </button>
                  </div>
                )}

                {!nativeStatus.batteryOptimizationIgnored && onRequestBatteryOptimization && (
                  <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950">
                    <div className="flex items-start gap-2 min-w-0">
                      <BatteryCharging className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <p className="font-semibold">Keep Alerts Alive While Locked</p>
                        <p className="text-amber-900 mt-0.5 leading-relaxed">
                          Disable battery optimization so Android does not delay announcements when the phone is locked.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void onRequestBatteryOptimization()}
                      className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap cursor-pointer min-h-[38px]"
                    >
                      Allow Unrestricted
                    </button>
                  </div>
                )}

                <div
                  className={`p-3.5 rounded-xl border text-xs space-y-1.5 ${
                    nativeStatus.mediaVolumePercent === 0 ||
                    Boolean(nativeStatus.validityBlockReason) ||
                    (nativeStatus.lastSmsEvent &&
                      nativeStatus.lastSmsEvent !== 'waiting' &&
                      !nativeStatus.lastSmsEvent.startsWith('matched:') &&
                      !nativeStatus.lastSmsEvent.startsWith('utr_captured:'))
                      ? 'bg-amber-50 border-amber-200 text-amber-950'
                      : 'bg-slate-50 border-slate-200 text-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-semibold text-slate-900">
                      Live SMS &amp; Voice Check
                      {typeof nativeStatus.mediaVolumePercent === 'number'
                        ? ` · Media Vol ${nativeStatus.mediaVolumePercent}%`
                        : ''}
                    </p>
                    {onRefreshNativeStatus && (
                      <button
                        type="button"
                        onClick={() => void onRefreshNativeStatus()}
                        className="font-semibold text-slate-700 hover:text-slate-900 underline underline-offset-2 cursor-pointer"
                      >
                        Refresh
                      </button>
                    )}
                  </div>
                  <p>
                    <strong className="font-medium text-slate-900">Last SMS:</strong>{' '}
                    {describeNativeSmsEvent(nativeStatus.lastSmsEvent)}
                  </p>
                  {nativeStatus.hasPermission && (
                    <p>
                      <strong className="font-medium text-slate-900">Reader:</strong>{' '}
                      {describeNativeReaderEvent(nativeStatus.lastReaderEvent)}
                    </p>
                  )}
                  <p>
                    <strong className="font-medium text-slate-900">Voice:</strong>{' '}
                    {describeNativeTtsEvent(nativeStatus.lastTtsEvent)}
                  </p>
                  {nativeStatus.mediaVolumePercent === 0 && (
                    <p className="font-semibold text-amber-900">
                      Media volume is 0% — press Volume Up on your phone to hear voice alerts.
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-xs text-slate-700 leading-relaxed">
                    <p className="font-semibold text-slate-900">Verify SMS Reader &amp; Sound Engine</p>
                    <p className="text-slate-500">
                      Tests bank SMS parsing, speaker status, and Android background voice playback
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={testingNativeVoice}
                    onClick={async () => {
                      setTestingNativeVoice(true);
                      try {
                        const res = await onTestNativeVoice();
                        setNativeVoiceDiag(res);
                      } finally {
                        setTestingNativeVoice(false);
                      }
                    }}
                    className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer min-h-[38px]"
                  >
                    {testingNativeVoice ? 'Testing...' : 'Test SMS & Voice'}
                  </button>
                </div>

                {nativeVoiceDiag && (
                  <div
                    role="status"
                    className={`text-xs px-3.5 py-2.5 rounded-xl border leading-relaxed space-y-1 ${
                      nativeVoiceDiag.mediaVolumePercent === 0 ||
                      nativeVoiceDiag.smsPermissionGranted === false ||
                      Boolean(nativeVoiceDiag.validityBlockReason)
                        ? 'bg-amber-50 border-amber-200 text-amber-950'
                        : !nativeVoiceDiag.ok
                          ? 'bg-red-50 border-red-200 text-red-900'
                          : nativeVoiceDiag.usedFallbackEnglish
                            ? 'bg-amber-50 border-amber-200 text-amber-950'
                            : 'bg-emerald-50 border-emerald-200 text-emerald-950'
                    }`}
                  >
                    <p className="font-semibold">
                      {nativeVoiceDiag.mediaVolumePercent === 0
                        ? `Phone Media Volume is 0% — press Volume Up to hear announcements.`
                        : !nativeVoiceDiag.ok
                          ? `Android sound engine issue (${nativeVoiceDiag.status}) · Media Vol ${nativeVoiceDiag.mediaVolumePercent}%. Check Android Settings → Text-to-Speech → Speech Services by Google.`
                          : nativeVoiceDiag.usedFallbackEnglish
                            ? `SMS parser & voice OK · Spoke in English (${nativeVoiceDiag.resolvedLanguage}) because ${nativeVoiceDiag.requestedLanguage} Android voice pack is not downloaded · Media Vol ${nativeVoiceDiag.mediaVolumePercent}%.`
                            : `SMS parser & sound engine OK · ${nativeVoiceDiag.resolvedLanguage} · Media Vol ${nativeVoiceDiag.mediaVolumePercent}%.`}
                    </p>
                    {nativeVoiceDiag.smsPermissionGranted === false && (
                      <p>SMS permission is currently off — tap Allow Real-Time Bank SMS Access above so incoming bank SMS can reach BiAp Sound.</p>
                    )}
                    {nativeVoiceDiag.allowBankSms === false && (
                      <p>Bank SMS alerts are unchecked below — enable Bank SMS Only to announce incoming bank messages.</p>
                    )}
                    {nativeVoiceDiag.validityBlockReason === 'paused_speaker_muted' && (
                      <p>Speaker is currently muted — tap Muted → On at the top of the Soundbox card.</p>
                    )}
                    {nativeVoiceDiag.validityBlockReason === 'paused_validity_expired' && (
                      <p>Prepaid validity has expired — recharge to resume automatic voice alerts.</p>
                    )}
                    {nativeVoiceDiag.lastSmsEvent && nativeVoiceDiag.lastSmsEvent !== 'waiting' && (
                      <p className="text-[11px] opacity-85">
                        Last incoming SMS check: {nativeVoiceDiag.lastSmsEvent}
                        {nativeVoiceDiag.lastTtsEvent && nativeVoiceDiag.lastTtsEvent !== 'waiting'
                          ? ` · Voice: ${nativeVoiceDiag.lastTtsEvent}`
                          : ''}
                      </p>
                    )}
                    {(nativeVoiceDiag.simSlotFilter || nativeVoiceDiag.accountLast4) && (
                      <p className="text-[11px] opacity-85">
                        Filter:{' '}
                        {nativeVoiceDiag.activeSimCount === 1
                          ? 'Single-SIM (accepts SIM)'
                          : nativeVoiceDiag.simSlotFilter === 'sim2'
                            ? 'SIM 2'
                            : 'SIM 1'}
                        {nativeVoiceDiag.accountLast4
                          ? ` · A/c ••${nativeVoiceDiag.accountLast4}`
                          : ''}
                        {typeof nativeVoiceDiag.minAlertAmount === 'number'
                          ? ` · Min ₹${nativeVoiceDiag.minAlertAmount}`
                          : ''}
                      </p>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <label className="flex items-start gap-3 p-3 rounded-xl border border-slate-200 cursor-pointer min-h-[52px]">
                    <input
                      type="checkbox"
                      checked={nativeStatus.allowUpiApps}
                      onChange={(e) => void onToggleNativeSource('allowUpiApps', e.target.checked)}
                      className="mt-0.5 w-4 h-4 accent-emerald-600 cursor-pointer"
                    />
                    <span className="text-xs text-slate-700 leading-relaxed">
                      <strong className="block text-slate-900 font-semibold">UPI Apps</strong>
                      GPay, PhonePe, Paytm, BHIM, BharatPe, bank apps
                    </span>
                  </label>

                  <label className="flex items-start gap-3 p-3 rounded-xl border border-slate-200 cursor-pointer min-h-[52px]">
                    <input
                      type="checkbox"
                      checked={nativeStatus.allowBankSms}
                      onChange={(e) => void onToggleNativeSource('allowBankSms', e.target.checked)}
                      className="mt-0.5 w-4 h-4 accent-emerald-600 cursor-pointer"
                    />
                    <span className="text-xs text-slate-700 leading-relaxed">
                      <strong className="block text-slate-900 font-semibold">Bank SMS Only</strong>
                      Official bank headers (HDFCBK, SBIUPI, ICICIB) — blocks 10-digit numbers
                    </span>
                  </label>
                </div>
              </div>
            ) : (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 leading-relaxed">
                <span className="font-semibold text-slate-900">Ready for Android APK:</span>{' '}
                Automatic background listening for UPI apps (GPay, PhonePe, Paytm, BHIM) and official bank SMS senders activates automatically when installed via the Capacitor Android APK build. Use the manual verifier below to test right now.
              </div>
            )}
          </section>

          {/* Verify Received SMS & Play Voice Alert */}
          <section
            aria-label="Verify received SMS and play voice alert"
            className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Verify Received SMS &amp; Play Alert
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Checks bank credit SMS, blocks debit/OTP/duplicate UTRs, and speaks the amount
                </p>
              </div>
              <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            </div>

            {/* 1-Tap Clipboard Verify CTA (Thumb-friendly Android primary action) */}
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handlePasteFromClipboard()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 active:scale-[0.99] disabled:opacity-60 transition-all cursor-pointer min-h-[48px]"
            >
              <ClipboardPaste className="w-4 h-4 shrink-0" />
              <span>{submitting ? 'Verifying SMS...' : '1-Tap Paste Copied SMS & Play Alert'}</span>
            </button>

            <form onSubmit={handleSubmitSms} className="space-y-3">
              <div>
                <label htmlFor="verify-sms-input" className="block text-xs font-medium text-slate-600 mb-1.5">
                  Or paste / test a received bank SMS here
                </label>
                <textarea
                  id="verify-sms-input"
                  rows={2}
                  value={smsText}
                  onChange={(e) => {
                    setSmsText(e.target.value);
                    setStatusMessage(null);
                  }}
                  placeholder='e.g. "Rs.340.00 credited to A/c XX4821 by UPI from ANANYA Ref 436512894501"'
                  className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-emerald-600"
                />
              </div>

              {/* Live verification feedback */}
              {verification && (
                <div
                  className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-start gap-2 ${
                    verification.status === 'verified'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                      : 'bg-red-50 border-red-200 text-red-900'
                  }`}
                >
                  {verification.status === 'verified' ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-semibold">
                          {verification.confidenceLabel} ·{' '}
                          <span className="font-mono tabular-nums">
                            {formatMoney(verification.payment.amount, 'INR')}
                          </span>
                        </p>
                        <p className="text-emerald-800 mt-0.5">
                          {verification.payment.provider}
                          {verification.payment.payerName
                            ? ` · From ${verification.payment.payerName}`
                            : ''}
                        </p>
                      </div>
                    </>
                  ) : (
                    <>
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <p className="font-medium">{verification.reason}</p>
                    </>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  {SAMPLE_UPI_SMS_MESSAGES.map((sample) => (
                    <button
                      key={sample.label}
                      type="button"
                      onClick={() => {
                        setSmsText(sample.text);
                        setStatusMessage(null);
                      }}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors cursor-pointer min-h-[36px]"
                    >
                      {sample.label}
                    </button>
                  ))}
                </div>

                <button
                  type="submit"
                  disabled={submitting || verification?.status !== 'verified'}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-xl hover:bg-slate-800 disabled:opacity-40 transition-colors whitespace-nowrap cursor-pointer min-h-[42px]"
                >
                  <Volume2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Verify &amp; Play Alert</span>
                </button>
              </div>
            </form>

            {statusMessage && (
              <p
                role="status"
                className={`text-xs font-medium flex items-center gap-1.5 ${
                  statusMessage.type === 'success' ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {statusMessage.type === 'success' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{statusMessage.text}</span>
              </p>
            )}

            <div className="pt-3 border-t border-slate-100 flex items-start gap-2 text-xs text-slate-500 leading-relaxed">
              <Share2 className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
              <span>
                <strong>Android tip:</strong> You can also long-press any bank SMS in Messages and tap <strong>Share → BiAp Sound</strong> to verify and play the voice alert immediately.
              </span>
            </div>
          </section>
            </>
          )}
        </div>

        {/* Right Column (5 cols desktop): Buyer-Scannable Seller UPI QR */}
        <section
          aria-label="Shop UPI QR code"
          className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 flex flex-col justify-between"
        >
          <div className="text-center">
            <h2 className="text-base font-bold text-slate-900">Your Shop UPI QR Code</h2>
            <p className="text-xs text-slate-500 mt-0.5 mb-5">
              Buyers scan this QR to pay your UPI ID directly
            </p>

            <div className="inline-block p-3.5 bg-white border border-slate-200 rounded-2xl">
              {!profile.upiId.trim() ? (
                <div className="w-52 h-52 bg-slate-50 rounded-xl flex flex-col items-center justify-center p-4 text-center space-y-1.5">
                  <p className="text-xs font-semibold text-slate-800">No UPI ID linked</p>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    Add and verify a UPI ID in Settings to show your payment QR code.
                  </p>
                </div>
              ) : qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`UPI QR code for ${profile.shopName} (${profile.upiId})`}
                  referrerPolicy="no-referrer"
                  className="w-52 h-52 sm:w-56 sm:h-56 block"
                />
              ) : (
                <div className="w-52 h-52 bg-slate-50 rounded-xl flex items-center justify-center text-xs text-slate-500">
                  Generating QR...
                </div>
              )}
            </div>

            <p className="font-semibold text-base text-slate-900 mt-4">{profile.shopName}</p>
            <p className="font-mono text-xs text-slate-600 mt-0.5">
              {profile.upiId.trim() || 'No UPI ID linked'}
            </p>
            <p className="text-xs text-slate-400 mt-1.5">
              Google Pay · PhonePe · Paytm · BHIM · Any UPI App
            </p>
          </div>

          <div className="pt-5 mt-5 border-t border-slate-200 flex items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadQr}
              disabled={!qrDataUrl}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-slate-900 bg-slate-100 rounded-xl hover:bg-slate-200 disabled:opacity-40 transition-colors whitespace-nowrap cursor-pointer min-h-[44px]"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>Save QR Standee</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopyUpi()}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer min-h-[44px]"
            >
              {copiedUpi ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
              <span>{copiedUpi ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        </section>
      </div>

      {/* Recent Verified Alerts (Touch-Friendly List Rows) */}
      <section aria-label="Recent verified UPI alerts" className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">Recent Verified Alerts</h2>
            <p className="text-xs text-slate-500 mt-0.5">Tap Speak to replay any payment alert</p>
          </div>
          <button
            type="button"
            onClick={onOpenTransactions}
            className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer min-h-[40px]"
          >
            <span>All history</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {loadingPayments ? (
          <div className="divide-y divide-slate-100">
            {[1, 2, 3].map((row) => (
              <div key={row} className="px-5 py-4 flex items-center justify-between animate-pulse">
                <div className="h-4 bg-slate-100 rounded w-36" />
                <div className="h-4 bg-slate-100 rounded w-20" />
              </div>
            ))}
          </div>
        ) : payments.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-sm font-medium text-slate-900 mb-1">No verified alerts yet</p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              {isCounterDevice
                ? 'Verified UPI credits received on the shop owner’s phone will appear and announce here automatically.'
                : 'Tap one of the sample bank SMS buttons above or paste a received UPI credit SMS to test your voice alert.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {payments.slice(0, 8).map((payment) => (
              <div
                key={payment.id}
                className="px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-slate-50/80 transition-colors min-h-[60px]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono tabular-nums text-base font-bold text-slate-900">
                      <span className={payment.status === 'refunded' ? 'line-through text-slate-400' : ''}>
                        {formatMoney(payment.amount, payment.currency)}
                      </span>
                    </span>
                    <span className="text-xs text-slate-500 truncate">
                      {payment.payerName || payment.provider}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 font-mono tabular-nums truncate mt-0.5">
                    {formatTimestamp(payment.createdAt)} · {payment.provider} · {payment.referenceId}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => onReplayPayment(payment)}
                  aria-label={`Replay voice alert for ${formatMoney(payment.amount, payment.currency)}`}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-[44px]"
                >
                  <Volume2 className="w-4 h-4 shrink-0" />
                  <span>Speak</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
