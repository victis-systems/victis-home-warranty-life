// Refreshes vendor/tesseract/, the copy of the receipt reader that the web
// version (a browser on a computer, and the Victis Dev tab) loads. The Android
// build never uses this copy: it takes the same files from npm at build time
// (android-app/scripts/copy-web.mjs).
//
//   cd android-app && npm ci && cd .. && node scripts/vendor-ocr.mjs
//
// Writes vendor/tesseract/VERSIONS.txt with each file's project, version,
// license and SHA-256, so anyone can check the copy matches npm.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OCR_FILES, OCR_LICENSES } from "./ocr-files.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mods = join(repo, "android-app", "node_modules");
const out = join(repo, "vendor", "tesseract");
mkdirSync(out, { recursive: true });

const lines = [
  "The receipt reader used by the web version of Home and Warranty Life.",
  "Copied from npm by scripts/vendor-ocr.mjs. The Android build takes these files from npm itself.",
  "The English model (eng.traineddata) is Tesseract's tessdata_best model (Apache-2.0), packaged on npm by @tesseract.js-data/eng.",
  "",
];
for (const f of [...OCR_FILES, ...OCR_LICENSES]) {
  const pkgDir = join(mods, f.pkg);
  const src = join(pkgDir, f.from);
  if (!existsSync(src)) {
    console.error(`vendor-ocr: ${f.pkg}/${f.from} not found. Run "npm ci" in android-app first.`);
    process.exit(1);
  }
  cpSync(src, join(out, f.to));
  const pj = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  const sha = createHash("sha256").update(readFileSync(src)).digest("hex");
  lines.push(`${f.to}  from ${pj.name}@${pj.version} (${pj.license}) ${f.from}  sha256 ${sha}`);
}
writeFileSync(join(out, "VERSIONS.txt"), lines.join("\n") + "\n");
console.log(lines.join("\n"));
