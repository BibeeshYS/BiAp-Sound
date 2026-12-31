package com.biapsound.upialert;

import android.app.Notification;
import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.speech.tts.TextToSpeech;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.text.DecimalFormat;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;

/**
 * Background Android NotificationListenerService for BiAp Sound.
 * Speaks verified incoming UPI and bank credit alerts aloud immediately—even
 * when the app is closed or the phone screen is locked—and queues records for
 * sync into the app's payment history.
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

    private static final Map<String, Long> recentDedupMap = new HashMap<>();

    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private String pendingPhraseToSpeak = null;

    @Override
    public void onCreate() {
        super.onCreate();
        initTts();
    }

    @Override
    public void onDestroy() {
        if (tts != null) {
            tts.stop();
            tts.shutdown();
            tts = null;
        }
        ttsReady = false;
        super.onDestroy();
    }

    private void initTts() {
        if (tts != null) return;
        tts = new TextToSpeech(getApplicationContext(), status -> {
            if (status == TextToSpeech.SUCCESS) {
                ttsReady = true;
                configureTtsAudio();
                if (pendingPhraseToSpeak != null) {
                    String phrase = pendingPhraseToSpeak;
                    pendingPhraseToSpeak = null;
                    speakWithSettings(phrase);
                }
            }
        });
    }

    private void configureTtsAudio() {
        if (tts == null) return;
        AudioAttributes attrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build();
        tts.setAudioAttributes(attrs);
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
        speakWithSettings(phrase);

        JSONObject payload = toJson(parsed, sbn.getPostTime());
        boolean deliveredLive = PaymentAlertPlugin.emitLivePayment(payload);
        if (!deliveredLive) {
            enqueuePendingPayment(prefs, payload);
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

    private void speakWithSettings(String phrase) {
        if (phrase == null || phrase.trim().isEmpty()) return;
        if (!ttsReady || tts == null) {
            pendingPhraseToSpeak = phrase;
            initTts();
            return;
        }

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
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, Math.max(0.1f, Math.min(1.0f, volume)));

        tts.speak(
            phrase,
            TextToSpeech.QUEUE_ADD,
            params,
            "biapsound_" + System.currentTimeMillis()
        );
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

    private static JSONObject toJson(PaymentNotificationParser.ParsedPayment p, long timestamp) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("amount", p.amount);
            obj.put("provider", p.provider);
            obj.put("payerName", p.payerName);
            obj.put("referenceId", p.referenceId);
            obj.put("sourceType", p.sourceType);
            obj.put("rawText", p.rawText);
            obj.put("timestamp", timestamp > 0 ? timestamp : System.currentTimeMillis());
            obj.put("alreadySpoken", true);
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
