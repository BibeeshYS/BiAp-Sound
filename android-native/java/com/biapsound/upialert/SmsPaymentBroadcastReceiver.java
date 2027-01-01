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

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        if (!Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;

        SharedPreferences prefs = context.getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        boolean allowBankSms = prefs.getBoolean(PaymentNotificationListenerService.KEY_ALLOW_BANK_SMS, true);
        if (!PaymentNotificationListenerService.isValidityActiveLocally(prefs) || !allowBankSms) return;
        PaymentNotificationListenerService.maybePostBackgroundExpiryReminder(context.getApplicationContext(), prefs);

        SmsMessage[] messages = Telephony.Sms.Intents.getMessagesFromIntent(intent);
        if (messages == null || messages.length == 0) return;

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
        if (fullBody.isEmpty()) return;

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
            lastSmsEvent = outcome.reason;
            return;
        }

        float minAmount = prefs.getFloat(PaymentNotificationListenerService.KEY_MIN_AMOUNT, 1.0f);
        if (parsed.amount < minAmount) {
            lastSmsEvent = "below_min_amount";
            return;
        }

        PaymentVoiceAnnouncer.DedupAction dedupAction = PaymentVoiceAnnouncer.evaluateDuplicate(parsed);
        if (dedupAction == PaymentVoiceAnnouncer.DedupAction.DROP_DUPLICATE) {
            lastSmsEvent = "duplicate";
            return;
        }
        if (dedupAction == PaymentVoiceAnnouncer.DedupAction.SILENT_UTR_ONLY) {
            lastSmsEvent = "utr_captured_" + parsed.amount;
            PaymentVoiceAnnouncer.deliverSilently(context, parsed, timestamp);
            return;
        }

        lastSmsEvent = "matched_" + parsed.amount;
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
        // Hard safety ceiling well under Android's 10s BroadcastReceiver ANR limit
        safetyHandler.postDelayed(finishOnce, 7_500L);

        PaymentVoiceAnnouncer.announceAndDeliver(
            context,
            parsed,
            timestamp,
            350L,
            () -> {
                safetyHandler.removeCallbacks(finishOnce);
                finishOnce.run();
            }
        );
    }
}
