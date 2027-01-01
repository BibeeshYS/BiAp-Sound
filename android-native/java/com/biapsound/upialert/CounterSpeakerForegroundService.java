package com.biapsound.upialert;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import androidx.core.app.NotificationCompat;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Persistent foreground service that keeps linked Counter Phone speakers alive
 * when the Android screen is locked or the app is in the background.
 *
 * While the app is visible in the foreground, WebView's live Firestore listener
 * handles announcements and this service stays idle (zero extra Firestore reads).
 * As soon as the app is minimized or the phone is locked, this service wakes up
 * and polls the paired shop's Firestore payments via REST using the signed-in
 * Firebase Auth tokens (auto-refreshing via securetoken.googleapis.com).
 *
 * Strictly read-only: never writes payments or reads SMS/UPI apps on the counter phone.
 */
public class CounterSpeakerForegroundService extends Service {

    public static final String ACTION_START = "com.biapsound.upialert.COUNTER_SERVICE_START";
    public static final String ACTION_STOP = "com.biapsound.upialert.COUNTER_SERVICE_STOP";

    public static final String KEY_COUNTER_ACTIVE = "counterServiceActive";
    public static final String KEY_COUNTER_MERCHANT_ID = "counterMerchantId";
    public static final String KEY_COUNTER_SHOP_NAME = "counterShopName";
    public static final String KEY_COUNTER_ID_TOKEN = "counterIdToken";
    public static final String KEY_COUNTER_REFRESH_TOKEN = "counterRefreshToken";
    public static final String KEY_COUNTER_TOKEN_EXPIRY_MS = "counterTokenExpiryMs";
    public static final String KEY_COUNTER_API_KEY = "counterFirebaseApiKey";
    public static final String KEY_COUNTER_PROJECT_ID = "counterFirebaseProjectId";
    public static final String KEY_COUNTER_DATABASE_ID = "counterFirestoreDatabaseId";
    public static final String KEY_COUNTER_PREPAID_ENFORCED = "counterPrepaidEnforced";
    public static final String KEY_COUNTER_VALID_UNTIL_MS = "counterValidUntilMs";
    public static final String KEY_COUNTER_MIN_AMOUNT = "counterMinAlertAmount";

    private static final String CHANNEL_ID = "biapsound_counter_speaker";
    private static final int NOTIFICATION_ID = 4210;
    private static final long POLL_INTERVAL_SECONDS = 4L;
    private static final long COUNTER_STATE_REFRESH_EVERY_POLLS = 8L;
    private static final long TOKEN_REFRESH_SKEW_MS = 120_000L;
    private static final long DEDUP_AMOUNT_WINDOW_MS = 20_000L;
    private static final int MAX_SEEN_IDS = 500;
    private static final int HTTP_TIMEOUT_MS = 8_000;

    private static volatile boolean serviceRunning = false;
    private static volatile boolean seeded = false;
    private static volatile CounterSpeakerForegroundService activeService = null;

    private static final Set<String> seenPaymentIds = Collections.synchronizedSet(new LinkedHashSet<>());
    private static final Set<String> spokenWhileLockedIds = Collections.synchronizedSet(new LinkedHashSet<>());
    private static final Map<Double, SpokenEntry> recentSpokenAmounts = new HashMap<>();

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private ScheduledExecutorService executor;
    private long pollTickCount = 0L;
    private int consecutiveErrors = 0;
    private long nextAllowedPollMs = 0L;

    private static final class SpokenEntry {
        final long ts;
        final String ref;

        SpokenEntry(long ts, String ref) {
            this.ts = ts;
            this.ref = ref;
        }
    }

    private static final class CounterPaymentItem {
        final String id;
        final double amount;
        final String provider;
        final String payerName;
        final String referenceId;
        final String status;
        final boolean announced;
        final long createdAtMs;

        CounterPaymentItem(
            String id,
            double amount,
            String provider,
            String payerName,
            String referenceId,
            String status,
            boolean announced,
            long createdAtMs
        ) {
            this.id = id;
            this.amount = amount;
            this.provider = provider;
            this.payerName = payerName;
            this.referenceId = referenceId;
            this.status = status;
            this.announced = announced;
            this.createdAtMs = createdAtMs;
        }
    }

    public static boolean isRunning() {
        return serviceRunning;
    }

