import type { SimSlotFilter, VoiceLanguageCode } from '../types';

export interface NativeAlertStatus {
  isNativeAndroid: boolean;
  hasPermission: boolean;
  hasSmsPermission?: boolean;
  hasNotificationPermission?: boolean;
  androidSdkInt?: number;
  appVersionCode?: number;
  appVersionName?: string;
  serviceConnected?: boolean;
  lastReaderEvent?: string;
  lastSmsEvent?: string;
  lastTtsEvent?: string;
  mediaVolumePercent?: number;
  validityActive?: boolean;
  validityBlockReason?: string;
  enabled: boolean;
  allowUpiApps: boolean;
  allowBankSms: boolean;
  pendingCount: number;
  batteryOptimizationIgnored?: boolean;
  counterServiceRunning?: boolean;
  activeSimCount?: number;
}

export interface NativeCounterServiceConfig {
  merchantId: string;
  shopName: string;
  idToken: string;
  refreshToken?: string;
  firebaseApiKey: string;
  firebaseProjectId: string;
  firestoreDatabaseId: string;
  language: VoiceLanguageCode;
  voiceRate: number;
  voiceVolume: number;
  announcePayer: boolean;
  announceMethod: boolean;
  minAlertAmount: number;
  prepaidEnforced: boolean;
  validUntilMs: number;
  seenIds?: string[];
  seenIdsInitialized?: boolean;
}

export interface NativeDetectedPayment {
  amount: number;
  provider: string;
  payerName: string;
  referenceId: string;
  sourceType: 'upi_app' | 'bank_sms';
  rawText: string;
  timestamp: number;
  alreadySpoken: boolean;
}

export interface NativeAlertConfig {
  enabled?: boolean;
  language?: VoiceLanguageCode;
  voiceRate?: number;
  voiceVolume?: number;
  minAlertAmount?: number;
  announcePayer?: boolean;
  announceMethod?: boolean;
  allowUpiApps?: boolean;
  allowBankSms?: boolean;
  prepaidEnforced?: boolean;
  validUntilMs?: number;
  simSlotFilter?: SimSlotFilter;
  accountLast4?: string;
}

export interface NativeAuthCallbackPayload {
  idToken: string;
  accessToken: string;
  state: string;
  error: string;
}

export interface NativeVoiceTestResult {
  ok: boolean;
  status: string;
  requestedLanguage: string;
  resolvedLanguage: string;
  usedFallbackEnglish: boolean;
  mediaVolumePercent: number;
  phrase: string;
  smsPermissionGranted?: boolean;
  allowBankSms?: boolean;
  validityBlockReason?: string;
  parserOk?: boolean;
  parserReason?: string;
  lastSmsEvent?: string;
  lastReaderEvent?: string;
  lastTtsEvent?: string;
  activeSimCount?: number;
  simSlotFilter?: string;
  accountLast4?: string;
  minAlertAmount?: number;
}

export interface NativeSpeakOptions {
  amount: number;
  provider?: string;
  payerName?: string;
  language?: VoiceLanguageCode;
  voiceRate?: number;
  voiceVolume?: number;
  announcePayer?: boolean;
  announceMethod?: boolean;
  playChime?: boolean;
}

interface CapacitorPluginHandle {
  remove: () => Promise<void> | void;
}

