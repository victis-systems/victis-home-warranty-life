/*
 * Photo storage for Home and Warranty Life. Photos are too big for localStorage, so they live in the
 * browser's own database (IndexedDB) on this device. Nothing here goes online.
 *
 *   Photos.put(id, blob, thumbDataUrl) -> Promise
 *   Photos.get(id)  -> Promise<{ id, blob, thumb } | null>
 *   Photos.thumb(id) -> Promise<string | null>     (a small data: URL, cached in memory)
 *   Photos.url(id)  -> Promise<string | null>      (an object URL for the full photo)
 *   Photos.remove(id), Photos.all(), Photos.clear(), Photos.ids()
 *   Photos.shrink(file, maxSide, quality) -> Promise<Blob>   (a smaller JPEG for storage)
 *   Photos.makeThumb(blob, side) -> Promise<string>
 *
 * If IndexedDB can't be opened (a private browser window, for example), photos are kept in memory
 * for this visit only, and Photos.lasting is false so the page can say so.
 */
(function (root) {
  "use strict";

  var DB_NAME = "homewarrantylife";
  var STORE = "photos";
  var dbPromise = null;
  var memory = null; // fallback store when IndexedDB isn't there
  var thumbs = {};
  var urls = {};

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve) {
      if (!root.indexedDB) { memory = {}; api.lasting = false; resolve(null); return; }
      var req;
      try { req = root.indexedDB.open(DB_NAME, 1); } catch (e) { memory = {}; api.lasting = false; resolve(null); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { memory = {}; api.lasting = false; resolve(null); };
      req.onblocked = function () { /* another tab is upgrading; onsuccess follows */ };
    });
    return dbPromise;
  }

  function tx(mode, fn) {
    return open().then(function (db) {
      if (!db) return fn(null);
      return new Promise(function (resolve, reject) {
        var t = db.transaction(STORE, mode);
        var store = t.objectStore(STORE);
        var out;
        var r = fn(store);
        if (r && "onsuccess" in r) r.onsuccess = function () { out = r.result; };
        t.oncomplete = function () { resolve(out); };
        t.onerror = function () { reject(t.error || new Error("Couldn't save the photo.")); };
        t.onabort = function () { reject(t.error || new Error("Couldn't save the photo. The device may be out of space.")); };
      });
    });
  }

  function put(id, blob, thumb) {
    thumbs[id] = thumb || null;
    if (urls[id]) { URL.revokeObjectURL(urls[id]); delete urls[id]; }
    return tx("readwrite", function (s) {
      if (!s) { memory[id] = { id: id, blob: blob, thumb: thumb }; return null; }
      return s.put({ id: id, blob: blob, thumb: thumb || null });
    });
  }

  function get(id) {
    return tx("readonly", function (s) {
      if (!s) return null;
      return s.get(id);
    }).then(function (r) { return memory ? memory[id] || null : r || null; });
  }

  function thumb(id) {
    if (id in thumbs) return Promise.resolve(thumbs[id]);
    return get(id).then(function (r) { thumbs[id] = r ? r.thumb : null; return thumbs[id]; });
  }

  function url(id) {
    if (urls[id]) return Promise.resolve(urls[id]);
    return get(id).then(function (r) {
      if (!r || !r.blob) return null;
      urls[id] = URL.createObjectURL(r.blob);
      return urls[id];
    });
  }

  function remove(id) {
    delete thumbs[id];
    if (urls[id]) { URL.revokeObjectURL(urls[id]); delete urls[id]; }
    return tx("readwrite", function (s) {
      if (!s) { delete memory[id]; return null; }
      return s.delete(id);
    });
  }

  function all() {
    return tx("readonly", function (s) {
      if (!s) return null;
      return s.getAll();
    }).then(function (r) { return memory ? Object.keys(memory).map(function (k) { return memory[k]; }) : r || []; });
  }

  function ids() {
    return tx("readonly", function (s) {
      if (!s) return null;
      return s.getAllKeys();
    }).then(function (r) { return memory ? Object.keys(memory) : (r || []).map(String); });
  }

  function clear() {
    Object.keys(urls).forEach(function (k) { URL.revokeObjectURL(urls[k]); });
    thumbs = {}; urls = {};
    return tx("readwrite", function (s) {
      if (!s) { memory = {}; return null; }
      return s.clear();
    });
  }

  function loadImage(blob) {
    return new Promise(function (resolve, reject) {
      var u = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(u); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(u); reject(new Error("That file isn't a photo the app can open.")); };
      img.src = u;
    });
  }

  function draw(img, maxSide) {
    var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    if (!w || !h) throw new Error("That photo is empty.");
    var s = Math.min(1, maxSide / Math.max(w, h));
    var c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * s));
    c.height = Math.max(1, Math.round(h * s));
    var ctx = c.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  }

  function shrink(file, maxSide, quality) {
    return loadImage(file).then(function (img) {
      var c = draw(img, maxSide || 1600);
      return new Promise(function (resolve, reject) {
        if (!c.toBlob) { reject(new Error("This browser can't save photos.")); return; }
        c.toBlob(function (b) { b ? resolve(b) : reject(new Error("Couldn't shrink the photo.")); }, "image/jpeg", quality || 0.82);
      });
    });
  }

  function makeThumb(blob, side) {
    return loadImage(blob).then(function (img) {
      return draw(img, side || 240).toDataURL("image/jpeg", 0.7);
    });
  }

  var api = {
    lasting: true, put: put, get: get, thumb: thumb, url: url, remove: remove, all: all, ids: ids, clear: clear,
    shrink: shrink, makeThumb: makeThumb, open: open,
  };
  root.Photos = api;
})(typeof window !== "undefined" ? window : this);
