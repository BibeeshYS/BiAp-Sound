
interface SignInViewProps {
  onSignIn: () => Promise<void>;
  signingIn: boolean;
  authError: string | null;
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

export function SignInView({ onSignIn, signingIn, authError }: SignInViewProps) {
  return (
    <div className="min-h-dvh bg-slate-50 lg:grid lg:grid-cols-12">
      {/* Desktop brand panel */}
      <aside className="hidden lg:flex lg:col-span-6 bg-slate-900 text-slate-100 p-12 xl:p-16 flex-col justify-between">
        <div className="flex items-center gap-3">
          <img
            src="/biap-logo.png"
            alt="BiAp Sound logo"
            referrerPolicy="no-referrer"
            className="w-11 h-11 rounded-xl shrink-0 object-cover"
          />
          <span className="text-lg font-bold tracking-tight text-white whitespace-nowrap">
            BiAp Sound
          </span>
        </div>

        <div className="max-w-md">
          <h1 className="text-4xl font-bold tracking-tight text-white leading-[1.15] [text-wrap:balance] mb-4">
            Instant voice alerts for every UPI payment.
          </h1>
          <p className="text-base text-slate-300 leading-relaxed">
            Register your UPI ID, display your shop QR code, and hear verified payment amounts spoken aloud right from your phone.
          </p>
        </div>

        <div className="flex items-center gap-2.5 text-xs text-slate-400">
          <span>Direct UPI QR</span>
          <span aria-hidden="true">·</span>
          <span>SMS verified</span>
          <span aria-hidden="true">·</span>
          <span>9 Indian languages</span>
        </div>
      </aside>

      {/* Simple centered login screen (full viewport on mobile, right column on desktop) */}
      <main className="min-h-dvh lg:col-span-6 flex flex-col justify-between px-6 py-10 sm:px-10 bg-white">
        <div aria-hidden="true" />

        <div className="w-full max-w-sm mx-auto my-auto py-8">
          <div className="flex flex-col items-center text-center mb-8">
            <img
              src="/biap-logo.png"
              alt="BiAp Sound logo"
              referrerPolicy="no-referrer"
              className="w-20 h-20 rounded-2xl mb-5 object-cover lg:hidden"
            />
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
              BiAp Sound
            </h2>
            <p className="text-sm text-slate-500 mt-2 leading-relaxed">
              Sign in with your Gmail account to open your UPI QR and voice alerts.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void onSignIn()}
            disabled={signingIn}
            className="w-full inline-flex items-center justify-center gap-3 px-5 py-3.5 text-sm font-semibold text-slate-900 bg-white border border-slate-300 rounded-xl hover:bg-slate-50 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:opacity-60 transition-all whitespace-nowrap cursor-pointer min-h-[52px]"
          >
            <GoogleIcon />
            <span>{signingIn ? 'Signing in...' : 'Continue with Google'}</span>
          </button>

          {authError && (
            <p
              role="alert"
              className="mt-4 text-xs text-red-700 text-center leading-relaxed"
            >
              {authError}
            </p>
          )}
        </div>

        <footer className="text-center text-xs text-slate-400">
          <span>Direct UPI QR</span>
          <span className="mx-2" aria-hidden="true">·</span>
          <span>No payment gateway</span>
        </footer>
      </main>
    </div>
  );
}
