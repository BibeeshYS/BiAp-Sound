package com.biapsound.upialert;

import android.app.Notification;
import android.app.Person;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Parcelable;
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
 * Android's loud MEDIA stream (with chime + AudioFocus + WakeLock + language/script
 * fallback + stale-TTS recovery) even when the app is closed or screen is locked.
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

    private static final long DEDUP_UTR_WINDOW_MS = 300_000L;
    private static final long DEDUP_TEXT_WINDOW_MS = 15_000L;
    private static final int MAX_PENDING_QUEUE = 50;
    private static final long NOTIFICATION_SPEECH_DELAY_MS = 450L;
    private static final long TTS_STALE_REFRESH_MS = 45_000L;
    private static final long TTS_INIT_WATCHDOG_MS = 2_500L;

    private static final Map<String, Long> recentDedupMap = new HashMap<>();
    private static volatile boolean listenerConnected = false;
    private static volatile String lastReaderEvent = "waiting";

    public static boolean isListenerConnected() {
        return listenerConnected;
    }

    public static String getLastReaderEvent() {
        return lastReaderEvent;
    }

    public static void requestRebindIfNeeded(Context context) {
        if (context == null || listenerConnected) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try {
                NotificationListenerService.requestRebind(
                    new ComponentName(context.getApplicationContext(), PaymentNotificationListenerService.class)
                );
            } catch (Exception ignored) {
                // Best-effort rebind
            }
        }
    }

    public static final class SpeechPlan {
        public final String resolvedLanguage;
        public final String phrase;
        public final boolean usedFallbackEnglish;
        public final boolean hasSupportedLanguage;

        public SpeechPlan(
            String resolvedLanguage,
            String phrase,
            boolean usedFallbackEnglish,
            boolean hasSupportedLanguage
        ) {
            this.resolvedLanguage = resolvedLanguage;
            this.phrase = phrase;
            this.usedFallbackEnglish = usedFallbackEnglish;
            this.hasSupportedLanguage = hasSupportedLanguage;
        }
    }

    private static final class QueuedAnnouncement {
        final PaymentNotificationParser.ParsedPayment payment;
        final long postTime;

        QueuedAnnouncement(PaymentNotificationParser.ParsedPayment payment, long postTime) {
            this.payment = payment;
            this.postTime = postTime;
        }
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Queue<QueuedAnnouncement> speechQueue = new ArrayDeque<>();
    private final Map<String, JSONObject> inflightUtterances = new HashMap<>();

    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private volatile boolean ttsInitializing = false;
    private volatile boolean ttsInitFailed = false;
    private boolean triedGoogleTtsFallback = false;
    private long lastTtsActivityMs = 0L;
    private int ttsRetryCount = 0;
    private AudioManager audioManager;
    private AudioFocusRequest audioFocusRequest;

    private Runnable ttsInitWatchdog;

    @Override
    public void onCreate() {
        super.onCreate();
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        mainHandler.post(this::initTtsOnMainThread);
    }

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        listenerConnected = true;
        lastReaderEvent = "connected";
        mainHandler.post(this::initTtsOnMainThread);
    }

    @Override
    public void onListenerDisconnected() {
        listenerConnected = false;
        lastReaderEvent = "disconnected";
        super.onListenerDisconnected();
    }

    @Override
    public void onDestroy() {
        listenerConnected = false;
        mainHandler.removeCallbacksAndMessages(null);
        inflightUtterances.clear();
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

    private void cancelTtsWatchdog() {
        if (ttsInitWatchdog != null) {
            mainHandler.removeCallbacks(ttsInitWatchdog);
            ttsInitWatchdog = null;
        }
    }

    private void initTtsOnMainThread() {
        initTtsOnMainThread(null);
    }

    private void initTtsOnMainThread(String preferredEngine) {
        if (ttsReady && tts != null) return;
        if (ttsInitializing) return;

        ttsInitializing = true;
        ttsInitFailed = false;
        cancelTtsWatchdog();

        if (tts != null) {
            try {
                tts.shutdown();
            } catch (Exception ignored) {
                // Ignore
            }
            tts = null;
        }

        // Guard against OEM ROMs where background TTS init silently stalls without invoking callback
        ttsInitWatchdog = () -> {
            if (ttsInitializing && !speechQueue.isEmpty()) {
                ttsInitializing = false;
                ttsReady = false;
                ttsInitFailed = true;
                deliverPendingQueueWithoutNativeSpeech();
            }
        };
        mainHandler.postDelayed(ttsInitWatchdog, TTS_INIT_WATCHDOG_MS);

        TextToSpeech.OnInitListener listener = status -> mainHandler.post(() -> {
            cancelTtsWatchdog();
            ttsInitializing = false;
            if (status == TextToSpeech.SUCCESS && tts != null) {
                ttsReady = true;
                ttsInitFailed = false;
                triedGoogleTtsFallback = false;
                lastTtsActivityMs = System.currentTimeMillis();
                configureTtsAudio();
                flushSpeechQueueOnMainThread();
            } else if (preferredEngine == null && !triedGoogleTtsFallback) {
                // Default engine failed on this ROM; retry once with Google Speech Services
                triedGoogleTtsFallback = true;
                ttsReady = false;
                tts = null;
                initTtsOnMainThread("com.google.android.tts");
            } else {
                ttsReady = false;
                ttsInitFailed = true;
                tts = null;
                deliverPendingQueueWithoutNativeSpeech();
            }
        });

        try {
            if (preferredEngine != null) {
                tts = new TextToSpeech(getApplicationContext(), listener, preferredEngine);
            } else {
                tts = new TextToSpeech(getApplicationContext(), listener);
            }
        } catch (Exception ignored) {
            cancelTtsWatchdog();
            ttsInitializing = false;
            ttsReady = false;
            ttsInitFailed = true;
            tts = null;
            deliverPendingQueueWithoutNativeSpeech();
        }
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
                mainHandler.post(() -> {
                    if (utteranceId != null && utteranceId.startsWith("biapsound_gap_")) {
                        // Do NOT release audio focus when the pre-speech chime gap finishes
                        return;
                    }
                    inflightUtterances.remove(utteranceId);
                    lastTtsActivityMs = System.currentTimeMillis();
                    if (inflightUtterances.isEmpty()) {
                        releaseAudioFocus();
                    }
                });
            }

            @Override
            public void onError(String utteranceId) {
                mainHandler.post(() -> {
                    if (utteranceId != null && utteranceId.startsWith("biapsound_gap_")) {
                        return;
                    }
                    JSONObject failedPayload = inflightUtterances.remove(utteranceId);
                    if (inflightUtterances.isEmpty()) {
                        releaseAudioFocus();
                    }
                    if (failedPayload != null) {
                        PaymentAlertPlugin.emitSpeechFallback(failedPayload);
                    }
                });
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

    public static void playPaymentChime(Handler handler) {
        try {
            ToneGenerator tg = new ToneGenerator(AudioManager.STREAM_MUSIC, 95);
            tg.startTone(ToneGenerator.TONE_PROP_ACK, 180);
            handler.postDelayed(tg::release, 350L);
        } catch (Exception ignored) {
            // Ignore if audio hardware unavailable
        }
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        listenerConnected = true;
        if (sbn == null) return;

        Notification notification = sbn.getNotification();
        if (notification == null) return;

        // Skip ongoing persistent notifications (calls, music, foreground services)
        int flags = notification.flags;
        if ((flags & Notification.FLAG_ONGOING_EVENT) != 0) return;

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
        CharSequence convTitleCs = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE);
        CharSequence subTextCs = extras.getCharSequence(Notification.EXTRA_SUB_TEXT);
        CharSequence bigTextCs = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        CharSequence textCs = extras.getCharSequence(Notification.EXTRA_TEXT);

        String title = titleCs != null ? titleCs.toString().trim() : "";
        String altSender = convTitleCs != null && convTitleCs.length() > 0
            ? convTitleCs.toString().trim()
            : (subTextCs != null ? subTextCs.toString().trim() : "");
        String body = bigTextCs != null && bigTextCs.length() > 0
            ? bigTextCs.toString().trim()
            : (textCs != null ? textCs.toString().trim() : "");

        // Google Messages & Samsung Messages place the latest SMS inside EXTRA_MESSAGES (MessagingStyle)
        Parcelable[] msgParcelables = extras.getParcelableArray(Notification.EXTRA_MESSAGES);
        if (msgParcelables != null && msgParcelables.length > 0) {
            Parcelable latest = msgParcelables[msgParcelables.length - 1];
            if (latest instanceof Bundle) {
                Bundle msgBundle = (Bundle) latest;
                CharSequence latestText = msgBundle.getCharSequence("text");
                if (latestText != null && latestText.length() > 0) {
                    body = latestText.toString().trim();
                }
                CharSequence senderCs = msgBundle.getCharSequence("sender");
                if (senderCs != null && senderCs.length() > 0) {
                    if (title.isEmpty()) {
                        title = senderCs.toString().trim();
                    } else if (altSender.isEmpty()) {
                        altSender = senderCs.toString().trim();
                    }
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    Parcelable personParcel = msgBundle.getParcelable("sender_person");
                    if (personParcel instanceof Person) {
                        CharSequence personName = ((Person) personParcel).getName();
                        if (personName != null && personName.length() > 0) {
                            if (title.isEmpty()) {
                                title = personName.toString().trim();
                            } else if (altSender.isEmpty()) {
                                altSender = personName.toString().trim();
                            }
                        }
                    }
                }
            }
        } else {
            // InboxStyle notifications store individual lines in EXTRA_TEXT_LINES
            CharSequence[] textLines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
            if (textLines != null && textLines.length > 0) {
                for (int i = textLines.length - 1; i >= 0; i--) {
                    if (textLines[i] != null && textLines[i].length() > 0) {
                        String candidateLine = textLines[i].toString().trim();
                        if (candidateLine.length() > body.length()) {
                            body = candidateLine;
                        }
                        break;
                    }
                }
            }
        }

        PaymentNotificationParser.ParseOutcome outcome = PaymentNotificationParser.parseWithReason(
            packageName,
            title,
            altSender,
            body,
            allowUpiApps,
            allowBankSms
        );
        PaymentNotificationParser.ParsedPayment parsed = outcome.payment;
        if (parsed == null) {
            if (!outcome.reason.startsWith("ignored_pkg:") && !"excluded_chat".equals(outcome.reason)) {
                lastReaderEvent = outcome.reason;
            }
            return;
        }

        float minAmount = prefs.getFloat(KEY_MIN_AMOUNT, 1.0f);
        if (parsed.amount < minAmount) {
            lastReaderEvent = "below_min_amount";
            return;
        }

        if (isDuplicate(parsed.dedupKey, parsed.hasUtr)) return;

        lastReaderEvent = "matched_" + formatAmount(parsed.amount);
        long postTime = sbn.getPostTime();
        QueuedAnnouncement queued = new QueuedAnnouncement(parsed, postTime);

        // Keep CPU awake briefly and delay slightly so the incoming SMS/UPI ding finishes first
        acquireShortWakeLock();
        mainHandler.postDelayed(() -> enqueueAndSpeakOnMainThread(queued), NOTIFICATION_SPEECH_DELAY_MS);
    }

    private void enqueueAndSpeakOnMainThread(QueuedAnnouncement item) {
        if (item == null || item.payment == null) return;
        speechQueue.offer(item);

        // Refresh TTS binder if idle for >45s (prevents silent OEM background TTS disconnection)
        boolean isStale =
            lastTtsActivityMs > 0 &&
            (System.currentTimeMillis() - lastTtsActivityMs) > TTS_STALE_REFRESH_MS &&
            inflightUtterances.isEmpty();

        if (!ttsReady || tts == null || isStale) {
            ttsReady = false;
            triedGoogleTtsFallback = false;
            initTtsOnMainThread();
            return;
        }
        flushSpeechQueueOnMainThread();
    }

    private void deliverPaymentRecord(QueuedAnnouncement item, boolean alreadySpoken) {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        JSONObject payload = toJson(item.payment, item.postTime, alreadySpoken);
        boolean deliveredLive = PaymentAlertPlugin.emitLivePayment(payload);
        if (!deliveredLive) {
            enqueuePendingPayment(prefs, payload);
        }
    }

    private void deliverPendingQueueWithoutNativeSpeech() {
        while (!speechQueue.isEmpty()) {
            QueuedAnnouncement item = speechQueue.poll();
            if (item == null || item.payment == null) continue;
            // Still play the audible chime on STREAM_MUSIC even if TTS engine is unavailable
            requestTransientAudioFocus();
            playPaymentChime(mainHandler);
            deliverPaymentRecord(item, false);
        }
    }

    private void flushSpeechQueueOnMainThread() {
        if (!ttsReady || tts == null) return;

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        float rate = prefs.getFloat(KEY_VOICE_RATE, 1.0f);
        float volume = prefs.getFloat(KEY_VOICE_VOLUME, 1.0f);

        tts.setSpeechRate(Math.max(0.75f, Math.min(1.35f, rate)));

        Bundle params = new Bundle();
        params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC);
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, Math.max(0.2f, Math.min(1.0f, volume)));

        while (!speechQueue.isEmpty()) {
            QueuedAnnouncement nextItem = speechQueue.peek();
            if (nextItem == null || nextItem.payment == null) {
                speechQueue.poll();
                continue;
            }

            SpeechPlan plan = prepareLanguageAndPhrase(tts, nextItem.payment, prefs);
            requestTransientAudioFocus();
            playPaymentChime(mainHandler);

            // Use QUEUE_FLUSH when idle so no stale utterance can ever stall playback
            int gapQueueMode = inflightUtterances.isEmpty()
                ? TextToSpeech.QUEUE_FLUSH
                : TextToSpeech.QUEUE_ADD;
            String gapId = "biapsound_gap_" + System.currentTimeMillis();
            tts.playSilentUtterance(220L, gapQueueMode, gapId);

            String utteranceId = "biapsound_msg_" + System.currentTimeMillis();
            int speakResult = tts.speak(
                plan.phrase,
                TextToSpeech.QUEUE_ADD,
                params,
                utteranceId
            );

            if (speakResult == TextToSpeech.SUCCESS) {
                speechQueue.poll();
                ttsRetryCount = 0;
                lastTtsActivityMs = System.currentTimeMillis();
                boolean spokenAudibly = plan.hasSupportedLanguage;
                JSONObject payload = toJson(nextItem.payment, nextItem.postTime, spokenAudibly);
                if (spokenAudibly) {
                    inflightUtterances.put(utteranceId, payload);
                }
                boolean deliveredLive = PaymentAlertPlugin.emitLivePayment(payload);
                if (!deliveredLive) {
                    enqueuePendingPayment(prefs, payload);
                }
            } else if (ttsRetryCount < 2) {
                ttsRetryCount += 1;
                ttsReady = false;
                triedGoogleTtsFallback = false;
                initTtsOnMainThread();
                break;
            } else {
                speechQueue.poll();
                ttsRetryCount = 0;
                deliverPaymentRecord(nextItem, false);
            }
        }
    }

    /**
     * Selects the seller's preferred TTS language if installed; otherwise falls back
     * cleanly through en-IN -> en-US -> en-GB -> device default AND switches the
     * phrase to English so non-Latin script is never silently dropped by an English TTS voice.
     */
    public static SpeechPlan prepareLanguageAndPhrase(
        TextToSpeech engine,
        PaymentNotificationParser.ParsedPayment payment,
        SharedPreferences prefs
    ) {
        String requestedLang = prefs.getString(KEY_LANGUAGE, "en-IN");
        Locale requestedLocale = Locale.forLanguageTag(requestedLang);
        int reqRes = engine.setLanguage(requestedLocale);

        if (reqRes != TextToSpeech.LANG_MISSING_DATA && reqRes != TextToSpeech.LANG_NOT_SUPPORTED) {
            return new SpeechPlan(
                requestedLang,
                buildLocalizedPhraseForLang(payment, prefs, requestedLang),
                false,
                true
            );
        }

        // Preferred language pack is missing; fall back to an available English / default voice
        Locale[] fallbacks = new Locale[] {
            Locale.forLanguageTag("en-IN"),
            Locale.US,
            Locale.UK,
            Locale.getDefault()
        };
        String resolvedTag = "en-US";
        boolean foundSupported = false;
        for (Locale loc : fallbacks) {
            if (loc == null) continue;
            int res = engine.setLanguage(loc);
            if (res != TextToSpeech.LANG_MISSING_DATA && res != TextToSpeech.LANG_NOT_SUPPORTED) {
                resolvedTag = loc.toLanguageTag();
                foundSupported = true;
                break;
            }
        }

        // Speak English text so the fallback English voice always speaks audibly
        return new SpeechPlan(
            resolvedTag,
            buildLocalizedPhraseForLang(payment, prefs, "en-IN"),
            !requestedLang.startsWith("en"),
            foundSupported
        );
    }

    private synchronized boolean isDuplicate(String dedupKey, boolean hasUtr) {
        long now = System.currentTimeMillis();
        long windowMs = hasUtr ? DEDUP_UTR_WINDOW_MS : DEDUP_TEXT_WINDOW_MS;
        Iterator<Map.Entry<String, Long>> it = recentDedupMap.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, Long> entry = it.next();
            if (now - entry.getValue() > DEDUP_UTR_WINDOW_MS) {
                it.remove();
            }
        }
        Long prev = recentDedupMap.get(dedupKey);
        if (prev != null && (now - prev) < windowMs) {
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
        return buildLocalizedPhraseForLang(payment, prefs, lang);
    }

    public static String buildLocalizedPhraseForLang(
        PaymentNotificationParser.ParsedPayment payment,
        SharedPreferences prefs,
        String lang
    ) {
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
