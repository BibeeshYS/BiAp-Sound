import { useEffect, useRef, useState } from 'react';
import {
  Bell,
  MessageSquareText,
  ShieldCheck,
  Settings,
  CheckCircle2,
  ArrowRight,
  LockOpen,
} from 'lucide-react';
import type { NativeAlertStatus } from '../lib/nativePaymentAlert';

interface AndroidPermissionSetupModalProps {
  nativeStatus: NativeAlertStatus;
  onRequestNotificationPermission: () => Promise<void>;
  onRequestSmsPermission: () => Promise<void>;
  onOpenAppInfoSettings: () => Promise<void>;
  onOpenNotificationAccess: () => Promise<void>;
  onComplete: () => void;
}

export function AndroidPermissionSetupModal({
  nativeStatus,
  onRequestNotificationPermission,
  onRequestSmsPermission,
  onOpenAppInfoSettings,
  onOpenNotificationAccess,
  onComplete,
}: AndroidPermissionSetupModalProps) {
  const [requesting, setRequesting] = useState(false);
  const autoPromptedRef = useRef(false);

  const hasNotif = Boolean(nativeStatus.hasNotificationPermission);
  const hasSms = Boolean(nativeStatus.hasSmsPermission);
  const hasListener = Boolean(nativeStatus.hasPermission);
  const isAndroid13Plus = (nativeStatus.androidSdkInt ?? 33) >= 33;
  const allGranted = hasNotif && hasSms && hasListener;

  const requestRuntimePermissions = async () => {
    if (requesting) return;
    setRequesting(true);
    try {
      if (!nativeStatus.hasNotificationPermission) {
        await onRequestNotificationPermission();
      }
      if (!nativeStatus.hasSmsPermission) {
        await onRequestSmsPermission();
      }
    } finally {
      setRequesting(false);
    }
  };

  // On first launch after install, automatically prompt native Notification & SMS popups once
  useEffect(() => {
    if (autoPromptedRef.current) return;
    if (hasNotif && hasSms) {
      autoPromptedRef.current = true;
      return;
    }
    autoPromptedRef.current = true;
    const timer = window.setTimeout(() => {
      void requestRuntimePermissions();
    }, 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="w-full border-b border-slate-200 bg-white">
        <div className="max-w-lg mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <img
              src="/biap-logo.png"
              alt="BiAp Sound logo"
              referrerPolicy="no-referrer"
              className="w-7 h-7 rounded-lg object-cover shrink-0"
            />
            <span className="text-base font-bold tracking-tight text-slate-900">
              BiAp Sound Setup
            </span>
          </div>
          <span className="text-xs font-medium text-slate-500">First-Time Permissions</span>
        </div>
      </header>

      <main className="flex-1 max-w-lg w-full mx-auto px-4 pt-6 pb-[calc(2rem+env(safe-area-inset-bottom))] flex flex-col justify-between gap-6">
        <div className="space-y-5">
          <div className="space-y-1.5">
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              Enable Instant Payment Voice Alerts
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              Allow these permissions once so BiAp Sound can detect incoming UPI &amp; bank SMS payments and send validity reminders.
            </p>
          </div>

          {(!hasNotif || !hasSms) && (
            <button
              type="button"
              disabled={requesting}
              onClick={() => void requestRuntimePermissions()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 disabled:opacity-60 transition-colors cursor-pointer min-h-[48px]"
            >
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>
                {requesting ? 'Requesting Permissions...' : 'Allow Notifications & SMS'}
              </span>
            </button>
          )}

          <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100">
            {/* 1. App Notifications */}
            <div className="p-4 flex items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <Bell className="w-5 h-5 text-slate-700 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900">1. App Notifications</p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Used for 3-day validity expiry reminders and alerts.
                  </p>
                </div>
              </div>
              {hasNotif ? (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 shrink-0">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Allowed</span>
                </span>
              ) : (
                <button
                  type="button"
                  disabled={requesting}
                  onClick={() => void onRequestNotificationPermission()}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 shrink-0 cursor-pointer min-h-[38px]"
                >
                  Allow
                </button>
              )}
            </div>

            {/* 2. Bank SMS Permission */}
            <div className="p-4 flex items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <MessageSquareText className="w-5 h-5 text-slate-700 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900">2. Bank SMS Reader</p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Reads verified bank credit SMS in real time for instant voice alerts.
                  </p>
                </div>
              </div>
              {hasSms ? (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 shrink-0">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Allowed</span>
                </span>
              ) : (
                <button
                  type="button"
                  disabled={requesting}
                  onClick={() => void onRequestSmsPermission()}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 shrink-0 cursor-pointer min-h-[38px]"
                >
                  Allow
                </button>
              )}
            </div>

            {/* 3. Allow Restricted Settings (Android 13+ APK helper) */}
            {isAndroid13Plus && !hasListener && (
              <div className="p-4 space-y-2.5 bg-amber-50/60">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <LockOpen className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900">
                        3. Allow Restricted Settings
                      </p>
                      <p className="text-xs text-slate-700 mt-0.5 leading-relaxed">
                        On Android 13–15, if Notification Access is greyed out: tap{' '}
                        <strong>Open App Info</strong> → tap the{' '}
                        <strong>3-dot menu (⋮)</strong> at top-right →{' '}
                        <strong>Allow restricted settings</strong>.
                      </p>
                    </div>
                  </div>
                </div>
                <div className="pl-8">
                  <button
                    type="button"
                    onClick={() => void onOpenAppInfoSettings()}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-amber-950 bg-amber-200/80 hover:bg-amber-200 rounded-lg transition-colors cursor-pointer min-h-[38px]"
                  >
                    <Settings className="w-3.5 h-3.5 shrink-0" />
                    <span>Open App Info</span>
                  </button>
                </div>
              </div>
            )}

            {/* 4. Notification Access (UPI Apps) */}
            <div className="p-4 flex items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <Settings className="w-5 h-5 text-slate-700 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900">
                    {isAndroid13Plus && !hasListener ? '4.' : '3.'} Notification Access
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Toggle <strong>BiAp Sound</strong> ON to announce GPay, PhonePe &amp; Paytm payments.
                  </p>
                </div>
              </div>
              {hasListener ? (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 shrink-0">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Enabled</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void onOpenNotificationAccess()}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 shrink-0 cursor-pointer min-h-[38px]"
                >
                  Enable
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="pt-2">
          <button
            type="button"
            onClick={onComplete}
            className={`w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold rounded-xl transition-colors cursor-pointer min-h-[48px] ${
              allGranted
                ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                : 'bg-slate-900 text-white hover:bg-slate-800'
            }`}
          >
            <span>
              {allGranted ? 'All Set — Continue to BiAp Sound' : 'Continue to BiAp Sound'}
            </span>
            <ArrowRight className="w-4 h-4 shrink-0" />
          </button>
        </div>
      </main>
    </div>
  );
}
