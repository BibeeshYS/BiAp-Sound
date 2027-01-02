package com.biapsound.upialert;

import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;

/**
 * Shared native Android payment voice announcer & cross-source deduplicator.
 * Used by BOTH SmsPaymentBroadcastReceiver (direct real-time bank SMS) and
 * PaymentNotificationListenerService (UPI app & SMS notifications) so that:
 * 1. Bank credit SMS speaks immediately even if Notification Access is paused or redacted.
 * 2. Duplicate alerts for the same payment (e.g. GPay notification + Bank SMS) only speak once.
 * 3. Reuses a warm TTS engine when available and falls back cleanly to Google TTS
 *    without prematurely terminating BroadcastReceiver.goAsync().
 */
public final class PaymentVoiceAnnouncer {

    private static final long DEDUP_UTR_WINDOW_MS = 300_000L;     // 5 minutes for same UTR
    private static final long DEDUP_TEXT_WINDOW_MS = 18_000L;     // 18 seconds for same text
    private static final long DEDUP_AMOUNT_WINDOW_MS = 12_000L;   // 12 seconds cross-source same amount
    private static final int MAX_PENDING_QUEUE = 50;
    private static final long GOOGLE_TTS_INIT_WATCHDOG_MS = 3_000L;
    private static final long OEM_TTS_INIT_WATCHDOG_MS = 1_800L;
    private static final long SPEECH_DONE_TIMEOUT_MS = 4_800L;
    private static final long CHIME_TO_SPEECH_GAP_MS = 120L;
    private static final String GOOGLE_TTS_ENGINE = "com.google.android.tts";

    private static final Map<String, Long> recentDedupMap = new HashMap<>();
    private static final Map<String, String> recentCrossUtrMap = new HashMap<>();
    private static final Handler mainHandler = new Handler(Looper.getMainLooper());

    private static TextToSpeech activeTts;
    private static boolean activeTtsReady = false;
    private static String activeTtsEngine = null;
    private static AudioFocusRequest activeAudioFocusRequest;
    private static Runnable activeCompleteOnce;
    private static long activeSessionId = 0L;
    private static volatile String lastTtsEvent = "waiting";

    private PaymentVoiceAnnouncer() {}

    public enum DedupAction {
        ALLOW_ANNOUNCE,
        SILENT_UTR_ONLY,
        DROP_DUPLICATE
    }

    public static final class SpeakResult {
        public final boolean ok;
        public final String status;
        public final String requestedLanguage;
        public final String resolvedLanguage;
        public final boolean usedFallbackEnglish;
        public final int mediaVolumePercent;
        public final String phrase;

        public SpeakResult(
            boolean ok,
            String status,
            String requestedLanguage,
            String resolvedLanguage,
            boolean usedFallbackEnglish,
            int mediaVolumePercent,
            String phrase
        ) {
            this.ok = ok;
            this.status = status;
            this.requestedLanguage = requestedLanguage;
            this.resolvedLanguage = resolvedLanguage;
            this.usedFallbackEnglish = usedFallbackEnglish;
            this.mediaVolumePercent = mediaVolumePercent;
            this.phrase = phrase;
        }
    }

    public interface SpeakResultCallback {
        void onResult(SpeakResult result);
    }

