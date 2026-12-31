package com.biapsound.upialert;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.os.Bundle;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.text.TextUtils;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.lang.ref.WeakReference;
import java.util.Locale;

/**
 * Capacitor bridge plugin exposing Android NotificationListenerService status,
 * permission settings, background TTS configuration, and queued background
 * payments to the BiAp Sound web app.
 */
@CapacitorPlugin(name = "PaymentAlert")
public class PaymentAlertPlugin extends Plugin {

    private static WeakReference<PaymentAlertPlugin> activeInstance = new WeakReference<>(null);
    private TextToSpeech testTts;

    @Override
    public void load() {
        super.load();
        activeInstance = new WeakReference<>(this);
    }

    @Override
    protected void handleOnDestroy() {
        if (testTts != null) {
            testTts.stop();
            testTts.shutdown();
            testTts = null;
        }
        activeInstance.clear();
        super.handleOnDestroy();
    }

    public static boolean emitLivePayment(JSONObject payload) {
        PaymentAlertPlugin plugin = activeInstance.get();
        if (plugin == null || plugin.getBridge() == null) {
            return false;
        }
        try {
            JSObject js = JSObject.fromJSONObject(payload);
            plugin.notifyListeners("paymentDetected", js, true);
            return true;
        } catch (JSONException e) {
            return false;
        }
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        Context ctx = getContext();
        SharedPreferences prefs = ctx.getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );

        int pendingCount = 0;
        try {
            String raw = prefs.getString(PaymentNotificationListenerService.KEY_PENDING_PAYMENTS, "[]");
            pendingCount = new JSONArray(raw).length();
        } catch (JSONException ignored) {
            pendingCount = 0;
        }

        JSObject ret = new JSObject();
        ret.put("isNativeAndroid", true);
        ret.put("hasPermission", isNotificationListenerEnabled(ctx));
        ret.put("enabled", prefs.getBoolean(PaymentNotificationListenerService.KEY_ENABLED, true));
        ret.put("allowUpiApps", prefs.getBoolean(PaymentNotificationListenerService.KEY_ALLOW_UPI_APPS, true));
        ret.put("allowBankSms", prefs.getBoolean(PaymentNotificationListenerService.KEY_ALLOW_BANK_SMS, true));
        ret.put("pendingCount", pendingCount);
        call.resolve(ret);
    }

    @PluginMethod
    public void openNotificationAccessSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Unable to open Android Notification Access settings: " + e.getMessage());
        }
    }

    @PluginMethod
    public void updateConfig(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        SharedPreferences.Editor editor = prefs.edit();

        if (call.hasOption("enabled")) {
            editor.putBoolean(PaymentNotificationListenerService.KEY_ENABLED, Boolean.TRUE.equals(call.getBoolean("enabled")));
        }
        if (call.hasOption("language")) {
            String lang = call.getString("language", "en-IN");
            if (lang != null) editor.putString(PaymentNotificationListenerService.KEY_LANGUAGE, lang);
        }
        if (call.hasOption("voiceRate")) {
            Float rate = call.getFloat("voiceRate", 1.0f);
            if (rate != null) editor.putFloat(PaymentNotificationListenerService.KEY_VOICE_RATE, rate);
        }
        if (call.hasOption("voiceVolume")) {
            Float vol = call.getFloat("voiceVolume", 1.0f);
            if (vol != null) editor.putFloat(PaymentNotificationListenerService.KEY_VOICE_VOLUME, vol);
        }
        if (call.hasOption("minAlertAmount")) {
            Float min = call.getFloat("minAlertAmount", 1.0f);
            if (min != null) editor.putFloat(PaymentNotificationListenerService.KEY_MIN_AMOUNT, min);
        }
        if (call.hasOption("announcePayer")) {
            editor.putBoolean(PaymentNotificationListenerService.KEY_ANNOUNCE_PAYER, Boolean.TRUE.equals(call.getBoolean("announcePayer")));
        }
        if (call.hasOption("announceMethod")) {
            editor.putBoolean(PaymentNotificationListenerService.KEY_ANNOUNCE_METHOD, Boolean.TRUE.equals(call.getBoolean("announceMethod")));
        }
        if (call.hasOption("allowUpiApps")) {
            editor.putBoolean(PaymentNotificationListenerService.KEY_ALLOW_UPI_APPS, Boolean.TRUE.equals(call.getBoolean("allowUpiApps")));
        }
        if (call.hasOption("allowBankSms")) {
            editor.putBoolean(PaymentNotificationListenerService.KEY_ALLOW_BANK_SMS, Boolean.TRUE.equals(call.getBoolean("allowBankSms")));
        }

        editor.apply();
        call.resolve();
    }

    @PluginMethod
    public void drainPendingPayments(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        String raw = prefs.getString(PaymentNotificationListenerService.KEY_PENDING_PAYMENTS, "[]");
        prefs.edit().putString(PaymentNotificationListenerService.KEY_PENDING_PAYMENTS, "[]").apply();

        JSObject ret = new JSObject();
        try {
            ret.put("payments", new JSArray(raw));
        } catch (JSONException e) {
            ret.put("payments", new JSArray());
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void testNativeVoice(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        PaymentNotificationParser.ParsedPayment sample = new PaymentNotificationParser.ParsedPayment(
            250.0d,
            "Google Pay",
            "Ananya",
            "",
            "upi_app",
            "Test notification",
            "test"
        );
        String phrase = PaymentNotificationListenerService.buildLocalizedPhrase(sample, prefs);
        String langTag = prefs.getString(PaymentNotificationListenerService.KEY_LANGUAGE, "en-IN");
        float rate = prefs.getFloat(PaymentNotificationListenerService.KEY_VOICE_RATE, 1.0f);
        float volume = prefs.getFloat(PaymentNotificationListenerService.KEY_VOICE_VOLUME, 1.0f);

        if (testTts != null) {
            testTts.stop();
            testTts.shutdown();
            testTts = null;
        }

        testTts = new TextToSpeech(getContext().getApplicationContext(), status -> {
            if (status == TextToSpeech.SUCCESS && testTts != null) {
                testTts.setAudioAttributes(
                    new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                );
                int langRes = testTts.setLanguage(Locale.forLanguageTag(langTag));
                if (langRes == TextToSpeech.LANG_MISSING_DATA || langRes == TextToSpeech.LANG_NOT_SUPPORTED) {
                    testTts.setLanguage(Locale.forLanguageTag("en-IN"));
                }
                testTts.setSpeechRate(Math.max(0.75f, Math.min(1.35f, rate)));
                Bundle params = new Bundle();
                params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, Math.max(0.1f, Math.min(1.0f, volume)));
                testTts.speak(phrase, TextToSpeech.QUEUE_FLUSH, params, "biapsound_test");
            }
        });

        call.resolve();
    }

    private boolean isNotificationListenerEnabled(Context context) {
        String flat = Settings.Secure.getString(
            context.getContentResolver(),
            "enabled_notification_listeners"
        );
        if (TextUtils.isEmpty(flat)) return false;

        String pkgName = context.getPackageName();
        String[] names = flat.split(":");
        for (String name : names) {
            ComponentName cn = ComponentName.unflattenFromString(name);
            if (cn != null && TextUtils.equals(pkgName, cn.getPackageName())) {
                return true;
            }
        }
        return false;
    }
}
