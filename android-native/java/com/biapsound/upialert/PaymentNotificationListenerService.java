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
import android.speech.tts.Voice;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import java.text.DecimalFormat;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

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
    public static final String KEY_LAST_SMS_EVENT = "lastSmsEvent";
    public static final String KEY_LAST_READER_EVENT = "lastReaderEvent";
    public static final String KEY_LAST_TTS_EVENT = "lastTtsEvent";
    public static final String KEY_SIM_SLOT_FILTER = "simSlotFilter";
    public static final String KEY_ACCOUNT_LAST4 = "accountLast4";

    private static final Pattern SIM_LABEL_PATTERN = Pattern.compile(
        "\\bSIM\\s*[-_:]?\\s*([12])\\b",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern EXPLICIT_ACCOUNT_SUFFIX_PATTERN = Pattern.compile(
        "(?:\\ba/c(?:\\s*no\\.?)?|\\bacct(?:\\s*no\\.?)?|\\baccount(?:\\s*(?:no\\.?|number))?|\\bac(?:\\s*no\\.?)?)(?:\\s*(?:no\\.?|number|ending(?:\\s+(?:with|in))?))?[\\s:.\\-#x*•]*([0-9]{3,18})",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern MASKED_ACCOUNT_SUFFIX_PATTERN = Pattern.compile(
        "(?:[x*•]{2,}|\\.{3})([0-9]{4})\\b",
        Pattern.CASE_INSENSITIVE
    );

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

    public static String getLastReaderEvent(Context context) {
        if (!"waiting".equals(lastReaderEvent)) {
            return lastReaderEvent;
        }
        if (context == null) return lastReaderEvent;
        try {
            SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            return prefs.getString(KEY_LAST_READER_EVENT, lastReaderEvent);
        } catch (Exception ignored) {
            return lastReaderEvent;
        }
    }

    public static void recordLastReaderEvent(Context context, String event) {
        String safe = (event == null || event.trim().isEmpty()) ? "waiting" : event.trim();
        lastReaderEvent = safe;
        if (context != null) {
            try {
                context.getApplicationContext()
                    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_LAST_READER_EVENT, safe)
                    .apply();
            } catch (Exception ignored) {
                // Best-effort persistence
            }
        }
    }

    public static int getMediaVolumePercent(Context context) {
        if (context == null) return 100;
        try {
            AudioManager am = (AudioManager) context.getApplicationContext().getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                int curr = am.getStreamVolume(AudioManager.STREAM_MUSIC);
                int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                if (max > 0) {
                    return Math.round((curr * 100f) / max);
                }
            }
        } catch (Exception ignored) {
            // Best-effort volume check
        }
        return 100;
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
        recordLastReaderEvent(getApplicationContext(), "connected");
    }

    @Override
    public void onListenerDisconnected() {
        listenerConnected = false;
        recordLastReaderEvent(getApplicationContext(), "disconnected");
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
            handler.postDelayed(() -> {
                try {
                    tg.release();
                } catch (Exception ignored) {
                    // Ignore release failure
                }
            }, 210L);
        } catch (Exception ignored) {
            // Ignore if audio hardware unavailable
        }
    }

    /**
     * Returns null when alerts are allowed to speak, or a short machine-readable reason
     * explaining why alerts are currently paused ("paused_speaker_muted" or "paused_validity_expired").
     */
    public static String getValidityBlockReason(SharedPreferences prefs) {
        if (prefs == null) return "prefs_unavailable";
        if (!prefs.getBoolean(KEY_ENABLED, true)) return "paused_speaker_muted";
        boolean prepaidEnforced = prefs.getBoolean(KEY_PREPAID_ENFORCED, false);
        if (!prepaidEnforced) return null;
        long validUntilMs = prefs.getLong(KEY_VALID_UNTIL_MS, 0L);
        if (validUntilMs <= System.currentTimeMillis()) {
            return "paused_validity_expired";
        }
        return null;
    }

    public static boolean isValidityActiveLocally(SharedPreferences prefs) {
        return getValidityBlockReason(prefs) == null;
    }

    public static String normalizeSimSlotFilter(String raw) {
        if (raw == null) return "sim1";
        String lower = raw.trim().toLowerCase(Locale.ROOT);
        if ("sim1".equals(lower) || "sim2".equals(lower)) {
            return lower;
        }
        return "sim1";
    }

    public static int getActiveSimCount(Context context) {
        if (context == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP_MR1) {
            return 0;
        }
        try {
            SubscriptionManager sm = (SubscriptionManager) context.getApplicationContext()
                .getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE);
            if (sm == null) return 0;
            return Math.max(0, sm.getActiveSubscriptionInfoCount());
        } catch (SecurityException ignored) {
            return 0;
        } catch (Exception ignored) {
            return 0;
        }
    }

    public static String normalizeAccountLast4(String raw) {
        if (raw == null) return "";
        String digits = raw.replaceAll("[^0-9]", "");
        if (digits.length() > 4) {
            digits = digits.substring(digits.length() - 4);
        }
        return digits.length() == 4 ? digits : "";
    }

    public static String detectSimSlotFromLabel(String rawLabel) {
        if (rawLabel == null || rawLabel.trim().isEmpty()) return "";
        Matcher matcher = SIM_LABEL_PATTERN.matcher(rawLabel);
        if (matcher.find()) {
            String num = matcher.group(1);
            if ("1".equals(num)) return "sim1";
            if ("2".equals(num)) return "sim2";
        }
        return "";
    }

    public static String detectSimSlotFromSubId(Context context, int subId) {
        if (context == null || subId < 0 || Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP_MR1) {
            return "";
        }
        try {
            SubscriptionManager sm = (SubscriptionManager) context.getApplicationContext()
                .getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE);
            if (sm == null) return "";
            SubscriptionInfo info = sm.getActiveSubscriptionInfo(subId);
            if (info != null) {
                int slotIdx = info.getSimSlotIndex();
                if (slotIdx == 0) return "sim1";
                if (slotIdx == 1) return "sim2";
            }
        } catch (SecurityException ignored) {
            // READ_PHONE_STATE is intentionally not required; gracefully skip slot lookup
        } catch (Exception ignored) {
            // Ignore OEM telephony lookup failures
        }
        return "";
    }

    private static int readExtraAsInt(Intent intent, String key) {
        if (intent == null || !intent.hasExtra(key)) return -1;
        Bundle extras = intent.getExtras();
        if (extras == null) return -1;
        Object raw = extras.get(key);
        if (raw instanceof Integer) return (Integer) raw;
        if (raw instanceof Long) return ((Long) raw).intValue();
        if (raw instanceof Short) return ((Short) raw).intValue();
        if (raw instanceof String) {
            try {
                return Integer.parseInt(((String) raw).trim());
            } catch (NumberFormatException ignored) {
                return -1;
            }
        }
        return -1;
    }

    public static String detectSimSlotFromIntent(Context context, Intent intent) {
        if (intent == null) return "";
        // 1. Prefer authoritative subscription ID lookup (works accurately on Android 10-16 dual-SIM)
        String[] subKeys = new String[] {
            "android.telephony.extra.SUBSCRIPTION_INDEX",
            "subscription",
            "sub_id",
            "sim_sub_id"
        };
        for (String key : subKeys) {
            int subId = readExtraAsInt(intent, key);
            if (subId >= 0) {
                String resolved = detectSimSlotFromSubId(context, subId);
                if (!resolved.isEmpty()) return resolved;
            }
        }
        // 2. Fall back to strictly 0-indexed OEM slot extras
        String[] zeroBasedSlotKeys = new String[] {
            "android.telephony.extra.SLOT_INDEX",
            "slot",
            "phone",
            "com.android.phone.extra.slot",
            "simId"
        };
        for (String key : zeroBasedSlotKeys) {
            int slot = readExtraAsInt(intent, key);
            if (slot == 0) return "sim1";
            if (slot == 1) return "sim2";
        }
        // 3. Samsung / MediaTek "simnum" is typically 1-indexed (1 = SIM 1, 2 = SIM 2)
        int simNum = readExtraAsInt(intent, "simnum");
        if (simNum == 1) return "sim1";
        if (simNum == 2) return "sim2";
        return "";
    }

    /**
     * Returns null when the SMS matches the configured last-4 digits (or contains no account digits),
     * or returns the conflicting 4-digit suffix found in the SMS.
     */
    public static String findConflictingAccountLast4(String smsBody, String expectedLast4) {
        String expected = normalizeAccountLast4(expectedLast4);
        if (expected.isEmpty() || smsBody == null || smsBody.trim().isEmpty()) {
            return null;
        }
        List<String> found = new ArrayList<>();
        Matcher explicitMatcher = EXPLICIT_ACCOUNT_SUFFIX_PATTERN.matcher(smsBody);
        while (explicitMatcher.find()) {
            String digits = explicitMatcher.group(1);
            if (digits != null && !digits.isEmpty()) {
                found.add(digits);
            }
        }
        if (found.isEmpty()) {
            Matcher maskedMatcher = MASKED_ACCOUNT_SUFFIX_PATTERN.matcher(smsBody);
            while (maskedMatcher.find()) {
                String digits = maskedMatcher.group(1);
                if (digits != null && !digits.isEmpty()) {
                    found.add(digits);
                }
            }
        }
        if (found.isEmpty()) {
            return null;
        }
        for (String raw : found) {
            if (raw.endsWith(expected) || (raw.length() == 3 && expected.endsWith(raw))) {
                return null;
            }
        }
        String first = found.get(0);
        return first.length() > 4 ? first.substring(first.length() - 4) : first;
    }

    /**
     * Returns null if allowed by the seller's SIM slot and bank account last-4 filters,
     * or a diagnostic reason string such as "ignored_sim:sim2" or "ignored_account:5678".
     */
    public static String matchesSimAndAccountFilter(
        SharedPreferences prefs,
        String detectedSimSlot,
        String body,
        String sourceType
    ) {
        return matchesSimAndAccountFilter(null, prefs, detectedSimSlot, body, sourceType);
    }

    public static String matchesSimAndAccountFilter(
        Context context,
        SharedPreferences prefs,
        String detectedSimSlot,
        String body,
        String sourceType
    ) {
        if (prefs == null) return null;
        int activeSimCount = context != null ? getActiveSimCount(context) : 0;
        String simFilter = normalizeSimSlotFilter(prefs.getString(KEY_SIM_SLOT_FILTER, "sim1"));
        // Single-SIM phones only have one active slot — never block incoming bank SMS on them
        if (activeSimCount != 1
            && detectedSimSlot != null
            && !detectedSimSlot.isEmpty()
            && !simFilter.equals(detectedSimSlot)) {
            return "ignored_sim:" + detectedSimSlot;
        }
        if ("bank_sms".equals(sourceType)) {
            String expectedLast4 = normalizeAccountLast4(prefs.getString(KEY_ACCOUNT_LAST4, ""));
            if (!expectedLast4.isEmpty()) {
                String conflicting = findConflictingAccountLast4(body, expectedLast4);
                if (conflicting != null) {
                    return "ignored_account:" + conflicting;
                }
            }
        }
        return null;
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

        Context appCtx = getApplicationContext();
        SharedPreferences prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String blockReason = getValidityBlockReason(prefs);
        if (blockReason != null) {
            recordLastReaderEvent(appCtx, blockReason);
            return;
        }
        maybePostBackgroundExpiryReminder(appCtx, prefs);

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
        String rawSubText = subTextCs != null ? subTextCs.toString().trim() : "";
        String rawConvTitle = convTitleCs != null ? convTitleCs.toString().trim() : "";
        String altSender = !rawConvTitle.isEmpty() ? rawConvTitle : rawSubText;
        String body = bigTextCs != null && bigTextCs.length() > 0
            ? bigTextCs.toString().trim()
            : (textCs != null ? textCs.toString().trim() : "");

        // Google Messages & Samsung Messages place the latest SMS inside EXTRA_MESSAGES (MessagingStyle).
        // Dual-SIM phones often put "SIM 1"/"SIM 2" in EXTRA_SUB_TEXT and "Messages" in EXTRA_TITLE,
        // so extract the latest message sender directly and prefer it over generic labels.
        String msgStyleSender = "";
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
                    msgStyleSender = senderCs.toString().trim();
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    Parcelable personParcel = msgBundle.getParcelable("sender_person");
                    if (personParcel instanceof Person) {
                        CharSequence personName = ((Person) personParcel).getName();
                        if (personName != null && personName.length() > 0) {
                            msgStyleSender = personName.toString().trim();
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

        if (!msgStyleSender.isEmpty()) {
            if (altSender.isEmpty() || altSender.toUpperCase(Locale.ROOT).startsWith("SIM")) {
                altSender = title;
            }
            title = msgStyleSender;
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
                recordLastReaderEvent(appCtx, outcome.reason);
            }
            return;
        }

        String detectedSimSlot = detectSimSlotFromLabel(rawSubText);
        if (detectedSimSlot.isEmpty()) {
            detectedSimSlot = detectSimSlotFromLabel(rawConvTitle);
        }
        String filterReason = matchesSimAndAccountFilter(appCtx, prefs, detectedSimSlot, body, parsed.sourceType);
        if (filterReason != null) {
            recordLastReaderEvent(appCtx, filterReason);
            return;
        }

        float minAmount = prefs.getFloat(KEY_MIN_AMOUNT, 1.0f);
        if (parsed.amount < minAmount) {
            recordLastReaderEvent(appCtx, "below_min_amount:" + formatAmount(parsed.amount));
            return;
        }

        PaymentVoiceAnnouncer.DedupAction dedupAction = PaymentVoiceAnnouncer.evaluateDuplicate(parsed);
        if (dedupAction == PaymentVoiceAnnouncer.DedupAction.DROP_DUPLICATE) {
            return;
        }
        if (dedupAction == PaymentVoiceAnnouncer.DedupAction.SILENT_UTR_ONLY) {
            recordLastReaderEvent(appCtx, "utr_captured_" + formatAmount(parsed.amount));
            PaymentVoiceAnnouncer.deliverSilently(appCtx, parsed, sbn.getPostTime());
            return;
        }

        recordLastReaderEvent(appCtx, "matched_" + formatAmount(parsed.amount));
        PaymentVoiceAnnouncer.announceAndDeliver(
            appCtx,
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
        String requestedIsoLang = requestedLocale.getLanguage() != null
            ? requestedLocale.getLanguage().toLowerCase(Locale.US)
            : "en";
        boolean isRequestedEnglish = "en".equals(requestedIsoLang);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            Voice installedVoice = findInstalledVoiceForLocale(engine, requestedLocale);
            if (installedVoice != null) {
                int voiceRes = engine.setVoice(installedVoice);
                if (voiceRes == TextToSpeech.SUCCESS) {
                    return new SpeechPlan(
                        installedVoice.getLocale() != null
                            ? installedVoice.getLocale().toLanguageTag()
                            : safeRequestedLang,
                        buildLocalizedPhraseForLang(payment, safeRequestedLang, announcePayer, announceMethod),
                        false,
                        true
                    );
                }
            } else if (!isRequestedEnglish && hasVoiceInventory(engine)) {
                // Device TTS engine reports its voices and none are installed for this regional language.
                // Fall through immediately to English so non-Latin script is never dropped.
                return prepareEnglishFallbackPlan(engine, payment, safeRequestedLang, announcePayer, announceMethod);
            }
        }

        int reqRes = engine.setLanguage(requestedLocale);
        if (reqRes != TextToSpeech.LANG_MISSING_DATA && reqRes != TextToSpeech.LANG_NOT_SUPPORTED) {
            boolean activeVoiceMatches = true;
            if (!isRequestedEnglish && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                try {
                    Voice activeVoice = engine.getVoice();
                    if (activeVoice != null) {
                        Set<String> features = activeVoice.getFeatures();
                        boolean notInstalled = features != null
                            && features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED);
                        String activeIso = activeVoice.getLocale() != null && activeVoice.getLocale().getLanguage() != null
                            ? activeVoice.getLocale().getLanguage().toLowerCase(Locale.US)
                            : "";
                        if (notInstalled || (!activeIso.isEmpty() && !requestedIsoLang.equals(activeIso))) {
                            activeVoiceMatches = false;
                        }
                    }
                } catch (Exception ignored) {
                    // Keep setLanguage result if voice inspection is unsupported by OEM engine
                }
            }

            if (activeVoiceMatches) {
                return new SpeechPlan(
                    safeRequestedLang,
                    buildLocalizedPhraseForLang(payment, safeRequestedLang, announcePayer, announceMethod),
                    false,
                    true
                );
            }
        }

        return prepareEnglishFallbackPlan(engine, payment, safeRequestedLang, announcePayer, announceMethod);
    }

    private static boolean hasVoiceInventory(TextToSpeech engine) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return false;
        try {
            Set<Voice> voices = engine.getVoices();
            return voices != null && !voices.isEmpty();
        } catch (Exception ignored) {
            return false;
        }
    }

    private static Voice findInstalledVoiceForLocale(TextToSpeech engine, Locale targetLocale) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP || targetLocale == null) {
            return null;
        }
        try {
            Set<Voice> voices = engine.getVoices();
            if (voices == null || voices.isEmpty()) return null;

            String targetLang = targetLocale.getLanguage() != null
                ? targetLocale.getLanguage().toLowerCase(Locale.US)
                : "";
            String targetCountry = targetLocale.getCountry() != null
                ? targetLocale.getCountry().toUpperCase(Locale.US)
                : "";
            if (targetLang.isEmpty()) return null;

            Voice best = null;
            int bestScore = Integer.MIN_VALUE;

            for (Voice v : voices) {
                if (v == null || v.getLocale() == null) continue;
                String vLang = v.getLocale().getLanguage() != null
                    ? v.getLocale().getLanguage().toLowerCase(Locale.US)
                    : "";
                if (!targetLang.equals(vLang)) continue;

                Set<String> features = v.getFeatures();
                if (features != null && features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) {
                    continue;
                }

                int score = 0;
                String vCountry = v.getLocale().getCountry() != null
                    ? v.getLocale().getCountry().toUpperCase(Locale.US)
                    : "";
                if (!targetCountry.isEmpty() && targetCountry.equals(vCountry)) {
                    score += 40;
                }
                if (!v.isNetworkConnectionRequired()) {
                    score += 30;
                }
                score += v.getQuality();

                if (score > bestScore) {
                    bestScore = score;
                    best = v;
                }
            }
            return best;
        } catch (Exception ignored) {
            return null;
        }
    }

    private static SpeechPlan prepareEnglishFallbackPlan(
        TextToSpeech engine,
        PaymentNotificationParser.ParsedPayment payment,
        String safeRequestedLang,
        boolean announcePayer,
        boolean announceMethod
    ) {
        Locale[] fallbacks = new Locale[] {
            Locale.forLanguageTag("en-IN"),
            Locale.UK,
            Locale.US,
            Locale.getDefault()
        };
        String resolvedTag = "en-IN";
        boolean foundSupported = false;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            for (Locale loc : fallbacks) {
                if (loc == null) continue;
                Voice installed = findInstalledVoiceForLocale(engine, loc);
                if (installed != null && engine.setVoice(installed) == TextToSpeech.SUCCESS) {
                    resolvedTag = installed.getLocale() != null
                        ? installed.getLocale().toLanguageTag()
                        : loc.toLanguageTag();
                    foundSupported = true;
                    break;
                }
            }
        }

        if (!foundSupported) {
            for (Locale loc : fallbacks) {
                if (loc == null) continue;
                int res = engine.setLanguage(loc);
                if (res != TextToSpeech.LANG_MISSING_DATA && res != TextToSpeech.LANG_NOT_SUPPORTED) {
                    resolvedTag = loc.toLanguageTag();
                    foundSupported = true;
                    break;
                }
            }
        }

        return new SpeechPlan(
            resolvedTag,
            buildLocalizedPhraseForLang(payment, "en-IN", announcePayer, announceMethod),
            !safeRequestedLang.toLowerCase(Locale.US).startsWith("en"),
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
        String payer = announcePayer && payment.payerName != null
            ? PaymentNotificationParser.formatPayerNameForSpeech(payment.payerName)
            : "";
        String provider = announceMethod && payment.provider != null ? payment.provider.trim() : "";

        switch (lang) {
            case "hi-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" रुपये प्राप्त हुए");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" से");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" द्वारा");
                sb.append("।");
                return sb.toString();
            }
            case "ta-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" ரூபாய் பெறப்பட்டது");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" இடமிருந்து");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" மூலம்");
                sb.append(".");
                return sb.toString();
            }
            case "te-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" రూపాయలు అందాయి");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" నుండి");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" ద్వారా");
                sb.append(".");
                return sb.toString();
            }
            case "kn-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" ರೂಪಾಯಿ ಸ್ವೀಕರಿಸಲಾಗಿದೆ");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" ಅವರಿಂದ");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" ಮೂಲಕ");
                sb.append(".");
                return sb.toString();
            }
            case "ml-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" രൂപ ലഭിച്ചു");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" ൽ നിന്ന്");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" വഴി");
                sb.append(".");
                return sb.toString();
            }
            case "mr-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" रुपये प्राप्त झाले");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" कडून");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" द्वारे");
                sb.append(".");
                return sb.toString();
            }
            case "bn-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" টাকা পাওয়া গেছে");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" থেকে");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" এর মাধ্যমে");
                sb.append("।");
                return sb.toString();
            }
            case "gu-IN": {
                StringBuilder sb = new StringBuilder();
                sb.append(amountStr).append(" રૂપિયા પ્રાપ્ત થયા");
                if (!payer.isEmpty()) sb.append(", ").append(payer).append(" તરફથી");
                if (!provider.isEmpty()) sb.append(", ").append(provider).append(" દ્વારા");
                sb.append(".");
                return sb.toString();
            }
            default: {
                StringBuilder sb = new StringBuilder();
                sb.append(formatSpokenRupeesEnglish(payment.amount)).append(" received");
                if (!payer.isEmpty()) sb.append(" from ").append(payer);
                if (!provider.isEmpty()) sb.append(" on ").append(provider);
                sb.append(".");
                return sb.toString();
            }
        }
    }

    private static final String[] ONES_WORDS = new String[] {
        "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
        "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen",
        "eighteen", "nineteen"
    };

    private static final String[] TENS_WORDS = new String[] {
        "", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"
    };

    private static String twoDigitWords(int n) {
        if (n < 20) return ONES_WORDS[n];
        int tens = n / 10;
        int ones = n % 10;
        return ones > 0 ? TENS_WORDS[tens] + " " + ONES_WORDS[ones] : TENS_WORDS[tens];
    }

    private static String threeDigitWords(int n) {
        int hundreds = n / 100;
        int rest = n % 100;
        if (hundreds > 0 && rest > 0) {
            return ONES_WORDS[hundreds] + " hundred and " + twoDigitWords(rest);
        }
        if (hundreds > 0) {
            return ONES_WORDS[hundreds] + " hundred";
        }
        return twoDigitWords(rest);
    }

    public static String numberToIndianEnglishWords(long value) {
        long n = Math.abs(value);
        if (n == 0L) return "zero";
        if (n >= 1_000_000_000_000L) return String.valueOf(n);

        StringBuilder sb = new StringBuilder();
        long rem = n;

        long crore = rem / 10_000_000L;
        if (crore > 0L) {
            sb.append(numberToIndianEnglishWords(crore)).append(" crore");
            rem %= 10_000_000L;
        }

        int lakh = (int) (rem / 100_000L);
        if (lakh > 0) {
            if (sb.length() > 0) sb.append(" ");
            sb.append(twoDigitWords(lakh)).append(" lakh");
            rem %= 100_000L;
        }

        int thousand = (int) (rem / 1_000L);
        if (thousand > 0) {
            if (sb.length() > 0) sb.append(" ");
            sb.append(twoDigitWords(thousand)).append(" thousand");
            rem %= 1_000L;
        }

        if (rem > 0L) {
            if (sb.length() > 0) {
                sb.append(" ");
                if (rem < 100L) {
                    sb.append("and ").append(twoDigitWords((int) rem));
                } else {
                    sb.append(threeDigitWords((int) rem));
                }
            } else {
                sb.append(threeDigitWords((int) rem));
            }
        }

        return sb.toString();
    }

    private static String formatSpokenRupeesEnglish(double amount) {
        double safe = Math.max(0.0d, amount);
        long paiseTotal = Math.round(safe * 100.0d);
        long whole = paiseTotal / 100L;
        int frac = (int) (paiseTotal % 100L);

        String minorUnit = frac == 1 ? "paisa" : "paise";
        if (whole == 0L && frac > 0) {
            String fw = numberToIndianEnglishWords(frac);
            return Character.toUpperCase(fw.charAt(0)) + fw.substring(1) + " " + minorUnit;
        }
        if (whole == 1L && frac == 0) {
            return "One rupee";
        }
        if (whole == 1L) {
            return "Rupee one and " + numberToIndianEnglishWords(frac) + " " + minorUnit;
        }
        if (frac > 0) {
            return "Rupees " + numberToIndianEnglishWords(whole) + " and "
                + numberToIndianEnglishWords(frac) + " " + minorUnit;
        }
        return "Rupees " + numberToIndianEnglishWords(whole);
    }

    private static String formatAmount(double amount) {
        if (Math.abs(amount - Math.rint(amount)) < 0.005d) {
            return String.valueOf((long) Math.rint(amount));
        }
        return new DecimalFormat("0.##").format(amount);
    }
}
