# Building Home and Warranty Life

The Android app lives in `android-app/`. It wraps the web app (`index.html` and `js/` in the repo root) with [Capacitor](https://capacitorjs.com) 8. The web app itself is not changed: each build copies it into the Android project.

| | |
| --- | --- |
| App ID (package name) | `systems.victis.homewarrantylife` (permanent once the app is published) |
| Target and compile SDK | Android 16 (API 36) |
| Minimum Android version | 7.0 (API 24) |
| Permissions | Notifications (only the reminders the person turns on; Android asks first) and start at boot (only to set those reminders again after a restart). Internet, which is optional and only ever used to send a bug report the person writes (More > Report a bug); nothing else in the app goes online. No camera permission either: "Take a photo" hands off to the phone's own camera app. No exact alarms, wake locks or background service. |
| License | Apache-2.0 |

## What you need

- Node.js 22 or newer
- JDK 21
- Android Studio, or the Android SDK command-line tools with API 36 installed

## Build a debug APK

```
cd android-app
npm ci
npm run sync
cd android
./gradlew assembleDebug
```

On Windows, type `gradlew.bat` instead of `./gradlew` (here and below).

The APK is at `android-app/android/app/build/outputs/apk/debug/app-debug.apk`. Install it with `adb install -r app-debug.apk`, or open `android-app/android` in Android Studio and press Run.

Run `npm run sync` again whenever `index.html` or anything in `js/` changes.

## The receipt reader

Receipts are read on the device by [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR)'s PP-OCRv4 mobile models (Baidu, Apache-2.0; as ONNX from `paddle-ocr-onnx-models` 0.2.0, the RapidOCR conversion) run by Victis NN (`js/core/victis-nn.js`, Victis's own engine, Apache-2.0) in a Web Worker. The models are an exact version in `android-app/package.json`, and every file is pinned by SHA-256 in `scripts/ocr-files.mjs`. No model, service or code from Google (Tesseract was replaced because Google trained its English model; ONNX Runtime was replaced in 1.0.2 so no Google-written or Google-compiled code ships). Nothing is downloaded while the app runs. The code that drives them, `js/core/ocr-engine.js`, `js/core/victis-ocr.js` and `js/core/victis-nn.js`, comes from Victis Nutrition (`victis-nn.js` and `victis-ocr.js` byte for byte) and is shared with Payday Life. With WebAssembly SIMD (Android System WebView or Chrome 91 or newer) Victis NN uses a small built-in SIMD kernel, which is why the page allows `wasm-unsafe-eval` where it has a CSP; without it, it runs in plain JavaScript, only slower.

- **Android build:** `npm run sync` copies the files fresh from `android-app/node_modules` into `www/vendor/ocr/` and stops if one doesn't match its checksum. About 16 MB (ONNX Runtime added about 13 MB more; Tesseract was about 7 MB).
- **Computer version:** `vendor/ocr/` holds the same files, with `VERSIONS.txt` (versions, licenses and SHA-256 of each file) and the models' license text. Refresh it with `node scripts/vendor-ocr.mjs` after `npm ci` in `android-app`; `node scripts/vendor-ocr.mjs --check` (run by the Tests check) fails if it doesn't match.

## Checks on GitHub

Every pull request runs three checks:

- **Tests:** warranty math and receipt parser tests, a walk-through of the real `index.html` in jsdom, and the real offline reader on the made-up receipts in `tests/fixtures/` (`make-hard-receipts.py` draws the two hard ones), and that `vendor/ocr/` matches npm.
- **F-Droid check:** Google libraries, trackers, outside fonts, prebuilt code, the license and the listing.
- **Android debug build:** builds a debug APK and an unsigned release bundle, checks the APK asks only for the permissions in `android-app/allowed-permissions.txt` (internet only for Report a bug), then opens it on a silent emulator (no audio). With the emulator's Wi-Fi and data switched off, it adds an item by hand, reads the receipt photo with the real reader inside the WebView and turns it into an item with its photo, reloads to check nothing was lost, checks Back closes a screen first and then sends the app to the background, turns reminders on, checks a reminder is posted by the app's own alarm and that tapping it opens its item, and checks the log for crashes. Screenshots and the log are attached to that run under Artifacts.

## Tests

```
npm ci
(cd android-app && npm ci)
npm test
```

No browser, no network.

## Icons

`node scripts/make-icons.mjs` draws the icon (a house with a gold check badge on deep blue) with no image libraries and writes the web icons, the F-Droid icon and feature graphic, and the Android launcher PNGs. The Android vector icon in `android-app/android/app/src/main/res/drawable/` draws the same shapes.

## F-Droid listing

F-Droid reads the listing from `fastlane/metadata/android/en-US/`: `title.txt`, `short_description.txt`, `full_description.txt`, `changelogs/<versionCode>.txt` and `images/`. Each new release needs a `changelogs/<versionCode>.txt` and a git tag such as `v1.0.1`, because F-Droid builds from the tag. F-Droid takes an app only once its source has been public for 3 months. Nothing in `fastlane/` ships in the app.

The "What makes it different" paragraph is dated. Search F-Droid again on the day of filing and change it if another app now does the same thing.

## Build a signed release

`app/build.gradle` reads `android-app/android/keystore.properties` (or the file named by `VICTIS_KEYSTORE_PROPERTIES`), which is never committed. Make and keep the key only on the owner's own PC.

```
cd android-app/android
./gradlew assembleRelease
```

## How the Android app differs from the computer version

- **Reminders.** The page works out when each reminder is due and hands the list to the app's own Android code (`HomeWarrantyPlugin.java`, `ReminderStore.java`), which posts them with the phone's alarm even when the app is closed, and sets them again after a restart. On a computer, the app offers a calendar (.ics) file instead.
- **Photos.** "Take a photo" opens the phone's camera app; a form in progress is kept so Android closing the app during the photo loses nothing.
- **Saving files.** Backups, the CSV and calendar files open Android's "Save to" screen. Printing the inventory or a claim sheet uses Android's print screen (save as PDF works there too).
- **Links** (the YouTube videos) open in the phone's browser.
- **Data** is kept in the app's private storage on the phone. Google cloud backup is turned off for the app.
- **Back button.** It first asks the page's own `window.homeWarrantyBack()` to close the top screen. If nothing is open, it sends the app to the background.

## Don't change these later

- The app ID.
- `server.hostname` (`localhost`) and `server.androidScheme` (`https`) in `android-app/capacitor.config.json`. The app's saved data belongs to that address, so changing either one makes existing data look gone.

## Files

- `index.html` and `js/`: the app. `js/core/` is plain code also used by the tests.
- `android-app/capacitor.config.json`: app ID, name and Capacitor settings.
- `android-app/scripts/copy-web.mjs`: copies the web app and the reader into `android-app/www/` and adds `web-extra/victis-android.js`.
- `android-app/web-extra/victis-android.js`: the small Android-only script described above.
- `.github/workflows/android-debug.yml`, `.github/scripts/smoke-test.sh` and `.github/scripts/webview-flow.mjs`: the debug build and emulator check.
- `.github/workflows/tests.yml`: the tests. `.github/workflows/fdroid-check.yml`: the F-Droid check.
