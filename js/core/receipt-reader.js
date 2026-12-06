/*
 * Victis receipt reader: turns a photo of a receipt into text, on the device, with no internet.
 *
 * It uses Tesseract (tesseract.js 7.0.0 and tesseract.js-core 7.0.0, both Apache-2.0) and the
 * English "best_int" model from @tesseract.js-data/eng 1.0.0. All of it ships inside the app
 * under vendor/tesseract/, so nothing is ever fetched from a CDN, and the photo never leaves
 * the device. No Google ML Kit, no cloud OCR.
 *
 * Written to be reused: Budget Life can drop this file and receipt-parse.js in as they are.
 *
 *   ReceiptReader.read(fileOrBlob, { onProgress(fraction, words) }) -> Promise<{ text, confidence, ms }>
 *   ReceiptReader.prepare(fileOrBlob) -> Promise<HTMLCanvasElement>   (the cleaned-up image)
 *   ReceiptReader.release()                                            (frees the engine now)
 *
 * The engine (about 7 MB of memory) loads on the first read, stays ready for a minute in case
 * there's a second receipt, then is let go.
 */
(function (root) {
  "use strict";

  var BASE = (root.VICTIS_OCR_BASE || "vendor/tesseract/").replace(/\/?$/, "/");
  var IDLE_MS = 60000;
  var MAX_SIDE = 2000;

  var worker = null;
  var starting = null;
  var idleTimer = null;
  var progressFn = null;
  var libLoading = null;

  function abs(path) {
    try { return new URL(BASE + path, root.location.href).href; } catch (e) { return BASE + path; }
  }

  // Picks the faster engine build when this device's WebView can run WebAssembly SIMD.
  function simdSupported() {
    try {
      var bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
      return typeof WebAssembly === "object" && WebAssembly.validate(bytes);
    } catch (e) { return false; }
  }

  function loadLibrary() {
    if (root.Tesseract) return Promise.resolve(root.Tesseract);
    if (libLoading) return libLoading;
    libLoading = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = abs("tesseract.min.js");
      s.onload = function () { root.Tesseract ? resolve(root.Tesseract) : reject(new Error("The receipt reader didn't load.")); };
      s.onerror = function () { libLoading = null; reject(new Error("The receipt reader is missing from this copy of the app.")); };
      document.head.appendChild(s);
    });
    return libLoading;
  }

  function getWorker() {
    clearTimeout(idleTimer);
    if (worker) return Promise.resolve(worker);
    if (starting) return starting;
    starting = loadLibrary().then(function (T) {
      return T.createWorker("eng", 1 /* LSTM only */, {
        workerPath: abs("worker.min.js"),
        corePath: abs(simdSupported() ? "tesseract-core-simd-lstm.wasm.js" : "tesseract-core-lstm.wasm.js"),
        langPath: abs("").replace(/\/$/, ""),
        gzip: true,
        cacheMethod: "none",
        workerBlobURL: false,
        logger: function (m) {
          if (progressFn && m && m.status === "recognizing text") progressFn(0.15 + 0.85 * (m.progress || 0), "Reading the words");
          else if (progressFn && m && /loading/.test(m.status || "")) progressFn(0.1 * (m.progress || 0), "Getting the reader ready");
        },
      });
    }).then(function (w) {
      return w.setParameters({ preserve_interword_spaces: "1" }).then(function () {
        worker = w;
        starting = null;
        return w;
      });
    }, function (err) {
      starting = null;
      throw err;
    });
    return starting;
  }

  function scheduleRelease() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(release, IDLE_MS);
  }

  function release() {
    clearTimeout(idleTimer);
    var w = worker;
    worker = null;
    if (w) { try { w.terminate(); } catch (e) { /* already gone */ } }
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

  // Shrinks big phone photos and turns them gray with a little extra contrast, which reads faster
  // and better than the raw colour photo.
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
    return Promise.all([prepare(file), getWorker()]).then(function (r) {
      return r[1].recognize(r[0]);
    }).then(function (res) {
      progressFn = null;
      scheduleRelease();
      var d = (res && res.data) || {};
      return { text: String(d.text || ""), confidence: Math.round(d.confidence || 0), ms: Date.now() - t0 };
    }, function (err) {
      progressFn = null;
      release();
      throw err instanceof Error ? err : new Error(String(err || "The receipt couldn't be read."));
    });
  }

  root.ReceiptReader = { read: read, prepare: prepare, release: release, simdSupported: simdSupported };
})(typeof window !== "undefined" ? window : this);
