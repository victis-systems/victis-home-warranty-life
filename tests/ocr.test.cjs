// Runs the same offline receipt reader the app ships (tesseract.js with the bundled English model)
// on a made-up receipt photo, then the app's receipt parser on what it read. No network: the model
// comes from android-app/node_modules (npm ci in android-app first). Skipped if that isn't installed.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const mods = path.join(__dirname, "..", "android-app", "node_modules");
const have = fs.existsSync(path.join(mods, "tesseract.js")) && fs.existsSync(path.join(mods, "@tesseract.js-data", "eng"));
const RP = require("../js/core/receipt-parse.js");

test("the offline reader reads the sample receipt", { skip: have ? false : "android-app/node_modules isn't installed", timeout: 180000 }, async () => {
  const { createWorker } = require(path.join(mods, "tesseract.js"));
  const worker = await createWorker("eng", 1, {
    langPath: path.join(mods, "@tesseract.js-data", "eng", "4.0.0_best_int"),
    gzip: true,
    cacheMethod: "none",
  });
  try {
    const { data } = await worker.recognize(path.join(__dirname, "fixtures", "receipt.jpg"));
    const r = RP.parse(data.text, { today: "2026-12-06", order: "mdy" });
    assert.equal(r.store, "Maple Hardware");
    assert.equal(r.date, "2026-11-14");
    assert.equal(r.total, 153.69);
    assert.ok(r.lines.some((l) => /Cordless Drill Kit/i.test(l.name) && l.price === 129), "drill line");
    assert.deepEqual({ months: r.warranty.months, lifetime: !!r.warranty.lifetime }, { months: 24, lifetime: false });
  } finally {
    await worker.terminate();
  }
});
