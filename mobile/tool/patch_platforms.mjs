// Adds the permissions JS-Deck needs to the Flutter-generated platform files.
// Run once after `flutter create`:   node tool/patch_platforms.mjs
// Safe to run repeatedly (skips entries that already exist).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function patch(file, fn) {
  const p = path.join(root, file);
  if (!fs.existsSync(p)) {
    console.error(`missing ${file} - run "flutter create . --platforms=android,ios" first`);
    process.exitCode = 1;
    return;
  }
  const before = fs.readFileSync(p, 'utf8');
  const after = fn(before);
  if (after !== before) {
    fs.writeFileSync(p, after);
    console.log(`patched ${file}`);
  } else {
    console.log(`ok      ${file} (already patched)`);
  }
}

// ---- Android ----
const ANDROID_PERMS = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.ACCESS_WIFI_STATE',
  'android.permission.CHANGE_WIFI_MULTICAST_STATE',
  'android.permission.CAMERA',
  'android.permission.VIBRATE', // key taps vibrate directly (see MainActivity.kt)
];
patch('android/app/src/main/AndroidManifest.xml', (xml) => {
  const missing = ANDROID_PERMS.filter((p) => !xml.includes(`"${p}"`));
  if (!missing.length) return xml;
  const lines = missing.map((p) => `    <uses-permission android:name="${p}" />`).join('\n');
  return xml.replace(/(<manifest[^>]*>)/, `$1\n${lines}`);
});

// Landscape only (left/right follow the device and the user's rotation lock).
patch('android/app/src/main/AndroidManifest.xml', (xml) =>
  xml.includes('android:screenOrientation')
    ? xml
    : xml.replace(/(android:name="\.MainActivity")/, '$1\n            android:screenOrientation="userLandscape"'),
);

// ---- iOS ----
const IOS_KEYS = {
  NSLocalNetworkUsageDescription:
    '<string>같은 Wi-Fi에 있는 PC를 찾고 연결하기 위해 로컬 네트워크 접근이 필요합니다.</string>',
  NSBonjourServices: '<array>\n\t\t<string>_jsdeck._tcp</string>\n\t</array>',
  // iPad: always full screen (no split view squeezing the deck into a narrow window).
  UIRequiresFullScreen: '<true/>',
  NSCameraUsageDescription: '<string>PC에 표시된 페어링 QR 코드를 스캔하기 위해 카메라가 필요합니다.</string>',
};
patch('ios/Runner/Info.plist', (plist) => {
  let out = plist;
  for (const [key, value] of Object.entries(IOS_KEYS)) {
    if (out.includes(`<key>${key}</key>`)) continue;
    out = out.replace(/(<dict>)/, `$1\n\t<key>${key}</key>\n\t${value}`);
  }
  // Landscape only, on iPhone and iPad.
  out = out.replace(
    /(<key>UISupportedInterfaceOrientations(?:~ipad)?<\/key>\s*<array>)[\s\S]*?(<\/array>)/g,
    (m, open, close) =>
      open +
      '\n\t\t<string>UIInterfaceOrientationLandscapeLeft</string>\n\t\t<string>UIInterfaceOrientationLandscapeRight</string>\n\t' +
      close,
  );
  return out;
});
