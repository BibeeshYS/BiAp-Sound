package com.biapsound.upialert;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.provider.Telephony;
import android.telephony.SmsMessage;

/**
 * Direct real-time Android SMS_RECEIVED BroadcastReceiver for BiAp Sound.
 *
 * Reads incoming bank credit SMS messages directly from Android Telephony
 * (completely bypassing Android 15 sensitive notification redaction, muted SMS
 * notifications, or paused NotificationListenerService bindings).
 *
 * Strictly verifies the sender is an official Indian bank DLT header / shortcode
 * and blocks personal 10-digit numbers, OTPs, and debits.
 */
public class SmsPaymentBroadcastReceiver extends BroadcastReceiver {

    private static volatile String lastSmsEvent = "waiting";

    public static String getLastSmsEvent() {
        return lastSmsEvent;
    }

    public static String getLastSmsEvent(Context context) {
        if (!"waiting".equals(lastSmsEvent)) {
            return lastSmsEvent;
        }
        if (context == null) return lastSmsEvent;
        try {
            SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(
                PaymentNotificationListenerService.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            return prefs.getString(PaymentNotificationListenerService.KEY_LAST_SMS_EVENT, lastSmsEvent);
        } catch (Exception ignored) {
            return lastSmsEvent;
        }
    }

    public static void recordLastSmsEvent(Context context, String event) {
        String safe = (event == null || event.trim().isEmpty()) ? "waiting" : event.trim();
        lastSmsEvent = safe;
        if (context != null) {
            try {
                context.getApplicationContext()
                    .getSharedPreferences(
                        PaymentNotificationListenerService.PREFS_NAME,
                        Context.MODE_PRIVATE
                    )
                    .edit()
                    .putString(PaymentNotificationListenerService.KEY_LAST_SMS_EVENT, safe)
                    .apply();
            } catch (Exception ignored) {
                // Best-effort persistence
            }
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        if (!Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;

        Context appCtx = context.getApplicationContext();
        recordLastSmsEvent(appCtx, "received_broadcast");
        SharedPreferences prefs = appCtx.getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );

        boolean allowBankSms = prefs.getBoolean(PaymentNotificationListenerService.KEY_ALLOW_BANK_SMS, true);
        if (!allowBankSms) {
            recordLastSmsEvent(appCtx, "paused_bank_sms_off");
            return;
        }

        String blockReason = PaymentNotificationListenerService.getValidityBlockReason(prefs);
        if (blockReason != null) {
            recordLastSmsEvent(appCtx, blockReason);
            return;
        }
        PaymentNotificationListenerService.maybePostBackgroundExpiryReminder(appCtx, prefs);

        SmsMessage[] messages = Telephony.Sms.Intents.getMessagesFromIntent(intent);
        if (messages == null || messages.length == 0) {
            recordLastSmsEvent(appCtx, "empty_pdu");
            return;
        }

        String sender = "";
        long timestamp = System.currentTimeMillis();
        StringBuilder bodyBuilder = new StringBuilder();

        for (SmsMessage msg : messages) {
            if (msg == null) continue;
            if (sender.isEmpty()) {
                String orig = msg.getDisplayOriginatingAddress();
                if (orig == null || orig.trim().isEmpty()) {
                    orig = msg.getOriginatingAddress();
                }
                if (orig != null) {
                    sender = orig.trim();
                }
            }
            if (msg.getTimestampMillis() > 0) {
                timestamp = msg.getTimestampMillis();
            }
            String part = msg.getDisplayMessageBody();
            if (part == null) {
                part = msg.getMessageBody();
            }
            if (part != null) {
                bodyBuilder.append(part);
            }
        }

        String fullBody = bodyBuilder.toString().trim();
        if (fullBody.isEmpty()) {
            recordLastSmsEvent(appCtx, "empty_body:" + sender);
            return;
        }

        PaymentNotificationParser.ParseOutcome outcome = PaymentNotificationParser.parseWithReason(
            "sms_broadcast",
            sender,
            "",
            fullBody,
            false,
            true
        );

        PaymentNotificationParser.ParsedPayment parsed = outcome.payment;
        if (parsed == null) {
            recordLastSmsEvent(appCtx, outcome.reason);
            return;
        }

        String detectedSimSlot = PaymentNotificationListenerService.detectSimSlotFromIntent(appCtx, intent);
        String filterReason = PaymentNotificationListenerService.matchesSimAndAccountFilter(
            appCtx,
            prefs,
            detectedSimSlot,
            fullBody,
            parsed.sourceType
        );
        if (filterReason != null) {
            recordLastSmsEvent(appCtx, filterReason);
            return;
        }

        float minAmount = prefs.getFloat(PaymentNotificationListenerService.KEY_MIN_AMOUNT, 1.0f);
        if (parsed.amount < minAmount) {
            recordLastSmsEvent(appCtx, "below_min_amount:" + parsed.amount);
            return;
        }

        PaymentVoiceAnnouncer.DedupAction dedupAction = PaymentVoiceAnnouncer.evaluateDuplicate(parsed);
        if (dedupAction == PaymentVoiceAnnouncer.DedupAction.DROP_DUPLICATE) {
            recordLastSmsEvent(appCtx, "duplicate:" + parsed.amount);
            return;
        }
        if (dedupAction == PaymentVoiceAnnouncer.DedupAction.SILENT_UTR_ONLY) {
            recordLastSmsEvent(appCtx, "utr_captured:" + parsed.amount);
            PaymentVoiceAnnouncer.deliverSilently(appCtx, parsed, timestamp);
            return;
        }

        recordLastSmsEvent(appCtx, "matched:" + parsed.amount + " (" + sender + ")");
        final PendingResult pendingResult = goAsync();
        final boolean[] finished = new boolean[] { false };
        final Handler safetyHandler = new Handler(Looper.getMainLooper());
        final Runnable finishOnce = () -> {
            if (!finished[0]) {
                finished[0] = true;
                try {
                    pendingResult.finish();
                } catch (Exception ignored) {
                    // Already finished
                }
            }
        };
        // Hard safety ceiling safely under Android's 10s BroadcastReceiver ANR limit
        safetyHandler.postDelayed(finishOnce, 9_400L);

        PaymentVoiceAnnouncer.announceAndDeliver(
            appCtx,
            parsed,
            timestamp,
            0L,
            () -> {
                safetyHandler.removeCallbacks(finishOnce);
                finishOnce.run();
            }
        );
    }
}
