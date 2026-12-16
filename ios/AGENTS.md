# iOS notes

Owned by 🍎 iOS. Capacitor 8.5.3 (Swift Package Manager, no CocoaPods), Xcode 27.1.
Checked on 2026-11-11 (sync and QA notes 2026-11-25) unless marked "not run".

## Project

- Project: `ios/App/App.xcodeproj` (no workspace). Scheme `App`; target `App`, tests `AppTests`.
- Bundle id `com.dhananjaytech.pdfchef`, automatic signing (team in `project.pbxproj`), iOS 17.4 minimum.
- Version lives in `project.pbxproj` (`MARKETING_VERSION`, `CURRENT_PROJECT_VERSION`, App target Debug and Release). Info.plist reads them.
- Native code: `ios/App/App/*.swift` (reader, document store/inbox, scanner, purchases, signature checks, review prompt, update check). Native strings: `Localizable.xcstrings`, `InfoPlist.xcstrings`.
- StoreKit test config: `ios/App/App/PDFChef.storekit`.

## Simulator

🍎 iOS uses **PDF Chef iOS** (iPhone 18 Pro, iOS 27.0), created 2026-11-24 (iOS 27.1 rejects iPhone 18 Pro). Its UUID is in `ios/AGENTS.local.md` (local, not in Git). Other threads: leave it alone. Claim it in `.team/ios/claims.md` before use. Don't use the plain "iPhone 18 Pro" (other projects) or "Store capture v11/v12".

## Build, run, test (DerivedData under output/ios/)

```sh
SIM=$(xcrun simctl list devices | awk -F'[()]' '/PDF Chef iOS \(/{print $2; exit}')   # or the UUID from ios/AGENTS.local.md
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination "platform=iOS Simulator,id=$SIM" -derivedDataPath output/ios/DerivedData build
xcrun simctl boot $SIM; xcrun simctl bootstatus $SIM -b
xcrun simctl install $SIM output/ios/DerivedData/Build/Products/Debug-iphonesimulator/App.app
xcrun simctl launch $SIM com.dhananjaytech.pdfchef
xcodebuild -project ios/App/App.xcodeproj -scheme App \
  -destination "platform=iOS Simulator,id=$SIM" -derivedDataPath output/ios/DerivedData test
```

Checked: build ~16 s incremental, launch OK, 88 tests pass (2026-12-02). The build packages whatever is in `ios/App/App/public`; sync first if the web code changed.

## Driving the simulator (QA)

- In-app (web) taps: `axe touch --udid $SIM -x <pt> -y <pt> --down --up`. System sheets (file picker, Save to Files, share sheet): `axe tap` (`axe touch` there fails with "No translation object"). `axe describe-ui --point x,y` reads web content by point. Screenshots: `xcrun simctl io $SIM screenshot`.
- Other projects share this Mac's simulators. Scope every command to `$SIM`: never `simctl shutdown all` or `erase all`, never kill CoreSimulator, and only `pkill -f "axe hid-broker --udid $SIM"` (never a bare `pkill -f axe`).
- If AXe hangs or says "could not establish simulator input", kill the stale `axe hid-broker --udid $SIM` and retry. Wrap calls in a timeout (`perl -e 'alarm shift; exec @ARGV' 15 axe …`).
- QA PDFs: copy into the sim's Files "On My iPhone/PDFChefQA" (AppGroup `…FileProvider.LocalStorage`/File Provider Storage). On a new sim, launch Files (`com.apple.DocumentsApp`) once or the picker's Browse tab stays empty. Delete old outputs before repeat saves ("Replace Existing Item").
- `axe type` makes iOS think a hardware keyboard is attached and hides the on-screen keyboard for good (`HardwareKeyboardLastSeen`). Type by tapping keys when the keyboard matters.
- Don't open DeviceHub (Xcode 27's Simulator) for rotation: after it, AXe input stopped working on 2026-11-15. Rotation needs a person or a real iPhone. Largest text: `xcrun simctl ui $SIM content_size accessibility-extra-extra-extra-large` (reset with `large`). On 2026-11-25 the Files picker opened blank at that size and hung the sim; load the file first, then change the size.
- If the Files picker ignores every tap, even after a simulator restart (seen 2026-11-25 10:06), skip it. Open a Recent item, then the reader's Tools → tool. The reader's native Tools menu took `axe touch`, not `axe tap`, that time.
- The Mac is shared with other projects: wrap builds and XCTest in `~/.local/bin/heavy-lock <label> -- <command>` (`heavy-lock status` shows the slots). Under heavy load (load average above ~100) AXe input fails with "Timed out creating the simulator remote automation session" and `simctl` calls hang; wait for the load to drop.
- Open-In test: `simctl openurl` with a file URL opens Apple's Preview, not PDF Chef. Use Preview (or Files) → Share → PDF Chef, and record with `xcrun simctl io $SIM recordVideo --codec h264 --force <file>.mp4` (stop with SIGINT; it only writes frames when the screen changes).
- After a sim hang, `simctl boot` may fail with "launchd_sim could not bind" for about a minute; wait and retry. AXe then failed with "Timed out creating the simulator remote automation session" for a few hours and worked again by 04:10 on 2026-11-25. AXe is single-touch: no pinch or two-finger pan.
- Free-job quota (5 per 7 days), UserDefaults `com.dhananjaytech.pdfchef.free-job-quota`. Reset: terminate the app, `xcrun simctl spawn $SIM defaults delete "<app data container>/Library/Preferences/com.dhananjaytech.pdfchef" com.dhananjaytech.pdfchef.free-job-quota`, relaunch (editing the plist directly gets overwritten).
- `ios_webkit_debug_proxy` lists no pages on iOS 27 simulators.