    public static String getLastTtsEvent(Context context) {
        if (!"waiting".equals(lastTtsEvent)) {
            return lastTtsEvent;
        }
        if (context == null) return lastTtsEvent;
        try {
            SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(
                PaymentNotificationListenerService.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            return prefs.getString(PaymentNotificationListenerService.KEY_LAST_TTS_EVENT, lastTtsEvent);
        } catch (Exception ignored) {
            return lastTtsEvent;
        }
    }

    public static void recordLastTtsEvent(Context context, String event) {
        String safe = (event == null || event.trim().isEmpty()) ? "waiting" : event.trim();
        lastTtsEvent = safe;
        if (context != null) {
            try {
                context.getApplicationContext()
                    .getSharedPreferences(
                        PaymentNotificationListenerService.PREFS_NAME,
                        Context.MODE_PRIVATE
                    )
                    .edit()
                    .putString(PaymentNotificationListenerService.KEY_LAST_TTS_EVENT, safe)
                    .apply();
            } catch (Exception ignored) {
                // Best-effort persistence
            }
        }
    }

    public static synchronized boolean isDuplicate(PaymentNotificationParser.ParsedPayment payment) {
        return evaluateDuplicate(payment) != DedupAction.ALLOW_ANNOUNCE;
    }

    public static synchronized DedupAction evaluateDuplicate(PaymentNotificationParser.ParsedPayment payment) {
        if (payment == null) return DedupAction.DROP_DUPLICATE;
        long now = System.currentTimeMillis();

        Iterator<Map.Entry<String, Long>> it = recentDedupMap.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, Long> entry = it.next();
            if (now - entry.getValue() > DEDUP_UTR_WINDOW_MS) {
                recentCrossUtrMap.remove(entry.getKey());
                it.remove();
            }
        }

        // 1. Check exact UTR / notification dedup key
        long keyWindow = payment.hasUtr ? DEDUP_UTR_WINDOW_MS : DEDUP_TEXT_WINDOW_MS;
        Long prevKey = recentDedupMap.get(payment.dedupKey);
        if (prevKey != null && (now - prevKey) < keyWindow) {
            return DedupAction.DROP_DUPLICATE;
        }

        // 2. Cross-source dedup: if UPI app + Bank SMS both fire for the exact same rupee amount within 12s
        String crossSourceKey = String.format(Locale.US, "cross_amt:%.2f", payment.amount);
        Long prevCross = recentDedupMap.get(crossSourceKey);
        String sourceKey = String.format(Locale.US, "src:%s:%.2f", payment.sourceType, payment.amount);
        Long prevSameSource = recentDedupMap.get(sourceKey);
        boolean sameSourceRecent = prevSameSource != null && (now - prevSameSource) < DEDUP_AMOUNT_WINDOW_MS;
        if (prevCross != null && (now - prevCross) < DEDUP_AMOUNT_WINDOW_MS && !sameSourceRecent) {
            String prevUtr = recentCrossUtrMap.get(crossSourceKey);
            boolean bothHaveDistinctRealUtr =
                payment.hasUtr
                && prevUtr != null
                && !prevUtr.isEmpty()
                && payment.referenceId != null
                && !payment.referenceId.equalsIgnoreCase(prevUtr);

            if (!bothHaveDistinctRealUtr) {
                // If this second source (typically Bank SMS) carries a real 12-digit UTR that the first
                // UPI app banner lacked, silently deliver the UTR to the app without speaking twice.
                if (payment.hasUtr) {
                    recentDedupMap.put(payment.dedupKey, now);
                    recentDedupMap.put(sourceKey, now);
                    recentCrossUtrMap.put(crossSourceKey, payment.referenceId != null ? payment.referenceId : "");
                    return DedupAction.SILENT_UTR_ONLY;
                }
                return DedupAction.DROP_DUPLICATE;
            }
        }

        recentDedupMap.put(payment.dedupKey, now);
        recentDedupMap.put(crossSourceKey, now);
        recentDedupMap.put(sourceKey, now);
        recentCrossUtrMap.put(crossSourceKey, payment.hasUtr && payment.referenceId != null ? payment.referenceId : "");
        return DedupAction.ALLOW_ANNOUNCE;
    }

    /**
     * Releases cross-source dedup lock if TTS failed to speak on the first source,
     * allowing a backup source (e.g., Bank SMS arriving seconds after a failed notification TTS)
     * to speak instead of remaining silent.
     */
    private static synchronized void releaseCrossSourceDedupOnFailure(PaymentNotificationParser.ParsedPayment payment) {
        if (payment == null) return;
        String crossSourceKey = String.format(Locale.US, "cross_amt:%.2f", payment.amount);
        String sourceKey = String.format(Locale.US, "src:%s:%.2f", payment.sourceType, payment.amount);
        recentDedupMap.remove(payment.dedupKey);
        recentDedupMap.remove(sourceKey);
        recentDedupMap.remove(crossSourceKey);
        recentCrossUtrMap.remove(crossSourceKey);
    }

