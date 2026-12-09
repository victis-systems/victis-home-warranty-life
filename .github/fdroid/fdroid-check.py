#!/usr/bin/env python3
"""Checks one repo against F-DROID.md, the Victis F-Droid standard.

    python3 fdroid-check.py <repo folder>                      # prints findings, exits 1 if anything must be fixed
    python3 fdroid-check.py <repo folder> --repo-name NAME     # name used to tell Life apps apart (default: folder name)
    python3 fdroid-check.py <repo folder> --github             # also prints GitHub annotations and a job summary
    python3 fdroid-check.py <repo folder> --json
    python3 fdroid-check.py <repo folder> --baseline <base folder>   # a pull request: fail only on what it adds
    python3 fdroid-check.py <repo folder> --write-note         # sets the last line of README.md to the verdict

The master copy lives in victis-systems/tools/fdroid-check.py. Each app repo carries a copy in
.github/fdroid/. Change the master, then copy it to every app repo, so they all check the same rules.

Standard library only, so it runs anywhere Python 3.8+ does. It reads files; it changes nothing and sends nothing.

Three levels:
  FIX     It breaks a Victis rule: any Google, trackers, fonts or code loaded from outside services,
          speech sent to Google, a GPL license, or internet in a Life app that isn't allowed. The check fails.
  FDROID  Only F-Droid would reject it (prebuilt binaries, packed code, a self-updater, no LICENSE or not
          Apache-2.0, an incomplete listing, a missing Non-Free Network disclosure). The check still passes:
          Victis apps are published on the website first, and F-Droid is optional.
  NOTE    Allowed, but it has to be declared or explained (internet use, minified libraries).
          The check still passes.

The verdict (Derek, 2026-12-07): every repo's README.md ends with one note line.
  "Note: possible F-Droid upload."  nothing found that F-Droid would reject.
  "Note: website only."             anything F-Droid would reject, no Android build yet, or a not-for-fdroid file.
The check prints the verdict and warns (without failing) when README.md's last line doesn't match it.
--write-note puts the right line there.

A repo with an Android project (an AndroidManifest.xml) must also have a LICENSE and the F-Droid listing.
A repo without one gets those as notes, because F-Droid can't take it until it has an Android build.
A repo with a .github/fdroid/not-for-fdroid file (one line saying why) isn't published on F-Droid, so it gets
the LICENSE and listing as notes too. Every other rule still applies to it: no Google, no trackers, readable code.
A Life app is a repo whose name ends in "-life". Life apps keep every byte on the phone, so the internet
permission is FIX there, not NOTE. The one exception is a Life app with an AI block: a
.github/fdroid/ai-blocks file (one line naming what goes online) makes its internet permission a NOTE,
and then its F-Droid description must carry the Non-Free Network disclosure (a "NON-FREE NETWORK" section) and
name the Anthropic API, or that is FDROID. The other exception is the Report a bug kit (Derek, 2026-12-07:
"internet permission is optional for all these apps. It only is ever needed for you to send us a bug report"):
a Life app that carries the kit (victis-report-bug.js, or systems/victis/reportbug/BugReport.kt) and has no
other network code passes with a NOTE. Google sign-in is FIX in every app: no Google at all.

With --baseline (the workflow passes the pull request's base commit), a FIX that is already on the base
branch is listed as "already on main" and doesn't fail the check. So a pull request fails only on problems
it brings in, and an old problem never blocks unrelated work. Runs on main itself still report everything.

Paid apps keep their code packed as base64 (APP_B64). The check unpacks it and checks the code inside too.
"""
import base64, json, os, re, sys

SKIP_DIRS = {".git", ".github", "node_modules", "build", ".gradle", "dist", "out", ".idea", "test-results",
             "playwright-report", ".wrangler", "test", "tests", "__tests__", "store", "fastlane", "docs"}
# Prose (.md, .txt) is not scanned: a README that explains what was removed isn't the app.
TEXT_EXT = {".html", ".htm", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".json", ".gradle", ".kts", ".xml",
            ".kt", ".java", ".properties", ".toml", ".yml", ".yaml", ".css", ".py", ".sh"}
