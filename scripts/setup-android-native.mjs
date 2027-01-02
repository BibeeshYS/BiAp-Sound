import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const androidMainDir = path.join(root, 'android', 'app', 'src', 'main');
const targetJavaDir = path.join(androidMainDir, 'java', 'com', 'biapsound', 'upialert');
const sourceJavaDir = path.join(root, 'android-native', 'java', 'com', 'biapsound', 'upialert');
const manifestPath = path.join(androidMainDir, 'AndroidManifest.xml');

if (!fs.existsSync(androidMainDir)) {
  console.error('Android project not found at android/app/src/main. Run "npx cap add android" first.');
  process.exit(1);
}

// 1. Copy native Java classes (NotificationListenerService, Parser, Capacitor Plugin, MainActivity)
fs.mkdirSync(targetJavaDir, { recursive: true });
for (const file of fs.readdirSync(sourceJavaDir)) {
  if (!file.endsWith('.java')) continue;
  fs.copyFileSync(path.join(sourceJavaDir, file), path.join(targetJavaDir, file));
  console.log(`Installed native Android source: ${file}`);
}

// 2. Patch AndroidManifest.xml with NotificationListenerService & Android 11+ TTS query
if (!fs.existsSync(manifestPath)) {
  console.error(`AndroidManifest.xml not found at ${manifestPath}`);
  process.exit(1);
}

let manifest = fs.readFileSync(manifestPath, 'utf8');

if (!manifest.includes('android.permission.WAKE_LOCK')) {
  if (/<uses-permission android:name="android\.permission\.INTERNET"\s*\/>/.test(manifest)) {
    manifest = manifest.replace(
      /<uses-permission android:name="android\.permission\.INTERNET"\s*\/>/,
      `<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.WAKE_LOCK" />`
    );
  } else {
    manifest = manifest.replace(
      /<application\b/,
      `    <uses-permission android:name="android.permission.WAKE_LOCK" />\n\n    <application`
    );
  }
}

if (!manifest.includes('android.permission.RECEIVE_SMS')) {
  const smsPermBlock = `<uses-permission android:name="android.permission.RECEIVE_SMS" />\n    <uses-permission android:name="android.permission.READ_SMS" />\n    <uses-feature android:name="android.hardware.telephony" android:required="false" />`;
  if (/<uses-permission android:name="android\.permission\.INTERNET"\s*\/>/.test(manifest)) {
    manifest = manifest.replace(
      /<uses-permission android:name="android\.permission\.INTERNET"\s*\/>/,
      `<uses-permission android:name="android.permission.INTERNET" />\n    ${smsPermBlock}`
    );
  } else {
    manifest = manifest.replace(
      /<application\b/,
      `    ${smsPermBlock}\n\n    <application`
    );
  }
} else if (!manifest.includes('android.permission.READ_SMS')) {
  manifest = manifest.replace(
    /<uses-permission android:name="android\.permission\.RECEIVE_SMS"\s*\/>/,
    `<uses-permission android:name="android.permission.RECEIVE_SMS" />\n    <uses-permission android:name="android.permission.READ_SMS" />`
  );
}

if (!manifest.includes('android.permission.POST_NOTIFICATIONS')) {
  if (/<uses-permission android:name="android\.permission\.INTERNET"\s*\/>/.test(manifest)) {
    manifest = manifest.replace(
      /<uses-permission android:name="android\.permission\.INTERNET"\s*\/>/,
      `<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />`
    );
  } else {
    manifest = manifest.replace(
      /<application\b/,
      `    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />\n\n    <application`
    );
  }
}

if (!manifest.includes('android.permission.FOREGROUND_SERVICE')) {
  const fgsBlock = `<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />\n    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK" />`;
  if (/<uses-permission android:name="android\.permission\.WAKE_LOCK"\s*\/>/.test(manifest)) {
    manifest = manifest.replace(
      /<uses-permission android:name="android\.permission\.WAKE_LOCK"\s*\/>/,
      `<uses-permission android:name="android.permission.WAKE_LOCK" />\n    ${fgsBlock}`
    );
  } else {
    manifest = manifest.replace(/<application\b/, `    ${fgsBlock}\n\n    <application`);
  }
} else if (!manifest.includes('android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK')) {
  manifest = manifest.replace(
    /<uses-permission android:name="android\.permission\.FOREGROUND_SERVICE"\s*\/>/,
    `<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />\n    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK" />`
  );
}

for (const perm of [
  'android.permission.READ_PHONE_STATE',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
  'android.permission.ACCESS_WIFI_STATE',
  'android.permission.ACCESS_NETWORK_STATE',
]) {
  if (!manifest.includes(perm)) {
    if (/<uses-permission android:name="android\.permission\.INTERNET"\s*\/>/.test(manifest)) {
      manifest = manifest.replace(
        /<uses-permission android:name="android\.permission\.INTERNET"\s*\/>/,
        `<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="${perm}" />`
      );
    } else {
      manifest = manifest.replace(
        /<application\b/,
        `    <uses-permission android:name="${perm}" />\n\n    <application`
      );
    }
  }
}