interface PaymentAlertCapacitorPlugin {
  getStatus: () => Promise<NativeAlertStatus>;
  requestSmsPermission?: () => Promise<{ granted: boolean }>;
  requestNotificationPermission?: () => Promise<{ granted: boolean }>;
  openAppInfoSettings?: () => Promise<void>;
  openExternalUrl?: (options: { url: string }) => Promise<void>;
  openNotificationAccessSettings: () => Promise<void>;
  openExternalAuth: (options: { url: string }) => Promise<void>;
  consumePendingAuth: () => Promise<NativeAuthCallbackPayload>;
  pickSimPhoneNumber: () => Promise<{ phoneNumber: string; cancelled: boolean }>;
  updateConfig: (config: NativeAlertConfig) => Promise<void>;
  drainPendingPayments: () => Promise<{ payments: NativeDetectedPayment[] }>;
  readTodayCreditSms?: () => Promise<{
    permissionGranted: boolean;
    scannedCount: number;
    matchedCount: number;
    payments: NativeDetectedPayment[];
    error?: string;
  }>;
  testNativeVoice: () => Promise<NativeVoiceTestResult>;
  speakPayment?: (options: NativeSpeakOptions) => Promise<{
    ok: boolean;
    phrase?: string;
    resolvedLanguage?: string;
    usedFallbackEnglish?: boolean;
    status?: string;
  }>;
  stopSpeaking?: () => Promise<void>;
  showValidityNotification?: (options: { title: string; body: string }) => Promise<{
    shown: boolean;
    requestedPermission?: boolean;
  }>;
  requestIgnoreBatteryOptimizations?: () => Promise<{
    opened: boolean;
    alreadyIgnored: boolean;
  }>;
  startCounterService?: (config: NativeCounterServiceConfig) => Promise<{ started: boolean }>;
  stopCounterService?: () => Promise<{ stopped: boolean }>;
  updateCounterSeenIds?: (options: {
    seenIds: string[];
    seenIdsInitialized?: boolean;
  }) => Promise<void>;
  consumeCounterSpokenIds?: () => Promise<{ ids: string[] }>;
  addListener?: (
    eventName: 'paymentDetected' | 'paymentSpeechFallback' | 'googleAuthCallback',
    callback: (payload: never) => void
  ) => Promise<CapacitorPluginHandle> | CapacitorPluginHandle;
}

interface WindowWithCapacitor extends Window {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    Plugins?: {
      PaymentAlert?: PaymentAlertCapacitorPlugin;
    };
  };
}

function getPlugin(): PaymentAlertCapacitorPlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as WindowWithCapacitor).Capacitor;
  if (!cap?.Plugins?.PaymentAlert) return null;
  if (typeof cap.getPlatform === 'function' && cap.getPlatform() !== 'android') {
    return null;
  }
  return cap.Plugins.PaymentAlert;
}

export function isNativeAndroidApp(): boolean {
  return getPlugin() !== null;
}

export async function getNativeAlertStatus(): Promise<NativeAlertStatus> {
  const plugin = getPlugin();
  if (!plugin) {
    return {
      isNativeAndroid: false,
      hasPermission: false,
      enabled: false,
      allowUpiApps: true,
      allowBankSms: true,
      pendingCount: 0,
    };
  }
  try {
    return await plugin.getStatus();
  } catch {
    return {
      isNativeAndroid: true,
      hasPermission: false,
      enabled: false,
      allowUpiApps: true,
      allowBankSms: true,
      pendingCount: 0,
    };
  }
}

export async function requestNativeSmsPermission(): Promise<boolean> {
  const plugin = getPlugin();
  if (!plugin?.requestSmsPermission) return false;
  try {
    const res = await plugin.requestSmsPermission();
    return Boolean(res?.granted);
  } catch {
    return false;
  }
}

export async function requestNativeNotificationPermission(): Promise<boolean> {
  const plugin = getPlugin();
  if (!plugin?.requestNotificationPermission) return false;
  try {
    const res = await plugin.requestNotificationPermission();
    return Boolean(res?.granted);
  } catch {
    return false;
  }
}

export async function openNativeAppInfoSettings(): Promise<boolean> {
  const plugin = getPlugin();
  if (!plugin?.openAppInfoSettings) return false;
  try {
    await plugin.openAppInfoSettings();
    return true;
  } catch {
    return false;
  }
}

