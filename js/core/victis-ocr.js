/*
 * Victis OCR loader: starts the on-device text reader (ocr-engine.js) in a Web Worker and talks to it.
 *
 * Every file comes from this app's own folder (lib/ocr/ by default). The page fetches them itself and hands the
 * bytes to the worker, so the worker never needs a network or a file path. If a worker can't start, the same
 * reader runs on the page. Nothing here talks to any server but the app's own.
 *
 * This file is shared, unchanged, by Payday Life, Victis Budget and Home and Warranty Life.
 *
 *   const reader = await VictisOcr.create({ base: "lib/ocr/", onProgress: (stage, f) => ... });
 *   const result = await reader.read(blobOrCanvasOrImageData, (stage, f) => ...);
 *     -> { text, confidence, lines: [{ text, confidence, box, words }], width, height }
 *   reader.release();
 *
 * Stages: "loading" (files, 0 to 1), then for each photo "finding" (where the text is) and "reading" (0 to 1).
 * VictisOcr.percent(stage, f) turns a stage into one number from 0 to 100 for a progress bar.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.VictisOcr = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // The reader's files, all from npm, each pinned by SHA-256 when it's copied into the app (see THIRD-PARTY.md).
  var FILES = {
    engine: "ocr-engine.js", // Victis (Apache-2.0)
    ort: "ort.wasm.bundle.min.mjs", // onnxruntime-web 1.31.1 (Microsoft, MIT)
    wasm: "ort-wasm-simd-threaded.wasm", // onnxruntime-web 1.31.1 (Microsoft, MIT)
    det: "ch_PP-OCRv4_det_infer.onnx", // PaddleOCR PP-OCRv4 mobile text finder (Baidu, Apache-2.0)
    rec: "ch_PP-OCRv4_rec_infer.onnx", // PaddleOCR PP-OCRv4 mobile text reader (Baidu, Apache-2.0)
  };
  var MAX_SIDE = 2560; // photos are made no bigger than this before reading (the reader doesn't need more)

  function percent(stage, f) {
    f = Math.max(0, Math.min(1, Number(f) || 0));
    if (stage === "loading") return Math.round(f * 30);
    if (stage === "finding") return 30 + Math.round(f * 10);
    if (stage === "reading") return 40 + Math.round(f * 60);
    return 0;
  }

  // ---- The worker ----------------------------------------------------------------------------------------
  // This function's source becomes the worker (a blob made on this page). It gets the engine's and ONNX Runtime's
  // code as text and the model bytes from the page.
  function workerMain() {
    var engine = null;
    function code(text) { return URL.createObjectURL(new Blob([text], { type: "text/javascript" })); }
    function start(m) {
      importScripts(code(m.engine));
      return import(code(m.ort)).then(function (ort) {
        ort.env.wasm.numThreads = 1; // no SharedArrayBuffer needed, works on any phone
        ort.env.wasm.proxy = false;
        // The bytes are given; the path (to the same file in this app) only keeps ONNX Runtime from working one out
        // from its own blob: address. A path for "mjs" is left out on purpose: the bundle has that code inside.
        ort.env.wasm.wasmPaths = { wasm: m.wasmUrl };
        ort.env.wasm.wasmBinary = m.wasm;
        return self.VictisOcrEngine.create(ort, { det: new Uint8Array(m.det), rec: new Uint8Array(m.rec) });
      }).then(function (e) { engine = e; });
    }
    self.onmessage = function (ev) {
      var m = ev.data, id = m.id;
      var done = function (r) { self.postMessage({ id: id, ok: true, result: r }); };
      var fail = function (e) { self.postMessage({ id: id, ok: false, error: String((e && e.message) || e) }); };
      try {
        if (m.type === "start") start(m).then(function () { done(null); }, fail);
        else if (m.type === "read") {
          engine.read(m.img, function (stage, f) { self.postMessage({ id: id, progress: [stage, f] }); }).then(done, fail);
        }
      } catch (e) { fail(e); }
    };
  }

  // ---- Files ---------------------------------------------------------------------------------------------
  function urlsFor(opts) {
    var base = new URL(opts.base || "lib/ocr/", document.baseURI).href;
    if (!/\/$/.test(base)) base += "/";
    var urls = {}, names = Object.assign({}, FILES, opts.files || {});
    Object.keys(names).forEach(function (k) {
      var u = new URL(names[k], base);
      if (u.origin !== location.origin) throw new Error("The reader's files must come from this app.");
      urls[k] = u.href;
    });
    return { base: base, urls: urls };
  }

  // Fetches every file, reporting progress by bytes (or by files when the size isn't given).
  function load(urls, onProgress) {
    var keys = Object.keys(urls), got = {}, total = {}, done = {}, heard = {}, last = 0;
    function tell() {
      var g = 0, t = 0, known = true;
      keys.forEach(function (k) { if (!heard[k] || !total[k]) known = false; g += got[k] || 0; t += total[k] || 0; });
      // By bytes once every file's size is known; until then by files done. Never goes backwards.
      var f = known && t ? g / t : keys.filter(function (k) { return done[k]; }).length / keys.length;
      if (f > last) { last = f; if (onProgress) onProgress("loading", f); }
    }
    return Promise.all(keys.map(function (k) {
      return fetch(urls[k]).then(function (res) {
        if (!res.ok) throw new Error("The reader couldn't load (" + res.status + ").");
        total[k] = Number(res.headers.get("content-length")) || 0;
        heard[k] = true;
        if (!res.body || !res.body.getReader) return res.arrayBuffer();
        var reader = res.body.getReader(), parts = [], n = 0;
        function pump() {
          return reader.read().then(function (r) {
            if (r.done) {
              var out = new Uint8Array(n), at = 0;
              parts.forEach(function (p) { out.set(p, at); at += p.length; });
              return out.buffer;
            }
            parts.push(r.value); n += r.value.length; got[k] = n; tell();
            return pump();
          });
        }
        return pump();
      }).then(function (buf) {
        done[k] = true; tell();
        return [k, buf];
      });
    })).then(function (list) {
      var out = {};
      list.forEach(function (e) { out[e[0]] = e[1]; });
      out.engine = new TextDecoder().decode(out.engine);
      out.ort = new TextDecoder().decode(out.ort);
      return out;
    });
  }

  // ---- Pictures ------------------------------------------------------------------------------------------
  function canvas(w, h) {
    if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
    var c = document.createElement("canvas"); c.width = w; c.height = h; return c;
  }
  // Anything a photo can be (a File or Blob, a canvas, an image, an ImageBitmap, ImageData or { data, width, height })
  // as RGBA pixels, no bigger than MAX_SIDE.
  function pixels(input) {
    if (input && input.data && input.width && input.height && !input.getContext) {
      return Promise.resolve({ data: new Uint8ClampedArray(input.data), width: input.width, height: input.height });
    }
    var src = (typeof Blob !== "undefined" && input instanceof Blob)
      ? createImageBitmap(input, { imageOrientation: "from-image" })
      : Promise.resolve(input);
    return src.then(function (img) {
      var w = img.naturalWidth || img.videoWidth || img.width, h = img.naturalHeight || img.videoHeight || img.height;
      if (!w || !h) throw new Error("That picture is empty.");
      var r = Math.min(1, MAX_SIDE / Math.max(w, h)), W = Math.max(1, Math.round(w * r)), H = Math.max(1, Math.round(h * r));
      var c = canvas(W, H), ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, W, H);
      if (img.close && img !== input) img.close();
      var d = ctx.getImageData(0, 0, W, H);
      return { data: d.data, width: W, height: H };
    });
  }

  // ---- Starting --------------------------------------------------------------------------------------------
  function inWorker(files, wasmUrl) {
    var src = "(" + workerMain.toString() + ")();";
    var url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
    var w = new Worker(url), waiting = {}, next = 1;
    URL.revokeObjectURL(url);
    function ask(msg, transfer, onProgress) {
      return new Promise(function (resolve, reject) {
        var id = next++;
        waiting[id] = { resolve: resolve, reject: reject, onProgress: onProgress };
        msg.id = id;
        w.postMessage(msg, transfer || []);
      });
    }
    w.onmessage = function (ev) {
      var m = ev.data, wt = m && waiting[m.id];
      if (!wt) return;
      if (m.progress) { if (wt.onProgress) { try { wt.onProgress(m.progress[0], m.progress[1]); } catch (e) { /* display only */ } } return; }
      delete waiting[m.id];
      if (m.ok) wt.resolve(m.result); else wt.reject(new Error(m.error));
    };
    w.onerror = function (ev) {
      var err = new Error((ev && ev.message) || "The reader couldn't start.");
      Object.keys(waiting).forEach(function (id) { waiting[id].reject(err); delete waiting[id]; });
    };
    return ask({ type: "start", engine: files.engine, ort: files.ort, wasm: files.wasm, det: files.det, rec: files.rec, wasmUrl: wasmUrl },
      [files.wasm, files.det, files.rec]).then(function () {
      return {
        read: function (img, onProgress) { return ask({ type: "read", img: img }, [img.data.buffer], onProgress); },
        release: function () { w.terminate(); },
        inWorker: true,
      };
    }, function (e) { w.terminate(); throw e; });
  }

  function onPage(files, wasmUrl) {
    var code = function (text) { return URL.createObjectURL(new Blob([text], { type: "text/javascript" })); };
    var Engine = typeof VictisOcrEngine !== "undefined" ? VictisOcrEngine : null;
    var engineReady = Engine ? Promise.resolve(Engine) : new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = code(files.engine);
      s.onload = function () { resolve(window.VictisOcrEngine); };
      s.onerror = function () { reject(new Error("The reader couldn't start.")); };
      document.head.appendChild(s);
    });
    return Promise.all([engineReady, import(code(files.ort))]).then(function (got) {
      var ort = got[1];
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      ort.env.wasm.wasmPaths = { wasm: wasmUrl };
      ort.env.wasm.wasmBinary = files.wasm;
      return got[0].create(ort, { det: new Uint8Array(files.det), rec: new Uint8Array(files.rec) });
    }).then(function (e) {
      return { read: function (img, onProgress) { return e.read(img, onProgress); }, release: function () { e.release(); }, inWorker: false };
    });
  }

  /**
   * Starts the reader. opts: { base: folder of the files (default "lib/ocr/"), files: other file names,
   * onProgress(stage, f), worker: false to run on the page }. Resolves to { read(input, onProgress), release(),
   * inWorker, files }.
   */
  function create(opts) {
    opts = opts || {};
    var where;
    try { where = urlsFor(opts); } catch (e) { return Promise.reject(e); }
    if (typeof WebAssembly !== "object") return Promise.reject(new Error("This browser can't run the reader."));
    var useWorker = opts.worker !== false && typeof Worker !== "undefined";
    var started = load(where.urls, opts.onProgress).then(function (files) {
      if (!useWorker) return onPage(files, where.urls.wasm);
      return inWorker(files, where.urls.wasm).catch(function (e) {
        // Some WebViews can't run a worker like this. The files were handed over, so fetch them again for the page.
        if (typeof console !== "undefined") console.warn("OCR worker:", e && e.message);
        return load(where.urls, null).then(function (again) { return onPage(again, where.urls.wasm); });
      });
    });
    return started.then(function (eng) {
      var queue = Promise.resolve();
      return {
        // One photo at a time.
        read: function (input, onProgress) {
          var run = queue.then(function () { return pixels(input); }).then(function (img) { return eng.read(img, onProgress); });
          queue = run.catch(function () {});
          return run;
        },
        release: function () { eng.release(); },
        inWorker: eng.inWorker,
        files: Object.keys(where.urls).map(function (k) { return where.urls[k]; }),
      };
    });
  }

  // WebAssembly SIMD (Chrome and Android WebView 91+, Safari 16.4+, Firefox 89+): ONNX Runtime Web needs it.
  function simdSupported() {
    try {
      return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    } catch (e) { return false; }
  }

  return { create: create, percent: percent, simdSupported: simdSupported, FILES: FILES, MAX_SIDE: MAX_SIDE };
});
