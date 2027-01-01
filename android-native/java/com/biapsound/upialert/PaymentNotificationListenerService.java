package com.biapsound.upialert;

import android.app.Notification;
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
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.text.DecimalFormat;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.Queue;

/**
 * Background Android NotificationListenerService for BiAp Sound.
 * Speaks verified incoming UPI and bank credit alerts aloud immediately via
 * Android's loud MEDIA stream (with AudioFocus + WakeLock + stale-TTS recovery)
 * even when the app is closed or the phone screen is locked.
 */
public class PaymentNotificationListenerService extends NotificationListenerService {

    public static final String PREFS_NAME = "biapsound_prefs";
    public static final String KEY_ENABLED = "enabled";
    public static final String KEY_LANGUAGE = "language";
    public static final String KEY_VOICE_RATE = "voiceRate";
    public static final String KEY_VOICE_VOLUME = "voiceVolume";
    public static final String KEY_MIN_AMOUNT = "minAlertAmount";
    public static final String KEY_ANNOUNCE_PAYER = "announcePayer";
    public static final String KEY_ANNOUNCE_METHOD = "announceMethod";
    public static final String KEY_ALLOW_UPI_APPS = "allowUpiApps";
    public static final String KEY_ALLOW_BANK_SMS = "allowBankSms";
    public static final String KEY_PENDING_PAYMENTS = "pendingPayments";

    private static final long DEDUP_WINDOW_MS = 90_000L;
    private static final int MAX_PENDING_QUEUE = 50;
    private static final long NOTIFICATION_SPEECH_DELAY_MS = 450L;

    private static final Map<String, Long> recentDedupMap = new HashMap<>();

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Queue<String> speechQueue = new ArrayDeque<>();

    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private volatile boolean ttsInitializing = false;
    private int ttsRetryCount = 0;
    private AudioManager audioManager;
    private AudioFocusRequest audioFocusRequest;

    @Override
    public void onCreate() {
        super.onCreate();
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        mainHandler.post(this::initTtsOnMainThread);
    }

