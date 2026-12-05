# Android notes (owned by 🤖 Android)

Capacitor 8 app. Package `com.dhananjaytech.pdfchef`, Java namespace `com.dhananjaytech.zenpdf_allpdftoolsinoneplace`.
Version lives in `app/build.gradle` (`versionName`, `versionCode`). minSdk 29, target/compile 36, WebView ≥ 119.

## JDK
Gradle 8.14.3 fails on JDK 25 ("Unsupported class file major version 69"). System Java and the Android Studio JBR are both 25.
Use JDK 21: `export JAVA_HOME="$HOME/.gradle/jdks/eclipse_adoptium-21-aarch64-os_x.2/jdk-21.0.7+6/Contents/Home"`

## Debug build and install (checked 2026-11-11)
Run from `android/`. The init script sends every module's build dir to `output/android/gradle/<module>`:
```
G="./gradlew --init-script output-dir.init.gradle --project-cache-dir ../output/android/gradle-cache"
$G :app:assembleDebug   # → output/android/gradle/app/outputs/apk/debug/app-debug.apk (~20 s)
$G :app:installDebug    # installs on the one connected device/emulator
```
The web app is whatever is in `app/src/main/assets/public`. To ship new web code: `npm run android:sync`
(claim `dist/` first). Only 🤖 Android runs `npx cap sync android`.

## Launch
Debug app id `com.dhananjaytech.pdfchef.debug` (release `com.dhananjaytech.pdfchef`, minifiedQa `….minifiedqa`).
```
adb shell am start -W -n com.dhananjaytech.pdfchef.debug/com.dhananjaytech.zenpdf_allpdftoolsinoneplace.MainActivity
```

## Chrome DevTools on the WebView (debug builds only; checked on an API 37 emulator)
- Chrome → `chrome://inspect/#devices` → "PDF Chef - Private PDF Tools" (`https://localhost/`) → inspect.
- Scripted (CDP): `adb forward tcp:9223 localabstract:webview_devtools_remote_$(adb shell pidof com.dhananjaytech.pdfchef.debug)`
  then `curl http://127.0.0.1:9223/json`. `scripts/run-android-minified-qa-cdp.mjs` uses port 9223. Remove with `adb forward --remove tcp:9223`.
- Release builds are not debuggable and can't be inspected.
- Device UI tests: `chromium.connectOverCDP('http://127.0.0.1:9223')` after the forward above, real taps with `adb shell input tap` (CSS px × DPR 3 on the OnePlus 15). Playwright's `_android.webView()` stopped finding the WebView mid-session on 2026-11-15. Harness: `output/android/sync-2026-11-15/dev.mjs`.
- Crop the status bar off phone screenshots (it shows the owner's notifications).

## Devices
- Phone: OnePlus 15 (claim "device: OnePlus 15" in `.team/android/claims.md`). Never open the photo picker; use QA files.
- Emulator: `PDFChef_API36` (mine: API 36, Pixel 7, 4 GB, WebView 133, the oldest WebView we test). Claim it first.
  `~/Library/Android/sdk/emulator/emulator -avd PDFChef_API36 -port 5556 -no-snapshot-save -no-audio -no-boot-anim -no-window`
  `PDFChef_LowMem2G_API36` is the 2 GB low-memory AVD. Other AVDs belong to other projects: never use or stop them.
- WebView 133 rejects Playwright's `connectOverCDP`; the harness in `output/web/verify-android-2026-11-26/dev.mjs` uses
  `_android` and forces light colour scheme, so check Theme "System" with plain `adb` screenshots. The app blocks plain-HTTP pages.

## Checks before a release
1. `npm run lint`, `npm run test:unit`, `npm run test:catalog`, `node scripts/check-localization.mjs`.
2. `npm run android:sync`, then `npm run native:verify` and `npm run android:verify-apk -- <apk>`.
3. `for f in plugin-catalogue app-metadata storage-stats webview-security; do node scripts/verify-android-$f.mjs; done`
   (all pass 2026-11-11). Adding a native plugin: add it to the lists in plugin-catalogue and webview-security.
4. `verify-android-release-security`, `-release-minification`, `-minified-qa` read from `android/app/build/outputs/…`:
   build those without the init script, or they won't find the files.
5. Install the release candidate over the Play version on the OnePlus 15; smoke-test open, a tool, save, share.

## Signing and Play release (needs the user's yes each time)
- The upload key is `~/AndroidStudioProjects/PDFTools/Untitled.jks`, alias `key0` (owner CN=DJ, SHA-256 93:2A:D2:A7…).
  Android Studio remembers its passwords; `~/.gradle/gradle.properties` has the four `ZENPDF_RELEASE_*` names empty.
  Never print, copy or ask for the passwords. Play App Signing holds the app signing key. Never swap them.
- Steps: bump `versionCode` (+1) and `versionName` in `app/build.gradle` → `npm run android:sync` (claim `dist/`) →
  Android Studio (launch `"/Applications/Android Studio.app/Contents/MacOS/studio" android` from a shell; `open -a` hung in
  JVM start on 2026-12-02) → Build › Generate Signed App Bundle or APK › Android App Bundle › Next (key filled) › Next ›
  `release` › Create. It writes `app/release/app-release.aab`: rename it `pdfchef-<versionName>-<versionCode>-signed.aab`.
- Check: `keytool -printcert -jarfile <aab>` shows CN=DJ and the SHA-256 above; `jarsigner -verify`; the entry JS in
  `base/assets/public/assets/` matches `dist/`. (`inspect-android-release-identity.mjs` reads APKs only.)
- Play Console: app id 4974136906612500927 in developer 5697417361699542730 (`/u/2/`). Upload in Production ›
  Create new release. Release notes: en-US, four short bullets. No fastlane/API upload is set up.
  "Create new release" stays disabled while the last production release is a staged rollout (its tooltip:
  "roll out any staged releases to 100%"). Rolling the old one to 100% is a store change: ask the owner first.
- Play history and certificate fingerprints: `docs/goals/pdf-chef-capacitor-android/notes/T913-play-release-authority.md`.
