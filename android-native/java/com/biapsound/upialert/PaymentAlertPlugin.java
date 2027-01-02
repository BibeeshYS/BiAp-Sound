package com.biapsound.upialert;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.provider.Telephony;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.text.TextUtils;

import androidx.activity.result.IntentSenderRequest;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.android.gms.auth.api.identity.GetPhoneNumberHintIntentRequest;
import com.google.android.gms.auth.api.identity.Identity;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Capacitor bridge plugin exposing:
 * 1. Direct real-time Bank SMS receiver permission (RECEIVE_SMS) + NotificationListenerService.
 * 2. Chrome Custom Tab Google Sign-In + biapsound://auth-callback deep-link handoff.
 * 3. Google Play Services SIM Phone Number Hint picker (zero runtime permissions).
 * 4. Native Android TextToSpeech playback for all in-app buttons and background alerts.
 */
@CapacitorPlugin(
    name = "PaymentAlert",
    permissions = {
        @Permission(
            alias = "sms",
            strings = { Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_SMS }
        ),
        @Permission(
            alias = "phoneState",
            strings = { Manifest.permission.READ_PHONE_STATE }
        ),
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class PaymentAlertPlugin extends Plugin {

    private static WeakReference<PaymentAlertPlugin> activeInstance = new WeakReference<>(null);
    private static volatile boolean appInForeground = true;
    private static JSObject pendingAuthPayload = null;
    private static PluginCall pendingPhoneHintCall = null;
    private TextToSpeech testTts;

    public static boolean isAppInForeground() {
        return appInForeground;
    }

    @Override
    public void load() {
        super.load();
        activeInstance = new WeakReference<>(this);
        appInForeground = true;
        Context ctx = getContext();
        if (ctx != null && isNotificationListenerEnabled(ctx)) {
            PaymentNotificationListenerService.requestRebindIfNeeded(ctx);
        }
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        appInForeground = true;
    }

    @Override
    protected void handleOnPause() {
        appInForeground = false;
        if (CounterSpeakerForegroundService.isRunning()) {
            CounterSpeakerForegroundService.triggerImmediatePoll();
        }
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        appInForeground = false;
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

    public static void emitSpeechFallback(JSONObject payload) {
        PaymentAlertPlugin plugin = activeInstance.get();
        if (plugin == null || plugin.getBridge() == null || payload == null) {
            return;
        }
        try {
            JSObject js = JSObject.fromJSONObject(payload);
            plugin.notifyListeners("paymentSpeechFallback", js, false);
        } catch (JSONException ignored) {
            // Ignore malformed fallback payload
        }
    }

    public static void onPhoneNumberHintResult(Activity activity, int resultCode, Intent data) {
        PluginCall call = pendingPhoneHintCall;
        pendingPhoneHintCall = null;
        if (call == null) return;

        if (resultCode == Activity.RESULT_OK && data != null) {
            try {
                String phoneNumber = Identity.getSignInClient(activity)
                    .getPhoneNumberFromIntent(data);
                JSObject ret = new JSObject();
                ret.put("phoneNumber", phoneNumber != null ? phoneNumber : "");
                ret.put("cancelled", false);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Unable to read selected SIM phone number: " + e.getMessage());
            }
        } else {
            JSObject ret = new JSObject();
            ret.put("phoneNumber", "");
            ret.put("cancelled", true);
            call.resolve(ret);
        }
    }

    /**
     * Parses biapsound://auth-callback#id_token=...&access_token=...&state=...
     * invoked when Chrome Custom Tab finishes Google sign-in.
     */
    public static void handleAuthIntent(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null) return;
        if (!"biapsound".equalsIgnoreCase(data.getScheme())) return;
        if (!"auth-callback".equalsIgnoreCase(data.getHost())) return;

        // Clear intent data immediately so config changes cannot replay tokens
        intent.setData(null);

        String idToken = "";
        String accessToken = "";
        String state = "";
        String error = "";

        String fragment = data.getEncodedFragment();
        String rawParams = (fragment != null && !fragment.isEmpty())
            ? fragment
            : data.getEncodedQuery();

        if (rawParams != null && !rawParams.isEmpty()) {
            String[] pairs = rawParams.split("&");
            for (String pair : pairs) {
                int eq = pair.indexOf('=');
                if (eq <= 0) continue;
                String key = Uri.decode(pair.substring(0, eq));
                String val = Uri.decode(pair.substring(eq + 1));
                if ("id_token".equals(key)) {
                    idToken = val;
                } else if ("access_token".equals(key)) {
                    accessToken = val;
                } else if ("state".equals(key)) {
                    state = val;
                } else if ("error".equals(key)) {
                    error = val;
                }
            }
        }

        JSObject payload = new JSObject();
        payload.put("idToken", idToken);
        payload.put("accessToken", accessToken);
        payload.put("state", state);
        payload.put("error", error);

        PaymentAlertPlugin plugin = activeInstance.get();
        if (plugin != null && plugin.getBridge() != null) {
            pendingAuthPayload = null;
            plugin.notifyListeners("googleAuthCallback", payload, true);
        } else {
            pendingAuthPayload = payload;
        }
    }

    @PluginMethod
    public void pickSimPhoneNumber(PluginCall call) {
        Activity activity = getActivity();
        if (!(activity instanceof MainActivity)) {
            call.reject("Android activity unavailable for SIM number picker.");
            return;
        }

        pendingPhoneHintCall = call;

        GetPhoneNumberHintIntentRequest request =
            GetPhoneNumberHintIntentRequest.builder().build();

        Identity.getSignInClient(activity)
            .getPhoneNumberHintIntent(request)
            .addOnSuccessListener(pendingIntent -> {
                try {
                    IntentSenderRequest senderRequest =
                        new IntentSenderRequest.Builder(pendingIntent.getIntentSender()).build();
                    ((MainActivity) activity).launchPhoneNumberHint(senderRequest);
                } catch (Exception e) {
                    PluginCall pending = pendingPhoneHintCall;
                    pendingPhoneHintCall = null;
                    if (pending != null) {
                        pending.reject("Unable to launch SIM number picker: " + e.getMessage());
                    }
                }
            })
            .addOnFailureListener(e -> {
                PluginCall pending = pendingPhoneHintCall;
                pendingPhoneHintCall = null;
                if (pending != null) {
                    pending.reject("SIM number picker unavailable. Ensure an active SIM card is inserted and try Pick SIM again.");
                }
            });
    }

    @PluginMethod
    public void openExternalAuth(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || !url.startsWith("https://")) {
            call.reject("Valid HTTPS auth URL is required.");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            // Request Chrome Custom Tabs presentation without requiring extra Gradle dependencies
            Bundle customTabsExtras = new Bundle();
            customTabsExtras.putBinder("android.support.customtabs.extra.SESSION", null);
            intent.putExtras(customTabsExtras);
            intent.putExtra("android.support.customtabs.extra.TOOLBAR_COLOR", 0xFF0F172A);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Unable to launch browser for Google sign-in: " + e.getMessage());
        }
    }

    @PluginMethod
    public void consumePendingAuth(PluginCall call) {
        JSObject payload = pendingAuthPayload;
        pendingAuthPayload = null;
        if (payload != null) {
            call.resolve(payload);
        } else {
            JSObject empty = new JSObject();
            empty.put("idToken", "");
            empty.put("accessToken", "");
            empty.put("state", "");
            empty.put("error", "");
            call.resolve(empty);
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

        boolean hasPermission = isNotificationListenerEnabled(ctx);
        boolean hasSmsPermission = isSmsReceivePermissionGranted(ctx);
        boolean hasNotificationPermission = isPostNotificationsPermissionGranted(ctx);
        if (hasPermission) {
            PaymentNotificationListenerService.requestRebindIfNeeded(ctx);
        }

        long appVersionCode = 1L;
        String appVersionName = "1.0.0";
        try {
            PackageInfo pkgInfo = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            if (pkgInfo != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    appVersionCode = pkgInfo.getLongVersionCode();
                } else {
                    @SuppressWarnings("deprecation")
                    int legacyCode = pkgInfo.versionCode;
                    appVersionCode = legacyCode;
                }
                if (pkgInfo.versionName != null && !pkgInfo.versionName.trim().isEmpty()) {
                    appVersionName = pkgInfo.versionName.trim();
                }
            }
        } catch (Exception ignored) {
            // Fall back to default version metadata
        }

        String validityBlockReason = PaymentNotificationListenerService.getValidityBlockReason(prefs);
        JSObject ret = new JSObject();
        ret.put("isNativeAndroid", true);
        ret.put("hasPermission", hasPermission);
        ret.put("hasSmsPermission", hasSmsPermission);
        ret.put("hasNotificationPermission", hasNotificationPermission);
        ret.put("androidSdkInt", Build.VERSION.SDK_INT);
        ret.put("appVersionCode", appVersionCode);
        ret.put("appVersionName", appVersionName);
        ret.put("serviceConnected", PaymentNotificationListenerService.isListenerConnected());
        ret.put("lastReaderEvent", PaymentNotificationListenerService.getLastReaderEvent(ctx));
        ret.put("lastSmsEvent", SmsPaymentBroadcastReceiver.getLastSmsEvent(ctx));
        ret.put("lastTtsEvent", PaymentVoiceAnnouncer.getLastTtsEvent(ctx));
        ret.put("mediaVolumePercent", PaymentNotificationListenerService.getMediaVolumePercent(ctx));
        ret.put("validityActive", validityBlockReason == null);
        ret.put("validityBlockReason", validityBlockReason != null ? validityBlockReason : "");
        ret.put("enabled", prefs.getBoolean(PaymentNotificationListenerService.KEY_ENABLED, true));
        ret.put("allowUpiApps", prefs.getBoolean(PaymentNotificationListenerService.KEY_ALLOW_UPI_APPS, true));
        ret.put("allowBankSms", prefs.getBoolean(PaymentNotificationListenerService.KEY_ALLOW_BANK_SMS, true));
        ret.put("simSlotFilter", PaymentNotificationListenerService.normalizeSimSlotFilter(
            prefs.getString(PaymentNotificationListenerService.KEY_SIM_SLOT_FILTER, "sim1")
        ));
        ret.put("activeSimCount", PaymentNotificationListenerService.getActiveSimCount(ctx));
        ret.put("accountLast4", PaymentNotificationListenerService.normalizeAccountLast4(
            prefs.getString(PaymentNotificationListenerService.KEY_ACCOUNT_LAST4, "")
        ));
        ret.put("pendingCount", pendingCount);
        ret.put("batteryOptimizationIgnored", isIgnoringBatteryOptimizationsInternal(ctx));
        ret.put("counterServiceRunning", CounterSpeakerForegroundService.isRunning());
        call.resolve(ret);
    }

    private boolean isIgnoringBatteryOptimizationsInternal(Context context) {
        if (context == null) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        try {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(context.getPackageName());
        } catch (Exception ignored) {
            return false;
        }
    }

    @PluginMethod
    public void requestIgnoreBatteryOptimizations(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            JSObject ret = new JSObject();
            ret.put("opened", false);
            ret.put("alreadyIgnored", false);
            call.resolve(ret);
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || isIgnoringBatteryOptimizationsInternal(ctx)) {
            JSObject ret = new JSObject();
            ret.put("opened", false);
            ret.put("alreadyIgnored", true);
            call.resolve(ret);
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + ctx.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("opened", true);
            ret.put("alreadyIgnored", false);
            call.resolve(ret);
        } catch (Exception e) {
            try {
                Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(fallback);
                JSObject ret = new JSObject();
                ret.put("opened", true);
                ret.put("alreadyIgnored", false);
                call.resolve(ret);
            } catch (Exception fallbackErr) {
                call.reject("Unable to open battery optimization settings: " + fallbackErr.getMessage());
            }
        }
    }

    @PluginMethod
    public void startCounterService(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Android context unavailable.");
            return;
        }
        String merchantId = call.getString("merchantId", "");
        String idToken = call.getString("idToken", "");
        String refreshToken = call.getString("refreshToken", "");
        String apiKey = call.getString("firebaseApiKey", "");
        String projectId = call.getString("firebaseProjectId", "");
        String databaseId = call.getString("firestoreDatabaseId", "");
        String shopName = call.getString("shopName", "BiAp Sound Counter");

        if (merchantId == null || merchantId.trim().isEmpty()
            || apiKey == null || apiKey.trim().isEmpty()
            || projectId == null || projectId.trim().isEmpty()
            || databaseId == null || databaseId.trim().isEmpty()) {
            call.reject("Missing counter speaker configuration.");
            return;
        }

        SharedPreferences prefs = ctx.getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );

        boolean prepaidEnforced = Boolean.TRUE.equals(call.getBoolean("prepaidEnforced", false));
        long validUntilMs = Math.max(0L, readLongOption(call, "validUntilMs", 0L));
        float minAlertAmount = Math.max(0f, readFloatOption(call, "minAlertAmount", 0f));

        String prevMerchantId = prefs.getString(CounterSpeakerForegroundService.KEY_COUNTER_MERCHANT_ID, "");
        if (!merchantId.trim().equals(prevMerchantId)) {
            CounterSpeakerForegroundService.clearSessionState();
        }

        SharedPreferences.Editor editor = prefs.edit();
        // Keep SMS/notification readers OFF on Counter Phones
        editor.putBoolean(PaymentNotificationListenerService.KEY_ENABLED, false);
        editor.putBoolean(PaymentNotificationListenerService.KEY_ALLOW_UPI_APPS, false);
        editor.putBoolean(PaymentNotificationListenerService.KEY_ALLOW_BANK_SMS, false);

        // Save counter voice prefs so PaymentVoiceAnnouncer uses Counter Phone's local settings
        if (call.hasOption("language")) {
            String lang = call.getString("language", "en-IN");
            if (lang != null) editor.putString(PaymentNotificationListenerService.KEY_LANGUAGE, lang);
        }
        if (call.hasOption("voiceRate")) {
            float rate = readFloatOption(call, "voiceRate", 1.0f);
            editor.putFloat(PaymentNotificationListenerService.KEY_VOICE_RATE, rate);
        }
        if (call.hasOption("voiceVolume")) {
            float vol = readFloatOption(call, "voiceVolume", 1.0f);
            editor.putFloat(PaymentNotificationListenerService.KEY_VOICE_VOLUME, vol);
        }
        if (call.hasOption("announcePayer")) {
            editor.putBoolean(
                PaymentNotificationListenerService.KEY_ANNOUNCE_PAYER,
                Boolean.TRUE.equals(call.getBoolean("announcePayer"))
            );
        }
        if (call.hasOption("announceMethod")) {
            editor.putBoolean(
                PaymentNotificationListenerService.KEY_ANNOUNCE_METHOD,
                Boolean.TRUE.equals(call.getBoolean("announceMethod"))
            );
        }

        editor.putBoolean(CounterSpeakerForegroundService.KEY_COUNTER_ACTIVE, true);
        editor.putString(CounterSpeakerForegroundService.KEY_COUNTER_MERCHANT_ID, merchantId.trim());
        editor.putString(CounterSpeakerForegroundService.KEY_COUNTER_SHOP_NAME, shopName != null ? shopName.trim() : "BiAp Sound Counter");
        if (idToken != null && !idToken.trim().isEmpty()) {
            editor.putString(CounterSpeakerForegroundService.KEY_COUNTER_ID_TOKEN, idToken.trim());
            editor.putLong(
                CounterSpeakerForegroundService.KEY_COUNTER_TOKEN_EXPIRY_MS,
                System.currentTimeMillis() + 50L * 60_000L
            );
        }
        if (refreshToken != null && !refreshToken.trim().isEmpty()) {
            editor.putString(CounterSpeakerForegroundService.KEY_COUNTER_REFRESH_TOKEN, refreshToken.trim());
        }
        editor.putString(CounterSpeakerForegroundService.KEY_COUNTER_API_KEY, apiKey.trim());
        editor.putString(CounterSpeakerForegroundService.KEY_COUNTER_PROJECT_ID, projectId.trim());
        editor.putString(CounterSpeakerForegroundService.KEY_COUNTER_DATABASE_ID, databaseId.trim());
        editor.putBoolean(CounterSpeakerForegroundService.KEY_COUNTER_PREPAID_ENFORCED, prepaidEnforced);
        editor.putLong(CounterSpeakerForegroundService.KEY_COUNTER_VALID_UNTIL_MS, validUntilMs);
        editor.putFloat(CounterSpeakerForegroundService.KEY_COUNTER_MIN_AMOUNT, minAlertAmount);
        editor.apply();

        JSArray seenArr = call.getArray("seenIds");
        if (seenArr != null) {
            List<String> ids = new ArrayList<>();
            for (int i = 0; i < seenArr.length(); i++) {
                try {
                    String id = seenArr.getString(i);
                    if (id != null && !id.trim().isEmpty()) ids.add(id.trim());
                } catch (JSONException ignored) {
                    // Skip invalid entry
                }
            }
            if (!ids.isEmpty() || Boolean.TRUE.equals(call.getBoolean("seenIdsInitialized", false))) {
                CounterSpeakerForegroundService.seedSeenIds(ids, true);
            }
        }

        try {
            Intent svcIntent = new Intent(ctx, CounterSpeakerForegroundService.class);
            svcIntent.setAction(CounterSpeakerForegroundService.ACTION_START);
            ContextCompat.startForegroundService(ctx, svcIntent);
            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Unable to start background counter speaker service: " + e.getMessage());
        }
    }

    @PluginMethod
    public void stopCounterService(PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            SharedPreferences prefs = ctx.getSharedPreferences(
                PaymentNotificationListenerService.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            CounterSpeakerForegroundService.clearStoredCredentials(prefs);
            CounterSpeakerForegroundService.clearSessionState();
            // Restore owner alert source toggles so switching back from Counter Phone never leaves bank SMS silenced
            prefs.edit()
                .putBoolean(PaymentNotificationListenerService.KEY_ALLOW_UPI_APPS, true)
                .putBoolean(PaymentNotificationListenerService.KEY_ALLOW_BANK_SMS, true)
                .apply();
            try {
                Intent svcIntent = new Intent(ctx, CounterSpeakerForegroundService.class);
                ctx.stopService(svcIntent);
            } catch (Exception ignored) {
                // Ignore if already stopped
            }
        }
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void updateCounterSeenIds(PluginCall call) {
        JSArray seenArr = call.getArray("seenIds");
        boolean markSeeded = Boolean.TRUE.equals(call.getBoolean("seenIdsInitialized", true));
        if (seenArr != null) {
            List<String> ids = new ArrayList<>();
            for (int i = 0; i < seenArr.length(); i++) {
                try {
                    String id = seenArr.getString(i);
                    if (id != null && !id.trim().isEmpty()) ids.add(id.trim());
                } catch (JSONException ignored) {
                    // Skip invalid entry
                }
            }
            CounterSpeakerForegroundService.seedSeenIds(ids, markSeeded);
        }
        call.resolve();
    }

    @PluginMethod
    public void consumeCounterSpokenIds(PluginCall call) {
        List<String> ids = CounterSpeakerForegroundService.drainSpokenWhileLockedIds();
        JSArray arr = new JSArray();
        for (String id : ids) {
            arr.put(id);
        }
        JSObject ret = new JSObject();
        ret.put("ids", arr);
        call.resolve(ret);
    }

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null) url = "";
        url = url.trim();
        boolean isUpi = url.startsWith("upi://");
        if (!url.startsWith("https://") && !url.startsWith("market://") && !isUpi) {
            call.reject("Valid HTTPS, Play Store, or UPI URL is required.");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            if (isUpi) {
                Intent chooser = Intent.createChooser(intent, "Pay with UPI App");
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(chooser);
            } else {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Unable to open external app: " + e.getMessage());
        }
    }

    @PluginMethod
    public void requestSmsPermission(PluginCall call) {
        if (getPermissionState("sms") == PermissionState.GRANTED || isSmsReceivePermissionGranted(getContext())) {
            if (!isReadPhoneStatePermissionGranted(getContext())) {
                requestPermissionForAlias("phoneState", call, "phoneStatePermissionCallback");
                return;
            }
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("sms", call, "smsPermissionCallback");
    }

    @PermissionCallback
    private void smsPermissionCallback(PluginCall call) {
        boolean granted =
            getPermissionState("sms") == PermissionState.GRANTED ||
            isSmsReceivePermissionGranted(getContext());
        if (granted && !isReadPhoneStatePermissionGranted(getContext())) {
            requestPermissionForAlias("phoneState", call, "phoneStatePermissionCallback");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PermissionCallback
    private void phoneStatePermissionCallback(PluginCall call) {
        // Declining READ_PHONE_STATE must never block SMS reading
        boolean smsGranted =
            getPermissionState("sms") == PermissionState.GRANTED ||
            isSmsReceivePermissionGranted(getContext());
        JSObject ret = new JSObject();
        ret.put("granted", smsGranted);
        ret.put("phoneStateGranted", isReadPhoneStatePermissionGranted(getContext()));
        call.resolve(ret);
    }

    private boolean isReadPhoneStatePermissionGranted(Context context) {
        if (context == null) return false;
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_PHONE_STATE
        ) == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || isPostNotificationsPermissionGranted(getContext())) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationPermissionCallback");
    }

    @PermissionCallback
    private void notificationPermissionCallback(PluginCall call) {
        boolean granted =
            Build.VERSION.SDK_INT < 33 ||
            getPermissionState("notifications") == PermissionState.GRANTED ||
            isPostNotificationsPermissionGranted(getContext());
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    private boolean isPostNotificationsPermissionGranted(Context context) {
        if (context == null) return false;
        if (Build.VERSION.SDK_INT < 33) return true;
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isSmsReceivePermissionGranted(Context context) {
        if (context == null) return false;
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECEIVE_SMS
        ) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isReadSmsPermissionGranted(Context context) {
        if (context == null) return false;
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_SMS
        ) == PackageManager.PERMISSION_GRANTED;
    }

    /**
     * Reads strictly today's incoming bank/UPI credit SMS messages from the Android inbox.
     * Personal numbers, OTPs, debits, and promotional SMS are strictly filtered out on-device
     * and never returned to the WebView.
     */
    @PluginMethod
    public void readTodayCreditSms(PluginCall call) {
        Context ctx = getContext();
        JSObject empty = new JSObject();
        empty.put("permissionGranted", false);
        empty.put("scannedCount", 0);
        empty.put("matchedCount", 0);
        empty.put("payments", new JSArray());

        if (ctx == null || !isReadSmsPermissionGranted(ctx)) {
            call.resolve(empty);
            return;
        }

        Calendar cal = Calendar.getInstance();
        cal.set(Calendar.HOUR_OF_DAY, 0);
        cal.set(Calendar.MINUTE, 0);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        long todayStartMs = cal.getTimeInMillis();

        JSArray results = new JSArray();
        int scannedCount = 0;
        int matchedCount = 0;
        Cursor cursor = null;

        SharedPreferences prefs = ctx.getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        Map<Integer, String> subIdToSlot = new HashMap<>();

        try {
            String selection = Telephony.Sms.DATE + " >= ?";
            String[] selectionArgs = new String[] { String.valueOf(todayStartMs) };
            String sortOrder = Telephony.Sms.DATE + " ASC";

            try {
                String[] projectionWithSub = new String[] {
                    Telephony.Sms._ID,
                    Telephony.Sms.ADDRESS,
                    Telephony.Sms.BODY,
                    Telephony.Sms.DATE,
                    "sub_id"
                };
                cursor = ctx.getContentResolver().query(
                    Telephony.Sms.Inbox.CONTENT_URI,
                    projectionWithSub,
                    selection,
                    selectionArgs,
                    sortOrder
                );
            } catch (Exception ignored) {
                String[] projectionBase = new String[] {
                    Telephony.Sms._ID,
                    Telephony.Sms.ADDRESS,
                    Telephony.Sms.BODY,
                    Telephony.Sms.DATE
                };
                cursor = ctx.getContentResolver().query(
                    Telephony.Sms.Inbox.CONTENT_URI,
                    projectionBase,
                    selection,
                    selectionArgs,
                    sortOrder
                );
            }

            if (cursor != null) {
                int idxAddr = cursor.getColumnIndex(Telephony.Sms.ADDRESS);
                int idxBody = cursor.getColumnIndex(Telephony.Sms.BODY);
                int idxDate = cursor.getColumnIndex(Telephony.Sms.DATE);
                int idxSubId = cursor.getColumnIndex("sub_id");

                while (cursor.moveToNext() && scannedCount < 500) {
                    scannedCount++;
                    String address = idxAddr >= 0 ? cursor.getString(idxAddr) : "";
                    String body = idxBody >= 0 ? cursor.getString(idxBody) : "";
                    long smsDateMs = idxDate >= 0 ? cursor.getLong(idxDate) : System.currentTimeMillis();

                    if (body == null || body.trim().isEmpty()) continue;

                    PaymentNotificationParser.ParseOutcome outcome =
                        PaymentNotificationParser.parseWithReason(
                            "sms_inbox",
                            address != null ? address : "",
                            "",
                            body,
                            false,
                            true
                        );

                    if (outcome == null || outcome.payment == null) continue;

                    String detectedSimSlot = "";
                    if (idxSubId >= 0 && !cursor.isNull(idxSubId)) {
                        int subId = cursor.getInt(idxSubId);
                        if (subId >= 0) {
                            if (subIdToSlot.containsKey(subId)) {
                                detectedSimSlot = subIdToSlot.get(subId);
                            } else {
                                detectedSimSlot = PaymentNotificationListenerService.detectSimSlotFromSubId(ctx, subId);
                                subIdToSlot.put(subId, detectedSimSlot);
                            }
                        }
                    }

                    String filterReason = PaymentNotificationListenerService.matchesSimAndAccountFilter(
                        ctx,
                        prefs,
                        detectedSimSlot,
                        body,
                        "bank_sms"
                    );
                    if (filterReason != null) {
                        continue;
                    }

                    PaymentNotificationParser.ParsedPayment parsed = outcome.payment;
                    String refId = (parsed.referenceId != null && !parsed.referenceId.trim().isEmpty())
                        ? parsed.referenceId.trim()
                        : buildDeterministicSmsRef(parsed.amount, address, smsDateMs);

                    JSObject item = new JSObject();
                    item.put("amount", parsed.amount);
                    item.put("provider", parsed.provider != null ? parsed.provider : "Bank UPI SMS");
                    item.put("payerName", parsed.payerName != null ? parsed.payerName : "");
                    item.put("referenceId", refId);
                    item.put("sourceType", "bank_sms");
                    item.put("rawText", body.length() > 140 ? body.substring(0, 140) : body);
                    item.put("timestamp", smsDateMs);
                    item.put("alreadySpoken", true);
                    if (detectedSimSlot != null && !detectedSimSlot.isEmpty()) {
                        item.put("simSlot", detectedSimSlot);
                    }
                    results.put(item);
                    matchedCount++;
                }
            }
        } catch (Exception e) {
            JSObject errRet = new JSObject();
            errRet.put("permissionGranted", true);
            errRet.put("scannedCount", scannedCount);
            errRet.put("matchedCount", matchedCount);
            errRet.put("payments", results);
            errRet.put("error", e.getMessage() != null ? e.getMessage() : "Unable to read SMS inbox");
            call.resolve(errRet);
            return;
        } finally {
            if (cursor != null) {
                try {
                    cursor.close();
                } catch (Exception ignored) {
                    // Ignore close error
                }
            }
        }

        JSObject ret = new JSObject();
        ret.put("permissionGranted", true);
        ret.put("scannedCount", scannedCount);
        ret.put("matchedCount", matchedCount);
        ret.put("payments", results);
        call.resolve(ret);
    }

    private String buildDeterministicSmsRef(double amount, String sender, long smsDateMs) {
        String raw = String.format(
            Locale.ROOT,
            "%.2f|%s|%d",
            amount,
            sender != null ? sender.trim().toUpperCase(Locale.ROOT) : "",
            smsDateMs
        );
        int hash = raw.hashCode() & 0x7fffffff;
        return String.format(Locale.ROOT, "SMS_%d_%08X", smsDateMs, hash);
    }

    @PluginMethod
    public void openAppInfoSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.fromParts("package", ctx.getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Unable to open Android App Info settings: " + e.getMessage());
        }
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
            float rate = readFloatOption(call, "voiceRate", 1.0f);
            editor.putFloat(PaymentNotificationListenerService.KEY_VOICE_RATE, rate);
        }
        if (call.hasOption("voiceVolume")) {
            float vol = readFloatOption(call, "voiceVolume", 1.0f);
            editor.putFloat(PaymentNotificationListenerService.KEY_VOICE_VOLUME, vol);
        }
        if (call.hasOption("minAlertAmount")) {
            float min = readFloatOption(call, "minAlertAmount", 1.0f);
            editor.putFloat(PaymentNotificationListenerService.KEY_MIN_AMOUNT, min);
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
        if (call.hasOption("prepaidEnforced")) {
            editor.putBoolean(PaymentNotificationListenerService.KEY_PREPAID_ENFORCED, Boolean.TRUE.equals(call.getBoolean("prepaidEnforced")));
        }
        if (call.hasOption("validUntilMs")) {
            long validMs = Math.max(0L, readLongOption(call, "validUntilMs", 0L));
            editor.putLong(PaymentNotificationListenerService.KEY_VALID_UNTIL_MS, validMs);
        }
        if (call.hasOption("simSlotFilter")) {
            String simFilter = PaymentNotificationListenerService.normalizeSimSlotFilter(
                call.getString("simSlotFilter", "sim1")
            );
            editor.putString(PaymentNotificationListenerService.KEY_SIM_SLOT_FILTER, simFilter);
        }
        if (call.hasOption("accountLast4")) {
            String last4 = PaymentNotificationListenerService.normalizeAccountLast4(
                call.getString("accountLast4", "")
            );
            editor.putString(PaymentNotificationListenerService.KEY_ACCOUNT_LAST4, last4);
        }

        editor.apply();
        if (PaymentNotificationListenerService.isValidityActiveLocally(prefs)) {
            String prevReader = PaymentNotificationListenerService.getLastReaderEvent(getContext());
            if (prevReader != null && prevReader.startsWith("paused_")) {
                PaymentNotificationListenerService.recordLastReaderEvent(
                    getContext(),
                    PaymentNotificationListenerService.isListenerConnected() ? "connected" : "waiting"
                );
            }
            String prevSms = SmsPaymentBroadcastReceiver.getLastSmsEvent(getContext());
            if (prevSms != null && prevSms.startsWith("paused_")) {
                SmsPaymentBroadcastReceiver.recordLastSmsEvent(getContext(), "waiting");
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void showValidityNotification(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            JSObject ret = new JSObject();
            ret.put("shown", false);
            call.resolve(ret);
            return;
        }

        String title = call.getString("title", "BiAp Sound Validity Reminder");
        String body = call.getString("body", "Your validity is expiring soon. Open BiAp Sound to recharge.");

        if (Build.VERSION.SDK_INT >= 33) {
            int perm = ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS);
            if (perm != PackageManager.PERMISSION_GRANTED) {
                Activity activity = getActivity();
                if (activity != null) {
                    ActivityCompat.requestPermissions(
                        activity,
                        new String[] { Manifest.permission.POST_NOTIFICATIONS },
                        4109
                    );
                }
                JSObject ret = new JSObject();
                ret.put("shown", false);
                ret.put("requestedPermission", true);
                call.resolve(ret);
                return;
            }
        }

        boolean shown = PaymentNotificationListenerService.postValidityReminderNotification(
            ctx.getApplicationContext(),
            title,
            body
        );
        JSObject ret = new JSObject();
        ret.put("shown", shown);
        call.resolve(ret);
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
        Context ctx = getContext();
        Context appCtx = ctx.getApplicationContext();
        SharedPreferences prefs = appCtx.getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );

        boolean hasSmsPerm = isSmsReceivePermissionGranted(ctx);
        boolean allowBankSms = prefs.getBoolean(PaymentNotificationListenerService.KEY_ALLOW_BANK_SMS, true);
        String validityBlockReason = PaymentNotificationListenerService.getValidityBlockReason(prefs);
        int activeSimCount = PaymentNotificationListenerService.getActiveSimCount(appCtx);
        String simSlotFilter = PaymentNotificationListenerService.normalizeSimSlotFilter(
            prefs.getString(PaymentNotificationListenerService.KEY_SIM_SLOT_FILTER, "sim1")
        );
        String accountLast4 = PaymentNotificationListenerService.normalizeAccountLast4(
            prefs.getString(PaymentNotificationListenerService.KEY_ACCOUNT_LAST4, "")
        );
        float minAlertAmount = prefs.getFloat(PaymentNotificationListenerService.KEY_MIN_AMOUNT, 1.0f);

        // Run a realistic Indian Bank credit SMS (with an anti-fraud OTP footer) through the EXACT
        // same PaymentNotificationParser + PaymentVoiceAnnouncer sound engine used by SmsPaymentBroadcastReceiver
        String sampleSender = "AD-HDFCBK-S";
        String sampleSuffix = accountLast4.length() == 4 ? accountLast4 : "4821";
        String sampleBody = "Rs.250.00 credited to A/c XX" + sampleSuffix + " on 01-01-27 by UPI from ANANYA via Google Pay Ref No 436512894501. Never share OTP/PIN.";
        PaymentNotificationParser.ParseOutcome parseOutcome = PaymentNotificationParser.parseWithReason(
            "sms_broadcast",
            sampleSender,
            "",
            sampleBody,
            false,
            true
        );

        PaymentNotificationParser.ParsedPayment sample = parseOutcome.payment;
        if (sample == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("status", "parser_rejected_" + parseOutcome.reason);
            ret.put("requestedLanguage", prefs.getString(PaymentNotificationListenerService.KEY_LANGUAGE, "en-IN"));
            ret.put("resolvedLanguage", "");
            ret.put("usedFallbackEnglish", false);
            ret.put("mediaVolumePercent", PaymentNotificationListenerService.getMediaVolumePercent(appCtx));
            ret.put("phrase", "");
            ret.put("smsPermissionGranted", hasSmsPerm);
            ret.put("allowBankSms", allowBankSms);
            ret.put("validityBlockReason", validityBlockReason != null ? validityBlockReason : "");
            ret.put("parserOk", false);
            ret.put("parserReason", parseOutcome.reason);
            ret.put("lastSmsEvent", SmsPaymentBroadcastReceiver.getLastSmsEvent(appCtx));
            ret.put("lastReaderEvent", PaymentNotificationListenerService.getLastReaderEvent(appCtx));
            ret.put("lastTtsEvent", PaymentVoiceAnnouncer.getLastTtsEvent(appCtx));
            call.resolve(ret);
            return;
        }

        PaymentVoiceAnnouncer.speakDiagnostic(appCtx, sample, result -> {
            JSObject ret = new JSObject();
            ret.put("ok", result.ok);
            ret.put("status", result.status);
            ret.put("requestedLanguage", result.requestedLanguage);
            ret.put("resolvedLanguage", result.resolvedLanguage);
            ret.put("usedFallbackEnglish", result.usedFallbackEnglish);
            ret.put("mediaVolumePercent", result.mediaVolumePercent);
            ret.put("phrase", result.phrase);
            ret.put("smsPermissionGranted", hasSmsPerm);
            ret.put("allowBankSms", allowBankSms);
            ret.put("validityBlockReason", validityBlockReason != null ? validityBlockReason : "");
            ret.put("parserOk", true);
            ret.put("parserReason", parseOutcome.reason);
            ret.put("lastSmsEvent", SmsPaymentBroadcastReceiver.getLastSmsEvent(appCtx));
            ret.put("lastReaderEvent", PaymentNotificationListenerService.getLastReaderEvent(appCtx));
            ret.put("lastTtsEvent", PaymentVoiceAnnouncer.getLastTtsEvent(appCtx));
            ret.put("activeSimCount", activeSimCount);
            ret.put("simSlotFilter", simSlotFilter);
            ret.put("accountLast4", accountLast4);
            ret.put("minAlertAmount", minAlertAmount);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void speakPayment(PluginCall call) {
        Context appCtx = getContext().getApplicationContext();
        SharedPreferences prefs = getContext().getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );

        double amount = readDoubleOption(call, "amount", 0.0d);
        String provider = call.getString("provider", "UPI");
        String payerName = call.getString("payerName", "");
        String language = call.getString(
            "language",
            prefs.getString(PaymentNotificationListenerService.KEY_LANGUAGE, "en-IN")
        );
        float rate = readFloatOption(
            call,
            "voiceRate",
            prefs.getFloat(PaymentNotificationListenerService.KEY_VOICE_RATE, 1.0f)
        );
        float volume = readFloatOption(
            call,
            "voiceVolume",
            prefs.getFloat(PaymentNotificationListenerService.KEY_VOICE_VOLUME, 1.0f)
        );
        boolean announcePayer = Boolean.TRUE.equals(
            call.getBoolean(
                "announcePayer",
                prefs.getBoolean(PaymentNotificationListenerService.KEY_ANNOUNCE_PAYER, true)
            )
        );
        boolean announceMethod = Boolean.TRUE.equals(
            call.getBoolean(
                "announceMethod",
                prefs.getBoolean(PaymentNotificationListenerService.KEY_ANNOUNCE_METHOD, true)
            )
        );
        boolean playChime = Boolean.TRUE.equals(call.getBoolean("playChime", true));

        final String safeLang = language != null ? language : "en-IN";

        PaymentNotificationParser.ParsedPayment payment = new PaymentNotificationParser.ParsedPayment(
            amount,
            provider != null ? provider : "UPI",
            payerName != null ? payerName : "",
            "",
            "upi_app",
            "",
            "in_app_" + System.currentTimeMillis()
        );

        Handler mainHandler = new Handler(Looper.getMainLooper());

        if (testTts != null) {
            try {
                testTts.stop();
                testTts.shutdown();
            } catch (Exception ignored) {
                // Ignore
            }
            testTts = null;
        }

        mainHandler.post(() -> runInAppNativeSpeech(
            appCtx,
            payment,
            safeLang,
            announcePayer,
            announceMethod,
            rate,
            volume,
            playChime,
            mainHandler,
            call,
            null
        ));
    }

    private void runInAppNativeSpeech(
        Context appCtx,
        PaymentNotificationParser.ParsedPayment payment,
        String language,
        boolean announcePayer,
        boolean announceMethod,
        float rate,
        float volume,
        boolean playChime,
        Handler mainHandler,
        PluginCall call,
        String enginePkg
    ) {
        final boolean[] initHandled = new boolean[] { false };
        final Runnable initWatchdog = () -> {
            if (initHandled[0]) return;
            initHandled[0] = true;
            if (testTts != null) {
                try {
                    testTts.shutdown();
                } catch (Exception ignored) {
                    // Ignore
                }
                testTts = null;
            }
            if (enginePkg == null) {
                runInAppNativeSpeech(
                    appCtx,
                    payment,
                    language,
                    announcePayer,
                    announceMethod,
                    rate,
                    volume,
                    playChime,
                    mainHandler,
                    call,
                    "com.google.android.tts"
                );
                return;
            }
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("status", "tts_init_timeout");
            call.resolve(ret);
        };
        mainHandler.postDelayed(initWatchdog, 3_500L);

        TextToSpeech.OnInitListener listener = status -> mainHandler.post(() -> {
            if (initHandled[0]) return;
            initHandled[0] = true;
            mainHandler.removeCallbacks(initWatchdog);

            if (status != TextToSpeech.SUCCESS && enginePkg == null) {
                if (testTts != null) {
                    try {
                        testTts.shutdown();
                    } catch (Exception ignored) {
                        // Ignore
                    }
                    testTts = null;
                }
                runInAppNativeSpeech(
                    appCtx,
                    payment,
                    language,
                    announcePayer,
                    announceMethod,
                    rate,
                    volume,
                    playChime,
                    mainHandler,
                    call,
                    "com.google.android.tts"
                );
                return;
            }

            if (status != TextToSpeech.SUCCESS || testTts == null) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("status", "tts_init_failed_" + status);
                call.resolve(ret);
                return;
            }

            testTts.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            );

            PaymentNotificationListenerService.SpeechPlan plan =
                PaymentNotificationListenerService.prepareLanguageAndPhrase(
                    testTts,
                    payment,
                    language,
                    announcePayer,
                    announceMethod
                );

            if (!plan.hasSupportedLanguage && enginePkg == null) {
                try {
                    testTts.shutdown();
                } catch (Exception ignored) {
                    // Ignore
                }
                testTts = null;
                runInAppNativeSpeech(
                    appCtx,
                    payment,
                    language,
                    announcePayer,
                    announceMethod,
                    rate,
                    volume,
                    playChime,
                    mainHandler,
                    call,
                    "com.google.android.tts"
                );
                return;
            }

            testTts.setSpeechRate(Math.max(0.75f, Math.min(1.35f, rate)));
            Bundle params = new Bundle();
            params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC);
            params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, Math.max(0.2f, Math.min(1.0f, volume)));

            final String utteranceId = "biapsound_inapp_" + System.currentTimeMillis();
            final boolean[] resolved = new boolean[] { false };
            Runnable finishCall = () -> {
                if (!resolved[0]) {
                    resolved[0] = true;
                    JSObject ret = new JSObject();
                    ret.put("ok", plan.hasSupportedLanguage);
                    ret.put("phrase", plan.phrase);
                    ret.put("resolvedLanguage", plan.resolvedLanguage);
                    ret.put("usedFallbackEnglish", plan.usedFallbackEnglish);
                    call.resolve(ret);
                }
            };

            testTts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override
                public void onStart(String id) {
                    // Started
                }

                @Override
                public void onDone(String id) {
                    if (utteranceId.equals(id)) {
                        mainHandler.post(finishCall);
                    }
                }

                @Override
                public void onError(String id) {
                    if (utteranceId.equals(id)) {
                        mainHandler.post(finishCall);
                    }
                }
            });

            if (playChime) {
                PaymentNotificationListenerService.playPaymentChime(mainHandler);
                mainHandler.postDelayed(() -> {
                    if (testTts == null) {
                        finishCall.run();
                        return;
                    }
                    int speakCode = testTts.speak(plan.phrase, TextToSpeech.QUEUE_FLUSH, params, utteranceId);
                    if (speakCode != TextToSpeech.SUCCESS) {
                        finishCall.run();
                    }
                }, 220L);
            } else {
                int speakCode = testTts.speak(plan.phrase, TextToSpeech.QUEUE_FLUSH, params, utteranceId);
                if (speakCode != TextToSpeech.SUCCESS) {
                    mainHandler.post(finishCall);
                    return;
                }
            }

            // Safety timeout in case TTS engine omits onDone callback
            mainHandler.postDelayed(finishCall, 8500L);
        });

        try {
            if (enginePkg != null) {
                testTts = new TextToSpeech(appCtx, listener, enginePkg);
            } else {
                testTts = new TextToSpeech(appCtx, listener);
            }
        } catch (Exception e) {
            if (!initHandled[0]) {
                initHandled[0] = true;
                mainHandler.removeCallbacks(initWatchdog);
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("status", "tts_exception");
                call.resolve(ret);
            }
        }
    }

    @PluginMethod
    public void stopSpeaking(PluginCall call) {
        if (testTts != null) {
            try {
                testTts.stop();
            } catch (Exception ignored) {
                // Ignore
            }
        }
        call.resolve();
    }

    /**
     * Capacitor's PluginCall.getDouble() only handles Double/Float/Integer and silently drops Long
     * (such as 13-digit epoch millisecond timestamps like validUntilMs). Read directly from JSONObject
     * so every JSON numeric representation (Long, Integer, Double, Float, or numeric String) works.
     */
    private static long readLongOption(PluginCall call, String key, long defaultValue) {
        if (call == null || call.getData() == null || !call.getData().has(key) || call.getData().isNull(key)) {
            return defaultValue;
        }
        Object raw = call.getData().opt(key);
        if (raw instanceof Number) {
            double d = ((Number) raw).doubleValue();
            if (Double.isNaN(d) || Double.isInfinite(d)) return defaultValue;
            return ((Number) raw).longValue();
        }
        if (raw instanceof String) {
            String trimmed = ((String) raw).trim();
            if (trimmed.isEmpty()) return defaultValue;
            try {
                return Long.parseLong(trimmed);
            } catch (NumberFormatException ignored) {
                try {
                    double d = Double.parseDouble(trimmed);
                    return (Double.isNaN(d) || Double.isInfinite(d)) ? defaultValue : (long) d;
                } catch (NumberFormatException ignoredAgain) {
                    return defaultValue;
                }
            }
        }
        return defaultValue;
    }

    private static double readDoubleOption(PluginCall call, String key, double defaultValue) {
        if (call == null || call.getData() == null || !call.getData().has(key) || call.getData().isNull(key)) {
            return defaultValue;
        }
        Object raw = call.getData().opt(key);
        if (raw instanceof Number) {
            double d = ((Number) raw).doubleValue();
            return (Double.isNaN(d) || Double.isInfinite(d)) ? defaultValue : d;
        }
        if (raw instanceof String) {
            String trimmed = ((String) raw).trim();
            if (trimmed.isEmpty()) return defaultValue;
            try {
                double d = Double.parseDouble(trimmed);
                return (Double.isNaN(d) || Double.isInfinite(d)) ? defaultValue : d;
            } catch (NumberFormatException ignored) {
                return defaultValue;
            }
        }
        return defaultValue;
    }

    private static float readFloatOption(PluginCall call, String key, float defaultValue) {
        double d = readDoubleOption(call, key, defaultValue);
        return (float) d;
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
