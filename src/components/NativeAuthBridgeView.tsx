import { useState } from 'react';
import { ArrowRight, CheckCircle2 } from 'lucide-react';
import { extractGoogleOAuthTokens, signInWithGoogle } from '../lib/firebase';

interface NativeAuthBridgeViewProps {
  authState: string;
}

function GoogleIcon() {
  return (
    <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

export function NativeAuthBridgeView({ authState }: NativeAuthBridgeViewProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [returnUrl, setReturnUrl] = useState<string | null>(null);

  const handleGoogleLogin = async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await signInWithGoogle();
      const { idToken, accessToken } = extractGoogleOAuthTokens(result);
      if (!idToken && !accessToken) {
        throw new Error('Google sign-in completed, but no sign-in token was returned.');
      }

      const params = new URLSearchParams();
      if (idToken) params.set('id_token', idToken);
      if (accessToken) params.set('access_token', accessToken);
      if (authState) params.set('state', authState);

      const deepLink = `biapsound://auth-callback#${params.toString()}`;
      setReturnUrl(deepLink);
      window.location.href = deepLink;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to complete Google sign-in.';
      if (!msg.includes('popup-closed-by-user')) {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-dvh bg-white flex flex-col justify-center px-6 py-10">
      <div className="w-full max-w-sm mx-auto text-center">
        <img
          src="/biap-logo.png"
          alt="BiAp Sound logo"
          referrerPolicy="no-referrer"
          className="w-20 h-20 rounded-2xl mx-auto mb-5 object-cover"
        />
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          BiAp Sound
        </h1>

        {returnUrl ? (
          <div className="mt-5 space-y-4">
            <div className="inline-flex items-center gap-2 text-sm font-semibold text-emerald-700">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Google account verified</span>
            </div>
            <p className="text-sm text-slate-600 leading-relaxed">
              Returning to the BiAp Sound app. If it does not open automatically, tap the button below.
            </p>
            <a
              href={returnUrl}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-3.5 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 transition-colors whitespace-nowrap min-h-[52px]"
            >
              <span>Open BiAp Sound</span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </a>
          </div>
        ) : (
          <div className="mt-3 space-y-6">
            <p className="text-sm text-slate-500 leading-relaxed">
              Tap below to choose your Gmail account and return straight to the BiAp Sound Android app.
            </p>

            <button
              type="button"
              onClick={() => void handleGoogleLogin()}
              disabled={loading}
              className="w-full inline-flex items-center justify-center gap-3 px-5 py-3.5 text-sm font-semibold text-slate-900 bg-white border border-slate-300 rounded-xl hover:bg-slate-50 active:scale-[0.99] disabled:opacity-60 transition-all whitespace-nowrap cursor-pointer min-h-[52px]"
            >
              <GoogleIcon />
              <span>{loading ? 'Signing in...' : 'Continue with Google'}</span>
            </button>

            {error && (
              <p role="alert" className="text-xs text-red-700 leading-relaxed">
                {error}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
