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
 *
 * The page itself fetches the engine's files and hands them to the engine's worker as blob URLs,
 * and puts the English model where the worker reads it (IndexedDB, the same store tesseract.js
 * uses for its cache). The worker then makes no requests of its own, because an Android WebView
 * doesn't always pass a worker's requests to the app's local files. If the engine still hasn't
 * moved after a while, the read stops with a plain message rather than spinning forever.
 */
(function (root) {
  "use strict";

  var BASE = (root.VICTIS_OCR_BASE || "vendor/tesseract/").replace(/\/?$/, "/");
  var IDLE_MS = 60000;
  var MAX_SIDE = 2000;
  var STALL_MS = 90000;
  // The Android build tools unpack .gz files when they package an app, so there the model arrives
  // as eng.traineddata. On a computer it is still eng.traineddata.gz. Either works.
  var MODELS = ["eng.traineddata.gz", "eng.traineddata"];
  var modelName = MODELS[0];
  var CACHE_PATH = "victis-ocr/eng-4.0.0_best_int"; // tesseract.js reads CACHE_PATH + "/eng.traineddata"
  var log = root.__victisOcrLog = []; // what the engine reported, for the emulator check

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

  function fetchBytes(name) {
    return fetch(abs(name)).then(function (r) {
      if (!r.ok) throw new Error("missing " + name);
      return r.arrayBuffer();
    });
  }

  var blobs = {};
  function blobUrl(name) {
    if (blobs[name]) return Promise.resolve(blobs[name]);
    return fetchBytes(name).then(function (b) {
      blobs[name] = URL.createObjectURL(new Blob([b], { type: "text/javascript" }));
      return blobs[name];
    });
  }

  // The same database and store idb-keyval (inside tesseract.js) opens by default.
  function keyval(mode, fn) {
    return new Promise(function (resolve, reject) {
      if (!root.indexedDB) { reject(new Error("no IndexedDB")); return; }
      var req = root.indexedDB.open("keyval-store");
      req.onupgradeneeded = function () { req.result.createObjectStore("keyval"); };
      req.onerror = function () { reject(req.error || new Error("IndexedDB")); };
      req.onsuccess = function () {
        var db = req.result, tx, out;
        try { tx = db.transaction("keyval", mode); out = fn(tx.objectStore("keyval")); }
        catch (e) { db.close(); reject(e); return; }
        tx.oncomplete = function () { db.close(); resolve(out && "result" in out ? out.result : undefined); };
        tx.onerror = tx.onabort = function () { db.close(); reject(tx.error || new Error("IndexedDB")); };
      };
    });
  }

  function fetchModel(i) {
    return fetchBytes(MODELS[i]).then(function (b) { modelName = MODELS[i]; return b; }, function (e) {
      if (i + 1 < MODELS.length) return fetchModel(i + 1);
      throw e;
    });
  }

  // Puts the English model where the worker reads it. Resolves true when it's there.
  function placeModel() {
    var key = CACHE_PATH + "/eng.traineddata";
    return keyval("readonly", function (st) { return st.get(key); }).then(function (have) {
      if (have && have.byteLength > 100000) return true;
      return fetchModel(0).then(function (b) {
        return keyval("readwrite", function (st) { return st.put(new Uint8Array(b), key); }).then(function () { return true; });
      });
    }).catch(function (e) { log.push("model not placed: " + (e && e.message)); return false; });
  }

  function getWorker() {
    clearTimeout(idleTimer);
    if (worker) return Promise.resolve(worker);
    if (starting) return starting;
    var core = simdSupported() ? "tesseract-core-simd-lstm.wasm.js" : "tesseract-core-lstm.wasm.js";
    var mine = starting = loadLibrary().then(function (T) {
      return Promise.all([blobUrl("worker.min.js"), blobUrl(core), placeModel()]).then(function (r) {
        log.push("files ready, model in store: " + r[2]);
        var stall = null;
        return new Promise(function (resolve, reject) {
          function watch() {
            clearTimeout(stall);
            stall = setTimeout(function () { fail("stalled"); }, STALL_MS);
          }
          function fail(why) {
            clearTimeout(stall);
            log.push(why);
            reject(new Error("The receipt reader couldn't start on this device. You can type the details in instead."));
          }
          watch();
          T.createWorker("eng", 1 /* LSTM only */, {
            workerPath: r[0],
            corePath: r[1] + "#.js", // tesseract.js wants a path ending in "js"; a blob URL ignores the #
            langPath: abs("").replace(/\/$/, ""),
            cachePath: CACHE_PATH,
            cacheMethod: r[2] ? "readOnly" : "none",
            gzip: /\.gz$/.test(modelName),
            workerBlobURL: false,
            errorHandler: function (e) { if (starting === mine) fail("error: " + String(e)); else log.push("error: " + String(e)); },
            logger: function (m) {
              if (!m) return;
              watch();
              if (log.length < 200) log.push((m.status || "") + " " + Math.round((m.progress || 0) * 100));
              if (!progressFn) return;
              if (m.status === "recognizing text") progressFn(0.15 + 0.85 * (m.progress || 0), "Reading the words");
              else if (/loading|initializ/.test(m.status || "")) progressFn(0.02 + 0.1 * (m.progress || 0), "Getting the reader ready");
            },
          }).then(function (w) {
            clearTimeout(stall);
            if (starting !== mine) { try { w.terminate(); } catch (e) { /* gone */ } return; }
            resolve(w);
          }, function (err) {
            clearTimeout(stall);
            log.push("start failed: " + String(err && err.message || err));
            reject(err instanceof Error ? err : new Error("The receipt reader couldn't start: " + String(err)));
          });
        });
      });
    }).then(function (w) {
      return w.setParameters({ preserve_interword_spaces: "1" }).then(function () {
        worker = w;
        starting = null;
        return w;
      });
    }, function (err) {
      if (starting === mine) starting = null;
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
