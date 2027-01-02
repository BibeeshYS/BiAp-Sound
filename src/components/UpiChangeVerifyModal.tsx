import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardPaste,
  ExternalLink,
  Settings,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { SimSlotFilter, VoiceLanguageCode } from '../types';
import { matchesAccountLast4, verifyReceivedSms } from '../lib/upiSmsParser';
import { voiceEngine } from '../lib/voiceEngine';
import {
  addNativePaymentListener,
  drainPendingNativePayments,
  isNativeAndroidApp,
  openNativeExternalUrl,
  syncNativeAlertConfig,
  type NativeAlertStatus,
  type NativeDetectedPayment,
} from '../lib/nativePaymentAlert';

interface UpiChangeVerifyModalProps {
  currentUpiId: string;
  newUpiId: string;
  shopName: string;
  language: VoiceLanguageCode;
  simSlotFilter: SimSlotFilter;
  accountLast4: string;
  restoreConfig: {
    minAlertAmount: number;
    simSlotFilter: SimSlotFilter;
    accountLast4: string;
    language: VoiceLanguageCode;
  };
  nativeStatus?: NativeAlertStatus;
  onOpenNotificationAccess?: () => Promise<void>;
  onRequestSmsPermission?: () => Promise<void>;
  onVerified: () => Promise<void>;
  onCancel: () => void;
}

function createVerifyCode(): string {
  return String(1000 + Math.floor(Math.random() * 9000));
}