    /**
     * Delivers a verified Bank SMS / UPI payment record (with UTR) silently to the WebView / pending
     * queue without playing voice a second time. Used when a UPI app banner spoke first without a UTR
     * and the Bank SMS arrives seconds later with the official 12-digit UTR.
     */
    public static void deliverSilently(
        Context context,
        PaymentNotificationParser.ParsedPayment payment,
        long timestamp
    ) {
        if (context == null || payment == null) return;
        Context appCtx = context.getApplicationContext();
        SharedPreferences prefs = appCtx.getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        JSONObject payload = toJson(payment, timestamp, true);
        boolean deliveredLive = PaymentAlertPlugin.emitLivePayment(payload);
        if (!deliveredLive) {
            enqueuePendingPayment(prefs, payload);
        }
    }

    public static void announceAndDeliver(
        Context context,
        PaymentNotificationParser.ParsedPayment payment,
        long timestamp,
        long delayMs,
        Runnable onFinished
    ) {
        announceInternal(context, payment, timestamp, delayMs, true, onFinished, null);
    }

    /**
     * Runs a diagnostic payment directly through the exact same native sound engine used by
     * SmsPaymentBroadcastReceiver and PaymentNotificationListenerService without saving to history.
     */
    public static void speakDiagnostic(
        Context context,
        PaymentNotificationParser.ParsedPayment payment,
        SpeakResultCallback resultCallback
    ) {
        announceInternal(context, payment, System.currentTimeMillis(), 0L, false, null, resultCallback);
    }

    /**
     * Announces a synced payment on a linked Counter Phone while locked/backgrounded.
     * Reuses the exact same chime, WakeLock, audio focus, and TTS fallback engine without
     * queueing into the owner's read-write pendingPayments storage.
     */
    public static void announceCounterPayment(
        Context context,
        PaymentNotificationParser.ParsedPayment payment,
        long timestamp
    ) {
        announceInternal(context, payment, timestamp, 0L, false, null, null);
    }

    private static void announceInternal(
        Context context,
        PaymentNotificationParser.ParsedPayment payment,
        long timestamp,
        long delayMs,
        boolean deliverToApp,
        Runnable onFinished,
        SpeakResultCallback resultCallback
    ) {
        if (context == null || payment == null) {
            if (resultCallback != null) {
                resultCallback.onResult(new SpeakResult(false, "invalid_payment", "en-IN", "", false, 100, ""));
            }
            if (onFinished != null) onFinished.run();
            return;
        }

        Context appCtx = context.getApplicationContext();
        acquireShortWakeLock(appCtx);

        Runnable task = () -> {
            // Complete any previous session cleanly before starting a new alert session
            if (activeCompleteOnce != null) {
                Runnable prevComplete = activeCompleteOnce;
                activeCompleteOnce = null;
                prevComplete.run();
            }
            final long sessionId = ++activeSessionId;

            final boolean[] settled = new boolean[] { false };
            final Runnable completeOnce = () -> {
                if (!settled[0]) {
                    settled[0] = true;
                    if (activeSessionId == sessionId) {
                        activeCompleteOnce = null;
                    }
                    releaseAudioFocus(appCtx);
                    if (onFinished != null) {
                        onFinished.run();
                    }
                }
            };
            activeCompleteOnce = completeOnce;

            startSpeechSessionOnMainThread(
                appCtx,
                payment,
                timestamp,
                deliverToApp,
                sessionId,
                completeOnce,
                resultCallback,
                GOOGLE_TTS_ENGINE,
                true
            );
        };

        if (delayMs > 0) {
            mainHandler.postDelayed(task, delayMs);
        } else {
            mainHandler.post(task);
        }
    }