if (!manifest.includes('android.intent.action.TTS_SERVICE')) {
  const ttsQueryBlock = `
    <queries>
        <intent>
            <action android:name="android.intent.action.TTS_SERVICE" />
        </intent>
        <package android:name="com.google.android.tts" />
    </queries>
`;
  manifest = manifest.replace(/<\/manifest>/, `${ttsQueryBlock}</manifest>`);
}

if (!manifest.includes('PaymentNotificationListenerService')) {
  const serviceBlock = `
        <service
            android:name=".PaymentNotificationListenerService"
            android:label="BiAp Sound Payment Alerts"
            android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE"
            android:exported="true">
            <intent-filter>
                <action android:name="android.service.notification.NotificationListenerService" />
            </intent-filter>
        </service>
`;
  manifest = manifest.replace(/<\/application>/, `${serviceBlock}    </application>`);
}

if (!manifest.includes('CounterSpeakerForegroundService')) {
  const counterServiceBlock = `
        <service
            android:name=".CounterSpeakerForegroundService"
            android:foregroundServiceType="mediaPlayback"
            android:exported="false" />
`;
  manifest = manifest.replace(/<\/application>/, `${counterServiceBlock}    </application>`);
}

if (!manifest.includes('SmsPaymentBroadcastReceiver')) {
  const smsReceiverBlock = `
        <receiver
            android:name=".SmsPaymentBroadcastReceiver"
            android:permission="android.permission.BROADCAST_SMS"
            android:exported="true">
            <intent-filter android:priority="999">
                <action android:name="android.provider.Telephony.SMS_RECEIVED" />
            </intent-filter>
        </receiver>
`;
  manifest = manifest.replace(/<\/application>/, `${smsReceiverBlock}    </application>`);
}

if (!manifest.includes('android:scheme="biapsound"')) {
  const deepLinkFilter = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="biapsound" android:host="auth-callback" />
            </intent-filter>
`;
  manifest = manifest.replace(/<\/activity>/, `${deepLinkFilter}        </activity>`);
}

fs.writeFileSync(manifestPath, manifest, 'utf8');
console.log('Patched AndroidManifest.xml with PaymentNotificationListenerService, CounterSpeakerForegroundService, SmsPaymentBroadcastReceiver, TTS queries, battery/foreground permissions, and auth deep link.');

// 3. Add Google Play Services Auth dependency & sync versionCode/versionName from app-version.json
const buildGradlePath = path.join(root, 'android', 'app', 'build.gradle');
const appVersionPath = path.join(root, 'app-version.json');
if (fs.existsSync(buildGradlePath)) {
  let gradle = fs.readFileSync(buildGradlePath, 'utf8');
  let gradleChanged = false;

  if (!gradle.includes('play-services-auth')) {
    gradle = gradle.replace(
      /dependencies\s*\{/,
      `dependencies {\n    implementation "com.google.android.gms:play-services-auth:21.3.0"`
    );
    gradleChanged = true;
    console.log('Added com.google.android.gms:play-services-auth:21.3.0 to android/app/build.gradle.');
  }

  if (fs.existsSync(appVersionPath)) {
    try {
      const versionMeta = JSON.parse(fs.readFileSync(appVersionPath, 'utf8'));
      const vCode = Math.max(1, Math.floor(Number(versionMeta.versionCode) || 1));
      const vName = String(versionMeta.versionName || '1.0.0').replace(/"/g, '').trim() || '1.0.0';

      const nextGradle = gradle
        .replace(/versionCode\s+\d+/, `versionCode ${vCode}`)
        .replace(/versionName\s+"[^"]*"/, `versionName "${vName}"`);

      if (nextGradle !== gradle) {
        gradle = nextGradle;
        gradleChanged = true;
      }
      console.log(`Synced Android build version: versionCode=${vCode}, versionName="${vName}"`);
    } catch (err) {
      console.warn('Warning: could not parse app-version.json:', err);
    }
  }

  if (gradleChanged) {
    fs.writeFileSync(buildGradlePath, gradle, 'utf8');
  }
}

// 4. Replace default Capacitor launcher icons with BiAp Sound logo
const sourceResDir = path.join(root, 'android-native', 'res');
const targetResDir = path.join(androidMainDir, 'res');
if (fs.existsSync(sourceResDir)) {
  for (const entry of fs.readdirSync(sourceResDir)) {
    const srcFolder = path.join(sourceResDir, entry);
    const dstFolder = path.join(targetResDir, entry);
    if (fs.statSync(srcFolder).isDirectory()) {
      fs.mkdirSync(dstFolder, { recursive: true });
      for (const file of fs.readdirSync(srcFolder)) {
        fs.copyFileSync(path.join(srcFolder, file), path.join(dstFolder, file));
      }
    }
  }
  const icBgPath = path.join(targetResDir, 'values', 'ic_launcher_background.xml');
  fs.mkdirSync(path.dirname(icBgPath), { recursive: true });
  fs.writeFileSync(
    icBgPath,
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0F172A</color>\n</resources>\n`,
    'utf8'
  );
  console.log('Installed BiAp Sound launcher icons into android/app/src/main/res.');
}