export async function openNativeExternalUrl(url: string): Promise<boolean> {
  const cleanUrl = url.trim();
  if (
    !cleanUrl.startsWith('https://') &&
    !cleanUrl.startsWith('market://') &&
    !cleanUrl.startsWith('upi://')
  ) {
    return false;
  }
  const plugin = getPlugin();
  if (!plugin?.openExternalUrl) return false;
  try {
    await plugin.openExternalUrl({ url: cleanUrl });
    return true;
  } catch {
    return false;
  }
}

export async function openNotificationAccessSettings(): Promise<boolean> {
  const plugin = getPlugin();
  if (!plugin) return false;
  try {
    await plugin.openNotificationAccessSettings();
    return true;
  } catch {
    return false;
  }
}

export async function syncNativeAlertConfig(config: NativeAlertConfig): Promise<void> {
  const plugin = getPlugin();
  if (!plugin) return;
  try {
    await plugin.updateConfig(config);
  } catch {
    // Ignore native bridge sync errors
  }
}

export async function drainPendingNativePayments(): Promise<NativeDetectedPayment[]> {
  const plugin = getPlugin();
  if (!plugin) return [];
  try {
    const res = await plugin.drainPendingPayments();
    return Array.isArray(res?.payments) ? res.payments : [];
  } catch {
    return [];
  }
}

export interface TodaySmsScanResult {
  supported: boolean;
  permissionGranted: boolean;
  scannedCount: number;
  matchedCount: number;
  payments: NativeDetectedPayment[];
  error?: string;
}

export async function scanTodayCreditSms(): Promise<TodaySmsScanResult> {
  const plugin = getPlugin();
  if (!plugin?.readTodayCreditSms) {
    return {
      supported: false,
      permissionGranted: false,
      scannedCount: 0,
      matchedCount: 0,
      payments: [],
    };
  }
  try {
    const res = await plugin.readTodayCreditSms();
    return {
      supported: true,
      permissionGranted: Boolean(res?.permissionGranted),
      scannedCount: typeof res?.scannedCount === 'number' ? res.scannedCount : 0,
      matchedCount: typeof res?.matchedCount === 'number' ? res.matchedCount : 0,
      payments: Array.isArray(res?.payments) ? res.payments : [],
      error: res?.error,
    };
  } catch (err) {
    return {
      supported: true,
      permissionGranted: false,
      scannedCount: 0,
      matchedCount: 0,
      payments: [],
      error: err instanceof Error ? err.message : 'Unable to scan today’s SMS.',
    };
  }
}

export async function testNativeBackgroundVoice(): Promise<NativeVoiceTestResult | null> {
  const plugin = getPlugin();
  if (!plugin) return null;
  try {
    const res = await plugin.testNativeVoice();
    return {
      ok: Boolean(res?.ok),
      status: res?.status || (res?.ok ? 'spoken' : 'unknown'),
      requestedLanguage: res?.requestedLanguage || 'en-IN',
      resolvedLanguage: res?.resolvedLanguage || '',
      usedFallbackEnglish: Boolean(res?.usedFallbackEnglish),
      mediaVolumePercent:
        typeof res?.mediaVolumePercent === 'number' ? res.mediaVolumePercent : 100,
      phrase: res?.phrase || '',
      smsPermissionGranted:
        typeof res?.smsPermissionGranted === 'boolean' ? res.smsPermissionGranted : undefined,
      allowBankSms: typeof res?.allowBankSms === 'boolean' ? res.allowBankSms : undefined,
      validityBlockReason: res?.validityBlockReason || '',
      parserOk: typeof res?.parserOk === 'boolean' ? res.parserOk : undefined,
      parserReason: res?.parserReason || '',
      lastSmsEvent: res?.lastSmsEvent || '',
      lastReaderEvent: res?.lastReaderEvent || '',
      lastTtsEvent: res?.lastTtsEvent || '',
      activeSimCount: typeof res?.activeSimCount === 'number' ? res.activeSimCount : undefined,
      simSlotFilter: res?.simSlotFilter || '',
      accountLast4: res?.accountLast4 || '',
      minAlertAmount: typeof res?.minAlertAmount === 'number' ? res.minAlertAmount : undefined,
    };
  } catch {
    return {
      ok: false,
      status: 'bridge_error',
      requestedLanguage: 'en-IN',
      resolvedLanguage: '',
      usedFallbackEnglish: false,
      mediaVolumePercent: 100,
      phrase: '',
    };
  }
}