    public static void seedSeenIds(Collection<String> ids, boolean markSeeded) {
        if (ids == null) return;
        synchronized (seenPaymentIds) {
            for (String id : ids) {
                if (id != null && !id.trim().isEmpty()) {
                    seenPaymentIds.add(id.trim());
                }
            }
            trimSetIfNeeded(seenPaymentIds, MAX_SEEN_IDS);
            if (markSeeded) {
                seeded = true;
            }
        }
    }

    public static List<String> drainSpokenWhileLockedIds() {
        List<String> out = new ArrayList<>();
        synchronized (spokenWhileLockedIds) {
            out.addAll(spokenWhileLockedIds);
            spokenWhileLockedIds.clear();
        }
        return out;
    }

    public static void clearSessionState() {
        seenPaymentIds.clear();
        spokenWhileLockedIds.clear();
        synchronized (recentSpokenAmounts) {
            recentSpokenAmounts.clear();
        }
        seeded = false;
    }

    public static void clearStoredCredentials(SharedPreferences prefs) {
        if (prefs == null) return;
        prefs.edit()
            .putBoolean(KEY_COUNTER_ACTIVE, false)
            .remove(KEY_COUNTER_MERCHANT_ID)
            .remove(KEY_COUNTER_SHOP_NAME)
            .remove(KEY_COUNTER_ID_TOKEN)
            .remove(KEY_COUNTER_REFRESH_TOKEN)
            .remove(KEY_COUNTER_TOKEN_EXPIRY_MS)
            .apply();
    }

