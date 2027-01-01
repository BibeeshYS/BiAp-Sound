import { CalendarClock, X, ArrowRight } from 'lucide-react';
import {
  formatValidityDate,
  getRemainingValidityDays,
  isFreeTrialPlan,
  type MerchantProfile,
  type SubscriptionConfig,
} from '../types';

interface ValidityExpiryModalProps {
  profile: MerchantProfile;
  config: SubscriptionConfig;
  onRechargeNow: () => void;
  onDismiss: () => void;
}

export function ValidityExpiryModal({
  profile,
  config,
  onRechargeNow,
  onDismiss,
}: ValidityExpiryModalProps) {
  const remainingDays = getRemainingValidityDays(profile.subscriptionValidUntilMs);
  const onFreeTrial = isFreeTrialPlan(profile);
  const expiryDateStr = formatValidityDate(profile.subscriptionValidUntilMs);

  const headline =
    remainingDays <= 1
      ? onFreeTrial
        ? 'Your 15-Day Free Trial expires today'
        : 'Your prepaid validity expires today'
      : onFreeTrial
        ? `Free Trial expires in ${remainingDays} days`
        : `Validity expires in ${remainingDays} days`;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="validity-expiry-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 shadow-xl space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
              <CalendarClock className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs font-semibold text-amber-700">Validity Reminder</p>
              <h2
                id="validity-expiry-modal-title"
                className="text-lg font-bold tracking-tight text-slate-900 mt-0.5"
              >
                {headline}
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close reminder"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2.5 text-sm text-slate-600 leading-relaxed">
          <p>
            Your BiAp Sound service for{' '}
            <strong className="font-semibold text-slate-900">{profile.shopName}</strong> is active
            until <strong className="font-semibold text-slate-900">{expiryDateStr}</strong>.
          </p>
          <p className="text-xs text-slate-500">
            Recharge now starting at{' '}
            <strong className="font-mono text-slate-900">
              ₹{config.plan30Price} / {config.plan30Days} days
            </strong>{' '}
            or{' '}
            <strong className="font-mono text-slate-900">
              ₹{config.plan90Price} / {config.plan90Days} days
            </strong>{' '}
            so your instant UPI voice alerts stay uninterrupted.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
          <button
            type="button"
            onClick={onRechargeNow}
            className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 transition-colors cursor-pointer min-h-[46px]"
          >
            <span>Recharge Now</span>
            <ArrowRight className="w-4 h-4 shrink-0" />
          </button>

          <button
            type="button"
            onClick={onDismiss}
            className="px-4 py-3 text-sm font-semibold text-slate-700 bg-slate-100 rounded-xl hover:bg-slate-200 transition-colors cursor-pointer min-h-[46px]"
          >
            Later
          </button>
        </div>
      </div>
    </div>
  );
}
