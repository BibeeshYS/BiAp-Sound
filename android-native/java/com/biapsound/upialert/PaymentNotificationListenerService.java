package com.biapsound.upialert;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Person;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Parcelable;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.speech.tts.TextToSpeech;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import java.text.DecimalFormat;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Background Android NotificationListenerService for BiAp Sound.
 * Captures incoming UPI app notifications (GPay, PhonePe, Paytm, BHIM, etc.)
 * and bank SMS notifications, then delegates voice announcement and cross-source
 * deduplication to PaymentVoiceAnnouncer.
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
    public static final String KEY_PREPAID_ENFORCED = "prepaidEnforced";
    public static final String KEY_VALID_UNTIL_MS = "validUntilMs";
    public static final String KEY_LAST_EXPIRY_NOTIF_DAY = "lastExpiryNotifDay";

    public static final String VALIDITY_CHANNEL_ID = "biapsound_validity_alerts";
    private static final int VALIDITY_NOTIFICATION_ID = 4109;
    private static final long EXPIRY_REMINDER_WINDOW_MS = 3L * 86_400_000L;

    private static final long NOTIFICATION_SPEECH_DELAY_MS = 450L;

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

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        listenerConnected = true;
        lastReaderEvent = "connected";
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
        super.onDestroy();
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

    public static boolean isValidityActiveLocally(SharedPreferences prefs) {
        if (prefs == null) return false;
        if (!prefs.getBoolean(KEY_ENABLED, true)) return false;
        boolean prepaidEnforced = prefs.getBoolean(KEY_PREPAID_ENFORCED, false);
        if (!prepaidEnforced) return true;
        long validUntilMs = prefs.getLong(KEY_VALID_UNTIL_MS, 0L);
        return validUntilMs > System.currentTimeMillis();
    }

    public static boolean postValidityReminderNotification(Context context, String title, String message) {
        if (context == null) return false;
        if (Build.VERSION.SDK_INT >= 33) {
            int perm = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS);
            if (perm != PackageManager.PERMISSION_GRANTED) {
                return false;
            }
        }

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return false;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                VALIDITY_CHANNEL_ID,
                "Validity & Recharge Reminders",
                NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription("Reminders 3 days before your BiAp Sound trial or prepaid validity expires.");
            nm.createNotificationChannel(channel);
        }

        Intent launchIntent = new Intent(context, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(context, 4109, launchIntent, flags);

        int iconRes = context.getApplicationInfo().icon;
        if (iconRes == 0) {
            iconRes = android.R.drawable.ic_dialog_info;
        }

        Notification notif = new NotificationCompat.Builder(context, VALIDITY_CHANNEL_ID)
            .setSmallIcon(iconRes)
            .setContentTitle(title != null && !title.isEmpty() ? title : "BiAp Sound Validity Reminder")
            .setContentText(message != null ? message : "Your BiAp Sound validity is expiring soon. Open app to recharge.")
            .setStyle(new NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(contentIntent)
            .build();

        nm.notify(VALIDITY_NOTIFICATION_ID, notif);
        return true;
    }

    public static void maybePostBackgroundExpiryReminder(Context context, SharedPreferences prefs) {
        if (context == null || prefs == null) return;
        if (!prefs.getBoolean(KEY_PREPAID_ENFORCED, false)) return;
        long validUntilMs = prefs.getLong(KEY_VALID_UNTIL_MS, 0L);
        long now = System.currentTimeMillis();
        long remainingMs = validUntilMs - now;
        if (remainingMs <= 0L || remainingMs > EXPIRY_REMINDER_WINDOW_MS) return;

        String todayKey = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date(now));
        String lastDay = prefs.getString(KEY_LAST_EXPIRY_NOTIF_DAY, "");
        if (todayKey.equals(lastDay)) return;

        long daysLeft = (long) Math.ceil(remainingMs / 86_400_000.0d);
        String title = daysLeft <= 1
            ? "BiAp Sound expires today"
            : "BiAp Sound expires in " + daysLeft + " days";
        String body = "Recharge now to keep instant UPI voice alerts active without interruption.";
        if (postValidityReminderNotification(context, title, body)) {
            prefs.edit().putString(KEY_LAST_EXPIRY_NOTIF_DAY, todayKey).apply();
        }
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        listenerConnected = true;
        if (sbn == null) return;

        Notification notification = sbn.getNotification();
        if (notification == null) return;

        // Skip ongoing persistent notifications (calls, music, foreground services)
        if ((notification.flags & Notification.FLAG_ONGOING_EVENT) != 0) return;

        String packageName = sbn.getPackageName();
        if (packageName == null || packageName.equals(getPackageName())) return;

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (!isValidityActiveLocally(prefs)) return;
        maybePostBackgroundExpiryReminder(getApplicationContext(), prefs);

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

        if (PaymentVoiceAnnouncer.isDuplicate(parsed)) {
            return;
        }

        lastReaderEvent = "matched_" + formatAmount(parsed.amount);
        PaymentVoiceAnnouncer.announceAndDeliver(
            getApplicationContext(),
            parsed,
            sbn.getPostTime(),
            NOTIFICATION_SPEECH_DELAY_MS,
            null
        );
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
        boolean announcePayer = prefs.getBoolean(KEY_ANNOUNCE_PAYER, true);
        boolean announceMethod = prefs.getBoolean(KEY_ANNOUNCE_METHOD, true);
        return prepareLanguageAndPhrase(engine, payment, requestedLang, announcePayer, announceMethod);
    }

    public static SpeechPlan prepareLanguageAndPhrase(
        TextToSpeech engine,
        PaymentNotificationParser.ParsedPayment payment,
        String requestedLang,
        boolean announcePayer,
        boolean announceMethod
    ) {
        String safeRequestedLang = (requestedLang != null && !requestedLang.trim().isEmpty())
            ? requestedLang.trim()
            : "en-IN";
        Locale requestedLocale = Locale.forLanguageTag(safeRequestedLang);
        int reqRes = engine.setLanguage(requestedLocale);

        if (reqRes != TextToSpeech.LANG_MISSING_DATA && reqRes != TextToSpeech.LANG_NOT_SUPPORTED) {
            return new SpeechPlan(
                safeRequestedLang,
                buildLocalizedPhraseForLang(payment, safeRequestedLang, announcePayer, announceMethod),
                false,
                true
            );
        }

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

        return new SpeechPlan(
            resolvedTag,
            buildLocalizedPhraseForLang(payment, "en-IN", announcePayer, announceMethod),
            !safeRequestedLang.startsWith("en"),
            foundSupported
        );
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
        return buildLocalizedPhraseForLang(payment, lang, announcePayer, announceMethod);
    }

    public static String buildLocalizedPhraseForLang(
        PaymentNotificationParser.ParsedPayment payment,
        String lang,
        boolean announcePayer,
        boolean announceMethod
    ) {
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
}