SKIP_FILES = {"package-lock.json", "yarn.lock", "pnpm-lock.yaml", "fdroid-check.py"}
BINARY_EXT = {".jar", ".aar", ".so", ".apk", ".aab", ".dex", ".class", ".exe", ".dll"}
ALLOWED_BINARIES = {"gradle-wrapper.jar"}  # F-Droid replaces it with its own Gradle

SIGNIN = "Google sign-in"
TRACKERS = (r"facebook\.com/tr|connect\.facebook\.net|com\.facebook\.(android|sdk)|appsflyer|mixpanel|amplitude\.com|"
            r"@amplitude/|cdn\.segment|segment\.(io|com)/analytics|branch\.io|onesignal|hotjar|clarity\.ms|"
            r"adjust\.com|com\.adjust\.sdk|sentry\.io|io\.sentry|@sentry/|bugsnag|datadoghq|newrelic|nr-data\.net|"
            r"posthog|plausible\.io|matomo|piwik|umami\.is|heapanalytics|fullstory|logrocket|smartlook|instabug|"
            r"mc\.yandex|appmetrica|flurry|chartboost|unityads|applovin|ironsource|braze|intercom|pendo\.io|"
            r"static\.cloudflareinsights\.com|cloudflareinsights")
FONT_CDNS = (r"fonts\.bunny\.net|use\.typekit\.net|p\.typekit\.net|kit\.fontawesome\.com|fonts\.cdnfonts\.com|"
             r"fast\.fonts\.net|cloud\.typography\.com|fontshare\.com|cdnjs\.cloudflare\.com/ajax/libs/font-awesome|"
             r"cdn\.jsdelivr\.net/[^\s\"']*(fontsource|font-awesome|/fonts?/)|"
             r"@font-face[^}]*url\(\s*['\"]?https?://|<link[^>]+href=[\"']https?://[^\"']+\.(woff2?|ttf|otf)")

# (level, label, regex). Matched case-insensitively against each line.
RULES = [
    ("FIX", "Google Play services", r"com\.google\.android\.gms|play-services-|com\.google\.gms|google-services\.json"),
    ("FIX", "Firebase", r"com\.google\.firebase|firebasejs|firebaseio\.com|firebaseapp\.com|['\"]firebase['\"/]|"
                        r"firebase/(app|auth|firestore|analytics|messaging)|@capacitor-firebase|@react-native-firebase"),
    ("FIX", "Crashlytics", r"crashlytics"),
    ("FIX", "Google ML Kit", r"com\.google\.mlkit|\bmlkit\b|@capacitor-mlkit"),
    ("FIX", "Google Play billing or Play Core", r"com\.android\.billingclient|com\.google\.android\.play[:.]"),
    ("FIX", "Google Fonts", r"fonts\.googleapis\.com|fonts\.gstatic\.com"),
    ("FIX", "Font loaded from an outside service (bundle the font files in the app)", FONT_CDNS),
    ("FIX", "Google Analytics or Tag Manager", r"google-analytics\.com|googletagmanager\.com|\bgtag\(|\bga\(['\"]create"),
    ("FIX", "Google ads", r"admob|googlesyndication|doubleclick\.net|googleadservices"),
    ("FIX", "Google reCAPTCHA", r"google\.com/recaptcha|recaptcha/api|gstatic\.com/recaptcha"),
    ("FIX", SIGNIN, r"accounts\.google\.com|apis\.google\.com/js|gsi/client|www\.googleapis\.com/oauth2|oauth2\.googleapis\.com"),
    ("FIX", "Google API", r"[a-z0-9.-]*\.googleapis\.com|google\.com/speech-api"),
    ("FIX", "Tracker, analytics or ad SDK", TRACKERS),
    ("FDROID", "Packed code that isn't readable source", r"APP_B64\s*=\s*['\"][A-Za-z0-9+/=]{20,}"),
    ("FIX", "Code loaded from the internet when the app runs",
     r"<script[^>]+src=[\"']https?://|\bimport\s[^;]*?\bfrom\s*[\"']https?://|\bimport\(\s*[\"']https?://"),
    ("FDROID", "Self-updater that installs APKs", r"REQUEST_INSTALL_PACKAGES|application/vnd\.android\.package-archive"),
    ("NOTE", "Uses the internet (F-Droid lists it; declare what goes to the server)", r"android\.permission\.INTERNET"),
]

