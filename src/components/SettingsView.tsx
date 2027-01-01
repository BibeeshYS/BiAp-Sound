import React, { useEffect, useState } from 'react';
import { Volume2, CheckCircle2, Save, ShieldCheck, CalendarClock } from 'lucide-react';
import {
  CURRENCY_META,
  EXPIRY_REMINDER_DAYS,
  VALIDATION,
  VOICE_LANGUAGES,
  canSellerRecharge,
  formatValidityDate,
  getRechargeWindowOpenMs,
  getRemainingValidityDays,
  hasActiveValidity,
  type ChimeStyle,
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
}: SettingsViewProps) {
  const [shopName, setShopName] = useState(profile.shopName);
  const [mobileNumber, setMobileNumber] = useState(profile.mobileNumber);
  const [upiId, setUpiId] = useState(profile.upiId);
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
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setShopName(profile.shopName);
    setMobileNumber(profile.mobileNumber);
    setUpiId(profile.upiId);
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

    const trimmedUpi = upiId.trim();
    if (!trimmedUpi || !VALIDATION.UPI_ID_REGEX.test(trimmedUpi)) {
      setError('Enter a valid UPI ID such as yourshop@okicici or 9876543210@ybl.');
      return;
    }

    const parsedMin = Number(minAlertAmount) || 0;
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
        minAlertAmount: Math.max(0, parsedMin),
      });
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save settings.');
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
              maxLength={VALIDATION.UPI_ID_MAX}
              value={upiId}
              onChange={(e) => setUpiId(e.target.value)}
              placeholder="yourshop@okaxis"
              className="w-full px-3 py-2 font-mono text-sm text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-emerald-600"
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
        <p className="text-sm text-red-700" role="alert">
          {error}
        </p>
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
    </form>
  );
}
