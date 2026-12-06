// The receipt reader's files, and the npm package each one comes from. Used by
// scripts/vendor-ocr.mjs (the web copy in vendor/tesseract/) and by
// android-app/scripts/copy-web.mjs (the Android build, which always takes them
// fresh from npm).
export const OCR_FILES = [
  { pkg: "tesseract.js", from: "dist/tesseract.min.js", to: "tesseract.min.js" },
  { pkg: "tesseract.js", from: "dist/worker.min.js", to: "worker.min.js" },
  { pkg: "tesseract.js-core", from: "tesseract-core-lstm.wasm.js", to: "tesseract-core-lstm.wasm.js" },
  { pkg: "tesseract.js-core", from: "tesseract-core-simd-lstm.wasm.js", to: "tesseract-core-simd-lstm.wasm.js" },
  { pkg: "@tesseract.js-data/eng", from: "4.0.0_best_int/eng.traineddata.gz", to: "eng.traineddata.gz" },
];
export const OCR_LICENSES = [
  { pkg: "tesseract.js", from: "LICENSE.md", to: "LICENSE-tesseract.js.txt" },
  { pkg: "tesseract.js-core", from: "LICENSE", to: "LICENSE-tesseract.js-core.txt" },
];