    public static void triggerImmediatePoll() {
        CounterSpeakerForegroundService svc = activeService;
        if (svc == null || svc.executor == null || svc.executor.isShutdown()) return;
        svc.nextAllowedPollMs = 0L;
        try {
            svc.executor.execute(svc::pollOnceSafely);
        } catch (Exception ignored) {
            // Executor already shutting down
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        activeService = this;
        serviceRunning = true;
        createNotificationChannel();
        acquireLocks();
        startPollLoop();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        SharedPreferences prefs = getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        boolean active = prefs.getBoolean(KEY_COUNTER_ACTIVE, false);
        String merchantId = prefs.getString(KEY_COUNTER_MERCHANT_ID, "");
        String shopName = prefs.getString(KEY_COUNTER_SHOP_NAME, "BiAp Sound Counter");

        // Always satisfy Android 12+ foreground service start requirement before any stopSelf()
        Notification notification = buildForegroundNotification(shopName);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            );
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }

        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopSelfCleanly(false);
            return START_NOT_STICKY;
        }

        if (!active || merchantId == null || merchantId.trim().isEmpty()) {
            stopSelfCleanly(false);
            return START_NOT_STICKY;
        }

        if (!PaymentAlertPlugin.isAppInForeground()) {
            triggerImmediatePoll();
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        serviceRunning = false;
        if (activeService == this) {
            activeService = null;
        }
        if (executor != null) {
            executor.shutdownNow();
            executor = null;
        }
        releaseLocks();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void stopSelfCleanly(boolean clearCreds) {
        if (clearCreds) {
            SharedPreferences prefs = getSharedPreferences(
                PaymentNotificationListenerService.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            clearStoredCredentials(prefs);
            clearSessionState();
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            @SuppressWarnings("deprecation")
            boolean remove = true;
            stopForeground(remove);
        }
        stopSelf();
    }

    private void startPollLoop() {
        if (executor != null && !executor.isShutdown()) return;
        executor = Executors.newSingleThreadScheduledExecutor();
        executor.scheduleWithFixedDelay(
            this::pollOnceSafely,
            1L,
            POLL_INTERVAL_SECONDS,
            TimeUnit.SECONDS
        );
    }

    private void acquireLocks() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && wakeLock == null) {
                wakeLock = pm.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    "BiApSound:CounterSpeakerWakeLock"
                );
                wakeLock.setReferenceCounted(false);
                wakeLock.acquire();
            }
        } catch (Exception ignored) {
            // Best-effort partial wake lock
        }

        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null && wifiLock == null) {
                int mode;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    mode = WifiManager.WIFI_MODE_FULL_LOW_LATENCY;
                } else {
                    @SuppressWarnings("deprecation")
                    int legacyMode = WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                    mode = legacyMode;
                }
                wifiLock = wm.createWifiLock(mode, "BiApSound:CounterSpeakerWifiLock");
                wifiLock.setReferenceCounted(false);
                wifiLock.acquire();
            }
        } catch (Exception ignored) {
            // Best-effort Wi-Fi lock
        }
    }

    private void releaseLocks() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {
            // Ignore release error
        }
        wakeLock = null;

        try {
            if (wifiLock != null && wifiLock.isHeld()) {
                wifiLock.release();
            }
        } catch (Exception ignored) {
            // Ignore release error
        }
        wifiLock = null;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel existing = nm.getNotificationChannel(CHANNEL_ID);
        if (existing != null) return;

        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "Counter Speaker Background Alerts",
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("Keeps BiAp Sound counter phone speaking incoming UPI payments while locked.");
        channel.setShowBadge(false);
        channel.setSound(null, null);
        channel.enableVibration(false);
        nm.createNotificationChannel(channel);
    }

    private Notification buildForegroundNotification(String shopName) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, openIntent, pendingFlags);

        String title = (shopName != null && !shopName.trim().isEmpty())
            ? shopName.trim() + " · Counter Speaker Active"
            : "BiAp Sound Counter Speaker Active";

        int iconRes = getApplicationInfo().icon;
        if (iconRes == 0) {
            iconRes = android.R.drawable.ic_lock_silent_mode_off;
        }

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(iconRes)
            .setContentTitle(title)
            .setContentText("Listening for UPI payments even when the phone is locked")
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(contentIntent)
            .build();
    }

    private void pollOnceSafely() {
        try {
            pollOnce();
        } catch (Exception ignored) {
            recordErrorBackoff();
        }
    }

    private void recordErrorBackoff() {
        consecutiveErrors = Math.min(consecutiveErrors + 1, 5);
        long delayMs = Math.min(30_000L, 4_000L * (1L << Math.min(consecutiveErrors - 1, 3)));
        nextAllowedPollMs = System.currentTimeMillis() + delayMs;
    }

    private void pollOnce() throws Exception {
        long now = System.currentTimeMillis();
        if (now < nextAllowedPollMs) return;

        SharedPreferences prefs = getSharedPreferences(
            PaymentNotificationListenerService.PREFS_NAME,
            Context.MODE_PRIVATE
        );

        boolean active = prefs.getBoolean(KEY_COUNTER_ACTIVE, false);
        String merchantId = prefs.getString(KEY_COUNTER_MERCHANT_ID, "");
        if (!active || merchantId == null || merchantId.trim().isEmpty()) {
            stopSelfCleanly(false);
            return;
        }

        // Only poll Firestore while app is backgrounded/locked — avoids extra reads & double speech
        if (PaymentAlertPlugin.isAppInForeground()) {
            return;
        }

        boolean prepaidEnforced = prefs.getBoolean(KEY_COUNTER_PREPAID_ENFORCED, false);
        long validUntilMs = prefs.getLong(KEY_COUNTER_VALID_UNTIL_MS, 0L);
        if (prepaidEnforced && validUntilMs <= now) {
            stopSelfCleanly(true);
            return;
        }

        String apiKey = prefs.getString(KEY_COUNTER_API_KEY, "");
        String projectId = prefs.getString(KEY_COUNTER_PROJECT_ID, "");
        String databaseId = prefs.getString(KEY_COUNTER_DATABASE_ID, "");
        if (isBlank(apiKey) || isBlank(projectId) || isBlank(databaseId)) {
            return;
        }

        String idToken = getValidIdToken(prefs, apiKey, false);
        if (isBlank(idToken)) {
            recordErrorBackoff();
            return;
        }

        // Periodically re-check counterState/live so plan expiry or revocation stops alerts cleanly
        if (pollTickCount % COUNTER_STATE_REFRESH_EVERY_POLLS == 0L) {
            int stateCode = refreshCounterState(prefs, projectId, databaseId, merchantId, idToken);
            if (stateCode == 401) {
                idToken = getValidIdToken(prefs, apiKey, true);
                if (!isBlank(idToken)) {
                    stateCode = refreshCounterState(prefs, projectId, databaseId, merchantId, idToken);
                }
            }
            if (stateCode == 403) {
                stopSelfCleanly(true);
                return;
            }
            if (prepaidEnforced && prefs.getLong(KEY_COUNTER_VALID_UNTIL_MS, 0L) <= System.currentTimeMillis()) {
                stopSelfCleanly(true);
                return;
            }
        }
        pollTickCount++;

        int queryCode = queryAndAnnouncePayments(prefs, projectId, databaseId, merchantId, idToken);
        if (queryCode == 401) {
            idToken = getValidIdToken(prefs, apiKey, true);
            if (!isBlank(idToken)) {
                queryCode = queryAndAnnouncePayments(prefs, projectId, databaseId, merchantId, idToken);
            }
        }

        if (queryCode == 403) {
            // Revoked counter device — shut down cleanly
            stopSelfCleanly(true);
            return;
        }

        if (queryCode >= 200 && queryCode < 300) {
            consecutiveErrors = 0;
            nextAllowedPollMs = 0L;
        } else {
            recordErrorBackoff();
        }
    }

    private String getValidIdToken(SharedPreferences prefs, String apiKey, boolean forceRefresh) {
        String idToken = prefs.getString(KEY_COUNTER_ID_TOKEN, "");
        long expiryMs = prefs.getLong(KEY_COUNTER_TOKEN_EXPIRY_MS, 0L);
        long now = System.currentTimeMillis();

        if (!forceRefresh && !isBlank(idToken) && expiryMs > (now + TOKEN_REFRESH_SKEW_MS)) {
            return idToken;
        }

        String refreshToken = prefs.getString(KEY_COUNTER_REFRESH_TOKEN, "");
        if (isBlank(refreshToken)) {
            return forceRefresh ? "" : idToken;
        }

        HttpURLConnection conn = null;
        try {
            URL url = new URL(
                "https://securetoken.googleapis.com/v1/token?key=" +
                    URLEncoder.encode(apiKey, "UTF-8")
            );
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(HTTP_TIMEOUT_MS);
            conn.setReadTimeout(HTTP_TIMEOUT_MS);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");

            String body = "grant_type=refresh_token&refresh_token=" +
                URLEncoder.encode(refreshToken, "UTF-8");
            byte[] payload = body.getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload);
            }

            int code = conn.getResponseCode();
            if (code == 400 || code == 401 || code == 403) {
                // Refresh token revoked/expired
                return "";
            }
            if (code < 200 || code >= 300) {
                return forceRefresh ? "" : idToken;
            }

            String response = readStream(conn.getInputStream());
            JSONObject json = new JSONObject(response);
            String newIdToken = json.optString("id_token", "");
            String newRefreshToken = json.optString("refresh_token", refreshToken);
            long expiresInSec = json.optLong("expires_in", 3600L);
            if (!isBlank(newIdToken)) {
                long nextExpiryMs = System.currentTimeMillis() + Math.max(60L, expiresInSec) * 1000L;
                prefs.edit()
                    .putString(KEY_COUNTER_ID_TOKEN, newIdToken)
                    .putString(KEY_COUNTER_REFRESH_TOKEN, newRefreshToken)
                    .putLong(KEY_COUNTER_TOKEN_EXPIRY_MS, nextExpiryMs)
                    .apply();
                return newIdToken;
            }
        } catch (Exception ignored) {
            return forceRefresh ? "" : idToken;
        } finally {
            if (conn != null) conn.disconnect();
        }
        return idToken;
    }

    private int refreshCounterState(
        SharedPreferences prefs,
        String projectId,
        String databaseId,
        String merchantId,
        String idToken
    ) {
        HttpURLConnection conn = null;
        try {
            String endpoint = String.format(
                Locale.US,
                "https://firestore.googleapis.com/v1/projects/%s/databases/%s/documents/merchants/%s/counterState/live",
                URLEncoder.encode(projectId, "UTF-8"),
                URLEncoder.encode(databaseId, "UTF-8"),
                URLEncoder.encode(merchantId, "UTF-8")
            );
            conn = (HttpURLConnection) new URL(endpoint).openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(HTTP_TIMEOUT_MS);
            conn.setReadTimeout(HTTP_TIMEOUT_MS);
            conn.setRequestProperty("Authorization", "Bearer " + idToken);

            int code = conn.getResponseCode();
            if (code >= 200 && code < 300) {
                String body = readStream(conn.getInputStream());
                JSONObject doc = new JSONObject(body);
                JSONObject fields = doc.optJSONObject("fields");
                if (fields != null) {
                    long validUntilMs = readLongField(fields, "subscriptionValidUntilMs", -1L);
                    if (validUntilMs >= 0L) {
                        prefs.edit().putLong(KEY_COUNTER_VALID_UNTIL_MS, validUntilMs).apply();
                    }
                }
            }
            return code;
        } catch (Exception ignored) {
            return -1;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private int queryAndAnnouncePayments(
        SharedPreferences prefs,
        String projectId,
        String databaseId,
        String merchantId,
        String idToken
    ) throws Exception {
        String endpoint = String.format(
            Locale.US,
            "https://firestore.googleapis.com/v1/projects/%s/databases/%s/documents/merchants/%s:runQuery",
            URLEncoder.encode(projectId, "UTF-8"),
            URLEncoder.encode(databaseId, "UTF-8"),
            URLEncoder.encode(merchantId, "UTF-8")
        );

        // Matches subscribeToPayments() exactly: where ownerId == merchantId, limit 150 (no composite index needed)
        JSONObject queryBody = new JSONObject()
            .put("structuredQuery", new JSONObject()
                .put("from", new JSONArray().put(new JSONObject().put("collectionId", "payments")))
                .put("where", new JSONObject()
                    .put("fieldFilter", new JSONObject()
                        .put("field", new JSONObject().put("fieldPath", "ownerId"))
                        .put("op", "EQUAL")
                        .put("value", new JSONObject().put("stringValue", merchantId))
                    )
                )
                .put("limit", 150)
            );

        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(endpoint).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(HTTP_TIMEOUT_MS);
            conn.setReadTimeout(HTTP_TIMEOUT_MS);
            conn.setDoOutput(true);
            conn.setRequestProperty("Authorization", "Bearer " + idToken);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");

            byte[] payload = queryBody.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload);
            }

            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                return code;
            }

            String response = readStream(conn.getInputStream());
            JSONArray rows = new JSONArray(response);
            List<CounterPaymentItem> items = new ArrayList<>();

            for (int i = 0; i < rows.length(); i++) {
                JSONObject row = rows.optJSONObject(i);
                if (row == null) continue;
                JSONObject doc = row.optJSONObject("document");
                if (doc == null) continue;
                CounterPaymentItem item = parsePaymentDocument(doc);
                if (item != null) {
                    items.add(item);
                }
            }

            if (!seeded) {
                synchronized (seenPaymentIds) {
                    for (CounterPaymentItem item : items) {
                        seenPaymentIds.add(item.id);
                    }
                    trimSetIfNeeded(seenPaymentIds, MAX_SEEN_IDS);
                    seeded = true;
                }
                return code;
            }

            float minAlertAmount = prefs.getFloat(KEY_COUNTER_MIN_AMOUNT, 0f);
            List<CounterPaymentItem> toAnnounce = new ArrayList<>();

            for (CounterPaymentItem item : items) {
                boolean newlySeen;
                synchronized (seenPaymentIds) {
                    newlySeen = seenPaymentIds.add(item.id);
                    trimSetIfNeeded(seenPaymentIds, MAX_SEEN_IDS);
                }
                if (!newlySeen) continue;
                if (!"received".equalsIgnoreCase(item.status)) continue;
                if (item.announced) continue;
                if (item.amount <= 0 || item.amount < minAlertAmount) continue;
                toAnnounce.add(item);
            }

            Collections.sort(toAnnounce, Comparator.comparingLong(a -> a.createdAtMs));

            for (CounterPaymentItem item : toAnnounce) {
                if (!shouldSpeakAmountAndRef(item.amount, item.referenceId)) {
                    continue;
                }
                spokenWhileLockedIds.add(item.id);
                trimSetIfNeeded(spokenWhileLockedIds, 200);

                PaymentNotificationParser.ParsedPayment parsed =
                    new PaymentNotificationParser.ParsedPayment(
                        item.amount,
                        isBlank(item.provider) ? "UPI" : item.provider,
                        item.payerName != null ? item.payerName : "",
                        item.referenceId != null ? item.referenceId : "",
                        "upi_app",
                        "",
                        "counter_" + item.id
                    );

                PaymentVoiceAnnouncer.announceCounterPayment(
                    getApplicationContext(),
                    parsed,
                    item.createdAtMs > 0 ? item.createdAtMs : System.currentTimeMillis()
                );
            }

            return code;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static boolean shouldSpeakAmountAndRef(double amount, String referenceId) {
        long now = System.currentTimeMillis();
        String incomingRef = referenceId != null ? referenceId.trim().toUpperCase(Locale.US) : "";
        boolean incomingIsRealUtr = !incomingRef.isEmpty() && !incomingRef.startsWith("AUTO");

        synchronized (recentSpokenAmounts) {
            Iterator<Map.Entry<Double, SpokenEntry>> it = recentSpokenAmounts.entrySet().iterator();
            while (it.hasNext()) {
                if (now - it.next().getValue().ts > DEDUP_AMOUNT_WINDOW_MS) {
                    it.remove();
                }
            }

            SpokenEntry prev = recentSpokenAmounts.get(amount);
            if (prev != null && (now - prev.ts) < DEDUP_AMOUNT_WINDOW_MS) {
                boolean prevIsRealUtr = !prev.ref.isEmpty() && !prev.ref.startsWith("AUTO");
                boolean isDistinctRealPayment =
                    incomingIsRealUtr && prevIsRealUtr && !incomingRef.equals(prev.ref);
                if (!isDistinctRealPayment) {
                    return false;
                }
            }

            recentSpokenAmounts.put(amount, new SpokenEntry(now, incomingRef));
            return true;
        }
    }

    private static CounterPaymentItem parsePaymentDocument(JSONObject doc) {
        String name = doc.optString("name", "");
        int lastSlash = name.lastIndexOf('/');
        String id = lastSlash >= 0 ? name.substring(lastSlash + 1) : name;
        if (isBlank(id)) return null;

        JSONObject fields = doc.optJSONObject("fields");
        if (fields == null) return null;

        double amount = readDoubleField(fields, "amount", 0.0d);
        String provider = readStringField(fields, "provider", "UPI");
        String payerName = readStringField(fields, "payerName", "");
        String referenceId = readStringField(fields, "referenceId", "");
        String status = readStringField(fields, "status", "received");
        boolean announced = readBooleanField(fields, "announced", false);
        long createdAtMs = readTimestampField(fields, "createdAt");
        if (createdAtMs <= 0L) {
            createdAtMs = parseIsoTimestamp(doc.optString("createTime", ""));
        }

        return new CounterPaymentItem(
            id,
            amount,
            provider,
            payerName,
            referenceId,
            status,
            announced,
            createdAtMs
        );
    }

    private static String readStringField(JSONObject fields, String key, String fallback) {
        JSONObject f = fields.optJSONObject(key);
        if (f == null) return fallback;
        return f.has("stringValue") ? f.optString("stringValue", fallback) : fallback;
    }

    private static boolean readBooleanField(JSONObject fields, String key, boolean fallback) {
        JSONObject f = fields.optJSONObject(key);
        if (f == null) return fallback;
        return f.has("booleanValue") ? f.optBoolean("booleanValue", fallback) : fallback;
    }

    private static double readDoubleField(JSONObject fields, String key, double fallback) {
        JSONObject f = fields.optJSONObject(key);
        if (f == null) return fallback;
        if (f.has("doubleValue")) return f.optDouble("doubleValue", fallback);
        if (f.has("integerValue")) {
            try {
                return Double.parseDouble(f.optString("integerValue", "0"));
            } catch (NumberFormatException ignored) {
                return fallback;
            }
        }
        return fallback;
    }

    private static long readLongField(JSONObject fields, String key, long fallback) {
        JSONObject f = fields.optJSONObject(key);
        if (f == null) return fallback;
        if (f.has("integerValue")) {
            try {
                return Long.parseLong(f.optString("integerValue", "0"));
            } catch (NumberFormatException ignored) {
                return fallback;
            }
        }
        if (f.has("doubleValue")) {
            return (long) f.optDouble("doubleValue", fallback);
        }
        return fallback;
    }

    private static long readTimestampField(JSONObject fields, String key) {
        JSONObject f = fields.optJSONObject(key);
        if (f == null) return 0L;
        String iso = f.optString("timestampValue", "");
        return parseIsoTimestamp(iso);
    }

    private static long parseIsoTimestamp(String iso) {
        if (isBlank(iso)) return 0L;
        try {
            // Strip fractional digits beyond milliseconds for SimpleDateFormat compatibility
            String normalized = iso.replaceAll("\\.(\\d{3})\\d*Z$", ".$1Z");
            String pattern = normalized.contains(".")
                ? "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'"
                : "yyyy-MM-dd'T'HH:mm:ss'Z'";
            SimpleDateFormat sdf = new SimpleDateFormat(pattern, Locale.US);
            sdf.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date parsed = sdf.parse(normalized);
            return parsed != null ? parsed.getTime() : 0L;
        } catch (Exception ignored) {
            return 0L;
        }
    }

    private static String readStream(InputStream is) throws Exception {
        if (is == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line);
            }
        }
        return sb.toString();
    }

    private static void trimSetIfNeeded(Set<String> set, int maxSize) {
        if (set.size() <= maxSize) return;
        Iterator<String> it = set.iterator();
        int toRemove = set.size() - maxSize;
        while (toRemove > 0 && it.hasNext()) {
            it.next();
            it.remove();
            toRemove--;
        }
    }

    private static boolean isBlank(String s) {
        return s == null || s.trim().isEmpty();
    }
}