    private static void startSpeechSessionOnMainThread(
        Context appCtx,
        PaymentNotificationParser.ParsedPayment payment,
        long timestamp,
        boolean deliverToApp,
        long sessionId,
        Runnable completeOnce,
        SpeakResultCallback resultCallback,
        String preferredEngine,
        boolean allowFallbackEngine
    ) {
        if (sessionId != activeSessionId) {
            completeOnce.run();
            return;
        }

        SharedPreferences prefs = appCtx.getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        String requestedLang = prefs.getString(PaymentNotificationListenerService.KEY_LANGUAGE, "en-IN");
        int mediaVolPercent = PaymentNotificationListenerService.getMediaVolumePercent(appCtx);

        // Fast path: reuse warm TTS engine if already initialized and matches requested engine preference
        boolean canReuseWarm =
            activeTts != null
            && activeTtsReady
            && (preferredEngine == null || preferredEngine.equals(activeTtsEngine));
        if (canReuseWarm) {
            boolean spokeOrRetried = speakWithInitializedTts(
                appCtx,
                prefs,
                activeTts,
                payment,
                timestamp,
                requestedLang,
                mediaVolPercent,
                deliverToApp,
                sessionId,
                completeOnce,
                resultCallback,
                preferredEngine != null ? preferredEngine : activeTtsEngine,
                true,
                allowFallbackEngine
            );
            if (spokeOrRetried) {
                return;
            }
        }

        shutdownActiveTts();

        final String fallbackEngine = GOOGLE_TTS_ENGINE.equals(preferredEngine) ? null : GOOGLE_TTS_ENGINE;
        final long watchdogMs = GOOGLE_TTS_ENGINE.equals(preferredEngine)
            ? GOOGLE_TTS_INIT_WATCHDOG_MS
            : OEM_TTS_INIT_WATCHDOG_MS;

        final boolean[] initHandled = new boolean[] { false };
        final Runnable watchdog = () -> {
            if (initHandled[0] || sessionId != activeSessionId) return;
            initHandled[0] = true;
            shutdownActiveTts();

            // Retry alternate engine (Google TTS <-> OEM default) inside the SAME session
            // without prematurely firing completeOnce / pendingResult.finish()!
            if (allowFallbackEngine) {
                recordLastTtsEvent(appCtx, GOOGLE_TTS_ENGINE.equals(preferredEngine)
                    ? "google_tts_timeout_retrying_default"
                    : "default_tts_timeout_retrying_google");
                startSpeechSessionOnMainThread(
                    appCtx,
                    payment,
                    timestamp,
                    deliverToApp,
                    sessionId,
                    completeOnce,
                    resultCallback,
                    fallbackEngine,
                    false
                );
                return;
            }

            recordLastTtsEvent(appCtx, "tts_init_timeout");
            if (deliverToApp) {
                releaseCrossSourceDedupOnFailure(payment);
                PaymentNotificationListenerService.playPaymentChime(mainHandler);
                deliverRecord(prefs, payment, timestamp, false);
            }
            if (resultCallback != null) {
                resultCallback.onResult(
                    new SpeakResult(false, "tts_init_timeout", requestedLang, "", false, mediaVolPercent, "")
                );
            }
            mainHandler.postDelayed(completeOnce, 350L);
        };
        mainHandler.postDelayed(watchdog, watchdogMs);

        TextToSpeech.OnInitListener initListener = status -> mainHandler.post(() -> {
            if (initHandled[0] || sessionId != activeSessionId) return;
            initHandled[0] = true;
            mainHandler.removeCallbacks(watchdog);

            if (status != TextToSpeech.SUCCESS && allowFallbackEngine) {
                shutdownActiveTts();
                recordLastTtsEvent(appCtx, GOOGLE_TTS_ENGINE.equals(preferredEngine)
                    ? "google_tts_failed_" + status + "_retrying_default"
                    : "default_tts_failed_" + status + "_retrying_google");
                startSpeechSessionOnMainThread(
                    appCtx,
                    payment,
                    timestamp,
                    deliverToApp,
                    sessionId,
                    completeOnce,
                    resultCallback,
                    fallbackEngine,
                    false
                );
                return;
            }

            if (status != TextToSpeech.SUCCESS || activeTts == null) {
                shutdownActiveTts();
                String errStatus = "tts_init_failed_" + status;
                recordLastTtsEvent(appCtx, errStatus);
                if (deliverToApp) {
                    releaseCrossSourceDedupOnFailure(payment);
                    PaymentNotificationListenerService.playPaymentChime(mainHandler);
                    deliverRecord(prefs, payment, timestamp, false);
                }
                if (resultCallback != null) {
                    resultCallback.onResult(
                        new SpeakResult(false, errStatus, requestedLang, "", false, mediaVolPercent, "")
                    );
                }
                mainHandler.postDelayed(completeOnce, 350L);
                return;
            }

            activeTtsReady = true;
            activeTtsEngine = preferredEngine;
            speakWithInitializedTts(
                appCtx,
                prefs,
                activeTts,
                payment,
                timestamp,
                requestedLang,
                mediaVolPercent,
                deliverToApp,
                sessionId,
                completeOnce,
                resultCallback,
                preferredEngine,
                false,
                allowFallbackEngine
            );
        });

        try {
            if (preferredEngine != null) {
                activeTts = new TextToSpeech(appCtx, initListener, preferredEngine);
            } else {
                activeTts = new TextToSpeech(appCtx, initListener);
            }
        } catch (Exception ignored) {
            if (!initHandled[0] && sessionId == activeSessionId) {
                initHandled[0] = true;
                mainHandler.removeCallbacks(watchdog);
                shutdownActiveTts();
                if (allowFallbackEngine) {
                    startSpeechSessionOnMainThread(
                        appCtx,
                        payment,
                        timestamp,
                        deliverToApp,
                        sessionId,
                        completeOnce,
                        resultCallback,
                        fallbackEngine,
                        false
                    );
                    return;
                }
                recordLastTtsEvent(appCtx, "tts_exception");
                if (deliverToApp) {
                    releaseCrossSourceDedupOnFailure(payment);
                    PaymentNotificationListenerService.playPaymentChime(mainHandler);
                    deliverRecord(prefs, payment, timestamp, false);
                }
                if (resultCallback != null) {
                    resultCallback.onResult(
                        new SpeakResult(false, "tts_exception", requestedLang, "", false, mediaVolPercent, "")
                    );
                }
                mainHandler.postDelayed(completeOnce, 350L);
            }
        }
    }

