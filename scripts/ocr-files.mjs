// The receipt reader's model files, the npm package each one comes from, and its SHA-256. Used by
// scripts/vendor-ocr.mjs (the web copy in vendor/ocr/) and by android-app/scripts/copy-web.mjs
// (the Android build, which always takes them fresh from npm). Both stop if a file's checksum differs.
//
// PaddleOCR's PP-OCRv4 mobile models (Baidu, Apache-2.0) find and read the text; Victis NN
// (js/core/victis-nn.js, Victis's own engine, Apache-2.0) runs them. The two models are the same files
// RapidOCR lists, with the same checksums, in its default_models.yaml (rapidocr 3.8.4). No model here was
// trained by Google, and no code here was written or compiled by Google.
// js/core/ocr-engine.js, js/core/victis-ocr.js and js/core/victis-nn.js are Victis's own code (the same
// files in Victis Nutrition and Payday Life), so they live with the app's other code, not here.
export const OCR_FILES = [
  { pkg: "paddle-ocr-onnx-models", from: "models/ch_PP-OCRv4_det_infer.onnx", to: "ch_PP-OCRv4_det_infer.onnx", sha256: "d2a7720d45a54257208b1e13e36a8479894cb74155a5efe29462512d42f49da9" },
  { pkg: "paddle-ocr-onnx-models", from: "models/ch_PP-OCRv4_rec_infer.onnx", to: "ch_PP-OCRv4_rec_infer.onnx", sha256: "48fc40f24f6d2a207a2b1091d3437eb3cc3eb6b676dc3ef9c37384005483683b" },
];
export const OCR_LICENSES = [
  { pkg: "paddle-ocr-onnx-models", from: "LICENSE", to: "LICENSE-paddleocr-models.txt", sha256: "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4" },
];
