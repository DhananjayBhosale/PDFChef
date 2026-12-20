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
- Device UI tests: `chromium.connectOverCDP('http://127.0.0.1:9223')` after the forward above, real taps with `adb shell input tap` (CSS px × the phone's device pixel ratio). Playwright's `_android.webView()` stopped finding the WebView mid-session on 2026-11-15. Harness: `output/android/sync-2026-11-15/dev.mjs`.
- Crop the status bar off phone screenshots (it shows the owner's notifications).

## Devices
- Phone: the test phone and its claim name are in `android/AGENTS.local.md` (local, not in Git). Claim it in `.team/android/claims.md`. Never open the photo picker; use QA files.
- Emulator: `PDFChef_API36` (mine: API 36, Pixel 7, 4 GB, WebView 133, the oldest WebView we test). Claim it first.
  `~/Library/Android/sdk/emulator/emulator -avd PDFChef_API36 -port 5556 -no-snapshot-save -no-audio -no-boot-anim -no-window`
  The 2 GB low-memory AVD `PDFChef_LowMem2G_API36` was deleted on 2026-12-05 to free disk space. To make it again:
  `avdmanager create avd -n PDFChef_LowMem2G_API36 -k "system-images;android-36;google_apis;arm64-v8a" -d pixel_7`,
  then set `hw.ramSize=2048` and `vm.heapSize=228M` in its `config.ini`. Other AVDs belong to other projects: never use or stop them.
- WebView 133 rejects Playwright's `connectOverCDP`; the harness in `output/web/verify-android-2026-11-26/dev.mjs` uses
  `_android` and forces light colour scheme, so check Theme "System" with plain `adb` screenshots. The app blocks plain-HTTP pages.

## Checks before a release
1. `npm run lint`, `npm run test:unit`, `npm run test:catalog`, `node scripts/check-localization.mjs`.
2. `npm run android:sync`, then `npm run native:verify` and `npm run android:verify-apk -- <apk>`.
3. `for f in plugin-catalogue app-metadata storage-stats webview-security; do node scripts/verify-android-$f.mjs; done`
   (all pass 2026-11-11). Adding a native plugin: add it to the lists in verify-android-plugin-catalogue, -webview-security,
   -host-skeleton and -legacy-inspector, and in AndroidPluginCatalogueContractTest and AndroidDocumentScannerPluginContractTest
   (nine plugins since AndroidImageDecoder, 16 Dec 2026).
4. `verify-android-release-security`, `-release-minification`, `-minified-qa` read from `android/app/build/outputs/…`:
   build those without the init script, or they won't find the files.
5. Install the release candidate over the Play version on the test phone; smoke-test open, a tool, save, share.

## Signing and Play release (needs the user's yes each time)
- Upload key file, alias, certificate owner and SHA-256, and where the passwords are kept: `android/AGENTS.local.md` (local, not in Git).
  Never print, copy or ask for the passwords. Play App Signing holds the app signing key. Never swap them.
- Steps: bump `versionCode` (+1) and `versionName` in `app/build.gradle` → `npm run android:sync` (claim `dist/`) →
  Android Studio (launch `"/Applications/Android Studio.app/Contents/MacOS/studio" android` from a shell; `open -a` hung in
  JVM start on 2026-12-02) → Build › Generate Signed App Bundle or APK › Android App Bundle › Next (key filled) › Next ›
  `release` › Create. It writes `app/release/app-release.aab`: rename it `pdfchef-<versionName>-<versionCode>-signed.aab`.
- Check: `keytool -printcert -jarfile <aab>` shows the upload certificate owner and SHA-256 from the local file; `jarsigner -verify`; the entry JS in
  `base/assets/public/assets/` matches `dist/`. (`inspect-android-release-identity.mjs` reads APKs only.)
- Play Console: app and developer IDs and the account slot are in `android/AGENTS.local.md` (local, not in Git). Upload in Production ›
  Create new release. Release notes: en-US, four short bullets. No fastlane/API upload is set up.
  "Create new release" stays disabled while the last production release is a staged rollout (its tooltip:
  "roll out any staged releases to 100%"). Rolling the old one to 100% is a store change: ask the owner first.
- Play history and certificate fingerprints: `android/AGENTS.local.md` (local, not in Git).
- Crashes and ANRs, and pre-launch issue lists, render only while the Play Console tab is in front (the owner allows switching to it).
- Store screenshots (2.5.0, 8 Dec 2026): `output/android/store-check-2026-12-08/screenshots/` — `make-samples.mjs` and
  `make-lookbook.mjs` (sample PDFs), `capture.mjs` (emulator, demo-mode status bar), `compose.mjs` (1080×1920 framed JPEGs).
  Uploaded 14 Dec: Store listings › Edit default listing › Phone screenshots › remove the old ones › Open asset library ›
  upload › tick the tiles in order › "Attach to listing" › Next › "Don't label assets" › Save. Uploads attach in finish order, so re-attach in order.
- File uploads from a script: `output/android/release-2.6.0-2026-12-14/upload_file.py` sets a page's `<input type=file>` in Chrome.
- Publishing overview: the pre-review check blocks on the owner's trader status declaration until it is done
  (due February 2027). Only with the owner's yes for the send: View issue › Proceed anyway › tick a reason › Ignore issue.
  Sending a second change while one is in review restarts that review.
