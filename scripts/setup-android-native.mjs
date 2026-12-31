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

if (!manifest.includes('android.intent.action.TTS_SERVICE')) {
  const ttsQueryBlock = `
    <queries>
        <intent>
            <action android:name="android.intent.action.TTS_SERVICE" />
        </intent>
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

fs.writeFileSync(manifestPath, manifest, 'utf8');
console.log('Patched AndroidManifest.xml with PaymentNotificationListenerService and TTS queries.');