export interface NativeSpeakResult {
  ok: boolean;
  phrase?: string;
  resolvedLanguage?: string;
  usedFallbackEnglish?: boolean;
}

export async function speakNativePayment(options: NativeSpeakOptions): Promise<NativeSpeakResult> {
  const plugin = getPlugin();
  if (!plugin?.speakPayment) return { ok: false };
  try {
    const res = await plugin.speakPayment(options);
    return {
      ok: Boolean(res?.ok),
      phrase: res?.phrase,
      resolvedLanguage: res?.resolvedLanguage,
      usedFallbackEnglish: Boolean(res?.usedFallbackEnglish),
    };
  } catch {
    return { ok: false };
  }
}

export async function stopNativeSpeaking(): Promise<void> {
  const plugin = getPlugin();
  if (!plugin?.stopSpeaking) return;
  try {
    await plugin.stopSpeaking();
  } catch {
    // Ignore stop error
  }
}

export function addNativePaymentListener(
  callback: (payment: NativeDetectedPayment) => void
): () => void {
  const plugin = getPlugin();
  if (!plugin?.addListener) {
    return () => {};
  }

  let removed = false;
  let handle: CapacitorPluginHandle | null = null;

  try {
    const maybePromise = plugin.addListener(
      'paymentDetected',
      callback as (payload: never) => void
    );
    if (maybePromise && typeof (maybePromise as Promise<CapacitorPluginHandle>).then === 'function') {
      void (maybePromise as Promise<CapacitorPluginHandle>).then((h) => {
        if (removed) {
          void h?.remove?.();
        } else {
          handle = h;
        }
      });
    } else {
      handle = maybePromise as CapacitorPluginHandle;
    }
  } catch {
    return () => {};
  }

  return () => {
    removed = true;
    void handle?.remove?.();
  };
}

export function addNativeSpeechFallbackListener(
  callback: (payment: NativeDetectedPayment) => void
): () => void {
  const plugin = getPlugin();
  if (!plugin?.addListener) {
    return () => {};
  }

  let removed = false;
  let handle: CapacitorPluginHandle | null = null;

  try {
    const maybePromise = plugin.addListener(
      'paymentSpeechFallback',
      callback as (payload: never) => void
    );
    if (maybePromise && typeof (maybePromise as Promise<CapacitorPluginHandle>).then === 'function') {
      void (maybePromise as Promise<CapacitorPluginHandle>).then((h) => {
        if (removed) {
          void h?.remove?.();
        } else {
          handle = h;
        }
      });
    } else {
      handle = maybePromise as CapacitorPluginHandle;
    }
  } catch {
    return () => {};
  }

  return () => {
    removed = true;
    void handle?.remove?.();
  };
}

export async function openNativeGoogleAuth(url: string): Promise<boolean> {
  const plugin = getPlugin();
  if (!plugin?.openExternalAuth) return false;
  await plugin.openExternalAuth({ url });
  return true;
}

export async function consumePendingNativeAuth(): Promise<NativeAuthCallbackPayload | null> {
  const plugin = getPlugin();
  if (!plugin?.consumePendingAuth) return null;
  try {
    const res = await plugin.consumePendingAuth();
    if (!res || (!res.idToken && !res.accessToken && !res.error)) {
      return null;
    }
    return res;
  } catch {
    return null;
  }
}