    private static boolean speakWithInitializedTts(
        Context appCtx,
        SharedPreferences prefs,
        TextToSpeech tts,
        PaymentNotificationParser.ParsedPayment payment,
        long timestamp,
        String requestedLang,
        int mediaVolPercent,
        boolean deliverToApp,
        long sessionId,
        Runnable completeOnce,
        SpeakResultCallback resultCallback,
        String currentEngine,
        boolean isWarmReuse,
        boolean allowFallbackEngine
    ) {
        if (tts == null || sessionId != activeSessionId) {
            return false;
        }

        float rate = prefs.getFloat(PaymentNotificationListenerService.KEY_VOICE_RATE, 1.0f);
        float volume = prefs.getFloat(PaymentNotificationListenerService.KEY_VOICE_VOLUME, 1.0f);

        try {
            tts.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            );
        } catch (Exception ignored) {
            // Best-effort audio attributes
        }

        PaymentNotificationListenerService.SpeechPlan plan =
            PaymentNotificationListenerService.prepareLanguageAndPhrase(tts, payment, prefs);

        // If a warm cached binding went stale OR the active engine has NO usable voice packs installed,
        // retry freshly (Google TTS if stale warm Google TTS, or alternate engine otherwise).
        if (!plan.hasSupportedLanguage && (isWarmReuse || allowFallbackEngine)) {
            shutdownActiveTts();
            String nextEngine = isWarmReuse
                ? GOOGLE_TTS_ENGINE
                : (GOOGLE_TTS_ENGINE.equals(currentEngine) ? null : GOOGLE_TTS_ENGINE);
            recordLastTtsEvent(appCtx, isWarmReuse ? "warm_tts_stale_retrying" : "tts_no_voice_retrying");
            startSpeechSessionOnMainThread(
                appCtx,
                payment,
                timestamp,
                deliverToApp,
                sessionId,
                completeOnce,
                resultCallback,
                nextEngine,
                isWarmReuse
            );
            return true;
        }

