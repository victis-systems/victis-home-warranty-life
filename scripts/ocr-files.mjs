// The receipt reader's files, the npm package each one comes from, and its SHA-256. Used by
// scripts/vendor-ocr.mjs (the web copy in vendor/ocr/) and by android-app/scripts/copy-web.mjs
// (the Android build, which always takes them fresh from npm). Both stop if a file's checksum differs.
//
// PaddleOCR's PP-OCRv4 mobile models (Baidu, Apache-2.0) find and read the text; ONNX Runtime Web
// (Microsoft, MIT) runs them. The two models are the same files RapidOCR lists, with the same checksums,
// in its default_models.yaml (rapidocr 3.8.4). No model here was trained by Google.
// js/core/ocr-engine.js and js/core/victis-ocr.js are Victis's own code (the same files in Payday Life and
// Victis Budget), so they live with the app's other code, not here.
export const OCR_FILES = [
  { pkg: "onnxruntime-web", from: "dist/ort.wasm.bundle.min.mjs", to: "ort.wasm.bundle.min.mjs", sha256: "51bd7168175767324ab0acfcfc4ca94a096a3826e3ebac9ccc4f195eb865f8dd" },
  { pkg: "onnxruntime-web", from: "dist/ort-wasm-simd-threaded.wasm", to: "ort-wasm-simd-threaded.wasm", sha256: "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d" },
  { pkg: "paddle-ocr-onnx-models", from: "models/ch_PP-OCRv4_det_infer.onnx", to: "ch_PP-OCRv4_det_infer.onnx", sha256: "d2a7720d45a54257208b1e13e36a8479894cb74155a5efe29462512d42f49da9" },
  { pkg: "paddle-ocr-onnx-models", from: "models/ch_PP-OCRv4_rec_infer.onnx", to: "ch_PP-OCRv4_rec_infer.onnx", sha256: "48fc40f24f6d2a207a2b1091d3437eb3cc3eb6b676dc3ef9c37384005483683b" },
];
export const OCR_LICENSES = [
  { pkg: "paddle-ocr-onnx-models", from: "LICENSE", to: "LICENSE-paddleocr-models.txt", sha256: "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4" },
];
// onnxruntime-web ships no license file (its package.json says MIT), so its license is written out here.
export const ORT_LICENSE = { to: "LICENSE-onnxruntime-web.txt", text: `MIT License

Copyright (c) Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

ONNX Runtime's WebAssembly build is compiled with open-source libraries listed in
https://github.com/microsoft/onnxruntime/blob/v1.31.1/ThirdPartyNotices.txt, among them
ONNX (Apache-2.0), Protocol Buffers (BSD-3-Clause), Abseil (Apache-2.0), RE2 (BSD-3-Clause),
FlatBuffers (Apache-2.0), SafeInt (MIT), GSL (MIT), Eigen (MPL-2.0) and the Emscripten
runtime (MIT). None is GPL.
` };