# The Report a bug kit, and code that talks to a server anywhere else in the app.
BUG_KIT_FILES = ("victis-report-bug.js", "systems/victis/reportbug/BugReport.kt")
# Vendored engines whose only "network" code is Emscripten's loader reading the app's own .wasm file
# from the same folder (a synchronous XMLHttpRequest on a local path). ONNX Runtime Web runs the
# offline PaddleOCR receipt reader; its files are pinned by SHA-256 in scripts/vendor-ocr.mjs.
LOCAL_LOADER_FILES = ("ocr/ort.wasm.bundle.min.mjs",)
NETWORK_CODE = (r"\bfetch\(\s*[`'\"]https?://|new\s+WebSocket\(|XMLHttpRequest|navigator\.sendBeacon|EventSource\(|"
                r"HttpURLConnection|HttpsURLConnection|\bokhttp3?\b|\bretrofit2?\b|\bktor\b|java\.net\.Socket\b|"
                r"\bURL\(\s*\"https?://|openConnection\(")
VERDICT_NOTES = ("Note: possible F-Droid upload.", "Note: website only.")


def is_life(name):
    return name.lower().endswith("-life")


def skip_match(label, line_l, life):
    low = line_l.lower()
    if label.startswith("Uses the internet") and 'tools:node="remove"' in low:
        return True  # the permission is being removed, which is what we want
    if label == "Google API" and ("fonts.googleapis" in low or "oauth2" in low):
        return True  # counted under Google Fonts / Google sign-in
    return False


def find_line(text, idx):
    return text.count("\n", 0, idx) + 1


def scan_text(rel, text, findings, life, where="", ai_blocks=False):
    for n, line in enumerate(text.splitlines(), 1):
        line_l = line[:4000]
        for level, label, rx in RULES:
            if label.startswith("Packed code") and where:
                continue
            m = re.search(rx, line_l, re.I)
            if not m or skip_match(label, line_l, life):
                continue
            if level == "FIX" and label != SIGNIN and not label.startswith("Uses the internet") and any(
                    f["file"] == rel + where and f["line"] == n and f["level"] == "FIX" for f in findings[-3:]):
                continue  # one FIX per line is enough to point at it
            if label == SIGNIN:
                label = SIGNIN + " (no Google at all: paid apps use the phone key, Life apps have no accounts)"
            if label.startswith("Uses the internet") and life and ai_blocks:
                label = "Uses the internet for its AI block only (.github/fdroid/ai-blocks; the description must say what goes to the server)"
            elif label.startswith("Uses the internet") and life:
                level, label = "FIX", "Internet permission in a Life app (Life apps keep everything on the phone; allowed only for the Report a bug kit or an AI block declared in .github/fdroid/ai-blocks)"
            start = max(0, m.start() - 40)
            snippet = line_l[start:start + 120].strip()
            findings.append({"level": level, "what": label, "file": rel + where, "line": n, "text": snippet})
    # Speech recognition in a browser or WebView sends the audio to Google unless it is asked to stay on the phone.
    if re.search(r"webkitSpeechRecognition", text) and not re.search(r"processLocally|VictisSpeech", text):
        m = re.search(r"webkitSpeechRecognition", text)
        findings.append({"level": "FIX", "what": "Speech recognition that sends audio to Google (use processLocally)",
                         "file": rel + where, "line": find_line(text, m.start()), "text": ""})


def has_files(folder, names):
    return all(os.path.isfile(os.path.join(folder, n)) and os.path.getsize(os.path.join(folder, n)) > 0 for n in names)


