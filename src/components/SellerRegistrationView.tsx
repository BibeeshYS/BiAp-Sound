import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Volume2, ArrowRight, LogOut } from 'lucide-react';
import {
  VALIDATION,
  VOICE_LANGUAGES,
  type MerchantProfile,
  type VoiceLanguageCode,
} from '../types';
import { voiceEngine } from '../lib/voiceEngine';

interface SellerRegistrationViewProps {
  profile: MerchantProfile;
  userEmail?: string | null;
  onCompleteRegistration: (data: {
    shopName: string;
    upiId: string;
    language: VoiceLanguageCode;
  }) => Promise<void>;
  onSignOut: () => Promise<void>;
}

const UPI_HANDLES = ['@okaxis', '@okhdfcbank', '@ybl', '@paytm', '@upi'] as const;

export function SellerRegistrationView({
  profile,
  userEmail,
  onCompleteRegistration,
  onSignOut,
}: SellerRegistrationViewProps) {
  const [upiId, setUpiId] = useState(profile.upiId || '');
  const [shopName, setShopName] = useState(profile.shopName || '');
  const [language, setLanguage] = useState<VoiceLanguageCode>(profile.language || 'en-IN');
  const [qrPreviewUrl, setQrPreviewUrl] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmedUpi = upiId.trim();
  const isUpiValid = trimmedUpi.length > 0 && VALIDATION.UPI_ID_REGEX.test(trimmedUpi);

  useEffect(() => {
    let cancelled = false;
    if (!isUpiValid) {
      setQrPreviewUrl('');
      return;
    }
    const params = new URLSearchParams({
      pa: trimmedUpi,
      pn: shopName.trim() || 'Shop',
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
  }, [isUpiValid, trimmedUpi, shopName]);

  const handleApplyHandle = (handle: string) => {
    const base = upiId.split('@')[0].trim().replace(/[^a-zA-Z0-9._-]/g, '');
    setUpiId(`${base || 'myshop'}${handle}`);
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!isUpiValid) {
      setError('Enter a valid UPI ID such as yourshop@okaxis or 9876543210@ybl.');
      return;
    }

    const cleanShop = shopName.trim() || trimmedUpi.split('@')[0];

    setSubmitting(true);
    voiceEngine.unlockAudio();
    try {
      await onCompleteRegistration({
        shopName: cleanShop,
        upiId: trimmedUpi,
        language,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save your UPI ID.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="w-full border-b border-slate-200 bg-white">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            BiAp Sound
          </span>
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

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-8 lg:py-14">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-stretch">
          <section className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 flex flex-col justify-between">
            <div>
              <p className="text-xs font-semibold text-emerald-700 mb-1.5">Quick Setup</p>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 mb-2">
                Enter your UPI ID
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed mb-6">
                Buyers will scan your UPI QR code and pay straight into this UPI ID. No payment gateway or fees.
              </p>

              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label htmlFor="reg-upi" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Your UPI ID
                  </label>
                  <input
                    id="reg-upi"
                    type="text"
                    required
                    autoFocus
                    maxLength={VALIDATION.UPI_ID_MAX}
                    value={upiId}
                    onChange={(e) => setUpiId(e.target.value)}
                    placeholder="e.g. 9876543210@ybl or myshop@okaxis"
                    className="w-full px-3.5 py-3 font-mono text-base text-slate-900 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-emerald-600"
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
                    disabled={submitting}
                    className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 disabled:opacity-60 transition-colors cursor-pointer min-h-[48px]"
                  >
                    <span>{submitting ? 'Saving UPI ID...' : 'Continue to Voice Alerts'}</span>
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
          </section>
        </div>
      </main>
    </div>
  );
}