export function addNativeAuthListener(
  callback: (payload: NativeAuthCallbackPayload) => void
): () => void {
  const plugin = getPlugin();
  if (!plugin?.addListener) {
    return () => {};
  }

  let removed = false;
  let handle: CapacitorPluginHandle | null = null;

  try {
    const maybePromise = plugin.addListener(
      'googleAuthCallback',
      callback as (payload: never) => void
    );
    if (maybePromise && typeof (maybePromise as Promise<CapacitorPluginHandle>).then === 'function') {
      void (maybePromise as Promise<CapacitorPluginHandle>).then((h) => {
        if (removed) {
          void h?.remove?.();
        } else {
          handle = h;
        }
      });
    } else {
      handle = maybePromise as CapacitorPluginHandle;
    }
  } catch {
    return () => {};
  }

  return () => {
    removed = true;
    void handle?.remove?.();
  };
}

export async function pickSimPhoneNumber(): Promise<{
  phoneNumber: string;
  cancelled: boolean;
}> {
  const plugin = getPlugin();
  if (!plugin?.pickSimPhoneNumber) {
    throw new Error('SIM number picker is only available inside the Android app.');
  }
  return plugin.pickSimPhoneNumber();
}

/**
 * Posts a device app notification on Android (via native NotificationChannel) or
 * browser Notification API on Web/PWA when the seller is within 3 days of validity expiry.
 */
export async function showAppValidityNotification(
  title: string,
  body: string
): Promise<boolean> {
  const plugin = getPlugin();
  if (plugin?.showValidityNotification) {
    try {
      const res = await plugin.showValidityNotification({ title, body });
      return Boolean(res?.shown);
    } catch {
      return false;
    }
  }

  if (typeof window !== 'undefined' && 'Notification' in window) {
    try {
      let permission = Notification.permission;
      if (permission === 'default') {
        permission = await Notification.requestPermission();
      }
      if (permission === 'granted') {
        new Notification(title, {
          body,
          icon: '/biap-logo.png',
          tag: 'biapsound-validity-reminder',
        });
        return true;
      }
    } catch {
      // Ignore Notification API restrictions inside iframes
    }
  }
  return false;
}

export async function requestIgnoreBatteryOptimizations(): Promise<{
  opened: boolean;
  alreadyIgnored: boolean;
}> {
  const plugin = getPlugin();
  if (!plugin?.requestIgnoreBatteryOptimizations) {
    return { opened: false, alreadyIgnored: false };
  }
  try {
    const res = await plugin.requestIgnoreBatteryOptimizations();
    return {
      opened: Boolean(res?.opened),
      alreadyIgnored: Boolean(res?.alreadyIgnored),
    };
  } catch {
    return { opened: false, alreadyIgnored: false };
  }
}

export async function startNativeCounterService(
  config: NativeCounterServiceConfig
): Promise<boolean> {
  const plugin = getPlugin();
  if (!plugin?.startCounterService) return false;
  try {
    const res = await plugin.startCounterService(config);
    return Boolean(res?.started);
  } catch {
    return false;
  }
}

export async function stopNativeCounterService(): Promise<void> {
  const plugin = getPlugin();
  if (!plugin?.stopCounterService) return;
  try {
    await plugin.stopCounterService();
  } catch {
    // Ignore stop error
  }
}

export async function syncNativeCounterSeenIds(
  seenIds: string[],
  seenIdsInitialized = true
): Promise<void> {
  const plugin = getPlugin();
  if (!plugin?.updateCounterSeenIds) return;
  try {
    await plugin.updateCounterSeenIds({
      seenIds: seenIds.slice(0, 500),
      seenIdsInitialized,
    });
  } catch {
    // Ignore native bridge sync error
  }
}

export async function consumeNativeCounterSpokenIds(): Promise<string[]> {
  const plugin = getPlugin();
  if (!plugin?.consumeCounterSpokenIds) return [];
  try {
    const res = await plugin.consumeCounterSpokenIds();
    return Array.isArray(res?.ids) ? res.ids : [];
  } catch {
    return [];
  }
}