def check(root, name=None):
    root = os.path.abspath(root)
    name = name or os.path.basename(root)
    life = is_life(name)
    ai_blocks = os.path.isfile(os.path.join(root, ".github", "fdroid", "ai-blocks"))
    findings, files = [], 0
    has_android = False
    bug_kit, net_files = False, []
    for dp, dns, fns in os.walk(root):
        dns[:] = [d for d in dns if d not in SKIP_DIRS]
        for fn in fns:
            path = os.path.join(dp, fn)
            rel = os.path.relpath(path, root).replace(os.sep, "/")
            ext = os.path.splitext(fn)[1].lower()
            if fn == "AndroidManifest.xml":
                has_android = True
            if fn == "google-services.json":
                findings.append({"level": "FIX", "what": "Google Play services", "file": rel, "line": 0, "text": "google-services.json"})
                continue
            if ext in BINARY_EXT and fn not in ALLOWED_BINARIES:
                findings.append({"level": "FDROID", "what": "Prebuilt binary in the repo (F-Droid builds everything from source)",
                                 "file": rel, "line": 0, "text": ""})
                continue
            if fn in SKIP_FILES or ext not in TEXT_EXT:
                continue
            try:
                with open(path, encoding="utf-8", errors="replace") as fh:
                    text = fh.read()
            except OSError:
                continue
            files += 1
            if rel.endswith(BUG_KIT_FILES):
                bug_kit = True
            elif rel.replace("\\", "/").endswith(LOCAL_LOADER_FILES):
                pass
            elif re.search(NETWORK_CODE, text, re.I):
                net_files.append(rel)
            if fn.endswith(".min.js"):
                findings.append({"level": "NOTE", "what": "Minified library (name its project and version; the Android build should take it from npm)",
                                 "file": rel, "line": 0, "text": ""})
                continue
            scan_text(rel, text, findings, life, ai_blocks=ai_blocks)
            for m in re.finditer(r"APP_B64\s*=\s*['\"]([A-Za-z0-9+/=]{100,})['\"]", text):
                try:
                    inner = base64.b64decode(m.group(1)).decode("utf-8", "replace")
                except Exception:
                    continue
                scan_text(rel, inner, findings, life, where=" (inside APP_B64)", ai_blocks=ai_blocks)

    not_for = os.path.join(root, ".github", "fdroid", "not-for-fdroid")
    published = not os.path.isfile(not_for)
    level = "FDROID" if has_android and published else "NOTE"
    lic = [f for f in os.listdir(root) if f.upper().startswith(("LICENSE", "COPYING"))]
    if not lic:
        findings.append({"level": level, "what": "No LICENSE file (F-Droid needs an open-source license)" + ("" if published else " (only if it ever goes on F-Droid)"), "file": "", "line": 0, "text": ""})
    else:
        with open(os.path.join(root, lic[0]), encoding="utf-8", errors="replace") as fh:
            head = fh.read(3000)
        if re.search(r"GNU (AFFERO |LESSER )?GENERAL PUBLIC LICENSE", head):
            findings.append({"level": "FIX", "what": "No GPL anywhere (Victis apps are Apache-2.0), and this LICENSE is GPL", "file": lic[0], "line": 0, "text": ""})
        elif life and (not re.search(r"Apache License", head) or not re.search(r"Version 2\.0", head)):
            findings.append({"level": level, "what": "Life apps are Apache-2.0, and this LICENSE isn't", "file": lic[0], "line": 0, "text": ""})

    listing = os.path.join(root, "fastlane", "metadata", "android", "en-US")
    missing = []
    if not has_files(listing, ["title.txt", "short_description.txt", "full_description.txt"]):
        missing.append("title, short and full description")
    if not os.path.isfile(os.path.join(listing, "images", "icon.png")):
        missing.append("images/icon.png")
    cl = os.path.join(listing, "changelogs")
    if not (os.path.isdir(cl) and any(f.endswith(".txt") for f in os.listdir(cl))):
        missing.append("changelogs/<versionCode>.txt")
    if missing:
        what = "F-Droid listing incomplete in fastlane/metadata/android/en-US/: " + ", ".join(missing)
        if not published:
            what += " (only if it ever goes on F-Droid)"
        elif not has_android:
            what += " (needed once the app has an Android build)"
        findings.append({"level": level, "what": what, "file": "", "line": 0, "text": ""})

    if ai_blocks:
        desc = os.path.join(listing, "full_description.txt")
        text = ""
        if os.path.isfile(desc):
            with open(desc, encoding="utf-8", errors="replace") as fh:
                text = fh.read()
        if not re.search(r"non-free network", text, re.I):
            findings.append({"level": "FDROID", "what": "AI block declared (.github/fdroid/ai-blocks) but full_description.txt has no NON-FREE NETWORK section saying what goes to the server and what comes back",
                             "file": "fastlane/metadata/android/en-US/full_description.txt", "line": 0, "text": ""})
        if not re.search(r"Anthropic API", text, re.I):
            findings.append({"level": "FDROID", "what": "AI block declared (.github/fdroid/ai-blocks) but full_description.txt doesn't name the Anthropic API (F-DROID.md rule 4)",
                             "file": "fastlane/metadata/android/en-US/full_description.txt", "line": 0, "text": ""})

    # A Life app may ask for the internet only to send a bug report through the Report a bug kit.
    if life and not ai_blocks and bug_kit and not net_files:
        for f in findings:
            if f["level"] == "FIX" and f["what"].startswith("Internet permission in a Life app"):
                f["level"], f["what"] = "NOTE", "Uses the internet only for the Report a bug kit (optional; say so in the description)"
    elif life and bug_kit and net_files:
        for f in findings:
            if f["level"] == "FIX" and f["what"].startswith("Internet permission in a Life app"):
                f["what"] += "; the Report a bug kit is allowed, but other network code is here: " + ", ".join(net_files[:5])

    website_only = (not has_android or not published or
                    any(f["level"] in ("FIX", "FDROID") for f in findings))
    verdict = VERDICT_NOTES[1] if website_only else VERDICT_NOTES[0]
    return {"repo": name, "life_app": life, "android": has_android, "published": published, "files": files,
            "findings": findings, "verdict": verdict}