        tts.setSpeechRate(Math.max(0.75f, Math.min(1.35f, rate)));

        Bundle params = new Bundle();
        params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC);
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, Math.max(0.2f, Math.min(1.0f, volume)));

        final String utteranceId = "biapsound_rt_" + System.currentTimeMillis();
        final JSONObject payload = toJson(payment, timestamp, plan.hasSupportedLanguage);
        final boolean[] errorHandled = new boolean[] { false };
        final Runnable handleUtteranceError = () -> {
            if (errorHandled[0]) return;
            errorHandled[0] = true;
            mainHandler.post(() -> {
                shutdownActiveTts();
                recordLastTtsEvent(appCtx, "tts_utterance_error");
                if (deliverToApp) {
                    releaseCrossSourceDedupOnFailure(payment);
                    PaymentAlertPlugin.emitSpeechFallback(payload);
                }
                completeOnce.run();
            });
        };

        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String id) {
                // Started speaking
            }

            @Override
            public void onDone(String id) {
                if (utteranceId.equals(id)) {
                    mainHandler.post(completeOnce);
                }
            }

            @Override
            public void onError(String id) {
                if (utteranceId.equals(id)) {
                    handleUtteranceError.run();
                }
            }

            @Override
            public void onError(String id, int errorCode) {
                if (utteranceId.equals(id)) {
                    handleUtteranceError.run();
                }
            }
        });

        requestTransientAudioFocus(appCtx);
        PaymentNotificationListenerService.playPaymentChime(mainHandler);

        // Wait cleanly for the chime to finish, then invoke speak() directly with QUEUE_FLUSH
        // (avoids OEM TTS engines stalling on playSilentUtterance + QUEUE_ADD).
        mainHandler.postDelayed(() -> {
            if (sessionId != activeSessionId) {
                completeOnce.run();
                return;
            }
            int speakCode = TextToSpeech.ERROR;
            try {
                speakCode = tts.speak(plan.phrase, TextToSpeech.QUEUE_FLUSH, params, utteranceId);
            } catch (Exception ignored) {
                speakCode = TextToSpeech.ERROR;
            }

            if (speakCode != TextToSpeech.SUCCESS) {
                // Re-initialize cleanly once if a cached warm TTS binding went stale while sleeping
                // or if the active engine rejected speak().
                shutdownActiveTts();
                if (isWarmReuse || allowFallbackEngine) {
                    String nextEngine = isWarmReuse
                        ? GOOGLE_TTS_ENGINE
                        : (GOOGLE_TTS_ENGINE.equals(currentEngine) ? null : GOOGLE_TTS_ENGINE);
                    recordLastTtsEvent(appCtx, "speak_error_" + speakCode + "_retrying");
                    startSpeechSessionOnMainThread(
                        appCtx,
                        payment,
                        timestamp,
                        deliverToApp,
                        sessionId,
                        completeOnce,
                        resultCallback,
                        nextEngine,
                        isWarmReuse
                    );
                    return;
                }
            }

            boolean spokenAudibly = (speakCode == TextToSpeech.SUCCESS) && plan.hasSupportedLanguage;
            String ttsStatus;
            if (speakCode != TextToSpeech.SUCCESS) {
                ttsStatus = "speak_error_" + speakCode;
            } else if (!plan.hasSupportedLanguage) {
                ttsStatus = "no_voice_pack_installed";
            } else if (mediaVolPercent == 0) {
                ttsStatus = "spoken_vol0_" + plan.resolvedLanguage;
            } else {
                ttsStatus = "spoken_" + plan.resolvedLanguage;
            }
            recordLastTtsEvent(appCtx, ttsStatus);

            if (deliverToApp) {
                if (!spokenAudibly) {
                    releaseCrossSourceDedupOnFailure(payment);
                }
                deliverRecord(prefs, payment, timestamp, spokenAudibly);
            }

            if (resultCallback != null) {
                resultCallback.onResult(
                    new SpeakResult(
                        spokenAudibly,
                        ttsStatus,
                        requestedLang,
                        plan.resolvedLanguage,
                        plan.usedFallbackEnglish,
                        mediaVolPercent,
                        plan.phrase
                    )
                );
            }

            if (speakCode != TextToSpeech.SUCCESS) {
                mainHandler.postDelayed(completeOnce, 350L);
            } else {
                mainHandler.postDelayed(completeOnce, SPEECH_DONE_TIMEOUT_MS);
            }
        }, CHIME_TO_SPEECH_GAP_MS);

        return true;
    }

    private static void shutdownActiveTts() {
        activeTtsReady = false;
        activeTtsEngine = null;
        if (activeTts != null) {
            try {
                activeTts.stop();
                activeTts.shutdown();
            } catch (Exception ignored) {
                // Ignore teardown failure
            }
            activeTts = null;
        }
    }

    private static void deliverRecord(
        SharedPreferences prefs,
        PaymentNotificationParser.ParsedPayment payment,
        long timestamp,
        boolean alreadySpoken
    ) {
        JSONObject payload = toJson(payment, timestamp, alreadySpoken);
        boolean deliveredLive = PaymentAlertPlugin.emitLivePayment(payload);
        if (!deliveredLive) {
            enqueuePendingPayment(prefs, payload);
        }
    }

    private static void acquireShortWakeLock(Context appCtx) {
        try {
            PowerManager pm = (PowerManager) appCtx.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                PowerManager.WakeLock wl = pm.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    "BiApSound:RealTimePaymentWakeLock"
                );
                wl.setReferenceCounted(false);
                wl.acquire(12_000L);
            }
        } catch (Exception ignored) {
            // Ignore WakeLock errors
        }
    }

    private static void requestTransientAudioFocus(Context appCtx) {
        AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build();
                activeAudioFocusRequest = new AudioFocusRequest.Builder(
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
                )
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(false)
                    .build();
                am.requestAudioFocus(activeAudioFocusRequest);
            } else {
                am.requestAudioFocus(
                    null,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
                );
            }
        } catch (Exception ignored) {
            // Best-effort audio focus
        }
    }

    private static void releaseAudioFocus(Context appCtx) {
        AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (activeAudioFocusRequest != null) {
                    am.abandonAudioFocusRequest(activeAudioFocusRequest);
                    activeAudioFocusRequest = null;
                }
            } else {
                am.abandonAudioFocus(null);
            }
        } catch (Exception ignored) {
            // Best-effort release
        }
    }

    public static JSONObject toJson(
        PaymentNotificationParser.ParsedPayment p,
        long timestamp,
        boolean alreadySpoken
    ) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("amount", p.amount);
            obj.put("provider", p.provider);
            obj.put("payerName", p.payerName);
            obj.put("referenceId", p.referenceId);
            obj.put("sourceType", p.sourceType);
            obj.put("rawText", p.rawText);
            obj.put("timestamp", timestamp > 0 ? timestamp : System.currentTimeMillis());
            obj.put("alreadySpoken", alreadySpoken);
        } catch (JSONException ignored) {
            // Safe static keys
        }
        return obj;
    }

    private static synchronized void enqueuePendingPayment(SharedPreferences prefs, JSONObject item) {
        try {
            String raw = prefs.getString(PaymentNotificationListenerService.KEY_PENDING_PAYMENTS, "[]");
            JSONArray arr = new JSONArray(raw);
            arr.put(item);

            JSONArray trimmed = new JSONArray();
            int start = Math.max(0, arr.length() - MAX_PENDING_QUEUE);
            for (int i = start; i < arr.length(); i++) {
                trimmed.put(arr.get(i));
            }
            prefs.edit()
                .putString(PaymentNotificationListenerService.KEY_PENDING_PAYMENTS, trimmed.toString())
                .apply();
        } catch (JSONException ignored) {
            JSONArray fresh = new JSONArray();
            fresh.put(item);
            prefs.edit()
                .putString(PaymentNotificationListenerService.KEY_PENDING_PAYMENTS, fresh.toString())
                .apply();
        }
    }
}
