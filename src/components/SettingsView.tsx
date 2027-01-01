import React, { useEffect, useState } from 'react';
import {
  Volume2,
  CheckCircle2,
  Save,
  ShieldCheck,
  CalendarClock,
  Link2,
  Trash2,
  Copy,
  Check,
  Smartphone,
} from 'lucide-react';
import {
  APP_VERSION_CODE,
  APP_VERSION_NAME,
  CURRENCY_META,
  EXPIRY_REMINDER_DAYS,
  MAX_COUNTER_DEVICES,
  VALIDATION,
  VOICE_LANGUAGES,
  canSellerRecharge,
  formatValidityDate,
  getRechargeWindowOpenMs,
  getRemainingValidityDays,
  hasActiveValidity,
  type ChimeStyle,
  type CounterDevice,
  type CounterPairing,
  type CurrencyCode,
  type MerchantProfile,
  type SubscriptionConfig,
  type VoiceLanguageCode,
} from '../types';
import { normalizeMobileNumber, type MerchantProfileUpdate } from '../lib/merchantService';
import { buildAnnouncementPhrase, voiceEngine } from '../lib/voiceEngine';

interface SettingsViewProps {
  profile: MerchantProfile;
  preferredVoiceURI: string;
  onChangePreferredVoiceURI: (uri: string) => void;
  onSaveProfile: (updates: MerchantProfileUpdate) => Promise<void>;
  isOwner?: boolean;
  subscriptionConfig?: SubscriptionConfig;
  onOpenRecharge?: () => void;
  installedVersionCode?: number;
  installedVersionName?: string;
  linkedCounterDevices?: CounterDevice[];
  onGeneratePairingCode?: () => Promise<CounterPairing>;
  onCancelPairingCode?: (codeId: string) => Promise<void>;
  onRevokeCounterDevice?: (counterUid: string) => Promise<void>;
  onLinkCounterPhone?: (code: string, deviceLabel: string) => Promise<void>;
}

const CHIME_OPTIONS: { id: ChimeStyle; label: string; description: string }[] = [
  { id: 'classic', label: 'Classic Soundbox', description: 'Warm two-tone counter bell before speaking' },
  { id: 'marimba', label: 'Soft Marimba', description: 'Gentle acoustic wood chime' },
  { id: 'crisp', label: 'Crisp Chime', description: 'High-clarity tone for busy shop counters' },
  { id: 'none', label: 'Voice Only', description: 'Speak amount immediately without chime' },
];