def readme_note(root):
    """The README's last non-empty line, if it is one of the verdict notes."""
    path = os.path.join(root, "README.md")
    if not os.path.isfile(path):
        return None
    with open(path, encoding="utf-8", errors="replace") as fh:
        lines = [l.strip() for l in fh.read().splitlines() if l.strip()]
    return lines[-1] if lines and lines[-1] in VERDICT_NOTES else None


def write_note(root, verdict):
    """Ends README.md with the verdict line, replacing an old one. Keeps the file's line endings."""
    path = os.path.join(root, "README.md")
    text = ""
    if os.path.isfile(path):
        with open(path, "rb") as fh:
            text = fh.read().decode("utf-8")
    nl = "\r\n" if "\r\n" in text else "\n"
    body = text.rstrip()
    for note in VERDICT_NOTES:
        if body.endswith(note):
            body = body[:-len(note)].rstrip()
            break
    new = (body + nl + nl if body else "") + verdict + nl
    if new != text:
        with open(path, "wb") as fh:
            fh.write(new.encode("utf-8"))
        return True
    return False


def esc(s):
    return s.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def main():
    argv = sys.argv[1:]
    name = None
    if "--repo-name" in argv:
        i = argv.index("--repo-name")
        name = argv[i + 1] if i + 1 < len(argv) else None
        del argv[i:i + 2]
    baseline = None
    if "--baseline" in argv:
        i = argv.index("--baseline")
        baseline = argv[i + 1] if i + 1 < len(argv) else None
        del argv[i:i + 2]
    args = [a for a in argv if not a.startswith("--")]
    if len(args) != 1:
        print("usage: fdroid-check.py <repo folder> [--repo-name NAME] [--baseline BASE] [--github] [--json] [--write-note]")
        sys.exit(2)
    r = check(args[0], name)
    if "--write-note" in argv:
        changed = write_note(args[0], r["verdict"])
        print(f"README.md {'now ends with' if changed else 'already ends with'}: {r['verdict']}")
    current_note = readme_note(args[0])
    r["readme_note"] = current_note
    if baseline and os.path.isdir(baseline):
        # Same problem, same file, same line of code: it was there before this pull request.
        def key(f):
            return (f["what"], f["file"], f["text"].strip())
        before = {key(f) for f in check(baseline, r["repo"])["findings"] if f["level"] == "FIX"}
        for f in r["findings"]:
            if f["level"] == "FIX" and key(f) in before:
                f["level"] = "OLD"
    fixes = [f for f in r["findings"] if f["level"] == "FIX"]
    old = [f for f in r["findings"] if f["level"] == "OLD"]
    fdroid = [f for f in r["findings"] if f["level"] == "FDROID"]
    notes = [f for f in r["findings"] if f["level"] == "NOTE"]
    note_ok = current_note == r["verdict"]
    if "--json" in argv:
        print(json.dumps(r, indent=2))
    else:
        kind = "Life app" if r["life_app"] else "app"
        print(f"{r['repo']} ({kind}, {'Android build' if r['android'] else 'no Android build yet'}{'' if r['published'] else ', not for F-Droid'}): "
              f"{len(fixes)} to fix" + (f", {len(old)} already on main" if baseline else "") +
              f", {len(fdroid)} F-Droid only, {len(notes)} notes ({r['files']} files checked)")
        print(f"  Verdict: {r['verdict']}" + ("" if note_ok else f"  (README.md doesn't end with it yet: run with --write-note)"))
        for f in fixes + old + fdroid + notes:
            loc = f"{f['file']}:{f['line']}" if f["line"] else f["file"]
            print(f"  {f['level']:6} {f['what']}" + (f"  [{loc}]" if loc else "") + (f"  {f['text']}" if f["text"] else ""))
    if "--github" in argv:
        for f in fixes + old + fdroid + notes:
            kind = {"FIX": "error", "OLD": "warning", "FDROID": "warning"}.get(f["level"], "notice")
            what = ("F-Droid only, doesn't block: " if f["level"] == "FDROID" else "") + f["what"]
            file_part = f"file={f['file'].split(' (inside')[0]}" + (f",line={f['line']}" if f["line"] else "") if f["file"] else ""
            print(f"::{kind} {file_part}::{esc(what)}")
        if not note_ok:
            print(f"::warning file=README.md::{esc('README.md should end with this line: ' + r['verdict'])}")
        summary = os.environ.get("GITHUB_STEP_SUMMARY")
        if summary:
            with open(summary, "a", encoding="utf-8") as fh:
                fh.write(f"## F-Droid check: {'passed' if not fixes else str(len(fixes)) + ' to fix'}\n\n")
                fh.write(f"**{r['verdict']}**" + ("" if note_ok else " (README.md doesn't end with this line yet)") + "\n\n")
                fh.write("The rules are in F-DROID.md (copy in `.github/fdroid/`). F-Droid-only findings never fail the check; "
                         "they only make the app website only.\n\n")
                def line(f, label):
                    loc = f"{f['file']}:{f['line']}" if f["line"] else f["file"]
                    fh.write(f"- **{label}** {f['what']}" + (f" (`{loc}`)" if loc else "") + "\n")
                for f in fixes + fdroid + notes:
                    line(f, "F-Droid only" if f["level"] == "FDROID" else f["level"])
                if old:
                    fh.write(f"\n### Already on main ({len(old)}), not from this pull request\n\n"
                             "These still break the standard and need their own fix, but they don't fail this check.\n\n")
                    for f in old:
                        line(f, "FIX")
                if not fixes and not fdroid and not notes and not old:
                    fh.write("Nothing found.\n")
    sys.exit(1 if fixes else 0)


if __name__ == "__main__":
    main()
