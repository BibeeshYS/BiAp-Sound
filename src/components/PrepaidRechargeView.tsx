import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  CheckCircle2,
  Clock,
  Copy,
  Check,
  ExternalLink,
  LogOut,
  ShieldAlert,
  Sparkles,
  ArrowLeft,
  AlertCircle,
  Send,
} from 'lucide-react';
import {
  EXPIRY_REMINDER_DAYS,
  canSellerRecharge,
  formatDateAndTime,
  formatValidityDate,
  getRechargeWindowOpenMs,
  getRemainingValidityDays,
  hasActiveValidity,
  isFreeTrialPlan,
  type MerchantProfile,
  type PrepaidPlanCode,
  type RechargeRequest,
  type SubscriptionConfig,
} from '../types';
import { isNativeAndroidApp, openNativeExternalUrl } from '../lib/nativePaymentAlert';

interface PrepaidRechargeViewProps {
  mode: 'locked' | 'renew';
  profile: MerchantProfile;
  userEmail?: string | null;
  config: SubscriptionConfig;
  myRequests: RechargeRequest[];
  onSubmitRequest: (input: {
    planCode: PrepaidPlanCode;
    planDays: number;
    amount: number;
    utrReference: string;
  }) => Promise<void>;
  onSignOut: () => Promise<void>;
  onCloseRenew?: () => void;
}

