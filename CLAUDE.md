# Home and Warranty Life

Home and Warranty Life is a free Victis Life app for renters and homeowners. It keeps a photo of each thing they own, its receipt and its warranty end date, and reminds them before a warranty runs out. It reads receipts on the device itself (Tesseract, offline). Built for F-Droid, with the same page working in a computer's browser.

The app is `index.html` (layout and styles) and readable vanilla JavaScript in `js/`, with no build step:

- `js/core/warranty.js`: warranty math (end dates, status, reminders, calendar file).
- `js/core/receipt-parse.js`: turns receipt text into store, date, total, item lines and any warranty. Written to be reused as is by Budget Life.
- `js/core/receipt-reader.js`: runs Tesseract (tesseract.js) on a receipt photo, offline. Reusable by Budget Life too.
- `js/core/photos.js`: photos in IndexedDB. `js/core/zip.js`: backups with photos.
- `js/app.js`: the screens.

`android-app/` wraps it with Capacitor 8. `vendor/tesseract/` holds the reader's files for the computer version only; the Android build copies them fresh from npm (`android-app/scripts/copy-web.mjs`).

## Rules

- **Android app plus a computer version.** The same page runs in a computer's browser (it's served in the Victis Dev tab). Don't add iOS or other app targets.
- **No Google at all.** No Google libraries, services, fonts, sign-in or ML Kit. The one exception is plain YouTube links (More > Learn), which stay in every Victis app.
- **No analytics, ads SDKs, or tracking libraries.**
- **Works with no internet, always.** No network calls at all, no accounts, no cloud sync. The Android app doesn't even have the internet permission. Photos, receipts and the list never leave the device unless the person saves a file themselves.
- **Permissive licenses only.** The app is Apache-2.0. No GPL, LGPL or AGPL code or dependencies.
- **Simple screens.** Big buttons, plain words, one thing per screen.
- **Secrets never go in the repo.** Signing keystores, key passwords, `local.properties`, `.env` files and API keys. Check staged files before every commit.
- **Built for F-Droid.** Every Victis app follows `.github/fdroid/F-DROID.md` (master copy in the victis-systems repo). Keep the "F-Droid check" green.
- **Never name the developer's past employer** anywhere a user can see it.

## Data

`localStorage` key `homewarrantylife.v1`: `{ v, items, settings }`. Each item has name, room, kind, brand, model, serial, store, boughtOn, price, warranty (`{months}`, `{ends}` or `{lifetime}`), an optional extra plan, claim notes, notes, remind on or off, and `photos` (ids and kinds: item, receipt, label, other). Photos are JPEG blobs in IndexedDB `homewarrantylife` / `photos`. A form in progress is kept under `homewarrantylife.draft` so a camera trip can't lose it. Backups are a zip (data.json, photos/, READ ME.txt); the list also exports as CSV and a calendar (.ics) file.

## Tests

`npm ci && npm test` runs the warranty math and receipt parser tests (`tests/core.test.cjs`), a walk-through of the real `index.html` in jsdom (`tests/ui.test.cjs`) and, after `npm ci` in `android-app`, the real offline reader on `tests/fixtures/receipt.jpg` (`tests/ocr.test.cjs`). The Android check walks through the app inside the emulator's WebView, offline and with no sound, reading that receipt photo with the real reader (`.github/scripts/webview-flow.mjs`).
