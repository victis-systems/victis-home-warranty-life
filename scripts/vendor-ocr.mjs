// Refreshes vendor/ocr/, the copy of the receipt reader's npm files that the web version (a browser
// on a computer, and the Victis Dev tab) loads. The Android build never uses this copy: it takes the
// same files from npm at build time (android-app/scripts/copy-web.mjs).
//
//   cd android-app && npm ci && cd .. && node scripts/vendor-ocr.mjs
//   node scripts/vendor-ocr.mjs --check   (fails if vendor/ocr/ doesn't match npm and the pinned checksums)
//
// Writes vendor/ocr/VERSIONS.txt with each file's project, version, license and SHA-256, so anyone can
// check the copy matches npm.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OCR_FILES, OCR_LICENSES, ORT_LICENSE } from "./ocr-files.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mods = join(repo, "android-app", "node_modules");
const out = join(repo, "vendor", "ocr");
const check = process.argv.includes("--check");
const sha = (b) => createHash("sha256").update(b).digest("hex");
let bad = 0;
if (!check) mkdirSync(out, { recursive: true });

const lines = [
  "The receipt reader's files used by the web version of Home and Warranty Life.",
  "Copied from npm by scripts/vendor-ocr.mjs. The Android build takes these files from npm itself.",
  "The models are PaddleOCR's PP-OCRv4 mobile text detector and recogniser (Baidu, Apache-2.0), as converted to ONNX",
  "by RapidOCR (Apache-2.0) and published on npm by paddle-ocr-onnx-models. ONNX Runtime Web (Microsoft, MIT) runs them.",
  "The code that uses them is js/core/ocr-engine.js and js/core/victis-ocr.js (Victis, Apache-2.0).",
  "",
];
for (const f of [...OCR_FILES, ...OCR_LICENSES]) {
  const pkgDir = join(mods, f.pkg);
  const src = join(pkgDir, f.from);
  if (!existsSync(src)) {
    console.error(`vendor-ocr: ${f.pkg}/${f.from} not found. Run "npm ci" in android-app first.`);
    process.exit(1);
  }
  const buf = readFileSync(src);
  if (sha(buf) !== f.sha256) { console.error(`vendor-ocr: ${f.pkg}/${f.from} has SHA-256 ${sha(buf)}, not the pinned ${f.sha256}.`); bad++; continue; }
  if (check) {
    const have = join(out, f.to);
    if (!existsSync(have) || !readFileSync(have).equals(buf)) { console.error(`vendor-ocr: vendor/ocr/${f.to} doesn't match npm. Run node scripts/vendor-ocr.mjs.`); bad++; }
  } else cpSync(src, join(out, f.to));
  const pj = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  lines.push(`${f.to}  from ${pj.name}@${pj.version} (${pj.license || "Apache-2.0, in its LICENSE file"}) ${f.from}  sha256 ${f.sha256}`);
}
lines.push(`${ORT_LICENSE.to}  the MIT license of onnxruntime-web (the package ships no license file)`);
const versions = lines.join("\n") + "\n";
if (check) {
  for (const [name, text] of [["VERSIONS.txt", versions], [ORT_LICENSE.to, ORT_LICENSE.text]]) {
    const p = join(out, name);
    if (!existsSync(p) || readFileSync(p, "utf8") !== text) { console.error(`vendor-ocr: vendor/ocr/${name} is out of date. Run node scripts/vendor-ocr.mjs.`); bad++; }
  }
  if (bad) process.exit(1);
  console.log("vendor-ocr: vendor/ocr/ matches npm and the pinned checksums.");
} else {
  if (bad) process.exit(1);
  writeFileSync(join(out, ORT_LICENSE.to), ORT_LICENSE.text);
  writeFileSync(join(out, "VERSIONS.txt"), versions);
  console.log(versions);
}