export function PrepaidRechargeView({
  mode,
  profile,
  userEmail,
  config,
  myRequests,
  onSubmitRequest,
  onSignOut,
  onCloseRenew,
}: PrepaidRechargeViewProps) {
  const [selectedPlan, setSelectedPlan] = useState<PrepaidPlanCode>('plan_30');
  const [utrReference, setUtrReference] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [launchingUpi, setLaunchingUpi] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedSuccess, setSubmittedSuccess] = useState(false);

  const isActive = hasActiveValidity(profile);
  const remainingDays = getRemainingValidityDays(profile.subscriptionValidUntilMs);
  const rechargeEligible = canSellerRecharge(profile);
  const rechargeOpenMs = getRechargeWindowOpenMs(profile.subscriptionValidUntilMs);
  const onFreeTrial = isFreeTrialPlan(profile);

  const plans = useMemo(() => {
    const p30PerDay = config.plan30Price / Math.max(1, config.plan30Days);
    const p90PerDay = config.plan90Price / Math.max(1, config.plan90Days);
    const equivalent3Months = Math.round(p30PerDay * config.plan90Days);
    const savings90 = Math.max(0, equivalent3Months - config.plan90Price);

    return [
      {
        code: 'plan_30' as PrepaidPlanCode,
        title: `${config.plan30Days} Days Pack`,
        days: config.plan30Days,
        price: config.plan30Price,
        subtext: `₹${p30PerDay.toFixed(2)} / day`,
        highlight: '',
      },
      {
        code: 'plan_90' as PrepaidPlanCode,
        title: `${config.plan90Days} Days Pack`,
        days: config.plan90Days,
        price: config.plan90Price,
        subtext: `₹${p90PerDay.toFixed(2)} / day`,
        highlight: savings90 > 0 ? `Save ₹${savings90}` : 'Best value',
      },
    ];
  }, [config]);

  const activePlan = plans.find((p) => p.code === selectedPlan) || plans[0];
  const canPayViaUpi = Boolean(config.upiPaymentEnabled && config.billingUpiId.trim());

  const upiPayUri = useMemo(() => {
    if (!canPayViaUpi) return '';
    const params = new URLSearchParams({
      pa: config.billingUpiId.trim(),
      pn: config.billingPayeeName.trim() || 'BiAp Sound Prepaid',
      am: activePlan.price.toFixed(2),
      cu: 'INR',
      tn: `BiApSound-${activePlan.days}d-${profile.mobileNumber.slice(-4) || 'seller'}`,
    });
    return `upi://pay?${params.toString()}`;
  }, [canPayViaUpi, config.billingUpiId, config.billingPayeeName, activePlan, profile.mobileNumber]);

  useEffect(() => {
    let cancelled = false;
    if (!upiPayUri) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(upiPayUri, {
      width: 240,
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
  }, [upiPayUri]);

  const handleCopyUpi = async () => {
    if (!config.billingUpiId) return;
    try {
      await navigator.clipboard.writeText(config.billingUpiId);
      setCopiedUpi(true);
      window.setTimeout(() => setCopiedUpi(false), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const handleOpenNativeUpiApp = async () => {
    if (!upiPayUri) return;
    setLaunchingUpi(true);
    setError(null);
    try {
      const opened = await openNativeExternalUrl(upiPayUri);
      if (!opened) {
        setError('No UPI app could be opened automatically. Please scan the QR code or copy the UPI ID to pay.');
      }
    } catch {
      setError('No UPI app could be opened automatically. Please scan the QR code or copy the UPI ID to pay.');
    } finally {
      setLaunchingUpi(false);
    }
  };

  const cleanSubmittedUtr = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    // Strip common copy-pasted prefixes such as "UTR:", "UPI Ref No:", "RRN -"
    const withoutLabel = trimmed.replace(
      /^(?:upi\s*)?(?:utr|ref(?:\s*no\.?|\s*id)?|rrn|txn(?:\s*id)?|transaction\s*id)\s*[:#\-]?\s*/i,
      ''
    );
    return withoutLabel.replace(/[^a-zA-Z0-9_-]/g, '');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmittedSuccess(false);

    const cleanedUtr = cleanSubmittedUtr(utrReference);
    if (canPayViaUpi && cleanedUtr.length < 6) {
      setError('Enter the UPI UTR / Reference number from your payment receipt (minimum 6 characters).');
      return;
    }

    if (canPayViaUpi && cleanedUtr) {
      const normalizedNew = cleanedUtr.toUpperCase();
      const duplicatePending = myRequests.find(
        (r) => r.status === 'pending' && r.utrReference.trim().toUpperCase() === normalizedNew
      );
      if (duplicatePending) {
        setError(`UTR ${cleanedUtr} is already submitted and awaiting approval.`);
        return;
      }
    }

    setSubmitting(true);
    try {
      await onSubmitRequest({
        planCode: activePlan.code,
        planDays: activePlan.days,
        amount: activePlan.price,
        utrReference: cleanedUtr,
      });
      setUtrReference('');
      setSubmittedSuccess(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit recharge request.');
    } finally {
      setSubmitting(false);
    }
  };

  const pendingRequest = myRequests.find((r) => r.status === 'pending');

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="w-full border-b border-slate-200 bg-white">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            {mode === 'renew' && onCloseRenew ? (
              <button
                type="button"
                onClick={onCloseRenew}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-700 hover:text-slate-900 cursor-pointer min-h-[40px]"
              >
                <ArrowLeft className="w-4 h-4 shrink-0" />
                <span>Back</span>
              </button>
            ) : (
              <>
                <img
                  src="/biap-logo.png"
                  alt="BiAp Sound logo"
                  referrerPolicy="no-referrer"
                  className="w-7 h-7 rounded-lg object-cover shrink-0"
                />
                <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
                  BiAp Sound
                </span>
              </>
            )}
          </div>

          <span className="hidden sm:inline text-xs text-slate-500 truncate">
            {userEmail || profile.sellerEmail}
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

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 pt-6 pb-[calc(3rem+env(safe-area-inset-bottom))] space-y-6">
        {/* Status Banner */}
        <section
          className={`rounded-2xl border p-5 sm:p-6 ${
            isActive
              ? 'bg-emerald-50 border-emerald-200'
              : profile.subscriptionStatus === 'suspended'
                ? 'bg-red-50 border-red-200'
                : 'bg-amber-50 border-amber-200'
          }`}
        >
          <div className="flex items-start gap-3">
            {isActive ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
            ) : (
              <ShieldAlert
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  profile.subscriptionStatus === 'suspended' ? 'text-red-700' : 'text-amber-700'
                }`}
              />
            )}
            <div className="space-y-1 min-w-0">
              <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">
                {isActive
                  ? onFreeTrial
                    ? `15-Day Free Trial Active · ${remainingDays} ${remainingDays === 1 ? 'day' : 'days'} left`
                    : `Prepaid Plan Active · ${remainingDays} ${remainingDays === 1 ? 'day' : 'days'} left`
                  : profile.subscriptionStatus === 'suspended'
                    ? 'Service Validity Suspended'
                    : onFreeTrial && profile.subscriptionValidUntilMs > 0
                      ? '15-Day Free Trial Ended — Recharge Required'
                      : profile.subscriptionValidUntilMs > 0
                        ? 'Prepaid Validity Expired — Recharge Required'
                        : 'Prepaid Recharge Required to Activate'}
              </h1>
              <p className="text-sm text-slate-700 leading-relaxed">
                {isActive ? (
                  rechargeEligible ? (
                    <>
                      Valid until{' '}
                      <strong className="font-semibold text-slate-900">
                        {formatValidityDate(profile.subscriptionValidUntilMs)}
                      </strong>
                      . Your recharge window is now open — any recharge stacks onto your remaining validity.
                    </>
                  ) : (
                    <>
                      Valid until{' '}
                      <strong className="font-semibold text-slate-900">
                        {formatValidityDate(profile.subscriptionValidUntilMs)}
                      </strong>
                      . Recharge opens {EXPIRY_REMINDER_DAYS} days before expiry (on{' '}
                      <strong className="font-semibold text-slate-900">
                        {formatValidityDate(rechargeOpenMs)}
                      </strong>
                      ).
                    </>
                  )
                ) : (
                  <>
                    Instant UPI voice alerts and your counter soundbox for{' '}
                    <strong className="font-semibold text-slate-900">{profile.shopName}</strong>{' '}
                    require active prepaid validity. Choose a prepaid plan below to continue.
                  </>
                )}
              </p>
            </div>
          </div>
        </section>

        {/* Plan Selection */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">1. Choose a Prepaid Plan</h2>
            <span className="text-xs text-slate-500 font-mono">{profile.mobileNumber}</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {plans.map((plan) => {
              const selected = selectedPlan === plan.code;
              return (
                <button
                  key={plan.code}
                  type="button"
                  onClick={() => {
                    setSelectedPlan(plan.code);
                    setError(null);
                  }}
                  className={`text-left rounded-2xl border p-5 transition-colors cursor-pointer ${
                    selected
                      ? 'border-emerald-600 bg-white ring-2 ring-emerald-600/15'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-sm font-semibold text-slate-900">{plan.title}</span>
                    {plan.highlight && (
                      <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5" />
                        {plan.highlight}
                      </span>
                    )}
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-3xl font-bold tracking-tight text-slate-900 font-mono tabular-nums">
                      ₹{plan.price}
                    </span>
                    <span className="text-xs text-slate-500">for {plan.days} days</span>
                  </div>
                  <p className="text-xs text-slate-500 mt-2">{plan.subtext} · Unlimited UPI voice alerts</p>
                </button>
              );
            })}
          </div>
        </section>

        {/* UPI Payment / Activation Section */}
        {!rechargeEligible ? (
          <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-2">
            <h2 className="text-sm font-semibold text-slate-900">
              Recharge Opens {EXPIRY_REMINDER_DAYS} Days Before Expiry
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              You still have <strong>{remainingDays} days</strong> of active validity remaining. Payment and recharge will unlock automatically on{' '}
              <strong className="text-slate-900">{formatValidityDate(rechargeOpenMs)}</strong>.
            </p>
          </section>
        ) : (
        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                2. Pay via UPI ({activePlan.title} · ₹{activePlan.price})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {canPayViaUpi
                  ? 'Scan the QR or tap Pay via UPI App, then submit your UPI UTR reference below.'
                  : 'Direct UPI checkout is being configured by the service owner. Submit a recharge request below for activation.'}
              </p>
            </div>
          </div>

          {canPayViaUpi ? (
            <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
              <div className="md:col-span-5 bg-slate-900 text-white rounded-2xl p-5 flex flex-col items-center text-center">
                <p className="text-xs font-medium text-emerald-400 mb-1">
                  {config.billingPayeeName}
                </p>
                <p className="font-mono text-lg font-bold tabular-nums mb-4">
                  ₹{activePlan.price} · {activePlan.days} Days
                </p>

                {qrDataUrl ? (
                  <div className="bg-white p-3 rounded-xl">
                    <img
                      src={qrDataUrl}
                      alt={`UPI QR to pay ₹${activePlan.price}`}
                      referrerPolicy="no-referrer"
                      className="w-44 h-44 block"
                    />
                  </div>
                ) : (
                  <div className="w-44 h-44 rounded-xl bg-slate-800 flex items-center justify-center text-xs text-slate-400">
                    Generating QR...
                  </div>
                )}

                <div className="w-full mt-4 flex items-center justify-between gap-2 bg-slate-800/80 border border-slate-700 rounded-xl px-3 py-2">
                  <span className="font-mono text-xs text-slate-200 truncate">
                    {config.billingUpiId}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyUpi()}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400 hover:text-emerald-300 shrink-0 cursor-pointer"
                  >
                    {copiedUpi ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedUpi ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>

                {isNativeAndroidApp() ? (
                  <button
                    type="button"
                    disabled={launchingUpi}
                    onClick={() => void handleOpenNativeUpiApp()}
                    className="mt-3 w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-950 bg-emerald-400 rounded-xl hover:bg-emerald-300 disabled:opacity-60 transition-colors cursor-pointer min-h-[44px]"
                  >
                    <ExternalLink className="w-4 h-4 shrink-0" />
                    <span>
                      {launchingUpi ? 'Opening UPI App...' : `Pay ₹${activePlan.price} in UPI App`}
                    </span>
                  </button>
                ) : (
                  <a
                    href={upiPayUri}
                    className="mt-3 w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-950 bg-emerald-400 rounded-xl hover:bg-emerald-300 transition-colors min-h-[44px]"
                  >
                    <ExternalLink className="w-4 h-4 shrink-0" />
                    <span>Pay ₹{activePlan.price} in UPI App</span>
                  </a>
                )}
              </div>

              <form onSubmit={handleSubmit} className="md:col-span-7 space-y-4">
                {config.billingNote && (
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed">
                    {config.billingNote}
                  </div>
                )}

                <div>
                  <label
                    htmlFor="recharge-utr"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    UPI UTR / Reference Number
                  </label>
                  <input
                    id="recharge-utr"
                    type="text"
                    required
                    maxLength={40}
                    value={utrReference}
                    onChange={(e) => {
                      setUtrReference(e.target.value);
                      setError(null);
                    }}
                    placeholder="e.g. 436512894501"
                    className="w-full px-3.5 py-3 font-mono text-base text-slate-900 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-emerald-600"
                  />
                  <p className="text-xs text-slate-500 mt-1.5">
                    {config.autoApproveUtrEnabled
                      ? 'Enter the exact 12-digit UPI Ref / UTR from GPay, PhonePe, Paytm, or your bank SMS — validity unlocks automatically once matched.'
                      : 'Copy the 12-digit UPI Ref / UTR from GPay, PhonePe, Paytm, or your bank SMS after paying.'}
                  </p>
                </div>

                {error && (
                  <p className="text-xs text-red-700 flex items-center gap-1.5" role="alert">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{error}</span>
                  </p>
                )}

                {submittedSuccess && (
                  <p className="text-xs text-emerald-700 font-medium flex items-center gap-1.5" role="status">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>Recharge request submitted! Your app will unlock automatically once approved.</span>
                  </p>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 disabled:opacity-60 transition-colors cursor-pointer min-h-[48px]"
                >
                  <Send className="w-4 h-4 shrink-0" />
                  <span>
                    {submitting
                      ? 'Submitting...'
                      : `Submit ₹${activePlan.price} Recharge for Activation`}
                  </span>
                </button>
              </form>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                <p className="text-sm font-semibold text-slate-900">
                  UPI Self-Recharge Coming Soon
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {config.billingNote ||
                    'Your service provider is enabling online UPI recharge. Tap below to send your plan activation request directly to the owner.'}
                </p>
              </div>

              {error && (
                <p className="text-xs text-red-700 flex items-center gap-1.5" role="alert">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{error}</span>
                </p>
              )}

              {submittedSuccess && (
                <p className="text-xs text-emerald-700 font-medium flex items-center gap-1.5" role="status">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Activation request sent to the owner. Your app will unlock automatically once approved.</span>
                </p>
              )}

              <button
                type="submit"
                disabled={submitting || Boolean(pendingRequest)}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-slate-900 rounded-xl hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer min-h-[48px]"
              >
                <Send className="w-4 h-4 shrink-0" />
                <span>
                  {pendingRequest
                    ? `Request Pending (${pendingRequest.planDays} Days · ₹${pendingRequest.amount})`
                    : submitting
                      ? 'Sending Request...'
                      : `Request ${activePlan.days}-Day Activation (₹${activePlan.price})`}
                </span>
              </button>
            </form>
          )}
        </section>
        )}

        {/* Seller's Recharge History */}
        {myRequests.length > 0 && (
          <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Your Recharge Requests</h2>
            <div className="divide-y divide-slate-100">
              {myRequests.slice(0, 6).map((req) => (
                <div key={req.id} className="py-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">
                      {req.planDays} Days · ₹{req.amount}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {formatDateAndTime(req.createdAt)}
                      {req.utrReference ? ` · UTR ${req.utrReference}` : ''}
                    </p>
                    {req.adminNote && (
                      <p className="text-xs text-slate-600 mt-1">Owner note: {req.adminNote}</p>
                    )}
                  </div>
                  <span
                    className={`text-xs font-semibold inline-flex items-center gap-1 ${
                      req.status === 'approved'
                        ? 'text-emerald-700'
                        : req.status === 'rejected'
                          ? 'text-red-700'
                          : 'text-amber-700'
                    }`}
                  >
                    {req.status === 'pending' && <Clock className="w-3.5 h-3.5" />}
                    {req.status === 'approved' && <CheckCircle2 className="w-3.5 h-3.5" />}
                    {req.status === 'rejected' && <AlertCircle className="w-3.5 h-3.5" />}
                    <span>
                      {req.status === 'approved'
                        ? 'Approved'
                        : req.status === 'rejected'
                          ? 'Rejected'
                          : 'Pending Approval'}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
