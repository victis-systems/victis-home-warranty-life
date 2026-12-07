/*
 * Victis receipt reader: turns a photo of a receipt into text, on the device, with no internet.
 *
 * It uses PaddleOCR's PP-OCRv4 mobile models (Baidu, Apache-2.0) run by ONNX Runtime Web 1.31.1
 * (Microsoft, MIT), through js/core/victis-ocr.js and js/core/ocr-engine.js (the same files in Payday
 * Life and Victis Budget). The npm files ship inside the app under vendor/ocr/, so nothing is ever
 * fetched from a CDN, and the photo never leaves the device. No Google model, no ML Kit, no cloud OCR.
 *
 *   ReceiptReader.read(fileOrBlob, { onProgress(fraction, words) }) -> Promise<{ text, confidence, ms, lines }>
 *   ReceiptReader.prepare(fileOrBlob) -> Promise<HTMLCanvasElement>   (the cleaned-up image)
 *   ReceiptReader.release()                                            (frees the engine now)
 *
 * The engine (about 30 MB of files, more in memory while it reads) loads on the first read, stays ready
 * for a minute in case there's a second receipt, then is let go.
 *
 * The page itself fetches the engine's files and hands their bytes to the engine's worker, so the worker
 * makes no requests of its own (an Android WebView doesn't always pass a worker's requests to the app's
 * local files). If the engine stops moving for a while, the read stops with a plain message rather than
 * spinning forever.
 */
