import { useState } from 'react';
import { ArrowUpCircle, RefreshCw, LogOut, ShieldAlert, ExternalLink } from 'lucide-react';
import { DEFAULT_PLAY_STORE_URL, type AppVersionConfig } from '../types';
import { isNativeAndroidApp, openNativeExternalUrl } from '../lib/nativePaymentAlert';

interface ForceUpdateViewProps {
  installedVersionCode: number;
  installedVersionName: string;
  versionConfig: AppVersionConfig;
  userEmail?: string | null;
  onRecheck: () => Promise<void> | void;
  onSignOut?: () => Promise<void> | void;
}

export function ForceUpdateView({
  installedVersionCode,
  installedVersionName,
  versionConfig,
  userEmail,
  onRecheck,
  onSignOut,
}: ForceUpdateViewProps) {
  const [opening, setOpening] = useState(false);
  const [checking, setChecking] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  const safeUpdateUrl =
    versionConfig.updateUrl && versionConfig.updateUrl.startsWith('https://')
      ? versionConfig.updateUrl
      : DEFAULT_PLAY_STORE_URL;

  const isAndroid = isNativeAndroidApp();

  const handleNativeUpdate = async () => {
    setOpening(true);
    setLaunchError(null);
    try {
      const opened = await openNativeExternalUrl(safeUpdateUrl);
      if (!opened) {
        setLaunchError('Unable to open the update link automatically. Please open Google Play Store and update BiAp Sound.');
      }
    } catch {
      setLaunchError('Unable to open the update link automatically. Please open Google Play Store and update BiAp Sound.');
    } finally {
      setOpening(false);
    }
  };

  const handleRecheck = async () => {
    setChecking(true);
    setLaunchError(null);
    try {
      await onRecheck();
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center px-4 py-10 pb-[calc(2.5rem+env(safe-area-inset-bottom))]">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-sm p-6 sm:p-7 space-y-5">
        <div className="flex items-center gap-3">
          <img
            src="/biap-logo.png"
            alt="BiAp Sound logo"
            referrerPolicy="no-referrer"
            className="w-11 h-11 rounded-xl object-cover shrink-0 border border-slate-200"
          />
          <div>
            <p className="text-xs font-semibold text-amber-700 flex items-center gap-1">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
              <span>App Update Required</span>
            </p>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              Update BiAp Sound
            </h1>
          </div>
        </div>

        <p className="text-sm text-slate-600 leading-relaxed">
          {versionConfig.updateMessage ||
            'A newer version of BiAp Sound is required to continue receiving real-time UPI voice alerts.'}
        </p>

        <div className="grid grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
          <div>
            <p className="text-[11px] font-medium text-slate-500">Installed Version</p>
            <p className="text-sm font-bold font-mono text-slate-900 mt-0.5">
              v{installedVersionName}
            </p>
            <p className="text-[11px] font-mono text-slate-500">
              Build {installedVersionCode}
            </p>
          </div>
          <div className="border-l border-slate-200 pl-3">
            <p className="text-[11px] font-medium text-emerald-700">Required Version</p>
            <p className="text-sm font-bold font-mono text-emerald-900 mt-0.5">
              v{versionConfig.latestVersionName}
            </p>
            <p className="text-[11px] font-mono text-emerald-700">
              Build {versionConfig.minVersionCode}+
            </p>
          </div>
        </div>

        {launchError && (
          <p
            role="alert"
            className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl p-3"
          >
            {launchError}
          </p>
        )}

        <div className="space-y-2.5 pt-1">
          {isAndroid ? (
            <button
              type="button"
              disabled={opening}
              onClick={() => void handleNativeUpdate()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 disabled:opacity-60 transition-colors cursor-pointer min-h-[48px]"
            >
              <ArrowUpCircle className="w-4 h-4 shrink-0" />
              <span>{opening ? 'Opening Update...' : 'Update Now'}</span>
            </button>
          ) : (
            <a
              href={safeUpdateUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 transition-colors min-h-[48px]"
            >
              <ArrowUpCircle className="w-4 h-4 shrink-0" />
              <span>Update Now</span>
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            </a>
          )}

          <button
            type="button"
            disabled={checking}
            onClick={() => void handleRecheck()}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-slate-700 bg-slate-100 rounded-xl hover:bg-slate-200 disabled:opacity-60 transition-colors cursor-pointer min-h-[44px]"
          >
            <RefreshCw className={`w-4 h-4 shrink-0 ${checking ? 'animate-spin' : ''}`} />
            <span>{checking ? 'Checking...' : 'Check Again'}</span>
          </button>
        </div>

        {userEmail && onSignOut && (
          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2 text-xs text-slate-500">
            <span className="truncate">{userEmail}</span>
            <button
              type="button"
              onClick={() => void onSignOut()}
              className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900 shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign out</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