## Inspect the WebView

Debug builds are inspectable (Capacitor sets `isInspectable` under `#if DEBUG`; `debug.xcconfig` sets `CAPACITOR_DEBUG`). Safari > Settings > Advanced > "Show features for web developers", then Develop > iPhone 18 Pro > PDF Chef. Release builds are not inspectable.

## `npx cap sync ios` (only 🍎 iOS runs it)

Run `npm run ios:sync` (= `npm run build && npx cap sync ios`). Claim `dist/` first and check that no one else holds it. It:
- copies `dist/` into `ios/App/App/public/` (git-ignored)
- rewrites `ios/App/App/capacitor.config.json` and `config.xml` (git-ignored)
- rewrites `ios/App/CapApp-SPM/Package.swift` (tracked) from the installed Capacitor plugins

Then `npm run native:verify` confirms `ios/App/App/public` matches `dist/` (it checks Android first; until 🤖 Android syncs, check iOS alone with `diff -rq -x .DS_Store dist ios/App/App/public`: only the two cordova shims may differ).

## Before a release

1. `npm run lint`, `npm run test:unit`, `node scripts/check-localization.mjs` pass (with 🌐 Web).
2. `npm run ios:sync`, then `npm run native:verify`.
3. Bump `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION` (build number must be higher than the last upload).
4. Simulator build, `test`, and a manual pass on iPhone 18 Pro: open a PDF, run a few tools, Save/Share, reader, scanner, a purchase with `PDFChef.storekit`.
5. Run on a real iPhone for scanner, Files and share-sheet behaviour.
6. Check the native screens in a non-English language.

## Signing and App Store Connect (not run; needs the user's yes)

- Signing is automatic with the team set in `project.pbxproj`, using the Apple ID signed in to Xcode. No certificates or keys live in the repo.
- Archive (not run):
  `xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release -destination 'generic/platform=iOS' -archivePath output/ios/PDFChef.xcarchive -derivedDataPath output/ios/DerivedData-release archive`
- Upload: Xcode Organizer > Distribute App > App Store Connect, or `xcodebuild -exportArchive` with an App Store Connect export options plist.
- `asc` CLI: its configuration file and the App Store Connect app id are in `ios/AGENTS.local.md` (local, not in Git); never print or copy the configuration.
  `asc status --app <app id>` shows builds, TestFlight, review and App Store state (read-only, safe).
- `ITSAppUsesNonExemptEncryption` is false, so builds need no export-compliance answer.
- Archiving, uploading, submitting for review and releasing each need the user's explicit yes in this thread.