export function UpiChangeVerifyModal({
  currentUpiId,
  newUpiId,
  shopName,
  language,
  simSlotFilter,
  accountLast4,
  restoreConfig,
  nativeStatus,
  onOpenNotificationAccess,
  onRequestSmsPermission,
  onVerified,
  onCancel,
}: UpiChangeVerifyModalProps) {
  const [verifyCode] = useState<string>(() => createVerifyCode());
  const [qrUrl, setQrUrl] = useState('');
  const [smsText, setSmsText] = useState('');
  const [launchingUpi, setLaunchingUpi] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifiedLabel, setVerifiedLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submittedRef = useRef(false);
  const mountedAtRef = useRef<number>(Date.now());

  const cleanUpi = newUpiId.trim().toLowerCase();
  const cleanAccountLast4 = accountLast4.replace(/\D/g, '').slice(0, 4);
  const isAndroid = Boolean(nativeStatus?.isNativeAndroid || isNativeAndroidApp());

  const verifyUpiUri = useMemo(() => {
    const params = new URLSearchParams({
      pa: cleanUpi,
      pn: shopName.trim() || 'My Shop',
      am: '1.00',
      cu: 'INR',
      tn: `BiApVerify-${verifyCode}`,
    });
    return `upi://pay?${params.toString()}`;
  }, [cleanUpi, shopName, verifyCode]);

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(verifyUpiUri, {
      width: 280,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (!cancelled) setQrUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [verifyUpiUri]);

  const completeVerification = useCallback(
    async (provider: string, sourceLabel: string, alreadySpoken: boolean) => {
      if (submittedRef.current) return;
      submittedRef.current = true;
      setError(null);
      setVerifiedLabel(sourceLabel);
      setVerifying(true);

      if (!alreadySpoken) {
        voiceEngine.unlockAudio();
        voiceEngine.speakImmediate(
          {
            id: `reverify-1rs-${verifyCode}`,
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
        await onVerified();
      } catch (err) {
        submittedRef.current = false;
        setVerifiedLabel(null);
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to save your new UPI ID after verification. Please try again.'
        );
      } finally {
        setVerifying(false);
      }
    },
    [language, onVerified, verifyCode]
  );

  // Temporarily allow ₹1 credits and apply the pending SIM / account filters while verifying
  useEffect(() => {
    if (!isAndroid) return;

    void syncNativeAlertConfig({
      enabled: true,
      language,
      minAlertAmount: 1,
      allowUpiApps: true,
      allowBankSms: true,
      simSlotFilter,
      accountLast4: cleanAccountLast4,
    });

    const handleDetected = (item: NativeDetectedPayment) => {
      if (Math.abs(item.amount - 1) > 0.01) return;
      if (item.timestamp && item.timestamp < mountedAtRef.current - 5_000) return;
      const sourceLabel =
        item.sourceType === 'bank_sms'
          ? 'Auto-verified via Bank SMS'
          : `Auto-verified via ${item.provider || 'UPI'} notification`;
      void completeVerification(item.provider || 'UPI', sourceLabel, Boolean(item.alreadySpoken));
    };

    const removeListener = addNativePaymentListener(handleDetected);
    const checkPending = async () => {
      const pending = await drainPendingNativePayments();
      const match = pending.find(
        (p) =>
          Math.abs(p.amount - 1) <= 0.01 &&
          (!p.timestamp || p.timestamp >= mountedAtRef.current - 5_000)
      );
      if (match) handleDetected(match);
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void checkPending();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      removeListener();
      document.removeEventListener('visibilitychange', onVisible);
      void syncNativeAlertConfig({
        language: restoreConfig.language,
        minAlertAmount: restoreConfig.minAlertAmount,
        simSlotFilter: restoreConfig.simSlotFilter,
        accountLast4: restoreConfig.accountLast4,
      });
    };
  }, [
    isAndroid,
    language,
    simSlotFilter,
    cleanAccountLast4,
    restoreConfig.language,
    restoreConfig.minAlertAmount,
    restoreConfig.simSlotFilter,
    restoreConfig.accountLast4,
    completeVerification,
  ]);

  const smsPreview = useMemo(() => {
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
    await completeVerification(result.payment.provider, 'Verified from ₹1 bank credit SMS', false);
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
      setError('Paste the ₹1 credit SMS into the box below and tap Verify ₹1 SMS.');
    }
  };

  const handleOpenUpiApp = async () => {
    setLaunchingUpi(true);
    setError(null);
    try {
      const opened = await openNativeExternalUrl(verifyUpiUri);
      if (!opened) {
        setError('No UPI app opened automatically. Please scan the ₹1 QR code from another phone or UPI app.');
      }
    } catch {
      setError('No UPI app opened automatically. Please scan the ₹1 QR code from another phone or UPI app.');
    } finally {
      setLaunchingUpi(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upi-reverify-title"
    >
      <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto bg-white border border-slate-200 rounded-2xl shadow-xl p-5 sm:p-6 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Re-Verification Required for New UPI ID</span>
            </p>
            <h3 id="upi-reverify-title" className="text-lg font-bold text-slate-900">
              Verify {cleanUpi} with ₹1 QR
            </h3>
            <p className="text-xs text-slate-500 break-all">
              Changing from <span className="font-mono text-slate-700">{currentUpiId || 'none'}</span> to{' '}
              <span className="font-mono font-semibold text-slate-900">{cleanUpi}</span>. Your current UPI stays active until ₹1 is verified.
            </p>
          </div>
          <button
            type="button"
            disabled={verifying}
            onClick={onCancel}
            aria-label="Cancel UPI change"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-5 items-start">
          {/* Left: ₹1 QR */}
          <div className="sm:col-span-5 bg-slate-900 text-white rounded-2xl p-4 flex flex-col items-center text-center space-y-3">
            <div className="bg-white p-2.5 rounded-xl">
              {qrUrl ? (
                <img
                  src={qrUrl}
                  alt={`₹1 verification QR for ${cleanUpi}`}
                  referrerPolicy="no-referrer"
                  className="w-40 h-40 block"
                />
              ) : (
                <div className="w-40 h-40 flex items-center justify-center text-xs text-slate-500">
                  Generating QR...
                </div>
              )}
            </div>
            <p className="font-mono text-[11px] text-slate-300">
              Amount: ₹1.00 · Ref: {verifyCode}
            </p>
            {isAndroid ? (
              <button
                type="button"
                disabled={launchingUpi || verifying}
                onClick={() => void handleOpenUpiApp()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold text-slate-950 bg-emerald-400 rounded-xl hover:bg-emerald-300 disabled:opacity-60 cursor-pointer min-h-[42px]"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                <span>{launchingUpi ? 'Opening...' : 'Open UPI App to Pay ₹1'}</span>
              </button>
            ) : (
              <a
                href={verifyUpiUri}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold text-slate-950 bg-emerald-400 rounded-xl hover:bg-emerald-300 min-h-[42px]"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                <span>Open UPI App to Pay ₹1</span>
              </a>
            )}
          </div>

          {/* Right: Live status & SMS fallback */}
          <div className="sm:col-span-7 space-y-4">
            {verifiedLabel ? (
              <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-1">
                <p className="text-sm font-semibold text-emerald-900 inline-flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span>₹1 Received — New UPI Verified</span>
                </p>
                <p className="text-xs text-emerald-800">
                  {verifiedLabel} · Saving your updated UPI ID...
                </p>
              </div>
            ) : isAndroid ? (
              <div className="space-y-2.5">
                {nativeStatus && !nativeStatus.hasSmsPermission && onRequestSmsPermission && (
                  <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 space-y-2">
                    <p className="text-xs text-amber-950 leading-relaxed">
                      Allow <strong>Direct Bank SMS Reader</strong> to detect the ₹1 credit automatically.
                    </p>
                    <button
                      type="button"
                      onClick={() => void onRequestSmsPermission()}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 cursor-pointer min-h-[38px]"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Allow Bank SMS Access</span>
                    </button>
                  </div>
                )}

                {nativeStatus?.hasSmsPermission || nativeStatus?.hasPermission ? (
                  <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 leading-relaxed">
                    <strong>Waiting for live ₹1 credit...</strong> Pay ₹1 to{' '}
                    <span className="font-mono">{cleanUpi}</span> using the QR code. Changes save automatically when your bank SMS or UPI notification arrives.
                  </div>
                ) : (
                  onOpenNotificationAccess && (
                    <button
                      type="button"
                      onClick={() => void onOpenNotificationAccess()}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer min-h-[38px]"
                    >
                      <Settings className="w-3.5 h-3.5" />
                      <span>Enable Notification Access</span>
                    </button>
                  )
                )}
              </div>
            ) : (
              <p className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 leading-relaxed">
                Scan the ₹1 QR code from any UPI app. Confirm your bank-registered name appears before paying, then paste the received ₹1 credit SMS below.
              </p>
            )}

            {!verifiedLabel && (
              <div className="space-y-2.5 pt-2 border-t border-slate-100">
                <p className="text-xs font-semibold text-slate-700">
                  Or verify with received ₹1 bank credit SMS
                </p>
                <button
                  type="button"
                  disabled={verifying}
                  onClick={() => void handlePasteSms()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 bg-slate-100 rounded-lg hover:bg-slate-200 disabled:opacity-60 cursor-pointer min-h-[38px]"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  <span>Paste ₹1 Credit SMS from Clipboard</span>
                </button>
                <textarea
                  rows={3}
                  value={smsText}
                  onChange={(e) => {
                    setSmsText(e.target.value);
                    setError(null);
                  }}
                  placeholder="Paste the ₹1 credit SMS received on your bank mobile number..."
                  className="w-full px-3 py-2 text-xs text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-emerald-600"
                />
                {smsPreview?.status === 'rejected' && (
                  <p className="text-xs text-amber-800">{smsPreview.reason}</p>
                )}
                <button
                  type="button"
                  disabled={verifying || !smsText.trim()}
                  onClick={() => void verifyManualSms(smsText)}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 disabled:opacity-50 cursor-pointer min-h-[42px]"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Verify ₹1 SMS &amp; Save New UPI</span>
                </button>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end pt-3 border-t border-slate-100">
          <button
            type="button"
            disabled={verifying}
            onClick={onCancel}
            className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 cursor-pointer min-h-[40px]"
          >
            Cancel Change
          </button>
        </div>
      </div>
    </div>
  );
}