export function SettingsView({
  profile,
  preferredVoiceURI,
  onChangePreferredVoiceURI,
  onSaveProfile,
  isOwner = false,
  subscriptionConfig,
  onOpenRecharge,
  installedVersionCode = APP_VERSION_CODE,
  installedVersionName = APP_VERSION_NAME,
  linkedCounterDevices = [],
  onGeneratePairingCode,
  onCancelPairingCode,
  onRevokeCounterDevice,
  onLinkCounterPhone,
}: SettingsViewProps) {
  const [shopName, setShopName] = useState(profile.shopName);
  const [mobileNumber, setMobileNumber] = useState(profile.mobileNumber);
  const [upiId, setUpiId] = useState((profile.upiId || '').toLowerCase());
  const [currency, setCurrency] = useState<CurrencyCode>(profile.currency);
  const [language, setLanguage] = useState<VoiceLanguageCode>(profile.language);
  const [voiceRate, setVoiceRate] = useState(profile.voiceRate);
  const [voiceVolume, setVoiceVolume] = useState(profile.voiceVolume);
  const [chimeStyle, setChimeStyle] = useState<ChimeStyle>(profile.chimeStyle);
  const [announcePayer, setAnnouncePayer] = useState(profile.announcePayer);
  const [announceMethod, setAnnounceMethod] = useState(profile.announceMethod);
  const [minAlertAmount, setMinAlertAmount] = useState(String(profile.minAlertAmount));
  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [upiTakenError, setUpiTakenError] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const [activePairing, setActivePairing] = useState<CounterPairing | null>(null);
  const [pairingRemainingSec, setPairingRemainingSec] = useState<number>(0);
  const [generatingCode, setGeneratingCode] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [revokingUid, setRevokingUid] = useState<string | null>(null);
  const [counterError, setCounterError] = useState<string | null>(null);

  const [showSwitchToCounter, setShowSwitchToCounter] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [joinDeviceLabel, setJoinDeviceLabel] = useState('Shop Counter Phone');
  const [joiningCounter, setJoiningCounter] = useState(false);
  const [joinCounterError, setJoinCounterError] = useState<string | null>(null);
  const joinCodeInputRef = React.useRef<HTMLInputElement | null>(null);
  const switchCounterSectionRef = React.useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!activePairing) {
      setPairingRemainingSec(0);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((activePairing.expiresAtMs - Date.now()) / 1000));
      setPairingRemainingSec(rem);
      if (rem <= 0) {
        setActivePairing(null);
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [activePairing]);

  useEffect(() => {
    if (!activePairing) return;
    if (linkedCounterDevices.some((device) => device.pairingCodeId === activePairing.id)) {
      setActivePairing(null);
    }
  }, [activePairing, linkedCounterDevices]);

  const handleGenerateCode = async () => {
    if (!onGeneratePairingCode) return;
    setCounterError(null);
    setGeneratingCode(true);
    try {
      const pairing = await onGeneratePairingCode();
      setActivePairing(pairing);
    } catch (err) {
      setCounterError(err instanceof Error ? err.message : 'Unable to generate pairing code.');
    } finally {
      setGeneratingCode(false);
    }
  };

  const handleCopyCode = async () => {
    if (!activePairing) return;
    try {
      await navigator.clipboard.writeText(activePairing.code);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // Ignore clipboard error
    }
  };

  const handleRevokeDevice = async (counterUid: string) => {
    if (!onRevokeCounterDevice) return;
    setCounterError(null);
    setRevokingUid(counterUid);
    try {
      await onRevokeCounterDevice(counterUid);
    } catch (err) {
      setCounterError(err instanceof Error ? err.message : 'Unable to remove counter device.');
    } finally {
      setRevokingUid(null);
    }
  };

  const handleOpenSwitchToCounter = () => {
    setShowSwitchToCounter(true);
    setJoinCounterError(null);
    window.setTimeout(() => {
      switchCounterSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      joinCodeInputRef.current?.focus();
    }, 60);
  };

  const handleSwitchToCounterPhone = async () => {
    if (!onLinkCounterPhone) return;
    setJoinCounterError(null);
    const cleaned = joinCode.replace(/\D/g, '').slice(0, 6);
    if (!VALIDATION.PAIRING_CODE_REGEX.test(cleaned)) {
      setJoinCounterError('Enter the 6-digit pairing code shown on the shop owner’s phone.');
      return;
    }
    setJoiningCounter(true);
    try {
      await onLinkCounterPhone(cleaned, joinDeviceLabel.trim() || 'Shop Counter Phone');
    } catch (err) {
      setJoinCounterError(
        err instanceof Error ? err.message : 'Unable to link this phone as a counter speaker.'
      );
    } finally {
      setJoiningCounter(false);
    }
  };

  useEffect(() => {
    setShopName(profile.shopName);
    setMobileNumber(profile.mobileNumber);
    setUpiId((profile.upiId || '').toLowerCase());
    setCurrency(profile.currency);
    setLanguage(profile.language);
    setVoiceRate(profile.voiceRate);
    setVoiceVolume(profile.voiceVolume);
    setChimeStyle(profile.chimeStyle);
    setAnnouncePayer(profile.announcePayer);
    setAnnounceMethod(profile.announceMethod);
    setMinAlertAmount(String(profile.minAlertAmount));
  }, [profile]);

  useEffect(() => {
    const loadVoices = () => {
      const seen = new Set<string>();
      const unique = voiceEngine.getAvailableVoices().filter((voice) => {
        const id = `${voice.voiceURI}::${voice.lang}::${voice.name}`;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      setAvailableVoices(unique);
    };
    loadVoices();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.onvoiceschanged = null;
      }
    };
  }, []);

  const previewPhrase = buildAnnouncementPhrase(
    {
      id: 'settings-preview',
      amount: 750,
      currency,
      method: 'upi',
      provider: 'Google Pay',
      payerName: 'Meera',
    },
    {
      language,
      voiceRate,
      voiceVolume,
      chimeStyle,
      announcePayer,
      announceMethod,
      voiceURI: preferredVoiceURI || undefined,
    }
  );

  const handleTestSettings = () => {
    voiceEngine.unlockAudio();
    voiceEngine.speakImmediate(
      {
        id: 'settings-test',
        amount: 750,
        currency,
        method: 'upi',
        provider: 'Google Pay',
        payerName: 'Meera',
      },
      {
        language,
        voiceRate,
        voiceVolume,
        chimeStyle,
        announcePayer,
        announceMethod,
        voiceURI: preferredVoiceURI || undefined,
      }
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setUpiTakenError(false);
    setSavedNotice(false);

    const trimmedName = shopName.trim();
    if (!trimmedName) {
      setError('Shop name is required.');
      return;
    }

    const normalizedMobile = normalizeMobileNumber(mobileNumber);
    if (
      !normalizedMobile ||
      normalizedMobile.replace(/\D/g, '').length < 10 ||
      !VALIDATION.MOBILE_REGEX.test(normalizedMobile)
    ) {
      setError('Enter a valid 10 to 15 digit mobile number.');
      return;
    }

    const trimmedUpi = upiId.trim().toLowerCase();
    if (!trimmedUpi || !VALIDATION.UPI_ID_REGEX.test(trimmedUpi)) {
      setError('Enter a valid UPI ID such as yourshop@okicici or 9876543210@ybl.');
      return;
    }

    const parsedMin = Number(minAlertAmount);
    const safeMinAlert = Number.isFinite(parsedMin)
      ? Math.max(0, Math.min(VALIDATION.MIN_ALERT_MAX, parsedMin))
      : 0;
    setSaving(true);
    try {
      await onSaveProfile({
        shopName: trimmedName,
        mobileNumber: normalizedMobile,
        upiId: trimmedUpi,
        registrationComplete: true,
        currency,
        language,
        voiceRate,
        voiceVolume,
        chimeStyle,
        announcePayer,
        announceMethod,
        minAlertAmount: safeMinAlert,
      });
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 3000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save settings.';
      setError(msg);
      setUpiTakenError(msg.toLowerCase().includes('already registered'));
    } finally {
      setSaving(false);
    }
  };

  const isValidityActive = hasActiveValidity(profile);
  const remainingDays = getRemainingValidityDays(profile.subscriptionValidUntilMs);
  const rechargeAllowedNow = canSellerRecharge(profile);
  const rechargeOpensMs = getRechargeWindowOpenMs(profile.subscriptionValidUntilMs);

  return (
    <form onSubmit={handleSubmit} className="max-w-4xl space-y-6">
      {/* Prepaid Plan & Service Validity */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            {isOwner ? (
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <CalendarClock className="w-4 h-4 text-emerald-600 shrink-0" />
            )}
            <h2 className="text-base font-semibold text-slate-900">
              {isOwner ? 'Owner Service Account' : 'Prepaid Service Validity'}
            </h2>
          </div>

          {isOwner ? (
            <p className="text-xs text-slate-600 leading-relaxed">
              Unlimited owner access. Manage seller validity, approve UPI recharges, and update prepaid plans from the{' '}
              <strong className="font-semibold text-slate-900">Owner Panel</strong>.
            </p>
          ) : subscriptionConfig && !subscriptionConfig.prepaidEnabled ? (
            <p className="text-xs text-slate-600">
              Prepaid billing is currently turned off by the service owner. All alerts are active.
            </p>
          ) : isValidityActive ? (
            <div className="space-y-1">
              <p className="text-xs text-slate-600 leading-relaxed">
                <strong className="font-semibold text-emerald-700">
                  Active · {remainingDays} {remainingDays === 1 ? 'day' : 'days'} remaining
                </strong>{' '}
                (valid until{' '}
                <strong className="font-semibold text-slate-900">
                  {formatValidityDate(profile.subscriptionValidUntilMs)}
                </strong>
                ){profile.subscriptionPlanLabel ? ` · ${profile.subscriptionPlanLabel}` : ''}.
              </p>
              {!rechargeAllowedNow && (
                <p className="text-xs text-slate-500">
                  Recharge opens {EXPIRY_REMINDER_DAYS} days before expiry (on{' '}
                  <strong className="font-medium text-slate-700">
                    {formatValidityDate(rechargeOpensMs)}
                  </strong>
                  ).
                </p>
              )}
            </div>
          ) : (
            <p className="text-xs text-amber-700 font-medium">
              No active prepaid validity. Recharge to keep voice alerts enabled.
            </p>
          )}
        </div>

        {!isOwner &&
          (!subscriptionConfig || subscriptionConfig.prepaidEnabled) &&
          rechargeAllowedNow &&
          onOpenRecharge && (
            <button
              type="button"
              onClick={onOpenRecharge}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-[44px]"
            >
              <span>Recharge Now</span>
            </button>
          )}
      </section>

      {/* Linked Counter Phones (Multi-Device Speaker Sharing under one UPI ID) */}
      {onGeneratePairingCode && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 max-w-xl">
              <div className="flex items-center gap-2">
                <Link2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <h2 className="text-base font-semibold text-slate-900">
                  Linked Counter Phones ({linkedCounterDevices.length}/{MAX_COUNTER_DEVICES})
                </h2>
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                Let up to {MAX_COUNTER_DEVICES} shop counter phones announce payments for{' '}
                <strong className="font-mono text-slate-700">{profile.upiId}</strong> under your same subscription—without needing the bank SIM or your personal Gmail on the counter phone. Each phone can turn its own speaker On or Muted independently.
              </p>
            </div>

            <button
              type="button"
              disabled={generatingCode || linkedCounterDevices.length >= MAX_COUNTER_DEVICES}
              onClick={() => void handleGenerateCode()}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-[44px]"
            >
              <Link2 className="w-3.5 h-3.5 shrink-0" />
              <span>{generatingCode ? 'Generating...' : 'Generate 6-Digit Code'}</span>
            </button>
          </div>

          {activePairing && pairingRemainingSec > 0 && (
            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <p className="text-xs font-semibold text-emerald-900">
                  One-Time Counter Pairing Code
                </p>
                <p className="font-mono text-3xl font-bold tracking-[0.28em] text-slate-900">
                  {activePairing.code}
                </p>
                <p className="text-xs text-emerald-800">
                  Expires in {Math.floor(pairingRemainingSec / 60)}:
                  {String(pairingRemainingSec % 60).padStart(2, '0')} · On the counter phone, sign in with any Gmail and tap <strong>Link as Counter Phone</strong>.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleCopyCode()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-900 bg-white border border-emerald-300 rounded-lg hover:bg-emerald-100/50 cursor-pointer min-h-[40px]"
                >
                  {copiedCode ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const id = activePairing.id;
                    setActivePairing(null);
                    if (onCancelPairingCode) void onCancelPairingCode(id);
                  }}
                  className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer min-h-[40px]"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {counterError && (
            <p className="text-xs text-red-700" role="alert">
              {counterError}
            </p>
          )}

          {linkedCounterDevices.length > 0 ? (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {linkedCounterDevices.map((device) => (
                <div
                  key={device.counterUid}
                  className="px-4 py-3 flex items-center justify-between gap-3 bg-white"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Smartphone className="w-4 h-4 text-emerald-600 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 truncate">
                        {device.deviceLabel}
                      </p>
                      <p className="text-xs text-slate-500 truncate">
                        {device.counterEmail || 'Linked Google account'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={revokingUid === device.counterUid}
                    onClick={() => void handleRevokeDevice(device.counterUid)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-[36px]"
                  >
                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                    <span>{revokingUid === device.counterUid ? 'Removing...' : 'Remove'}</span>
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              No extra counter phones linked yet. You can also sign in with your own Gmail on a second phone for automatic sync.
            </p>
          )}

          {onLinkCounterPhone && !isOwner && (
            <div
              ref={switchCounterSectionRef}
              className="pt-4 border-t border-slate-100 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-slate-900">
                    Use this phone as another shop&apos;s Counter Phone?
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Enter a 6-digit pairing code to announce another registered UPI ID on this phone.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowSwitchToCounter((prev) => !prev);
                    setJoinCounterError(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer min-h-[36px]"
                >
                  <Link2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{showSwitchToCounter ? 'Hide' : 'Enter 6-Digit Code'}</span>
                </button>
              </div>

              {showSwitchToCounter && (
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                  <p className="text-xs text-slate-600 leading-relaxed">
                    While linked, this phone will <strong>only</strong> announce the paired shop&apos;s UPI payments and pause alerts for{' '}
                    <span className="font-mono text-slate-900">{profile.upiId}</span>. Your own shop data stays saved and resumes whenever you tap <strong>Unlink Counter Phone</strong>.
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="settings-join-code" className="block text-xs font-medium text-slate-700 mb-1">
                        6-Digit Pairing Code
                      </label>
                      <input
                        ref={joinCodeInputRef}
                        id="settings-join-code"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={joinCode}
                        onChange={(e) => {
                          setJoinCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                          setJoinCounterError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleSwitchToCounterPhone();
                          }
                        }}
                        placeholder="123456"
                        className="w-full px-3 py-2 font-mono tracking-[0.25em] text-sm font-bold text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                      />
                    </div>

                    <div>
                      <label htmlFor="settings-join-label" className="block text-xs font-medium text-slate-700 mb-1">
                        This Phone&apos;s Label
                      </label>
                      <input
                        id="settings-join-label"
                        type="text"
                        maxLength={VALIDATION.DEVICE_LABEL_MAX}
                        value={joinDeviceLabel}
                        onChange={(e) => setJoinDeviceLabel(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleSwitchToCounterPhone();
                          }
                        }}
                        placeholder="Billing Counter Phone"
                        className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
                      />
                    </div>
                  </div>

                  {joinCounterError && (
                    <p className="text-xs text-red-700" role="alert">
                      {joinCounterError}
                    </p>
                  )}

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={joiningCounter || joinCode.replace(/\D/g, '').length !== 6}
                      onClick={() => void handleSwitchToCounterPhone()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer min-h-[40px]"
                    >
                      <Link2 className="w-3.5 h-3.5 shrink-0" />
                      <span>{joiningCounter ? 'Linking...' : 'Switch to Counter Phone Mode'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowSwitchToCounter(false);
                        setJoinCounterError(null);
                      }}
                      className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer min-h-[40px]"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Registered Seller Details */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Registered Seller Details</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Your UPI QR code is generated directly from this registered UPI ID — no payment gateway required
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="settings-shop-name" className="block text-xs font-medium text-slate-700 mb-1.5">
              Shop / Business Name
            </label>
            <input
              id="settings-shop-name"
              type="text"
              required
              maxLength={VALIDATION.SHOP_NAME_MAX}
              value={shopName}
              onChange={(e) => setShopName(e.target.value)}
              className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
            />
          </div>

          <div>
            <label htmlFor="settings-mobile" className="block text-xs font-medium text-slate-700 mb-1.5">
              Mobile Number
            </label>
            <input
              id="settings-mobile"
              type="tel"
              required
              maxLength={VALIDATION.MOBILE_MAX}
              value={mobileNumber}
              onChange={(e) => setMobileNumber(e.target.value)}
              placeholder="9876543210"
              className="w-full px-3 py-2 font-mono tabular-nums text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
            />
          </div>

          <div>
            <label htmlFor="settings-upi-id" className="block text-xs font-medium text-slate-700 mb-1.5">
              Registered UPI ID (VPA)
            </label>
            <input
              id="settings-upi-id"
              type="text"
              required
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={VALIDATION.UPI_ID_MAX}
              value={upiId}
              onChange={(e) => setUpiId(e.target.value.toLowerCase())}
              placeholder="yourshop@okaxis"
              className="w-full px-3 py-2 font-mono text-sm lowercase text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
            />
          </div>

          <div>
            <label htmlFor="settings-min-alert" className="block text-xs font-medium text-slate-700 mb-1.5">
              Minimum Amount for Voice Alert ({CURRENCY_META[currency].symbol})
            </label>
            <input
              id="settings-min-alert"
              type="number"
              min="0"
              max={VALIDATION.MIN_ALERT_MAX}
              value={minAlertAmount}
              onChange={(e) => setMinAlertAmount(e.target.value)}
              className="w-full px-3 py-2 font-mono tabular-nums text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
            />
          </div>
        </div>
      </section>

      {/* Voice Alert Preferences */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Voice Alert Preferences</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Configure announcement language, speaker speed, chime tone, and spoken details
            </p>
          </div>

          <button
            type="button"
            onClick={handleTestSettings}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-900 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Volume2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>Test Current Settings</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="settings-language" className="block text-xs font-medium text-slate-700 mb-1.5">
              Announcement Language
            </label>
            <select
              id="settings-language"
              value={language}
              onChange={(e) => setLanguage(e.target.value as VoiceLanguageCode)}
              className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
            >
              {VOICE_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label} ({l.nativeLabel})
                </option>
              ))}
            </select>
            {language !== 'en-IN' &&
              availableVoices.length > 0 &&
              !voiceEngine.hasVoiceForLanguage(language) && (
                <p className="mt-1.5 text-xs text-amber-700 leading-relaxed">
                  {VOICE_LANGUAGES.find((l) => l.code === language)?.label} voice is not installed in this browser, so full English will be spoken here until a regional TTS voice pack is installed on your device.
                </p>
              )}
          </div>

          <div>
            <label htmlFor="settings-voice" className="block text-xs font-medium text-slate-700 mb-1.5">
              Device Speaker Voice (local preference)
            </label>
            <select
              id="settings-voice"
              value={preferredVoiceURI}
              onChange={(e) => onChangePreferredVoiceURI(e.target.value)}
              className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
            >
              <option value="">Automatic (Best match for language)</option>
              {availableVoices.map((voice, idx) => (
                <option key={`${voice.voiceURI}-${voice.lang}-${idx}`} value={voice.voiceURI}>
                  {voice.name} ({voice.lang})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-2">
          <div>
            <div className="flex items-center justify-between text-xs mb-2">
              <label htmlFor="settings-volume" className="font-medium text-slate-700">
                Speaker Volume
              </label>
              <span className="font-mono tabular-nums text-slate-600">
                {Math.round(voiceVolume * 100)}%
              </span>
            </div>
            <input
              id="settings-volume"
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={voiceVolume}
              onChange={(e) => setVoiceVolume(Number(e.target.value))}
              className="w-full accent-emerald-600 cursor-pointer"
            />
          </div>

          <div>
            <div className="flex items-center justify-between text-xs mb-2">
              <label htmlFor="settings-rate" className="font-medium text-slate-700">
                Speech Speed
              </label>
              <span className="font-mono tabular-nums text-slate-600">
                {voiceRate.toFixed(2)}x
              </span>
            </div>
            <input
              id="settings-rate"
              type="range"
              min={VALIDATION.VOICE_RATE_MIN}
              max={VALIDATION.VOICE_RATE_MAX}
              step="0.05"
              value={voiceRate}
              onChange={(e) => setVoiceRate(Number(e.target.value))}
              className="w-full accent-emerald-600 cursor-pointer"
            />
          </div>
        </div>

        <div className="pt-2">
          <p className="text-xs font-medium text-slate-700 mb-2.5">Pre-Announcement Chime</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {CHIME_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setChimeStyle(opt.id);
                  voiceEngine.unlockAudio();
                  void voiceEngine.playChime(opt.id, voiceVolume, 'upi');
                }}
                className={`text-left px-4 py-3 rounded-lg border transition-colors cursor-pointer ${
                  chimeStyle === opt.id
                    ? 'border-emerald-600 bg-emerald-50/50 text-slate-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <p className="text-sm font-semibold text-slate-900">{opt.label}</p>
                <p className="text-xs text-slate-500 mt-0.5">{opt.description}</p>
              </button>
            ))}
          </div>
        </div>

        <div className="pt-4 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={announceMethod}
              onChange={(e) => setAnnounceMethod(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-emerald-600 rounded cursor-pointer"
            />
            <span>
              <span className="block text-sm font-medium text-slate-900">Mention &ldquo;on UPI&rdquo;</span>
              <span className="block text-xs text-slate-500">
                Includes the payment rail after speaking the amount
              </span>
            </span>
          </label>

          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={announcePayer}
              onChange={(e) => setAnnouncePayer(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-emerald-600 rounded cursor-pointer"
            />
            <span>
              <span className="block text-sm font-medium text-slate-900">Announce buyer name</span>
              <span className="block text-xs text-slate-500">
                Speaks the sender&apos;s name when parsed from SMS or entered
              </span>
            </span>
          </label>
        </div>

        <div className="pt-4 border-t border-slate-100">
          <p className="text-xs text-slate-500 mb-1">Example spoken announcement</p>
          <p className="text-sm font-medium text-slate-900">&ldquo;{previewPhrase}&rdquo;</p>
        </div>
      </section>

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 space-y-2.5" role="alert">
          <p className="text-sm text-red-800 leading-relaxed">{error}</p>
          {upiTakenError && onLinkCounterPhone && !isOwner && (
            <button
              type="button"
              onClick={handleOpenSwitchToCounter}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer min-h-[38px]"
            >
              <Link2 className="w-3.5 h-3.5 shrink-0" />
              <span>Enter 6-Digit Counter Pairing Code</span>
            </button>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-4">
        <div className="min-h-[20px]">
          {savedNotice && (
            <p className="text-xs font-medium text-emerald-700 flex items-center gap-1.5" role="status">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Seller details and voice preferences saved.</span>
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer min-h-[44px]"
        >
          <Save className="w-4 h-4 shrink-0" />
          <span>{saving ? 'Saving...' : 'Save Seller & Voice Settings'}</span>
        </button>
      </div>

      <p className="text-xs font-mono text-slate-400 pt-2">
        BiAp Sound v{installedVersionName} · Build {installedVersionCode}
      </p>
    </form>
  );
}
