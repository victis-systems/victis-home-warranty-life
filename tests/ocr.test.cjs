// Runs the same offline receipt reader the app ships (js/core/ocr-engine.js with PaddleOCR's models, run by ONNX
// Runtime Web) on made-up receipt photos, then the app's receipt parser on what it read. No network: the reader's npm
// files come from android-app/node_modules (npm ci in android-app first, as CI does). Skipped if that isn't installed.
// receipt.jpg is the sample receipt; the other two (drawn by tests/fixtures/make-hard-receipts.py) are hard to read.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const jpeg = require("jpeg-js");

const mods = path.join(__dirname, "..", "android-app", "node_modules");
const have = fs.existsSync(path.join(mods, "onnxruntime-web")) && fs.existsSync(path.join(mods, "paddle-ocr-onnx-models"));
const RP = require("../js/core/receipt-parse.js");
const skip = have ? false : "android-app/node_modules isn't installed";

let engine = null;
async function reader() {
  if (engine) return engine;
  const { OCR_FILES } = await import("../scripts/ocr-files.mjs"); // the very files the app ships
  const file = (to) => { const f = OCR_FILES.find((x) => x.to === to); return path.join(mods, f.pkg, f.from); };
  const ort = await import(file("ort.wasm.bundle.min.mjs"));
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = fs.readFileSync(file("ort-wasm-simd-threaded.wasm"));
  const Engine = require("../js/core/ocr-engine.js");
  engine = await Engine.create(ort, { det: fs.readFileSync(file("ch_PP-OCRv4_det_infer.onnx")), rec: fs.readFileSync(file("ch_PP-OCRv4_rec_infer.onnx")) });
  return engine;
}
async function parse(name) {
  const j = jpeg.decode(fs.readFileSync(path.join(__dirname, "fixtures", name)), { useTArray: true, formatAsRGBA: true });
  const r = await (await reader()).read({ data: j.data, width: j.width, height: j.height });
  assert.ok(r.confidence > 80, "the reader is sure of what it read (" + r.confidence + ")");
  assert.ok(r.lines.length > 5 && r.lines.every((l) => l.text && l.box && l.confidence >= 0 && l.confidence <= 100));
  return RP.parse(r.text, { today: "2026-12-06", order: "mdy" });
}

test("the offline reader reads the sample receipt", { skip, timeout: 180000 }, async () => {
  const r = await parse("receipt.jpg");
  assert.equal(r.store, "Maple Hardware");
  assert.equal(r.date, "2026-11-14");
  assert.equal(r.total, 153.69);
  assert.ok(r.lines.some((l) => /Cordless Drill Kit/i.test(l.name) && l.price === 129), "drill line");
  assert.ok(r.lines.some((l) => /LED Bulb/i.test(l.name) && l.price === 12.98), "bulb line");
  assert.deepEqual({ months: r.warranty.months, lifetime: !!r.warranty.lifetime }, { months: 24, lifetime: false });
});

// Tesseract, the old reader, found none of the store, date, total or lines on this one.
test("the offline reader reads a tilted, speckled receipt", { skip, timeout: 180000 }, async () => {
  const r = await parse("receipt-tilted-speckled.jpg");
  assert.match(r.store, /Oakwood Hardware/i);
  assert.equal(r.date, "2026-10-03");
  assert.equal(r.total, 112.05);
  assert.ok(r.lines.some((l) => /Circular Saw/i.test(l.name) && l.price === 89.99), "saw line");
  assert.ok(r.lines.some((l) => /Saw Blade/i.test(l.name) && l.price === 14.49), "blade line");
  assert.equal(r.warranty && r.warranty.months, 12);
});

// Nor on this one.
test("the offline reader reads a faint, speckled receipt", { skip, timeout: 180000 }, async () => {
  const r = await parse("receipt-faded.jpg");
  assert.match(r.store, /Safeway/i);
  assert.equal(r.date, "2026-12-01");
  assert.equal(r.total, 20.35);
  for (const [name, price] of [[/Spinach/i, 3.99], [/Chicken/i, 9.87], [/Rice/i, 6.49]]) {
    assert.ok(r.lines.some((l) => name.test(l.name) && l.price === price), String(name));
  }
});