(function (root) {
  "use strict";

  var BASE = (root.VICTIS_OCR_BASE || "vendor/ocr/").replace(/\/?$/, "/");
  var CODE = "js/core/"; // victis-ocr.js and ocr-engine.js
  var IDLE_MS = 60000;
  var MAX_SIDE = 2000;
  var STALL_MS = 90000;
  var log = root.__victisOcrLog = []; // what the engine reported, for the emulator check

  var reader = null;
  var starting = null;
  var idleTimer = null;
  var progressFn = null;
  var watchdog = null;
  var libLoading = null;

  function abs(path) {
    try { return new URL(path, root.location.href).href; } catch (e) { return path; }
  }

  // ONNX Runtime Web needs WebAssembly SIMD (Android System WebView or Chrome 91 or newer).
  function simdSupported() {
    try {
      var bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
      return typeof WebAssembly === "object" && WebAssembly.validate(bytes);
    } catch (e) { return false; }
  }

  function loadLibrary() {
    if (root.VictisOcr) return Promise.resolve(root.VictisOcr);
    if (libLoading) return libLoading;
    libLoading = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = abs(CODE + "victis-ocr.js");
      s.onload = function () { root.VictisOcr ? resolve(root.VictisOcr) : reject(new Error("The receipt reader didn't load.")); };
      s.onerror = function () { libLoading = null; reject(new Error("The receipt reader is missing from this copy of the app.")); };
      document.head.appendChild(s);
    });
    return libLoading;
  }

  // Progress from the engine, as the app's own words. Every report also keeps the stall watch alive.
  var WORDS = { loading: "Getting the reader ready", finding: "Finding the words", reading: "Reading the words" };
  function onEngine(stage, f) {
    if (watchdog) watchdog();
    if (log.length < 200) log.push(stage + " " + Math.round((f || 0) * 100));
    if (!progressFn) return;
    if (stage === "loading") progressFn(0.02 + 0.1 * (f || 0), WORDS.loading);
    else if (stage === "finding") progressFn(0.13, WORDS.finding);
    else if (stage === "reading") progressFn(0.15 + 0.85 * (f || 0), WORDS.reading);
  }

  // Runs `work` (a promise), failing it with a plain message if the engine reports nothing for STALL_MS.
  function watched(work, why) {
    return new Promise(function (resolve, reject) {
      var t = null;
      function arm() { clearTimeout(t); t = setTimeout(function () { log.push("stalled: " + why); watchdog = null; reject(new Error("The receipt reader couldn't start on this device. You can type the details in instead.")); }, STALL_MS); }
      watchdog = arm;
      arm();
      work.then(function (v) { clearTimeout(t); watchdog = null; resolve(v); }, function (e) { clearTimeout(t); watchdog = null; reject(e); });
    });
  }

  function getReader() {
    clearTimeout(idleTimer);
    if (reader) return Promise.resolve(reader);
    if (starting) return starting;
    if (!simdSupported()) return Promise.reject(new Error("This device's web view is too old for the receipt reader. You can type the details in instead."));
    var mine = starting = loadLibrary().then(function (V) {
      return watched(V.create({
        base: abs(BASE),
        files: { engine: abs(CODE + "ocr-engine.js") },
        onProgress: onEngine,
      }), "starting");
    }).then(function (r) {
      log.push("reader ready" + (r.inWorker ? " (worker)" : " (page)"));
      if (starting !== mine) { r.release(); throw new Error("stopped"); }
      reader = r;
      starting = null;
      return r;
    }, function (err) {
      log.push("start failed: " + String(err && err.message || err));
      if (starting === mine) starting = null;
      throw err instanceof Error ? err : new Error("The receipt reader couldn't start: " + String(err));
    });
    return starting;
  }

  function scheduleRelease() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(release, IDLE_MS);
  }

  function release() {
    clearTimeout(idleTimer);
    var r = reader;
    reader = null;
    starting = null;
    if (r) { try { r.release(); } catch (e) { /* already gone */ } }
  }

  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("That file isn't a photo the app can open.")); };
      img.src = url;
    });
  }

  // Shrinks big phone photos and turns them gray with a little extra contrast. The reader cleans the
  // picture again itself (specks, faint print), so this only keeps the photo small and even.
  function prepare(file) {
    return loadImage(file).then(function (img) {
      var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
      if (!w || !h) throw new Error("That photo is empty.");
      var scale = Math.min(1, MAX_SIDE / Math.max(w, h));
      // Very small pictures read badly; give them more pixels.
      if (Math.max(w, h) < 900) scale = 900 / Math.max(w, h);
      var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
      var c = document.createElement("canvas");
      c.width = cw; c.height = ch;
      var ctx = c.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, cw, ch);
      ctx.drawImage(img, 0, 0, cw, ch);
      try {
        var d = ctx.getImageData(0, 0, cw, ch), p = d.data, min = 255, max = 0, i, g;
        for (i = 0; i < p.length; i += 4) {
          g = (p[i] * 299 + p[i + 1] * 587 + p[i + 2] * 114) / 1000;
          p[i] = g;
          if (g < min) min = g;
          if (g > max) max = g;
        }
        var range = Math.max(40, max - min);
        for (i = 0; i < p.length; i += 4) {
          g = Math.max(0, Math.min(255, ((p[i] - min) * 255) / range));
          p[i] = p[i + 1] = p[i + 2] = g;
        }
        ctx.putImageData(d, 0, 0);
      } catch (e) { /* leave it in colour if the canvas can't be read */ }
      return c;
    });
  }

  function read(file, opts) {
    opts = opts || {};
    progressFn = typeof opts.onProgress === "function" ? opts.onProgress : null;
    var t0 = Date.now();
    if (progressFn) progressFn(0.02, "Getting the photo ready");
    return Promise.all([prepare(file), getReader()]).then(function (r) {
      return watched(r[1].read(r[0], onEngine), "reading");
    }).then(function (res) {
      progressFn = null;
      scheduleRelease();
      res = res || {};
      return {
        text: String(res.text || ""),
        confidence: Math.round(res.confidence || 0),
        ms: Date.now() - t0,
        lines: (res.lines || []).map(function (l) { return { text: l.text, confidence: l.confidence }; }),
      };
    }, function (err) {
      progressFn = null;
      release();
      throw err instanceof Error ? err : new Error(String(err || "The receipt couldn't be read."));
    });
  }

  root.ReceiptReader = { read: read, prepare: prepare, release: release, simdSupported: simdSupported };
})(typeof window !== "undefined" ? window : this);