    @Override
    public void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        releaseAudioFocus();
        if (tts != null) {
            try {
                tts.stop();
                tts.shutdown();
            } catch (Exception ignored) {
                // Ignore teardown error
            }
            tts = null;
        }
        ttsReady = false;
        ttsInitializing = false;
        super.onDestroy();
    }

    private void initTtsOnMainThread() {
        if (ttsReady && tts != null) return;
        if (ttsInitializing) return;

        ttsInitializing = true;
        if (tts != null) {
            try {
                tts.shutdown();
            } catch (Exception ignored) {
                // Ignore
            }
            tts = null;
        }

        tts = new TextToSpeech(getApplicationContext(), status -> mainHandler.post(() -> {
            ttsInitializing = false;
            if (status == TextToSpeech.SUCCESS && tts != null) {
                ttsReady = true;
                configureTtsAudio();
                flushSpeechQueueOnMainThread();
            } else {
                ttsReady = false;
                tts = null;
            }
        }));
    }

    private void configureTtsAudio() {
        if (tts == null) return;
        AudioAttributes attrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build();
        tts.setAudioAttributes(attrs);

        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String utteranceId) {
                // Spoken utterance started
            }

            @Override
            public void onDone(String utteranceId) {
                mainHandler.post(() -> releaseAudioFocus());
            }

            @Override
            public void onError(String utteranceId) {
                mainHandler.post(() -> releaseAudioFocus());
            }
        });
    }

    private void requestTransientAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build();
                audioFocusRequest = new AudioFocusRequest.Builder(
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
                )
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(false)
                    .build();
                audioManager.requestAudioFocus(audioFocusRequest);
            } else {
                audioManager.requestAudioFocus(
                    null,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
                );
            }
        } catch (Exception ignored) {
            // Best-effort audio focus
        }
    }

    private void releaseAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (audioFocusRequest != null) {
                    audioManager.abandonAudioFocusRequest(audioFocusRequest);
                    audioFocusRequest = null;
                }
            } else {
                audioManager.abandonAudioFocus(null);
            }
        } catch (Exception ignored) {
            // Best-effort release
        }
    }

    private void acquireShortWakeLock() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                PowerManager.WakeLock wl = pm.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    "BiApSound:PaymentVoiceWakeLock"
                );
                wl.setReferenceCounted(false);
                wl.acquire(10_000L);
            }
        } catch (Exception ignored) {
            // Ignore if WakeLock unavailable
        }
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;

        Notification notification = sbn.getNotification();
        if (notification == null) return;

        // Skip ongoing or grouped summary notifications to avoid false duplicates
        int flags = notification.flags;
        if ((flags & Notification.FLAG_ONGOING_EVENT) != 0) return;
        if ((flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;

        String packageName = sbn.getPackageName();
        if (packageName == null || packageName.equals(getPackageName())) return;

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        boolean enabled = prefs.getBoolean(KEY_ENABLED, true);
        if (!enabled) return;

        boolean allowUpiApps = prefs.getBoolean(KEY_ALLOW_UPI_APPS, true);
        boolean allowBankSms = prefs.getBoolean(KEY_ALLOW_BANK_SMS, true);

        Bundle extras = notification.extras;
        if (extras == null) return;

        CharSequence titleCs = extras.getCharSequence(Notification.EXTRA_TITLE);
        CharSequence bigTextCs = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        CharSequence textCs = extras.getCharSequence(Notification.EXTRA_TEXT);

        String title = titleCs != null ? titleCs.toString() : "";
        String body = bigTextCs != null && bigTextCs.length() > 0
            ? bigTextCs.toString()
            : (textCs != null ? textCs.toString() : "");

        PaymentNotificationParser.ParsedPayment parsed = PaymentNotificationParser.parse(
            packageName,
            title,
            body,
            allowUpiApps,
            allowBankSms
        );
        if (parsed == null) return;

        float minAmount = prefs.getFloat(KEY_MIN_AMOUNT, 1.0f);
        if (parsed.amount < minAmount) return;

        if (isDuplicate(parsed.dedupKey)) return;

        String phrase = buildLocalizedPhrase(parsed, prefs);

        // Keep CPU awake briefly and delay slightly so the incoming SMS/UPI ding finishes first
        acquireShortWakeLock();
        mainHandler.postDelayed(() -> enqueueAndSpeakOnMainThread(phrase), NOTIFICATION_SPEECH_DELAY_MS);

        JSONObject payload = toJson(parsed, sbn.getPostTime(), true);
        boolean deliveredLive = PaymentAlertPlugin.emitLivePayment(payload);
        if (!deliveredLive) {
            enqueuePendingPayment(prefs, payload);
        }
    }

    private void enqueueAndSpeakOnMainThread(String phrase) {
        if (phrase == null || phrase.trim().isEmpty()) return;
        speechQueue.offer(phrase);
        if (!ttsReady || tts == null) {
            initTtsOnMainThread();
            return;
        }
        flushSpeechQueueOnMainThread();
    }

    private void flushSpeechQueueOnMainThread() {
        if (!ttsReady || tts == null) return;

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String langTag = prefs.getString(KEY_LANGUAGE, "en-IN");
        float rate = prefs.getFloat(KEY_VOICE_RATE, 1.0f);
        float volume = prefs.getFloat(KEY_VOICE_VOLUME, 1.0f);

        Locale locale = Locale.forLanguageTag(langTag);
        int langRes = tts.setLanguage(locale);
        if (langRes == TextToSpeech.LANG_MISSING_DATA || langRes == TextToSpeech.LANG_NOT_SUPPORTED) {
            tts.setLanguage(Locale.forLanguageTag("en-IN"));
        }

        tts.setSpeechRate(Math.max(0.75f, Math.min(1.35f, rate)));

        Bundle params = new Bundle();
        params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC);
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, Math.max(0.2f, Math.min(1.0f, volume)));

        while (!speechQueue.isEmpty()) {
            String nextPhrase = speechQueue.peek();
            if (nextPhrase == null) {
                speechQueue.poll();
                continue;
            }
            requestTransientAudioFocus();
            int speakResult = tts.speak(
                nextPhrase,
                TextToSpeech.QUEUE_ADD,
                params,
                "biapsound_" + System.currentTimeMillis()
            );
            if (speakResult == TextToSpeech.SUCCESS) {
                speechQueue.poll();
                ttsRetryCount = 0;
            } else if (ttsRetryCount < 2) {
                // TTS engine binder went stale; re-initialize and retry queued phrase
                ttsRetryCount += 1;
                ttsReady = false;
                initTtsOnMainThread();
                break;
            } else {
                // Drop phrase after bounded retries so queue never loops forever
                speechQueue.poll();
                ttsRetryCount = 0;
            }
        }
    }

    private synchronized boolean isDuplicate(String dedupKey) {
        long now = System.currentTimeMillis();
        Iterator<Map.Entry<String, Long>> it = recentDedupMap.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, Long> entry = it.next();
            if (now - entry.getValue() > DEDUP_WINDOW_MS) {
                it.remove();
            }
        }
        if (recentDedupMap.containsKey(dedupKey)) {
            return true;
        }
        recentDedupMap.put(dedupKey, now);
        return false;
    }

    public static String buildLocalizedPhrase(
        PaymentNotificationParser.ParsedPayment payment,
        SharedPreferences prefs
    ) {
        String lang = prefs.getString(KEY_LANGUAGE, "en-IN");
        boolean announcePayer = prefs.getBoolean(KEY_ANNOUNCE_PAYER, true);
        boolean announceMethod = prefs.getBoolean(KEY_ANNOUNCE_METHOD, true);

        String amountStr = formatAmount(payment.amount);
        String payer = announcePayer && payment.payerName != null ? payment.payerName.trim() : "";
        String provider = announceMethod && payment.provider != null ? payment.provider.trim() : "";

        switch (lang) {
            case "hi-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" रुपये प्राप्त हुए");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" से");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" द्वारा");
                return sb.toString();
            }
            case "ta-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" ரூபாய் பெறப்பட்டது");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" இடமிருந்து");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" மூலம்");
                return sb.toString();
            }
            case "te-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" రూపాయలు అందుకున్నారు");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" నుండి");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" ద్వారా");
                return sb.toString();
            }
            case "kn-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" ರೂಪಾಯಿ ಸ್ವೀಕರಿಸಲಾಗಿದೆ");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" ಅವರಿಂದ");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" ಮೂಲಕ");
                return sb.toString();
            }
            case "ml-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" രൂപ ലഭിച്ചു");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" വഴി");
                if (!provider.isEmpty()) sb.append(", ").append(provider);
                return sb.toString();
            }
            case "mr-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" रुपये प्राप्त झाले");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" कडून");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" द्वारे");
                return sb.toString();
            }
            case "bn-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" টাকা পাওয়া গেছে");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" থেকে");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" এর মাধ্যমে");
                return sb.toString();
            }
            case "gu-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" રૂપિયા મળ્યા છે");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" તરફથી");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" દ્વારા");
                return sb.toString();
            }
            default: {
                StringBuilder sb = new StringBuilder();
                sb.append("Received ").append(amountStr).append(" rupees");
                if (!payer.isEmpty()) sb.append(" from ").append(payer);
                if (!provider.isEmpty()) sb.append(" on ").append(provider);
                return sb.toString();
            }
        }
    }

    private static String formatAmount(double amount) {
        if (Math.abs(amount - Math.rint(amount)) < 0.005d) {
            return String.valueOf((long) Math.rint(amount));
        }
        return new DecimalFormat("0.##").format(amount);
    }

    private static JSONObject toJson(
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
            String raw = prefs.getString(KEY_PENDING_PAYMENTS, "[]");
            JSONArray arr = new JSONArray(raw);
            arr.put(item);

            // Cap queue length to most recent MAX_PENDING_QUEUE items
            JSONArray trimmed = new JSONArray();
            int start = Math.max(0, arr.length() - MAX_PENDING_QUEUE);
            for (int i = start; i < arr.length(); i++) {
                trimmed.put(arr.get(i));
            }
            prefs.edit().putString(KEY_PENDING_PAYMENTS, trimmed.toString()).apply();
        } catch (JSONException ignored) {
            // Reset queue if corrupted
            JSONArray fresh = new JSONArray();
            fresh.put(item);
            prefs.edit().putString(KEY_PENDING_PAYMENTS, fresh.toString()).apply();
        }
    }
}
