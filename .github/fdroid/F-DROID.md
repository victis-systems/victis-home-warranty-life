# The Victis F-Droid standard

Every Victis app is built to F-Droid's rules, because building to them is how we make sure each app stays clean: no Google, no trackers, nothing hidden, and code anyone can rebuild. Since 2026-12-07 the apps ship on the Victis website first, and F-Droid is optional (Derek: if F-Droid would reject an app, it is "for the website only"). An app built to this standard can still go to F-Droid or Play later without changes to its code.

This file is the rule. `tools/fdroid-check.py` checks it automatically on every pull request (the "F-Droid check" in GitHub's checks). A red F-Droid check means the app breaks a Victis rule: Google, trackers, outside fonts or code, speech sent to Google, GPL, or internet in a Life app that isn't allowed. Fix it before merging. Problems only F-Droid would mind never turn it red; they make the app website only.

Every app repo's `README.md` ends with one line, the verdict: `Note: possible F-Droid upload.` when nothing F-Droid would reject was found, or `Note: website only.` when something was, when there is no Android build yet, or when the repo has a `not-for-fdroid` file. The check prints the verdict and warns when the README's last line doesn't match; `python3 .github/fdroid/fdroid-check.py . --write-note` puts the right line there.

The master copies of this file and the check live in the `victis-systems` repo. Each app repo carries copies in `.github/fdroid/`. Change the master, then copy both files to every app repo.

## The rules

### 1. Open source, built from the repo

- **Readable source.** F-Droid builds the app itself from the code in the repo. The code it ships has to be the code people can read. No hand-pasted packed blobs (like a base64 `APP_B64` string), and no app code squeezed onto one line. If a build step packs or minifies code, the readable source and the script that packs it both live in the repo, and the build runs that script.
- **No prebuilt binaries.** No `.jar`, `.aar`, `.so`, `.apk`, `.aab` or `.dex` files in the repo. The one exception is `gradle-wrapper.jar`, which F-Droid swaps for its own Gradle.
- **No code from the internet at run time.** The app never loads code from a CDN (unpkg, jsDelivr, cdnjs, esm.sh and so on). Libraries come from npm or Gradle at build time and ship inside the app.
- **Libraries from package managers.** The Android build takes libraries like jszip from npm, not from minified copies committed to the repo. A minified copy may stay for the web version only, with its project and version noted.
- **A license.** Every app on F-Droid carries an open-source `LICENSE` file at the repo root. Life apps use **Apache-2.0**, and no GPL code goes in any app.
- **Releases are tags.** Each release has a git tag (`v1.0.1`) and bumps `versionCode`. F-Droid builds from the tag. Aim for reproducible builds: the same tag always gives the same app.

### 2. No Google

- **No Google libraries or services.** No Google Play services, Firebase, Crashlytics, ML Kit, Play billing, Play Core, Google Analytics, Tag Manager, AdMob, reCAPTCHA or any `googleapis.com` API. No `google-services.json` and no `com.google.gms` Gradle plugin. (AndroidX, which every Android app is built on, comes from Google's Maven repository at build time. That's open-source build tooling, not a Google service the app talks to, and F-Droid accepts it.)
- **No Google Fonts, and no outside font services.** Fonts ship inside the app as files. Nothing loads from `fonts.googleapis.com`, `fonts.gstatic.com`, Typekit, Font Awesome kits, Bunny Fonts or any other font host.
- **No voice to Google.** Speech recognition runs on the phone. In the browser that means asking for on-device recognition (`processLocally`), and hiding the mic when the phone can't do it. On Android it means the phone's own recogniser.
- **No Google sign-in.** Not as the main sign-in and not as a backup. Paid apps sign in with the phone key. Life apps have no accounts and no sign-in at all.
- **One exception: YouTube links.** An app may link out to a YouTube video. It doesn't embed YouTube's player or load YouTube's scripts.

### 3. No tracking

- No analytics, crash reporters, ad SDKs or tracking libraries of any kind: not Sentry, Mixpanel, Amplitude, Segment, PostHog, Plausible, Matomo, Facebook's SDK, AppsFlyer, Adjust, OneSignal, Hotjar, Cloudflare Web Analytics or anything like them.
- Bug reports only go out when the person sends one, and carry only what they wrote.

### 4. Life apps keep everything on the phone

- No internet permission (the Android build removes it), no network calls, no accounts, no cloud sync.
- All data stays on the device. Backups are files the person saves themselves.
- Keep them simple. They are free and stay free.
- **Life apps with AI blocks.** Derek's standard (12/4/2026): every app works fully offline, and only an AI block goes online, to the private brain. A Life app may have one AI feature on the brain, paid with AI blocks, when:
  - the app does everything else with no connection, and the AI only adds to what the free app already did;
  - nothing goes online until the person taps for that AI feature, and the app shows what it will send first;
  - the repo has a `.github/fdroid/ai-blocks` file, one line naming the feature and what it sends;
  - it follows rule 5 like a paid app: `AntiFeatures: NonFreeNet` in its F-Droid metadata, and a **NON-FREE NETWORK** section in `full_description.txt` that names the Anthropic API and says what goes to the server, what comes back and why it's online. Its Android build then declares the internet permission, used only by that feature; the check counts it as a NOTE, not a FIX.
- **Report a bug.** Derek (2026-12-07): "internet permission is optional for all these apps. It only is ever needed for you to send us a bug report." A Life app may declare the internet permission for the Report a bug kit (`victis-report-bug.js`, or `systems/victis/reportbug/BugReport.kt`) and nothing else. The check counts it as a NOTE when the kit is there and no other code talks to a server; the description says the permission is optional and only sends a bug report.

### 5. Paid apps say plainly what goes online

The paid apps' AI features run on the Cloudflare brain, using the Anthropic API. F-Droid labels an app that relies on a private online service with the **"Non-Free Network Services"** anti-feature, and rejects apps that hide one. So every paid app:

- Declares the anti-feature in its F-Droid metadata (`AntiFeatures: NonFreeNet`).
- Says in its F-Droid description, in plain words:
  - **What goes to the server:** exactly what the app sends (for example, the question typed and the plan it's about), and that it uses the Anthropic API.
  - **What comes back:** the answer, and nothing else.
  - **Why it's online:** the brain behind it took 1.5 years to build, and keeping it on the server stops it being copied.
- Works without the brain for everything that doesn't need AI. The app is never online-only.
- Never names any past employer of the developer, anywhere a user can see it.

### 6. The F-Droid listing lives in the repo

F-Droid reads the store listing from `fastlane/metadata/android/en-US/`:

| File | What it is |
| --- | --- |
| `title.txt` | The app's name |
| `short_description.txt` | One line, 80 characters at most |
| `full_description.txt` | The full description, including the dated "What makes it different" paragraph (rule 8) and the online disclosure for paid apps |
| `changelogs/<versionCode>.txt` | What's new in each release, one file per `versionCode` |
| `images/icon.png` | 512x512 icon |
| `images/featureGraphic.png` | 1024x500 banner |
| `images/phoneScreenshots/` | Screenshots |

Nothing in `fastlane/` ships in the app.

### 7. Permissions

Ask for only what the app needs, and list every permission in the repo's build notes. No `REQUEST_INSTALL_PACKAGES` and no self-updater: F-Droid handles updates.

### 8. What sets it apart: a dated paragraph in every description

Every app's `full_description.txt` carries a short section, headed **WHAT MAKES IT DIFFERENT**, that says what the app does better, backed by a search of F-Droid's library made on the day the app is filed. It names no other app. It states our own standards, the ones the search showed few or no other apps meet.

**Before each filing (and each refile), run the search again:**

1. List every app in the app's F-Droid categories from fdroiddata (`metadata/*.yml` in F-Droid's data repo on GitLab), plus any app whose description mentions the app's main features. F-Droid's own site may be out of reach from the build computer; fdroiddata and web searches limited to f-droid.org work.
2. Read the F-Droid package page of the closest apps (aim for 5 to 15 per app). Note for each: download size, permissions, whether it has network access, foreground services, notifications, start at boot, wake locks or exact alarms, anti-features, and the features that overlap ours.
3. Measure our own app: the size of the release APK (or a debug build, which is bigger, when no release exists yet), the permissions and services in the built `AndroidManifest.xml`, and what the code sends over the network.

**What goes where:**

- **Internal notes** (a dated file such as `fdroid/uniqueness-<date>.md` in the project files, and a copy in the Victis Apps Drive folder): the method, our measurements, the competitor list with each app's size, permissions and services, and what none of them does. Other apps' names stay here only.
- **The description:** one paragraph, in plain words, that opens with the date and the search, says what the app does in one place that the search found nowhere else, then states the standards it meets, each one true and checked:
  - size, as measured (for example "under 5 MB"), only when there is a build to measure;
  - the permissions it asks for, or "no permissions at all, not even internet";
  - no data collected, no account, no tracking, no Google services;
  - works with no connection;
  - nothing running in the background, so no battery drain when it's closed (only when the manifest has no services, receivers, wake locks or alarms);
  - for an app with a paid online feature, when it goes online and exactly what it sends.

The paragraph opens like this:

> Based on a search of F-Droid's public library on 12/4/2026, we found no other budget app that does all of this in one place: ...

Leave out any claim that can't be checked from the build or the code, and any feature the search found elsewhere. If the search turns up an app that now does the same thing, change the paragraph before filing.

## What the check looks at

`tools/fdroid-check.py` reads the repo and reports three levels:

- **FIX** fails the check: Google libraries and services, Firebase, Google Fonts and outside font hosts, trackers and analytics, voice sent to Google, code loaded from a CDN, and a GPL license. Google sign-in is FIX in every app. In a Life app, the internet permission is FIX too, unless it is only for the Report a bug kit or a declared AI block (rule 4).
- **F-Droid only** passes, and makes the verdict `Note: website only.`: packed or prebuilt code, a self-updater, and, once a repo has an Android build, a missing `LICENSE` (or a Life app's that isn't Apache-2.0), an incomplete listing, or an AI block whose description has no NON-FREE NETWORK section or doesn't name the Anthropic API.
- **NOTE** passes but shows up in the check's summary: the internet permission in a paid app, or in a Life app for the Report a bug kit or with a `.github/fdroid/ai-blocks` file (check the disclosure), and minified library copies.

A repo with no Android build yet gets the `LICENSE` and listing items as notes, and is website only, because F-Droid can't take it until it has one.

An app that isn't meant for F-Droid, like Dev, has a `.github/fdroid/not-for-fdroid` file with one line saying why. It gets the `LICENSE` and listing items as notes too. Every other rule still holds for it: no Google, no trackers, readable code.

On a pull request, the check fails only on problems the pull request brings in. A problem that is already on `main` is listed under "Already on main" in the check's summary and doesn't block the merge, so an old problem never holds up unrelated work. It still needs its own fix. A push to `main` reports everything.

The check can't judge everything. These need a person's eyes before an app goes to F-Droid: that the online disclosure matches what the app really sends, that the build is reproducible, and that the "What makes it different" paragraph is dated and still true on the day of filing.

Run it yourself from a repo folder:

```
python3 .github/fdroid/fdroid-check.py .
python3 .github/fdroid/fdroid-check.py . --write-note   # also sets README.md's last line to the verdict
```
