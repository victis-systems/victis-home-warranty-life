// Copies the web app into www/ for the Android build.
//
// The repo's index.html is the source of truth and is never edited here. The
// copy in www/ gets one extra <script> tag (victis-android.js) right after the
// viewport tag. The receipt reader's npm files (ONNX Runtime Web and the
// PaddleOCR models) are copied in fresh from npm (node_modules), never from the
// repo's vendor/ copy, and each must match its pinned SHA-256, so the app ships
// exactly what npm has for the pinned versions and needs no internet access.
// The reader's own code (js/core/victis-ocr.js, js/core/ocr-engine.js) comes
// along with js/.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OCR_FILES, OCR_LICENSES, ORT_LICENSE } from "../../scripts/ocr-files.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, "..");
const repoDir = resolve(appDir, "..");
const www = join(appDir, "www");

function fail(msg) {
  console.error("copy-web: " + msg);
  process.exit(1);
}

rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });

for (const f of ["index.html", "manifest.json", "icon-192.png", "icon-512.png", "icon-maskable-512.png"]) {
  const src = join(repoDir, f);
  if (!existsSync(src)) fail(`missing ${f} in the repo root`);
  cpSync(src, join(www, f));
}
cpSync(join(repoDir, "js"), join(www, "js"), { recursive: true });

// The receipt reader, from npm.
const ocr = join(www, "vendor", "ocr");
mkdirSync(ocr, { recursive: true });
for (const f of [...OCR_FILES, ...OCR_LICENSES]) {
  const src = join(appDir, "node_modules", f.pkg, f.from);
  if (!existsSync(src)) fail(`${f.pkg}/${f.from} not found. Run "npm ci" first.`);
  const sha = createHash("sha256").update(readFileSync(src)).digest("hex");
  if (sha !== f.sha256) fail(`${f.pkg}/${f.from} has SHA-256 ${sha}, not the pinned ${f.sha256}.`);
  cpSync(src, join(ocr, f.to));
}
writeFileSync(join(ocr, ORT_LICENSE.to), ORT_LICENSE.text);
for (const f of ["js/core/victis-ocr.js", "js/core/ocr-engine.js"]) if (!existsSync(join(www, f))) fail(`${f} is missing.`);

// Inject the Android glue script right after the viewport meta tag, before any
// of the page's own scripts run.
const indexPath = join(www, "index.html");
let html = readFileSync(indexPath, "utf8");
const vp = html.match(/<meta\s+name=["']viewport["'][^>]*>/i);
if (!vp) fail("no <meta name=\"viewport\"> tag found in index.html");
const at = vp.index + vp[0].length;
html = html.slice(0, at) + '\n  <script src="victis-android.js"></script>' + html.slice(at);
writeFileSync(indexPath, html);
cpSync(join(appDir, "web-extra", "victis-android.js"), join(www, "victis-android.js"));

// The app must never load code from the internet.
for (const m of html.matchAll(/<script[^>]+src=["'](https?:)?\/\//gi)) fail("index.html loads a script from the internet: " + m[0]);
console.log("copy-web: done");
