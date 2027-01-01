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
 */
public final class PaymentVoiceAnnouncer {

    private static final long DEDUP_UTR_WINDOW_MS = 300_000L;     // 5 minutes for same UTR
    private static final long DEDUP_TEXT_WINDOW_MS = 18_000L;     // 18 seconds for same text
    private static final long DEDUP_AMOUNT_WINDOW_MS = 12_000L;   // 12 seconds cross-source same amount
    private static final int MAX_PENDING_QUEUE = 50;
    private static final long TTS_INIT_WATCHDOG_MS = 2_500L;
    private static final long SPEECH_DONE_TIMEOUT_MS = 6_500L;

    private static final Map<String, Long> recentDedupMap = new HashMap<>();
    private static final Handler mainHandler = new Handler(Looper.getMainLooper());

    private static TextToSpeech activeTts;
    private static AudioFocusRequest activeAudioFocusRequest;
    private static Runnable activeCompleteOnce;

    private PaymentVoiceAnnouncer() {}

    public enum DedupAction {
        ALLOW_ANNOUNCE,
        SILENT_UTR_ONLY,
        DROP_DUPLICATE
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
            // If this second source (typically Bank SMS) carries a real 12-digit UTR that the first
            // UPI app banner lacked, silently deliver the UTR to the app without speaking twice.
            if (payment.hasUtr) {
                recentDedupMap.put(payment.dedupKey, now);
                recentDedupMap.put(sourceKey, now);
                return DedupAction.SILENT_UTR_ONLY;
            }
            return DedupAction.DROP_DUPLICATE;
        }

        recentDedupMap.put(payment.dedupKey, now);
        recentDedupMap.put(crossSourceKey, now);
        recentDedupMap.put(sourceKey, now);
        return DedupAction.ALLOW_ANNOUNCE;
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
        if (context == null || payment == null) {
            if (onFinished != null) onFinished.run();
            return;
        }

        Context appCtx = context.getApplicationContext();
        acquireShortWakeLock(appCtx);

        Runnable task = () -> speakFreshAndDeliverOnMainThread(appCtx, payment, timestamp, onFinished, null);
        if (delayMs > 0) {
            mainHandler.postDelayed(task, delayMs);
        } else {
            mainHandler.post(task);
        }
    }

    private static void speakFreshAndDeliverOnMainThread(
        Context appCtx,
        PaymentNotificationParser.ParsedPayment payment,
        long timestamp,
        Runnable onFinished,
        String preferredEngine
    ) {
        SharedPreferences prefs = appCtx.getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        float rate = prefs.getFloat(PaymentNotificationListenerService.KEY_VOICE_RATE, 1.0f);
        float volume = prefs.getFloat(PaymentNotificationListenerService.KEY_VOICE_VOLUME, 1.0f);

        if (activeCompleteOnce != null) {
            Runnable prevComplete = activeCompleteOnce;
            activeCompleteOnce = null;
            prevComplete.run();
        }
        shutdownActiveTts();

        final boolean[] settled = new boolean[] { false };
        final Runnable completeOnce = () -> {
            if (!settled[0]) {
                settled[0] = true;
                releaseAudioFocus(appCtx);
                if (onFinished != null) {
                    onFinished.run();
                }
            }
        };
        activeCompleteOnce = completeOnce;

        final boolean[] initHandled = new boolean[] { false };
        final Runnable watchdog = () -> {
            if (!initHandled[0]) {
                initHandled[0] = true;
                shutdownActiveTts();
                PaymentNotificationListenerService.playPaymentChime(mainHandler);
                deliverRecord(prefs, payment, timestamp, false);
                mainHandler.postDelayed(completeOnce, 400L);
            }
        };
        mainHandler.postDelayed(watchdog, TTS_INIT_WATCHDOG_MS);

        TextToSpeech.OnInitListener initListener = status -> mainHandler.post(() -> {
            if (initHandled[0]) return;
            initHandled[0] = true;
            mainHandler.removeCallbacks(watchdog);

            if (status != TextToSpeech.SUCCESS && preferredEngine == null) {
                shutdownActiveTts();
                speakFreshAndDeliverOnMainThread(
                    appCtx,
                    payment,
                    timestamp,
                    onFinished,
                    "com.google.android.tts"
                );
                return;
            }

            if (status != TextToSpeech.SUCCESS || activeTts == null) {
                shutdownActiveTts();
                PaymentNotificationListenerService.playPaymentChime(mainHandler);
                deliverRecord(prefs, payment, timestamp, false);
                mainHandler.postDelayed(completeOnce, 400L);
                return;
            }

            activeTts.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            );

            PaymentNotificationListenerService.SpeechPlan plan =
                PaymentNotificationListenerService.prepareLanguageAndPhrase(activeTts, payment, prefs);

            activeTts.setSpeechRate(Math.max(0.75f, Math.min(1.35f, rate)));

            Bundle params = new Bundle();
            params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC);
            params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, Math.max(0.2f, Math.min(1.0f, volume)));

            final String utteranceId = "biapsound_rt_" + System.currentTimeMillis();
            final JSONObject payload = toJson(payment, timestamp, plan.hasSupportedLanguage);

            activeTts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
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
                        mainHandler.post(() -> {
                            PaymentAlertPlugin.emitSpeechFallback(payload);
                            completeOnce.run();
                        });
                    }
                }
            });

            requestTransientAudioFocus(appCtx);
            PaymentNotificationListenerService.playPaymentChime(mainHandler);
            activeTts.playSilentUtterance(220L, TextToSpeech.QUEUE_FLUSH, "biapsound_rt_gap");
            int speakCode = activeTts.speak(plan.phrase, TextToSpeech.QUEUE_ADD, params, utteranceId);

            boolean spokenAudibly = (speakCode == TextToSpeech.SUCCESS) && plan.hasSupportedLanguage;
            deliverRecord(prefs, payment, timestamp, spokenAudibly);

            if (speakCode != TextToSpeech.SUCCESS) {
                mainHandler.postDelayed(completeOnce, 400L);
            } else {
                mainHandler.postDelayed(completeOnce, SPEECH_DONE_TIMEOUT_MS);
            }
        });

        try {
            if (preferredEngine != null) {
                activeTts = new TextToSpeech(appCtx, initListener, preferredEngine);
            } else {
                activeTts = new TextToSpeech(appCtx, initListener);
            }
        } catch (Exception ignored) {
            if (!initHandled[0]) {
                initHandled[0] = true;
                mainHandler.removeCallbacks(watchdog);
                PaymentNotificationListenerService.playPaymentChime(mainHandler);
                deliverRecord(prefs, payment, timestamp, false);
                mainHandler.postDelayed(completeOnce, 400L);
            }
        }
    }

    private static void shutdownActiveTts() {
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
                wl.acquire(10_000L);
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
