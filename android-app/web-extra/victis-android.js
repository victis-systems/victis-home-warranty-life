/*
 * Victis Android glue. Loaded first in the Android build only; the web app's
 * own index.html is not changed in the repo.
 *
 * 1. Libraries the page loads from cdnjs (JSZip, SheetJS) are served from
 *    inside the app instead, so the Android app needs no internet access.
 * 2. File "downloads" (backups, CSV/Excel exports, photos) go to Android's
 *    "Save to" screen, because Android's WebView ignores <a download>.
 * 3. The status bar and navigation bar are kept outside the page, so content
 *    never sits under them.
 * 4. Back button hook: the page's own back function (Home and Warranty Life's
 *    window.homeWarrantyBack) closes the top screen first; the page can also
 *    listen for "victisandroidback" and call preventDefault().
 * 6. Voice entry through the phone's own on-device speech recogniser.
 * 7. Unsaved typing survives Android closing the app in the background.
 * 8. TalkBack names for buttons that show only a symbol.
 */
(function () {
  "use strict";

  // ---- 1. Local copies of cdnjs libraries ----------------------------------
  var CDN = "https://cdnjs.cloudflare.com/ajax/libs/";
  function localUrl(url) {
    if (typeof url === "string" && url.indexOf(CDN) === 0) {
      return "/vendor/cdnjs/" + url.slice(CDN.length);
    }
    return url;
  }
  try {
    var srcDesc = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, "src");
    if (srcDesc && srcDesc.set) {
      Object.defineProperty(HTMLScriptElement.prototype, "src", {
        configurable: true,
        enumerable: srcDesc.enumerable,
        get: srcDesc.get,
        set: function (v) { srcDesc.set.call(this, localUrl(v)); }
      });
    }
    var setAttr = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
      if (this instanceof HTMLScriptElement && String(name).toLowerCase() === "src") {
        value = localUrl(value);
      }
      return setAttr.call(this, name, value);
    };
  } catch (e) { /* leave the page working even if this fails */ }

  // ---- 2. Saving files -------------------------------------------------------
  var blobs = new Map();
  try {
    var createURL = URL.createObjectURL.bind(URL);
    var revokeURL = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = function (obj) {
      var url = createURL(obj);
      if (obj instanceof Blob) blobs.set(url, obj);
      return url;
    };
    URL.revokeObjectURL = function (url) {
      // The page often revokes right after click(); keep the blob long enough
      // for the save to finish.
      setTimeout(function () { blobs.delete(url); revokeURL(url); }, 120000);
    };
  } catch (e) { /* ignore */ }

  function plugin() {
    var cap = window.Capacitor;
    return cap && typeof cap.nativePromise === "function" ? cap : null;
  }

  function dataUrlToBlob(href) {
    var comma = href.indexOf(",");
    var meta = href.slice(5, comma);
    var body = href.slice(comma + 1);
    var mime = meta.split(";")[0] || "application/octet-stream";
    var bytes;
    if (/;base64/i.test(meta)) {
      var bin = atob(body);
      bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(body));
    }
    return new Blob([bytes], { type: mime });
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () {
        var s = String(r.result);
        resolve(s.slice(s.indexOf(",") + 1));
      };
      r.onerror = function () { reject(r.error); };
      r.readAsDataURL(blob);
    });
  }

  var CHUNK = 3 * 1024 * 1024; // multiple of 3, so each chunk is clean base64

  function saveBlob(blob, name) {
    var cap = plugin();
    if (!cap) return Promise.reject(new Error("Android bridge not ready"));
    var mime = blob.type || "application/octet-stream";
    return cap.nativePromise("VictisSaveFile", "begin", { name: name, mime: mime }).then(function (res) {
      var id = res.id;
      var offset = 0;
      function next() {
        if (offset >= blob.size) {
          return cap.nativePromise("VictisSaveFile", "finish", { id: id });
        }
        var part = blob.slice(offset, offset + CHUNK);
        offset += CHUNK;
        return blobToBase64(part).then(function (b64) {
          return cap.nativePromise("VictisSaveFile", "append", { id: id, data: b64 });
        }).then(next);
      }
      return next();
    });
  }

  function handleDownload(a) {
    var href = a.href || a.getAttribute("href") || "";
    var name = a.getAttribute("download") || "download";
    var blob = null;
    if (href.indexOf("blob:") === 0) {
      blob = blobs.get(href) || null;
      if (!blob) {
        fetch(href).then(function (r) { return r.blob(); })
          .then(function (b) { return saveBlob(b, name); })
          .catch(function (e) { console.error("Save failed:", e); });
        return true;
      }
    } else if (href.indexOf("data:") === 0) {
      try { blob = dataUrlToBlob(href); } catch (e) { blob = null; }
    }
    if (!blob) return false;
    saveBlob(blob, name).catch(function (e) { console.error("Save failed:", e); });
    return true;
  }

  function isDownloadLink(a) {
    if (!a || !a.hasAttribute || !a.hasAttribute("download")) return false;
    var href = a.getAttribute("href") || "";
    return href.indexOf("blob:") === 0 || href.indexOf("data:") === 0;
  }

  try {
    var anchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (isDownloadLink(this) && handleDownload(this)) return;
      return anchorClick.apply(this, arguments);
    };
    document.addEventListener("click", function (ev) {
      var a = ev.target && ev.target.closest ? ev.target.closest("a") : null;
      if (isDownloadLink(a) && handleDownload(a)) {
        ev.preventDefault();
      }
    }, true);
  } catch (e) { /* ignore */ }

  // ---- 3. Keep the system bars outside the page -----------------------------
  // Capacitor lays the page edge to edge when the page asks for
  // viewport-fit=cover. The app only pads for the bottom bar, so ask for the
  // standard layout instead and let Android keep the bars clear.
  try {
    var vp = document.querySelector('meta[name="viewport"]');
    if (vp) {
      vp.setAttribute("content", vp.getAttribute("content").replace(/,?\s*viewport-fit=cover/i, ""));
    }
  } catch (e) { /* ignore */ }

  // ---- 4. Back button hook ---------------------------------------------------
  window.__victisAndroidBack = function () {
    // The page's own back function closes an open sheet or screen and says
    // whether it did.
    var pageBack = window.homeWarrantyBack;
    if (typeof pageBack === "function") {
      try { if (pageBack() === true) return true; } catch (e) { /* ignore */ }
    }
    var ev = new CustomEvent("victisandroidback", { cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  };
  // ---- 6. Voice entry ---------------------------------------------------------
  // Android's WebView has no Web Speech API. When the app ships the
  // VictisSpeech plugin, give the page a small SpeechRecognition that hands
  // the work to the phone's own on-device recogniser.
  try {
    var hasSpeech = function () {
      var cap = window.Capacitor;
      return !!(cap && typeof cap.isPluginAvailable === "function" && cap.isPluginAvailable("VictisSpeech") &&
        typeof cap.nativePromise === "function");
    };
    if (hasSpeech() && !window.SpeechRecognition && !window.webkitSpeechRecognition) {
      var VictisSpeechRecognition = function () {
        this.lang = "en-US";
        this.continuous = false;
        this.interimResults = false;
        this.maxAlternatives = 1;
        this.onstart = null;
        this.onend = null;
        this.onerror = null;
        this.onresult = null;
        this._active = false;
      };
      var fire = function (rec, name, ev) {
        var fn = rec["on" + name];
        if (typeof fn === "function") {
          try { fn.call(rec, ev || {}); } catch (e) { /* ignore */ }
        }
      };
      VictisSpeechRecognition.prototype.start = function () {
        var rec = this;
        if (rec._active) return;
        rec._active = true;
        fire(rec, "start");
        window.Capacitor.nativePromise("VictisSpeech", "listen", { lang: rec.lang || "en-US" }).then(function (r) {
          var texts = (r && r.results) || [];
          if (texts.length && rec._active) {
            var alt = { transcript: String(texts[0]), confidence: 1 };
            var result = [alt];
            result.isFinal = true;
            var list = [result];
            fire(rec, "result", { results: list, resultIndex: 0 });
          } else if (rec._active) {
            fire(rec, "error", { error: "no-speech" });
          }
        }, function (err) {
          if (rec._active) fire(rec, "error", { error: (err && err.code) || "aborted", message: err && err.message });
        }).then(function () {
          rec._active = false;
          fire(rec, "end");
        });
      };
      VictisSpeechRecognition.prototype.stop = function () {
        window.Capacitor.nativePromise("VictisSpeech", "stop", {}).catch(function () {});
      };
      VictisSpeechRecognition.prototype.abort = function () {
        this._active = false;
        this.stop();
      };
      window.SpeechRecognition = VictisSpeechRecognition;
    }
  } catch (e) { /* ignore */ }
  // ---- 7. Unsaved typing survives the app being closed in the background ---
  // Android may end the app while it sits in the background, and the page
  // then starts fresh, so a half-typed note would be gone. When the app goes
  // to the background, what the person typed (and has not saved) is kept on
  // the phone, and put back into the same box when it shows up again. Only
  // boxes the person typed in are kept, never a password or PIN box, and a
  // kept draft is dropped after six hours or once it has been put back.
  try {
    var DRAFTS = "victis_android_drafts";
    var DRAFT_MAX_AGE = 6 * 60 * 60 * 1000;
    var typed = new Set();
    var isTextBox = function (el) {
      if (!el || !el.tagName) return false;
      if (el.tagName === "TEXTAREA") return true;
      if (el.tagName !== "INPUT") return false;
      var t = (el.getAttribute("type") || "text").toLowerCase();
      if (["text", "search", "number", "email", "url"].indexOf(t) < 0) return false;
      var mode = (el.getAttribute("inputmode") || "").toLowerCase();
      var max = parseInt(el.getAttribute("maxlength") || "0", 10);
      if (mode === "numeric" && max > 0 && max <= 8) return false; // looks like a PIN
      if (/one-time-code|password/i.test(el.getAttribute("autocomplete") || "")) return false;
      return true;
    };
    var draftKey = function (el) {
      var k = el.id || el.getAttribute("name") || el.getAttribute("placeholder") || el.getAttribute("aria-label") || "";
      return k ? el.tagName + "|" + k : "";
    };
    document.addEventListener("input", function (ev) {
      if (ev.isTrusted && isTextBox(ev.target)) typed.add(ev.target);
    }, true);
    var keepDrafts = function () {
      var fields = {};
      var n = 0;
      typed.forEach(function (el) {
        if (!el.isConnected || !el.value) return;
        var k = draftKey(el);
        if (!k) return;
        (fields[k] = fields[k] || []).push(el.value);
        n++;
      });
      try {
        if (n) localStorage.setItem(DRAFTS, JSON.stringify({ t: Date.now(), f: fields }));
        else localStorage.removeItem(DRAFTS);
      } catch (e) { /* storage full or blocked */ }
    };
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "hidden") keepDrafts();
      // Back in front without being closed: the boxes still hold the text.
      else { try { localStorage.removeItem(DRAFTS); } catch (e) { /* ignore */ } }
    });
    window.addEventListener("pagehide", keepDrafts);

    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(DRAFTS) || "null"); } catch (e) { saved = null; }
    if (saved && saved.f && Date.now() - saved.t < DRAFT_MAX_AGE) {
      var pending = saved.f;
      // A page can draw a box, then draw it again a moment later (for
      // example once its data has loaded), so a draft is offered to matching
      // empty boxes for a few seconds before it counts as put back. A box the
      // person empties after that is left empty.
      var GRACE = 15000;
      var filledAt = {};
      var filledEls = new WeakSet();
      var putBack = function () {
        var now = Date.now();
        var used = {};
        var boxes = document.querySelectorAll("textarea,input");
        for (var i = 0; i < boxes.length; i++) {
          var el = boxes[i];
          if (!isTextBox(el) || el.value || filledEls.has(el)) continue;
          var k = draftKey(el);
          var list = k && pending[k];
          if (!list) continue;
          var n = used[k] || 0;
          if (n >= list.length) continue;
          used[k] = n + 1;
          var proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, "value").set.call(el, list[n]);
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          filledEls.add(el);
          typed.add(el);
          if (!filledAt[k]) filledAt[k] = now;
        }
        var left = 0;
        for (var key in pending) {
          if (filledAt[key] && now - filledAt[key] > GRACE) delete pending[key];
          else left++;
        }
        try {
          if (left) localStorage.setItem(DRAFTS, JSON.stringify({ t: saved.t, f: pending }));
          else localStorage.removeItem(DRAFTS);
        } catch (e) { /* ignore */ }
        return left;
      };
      var watch = function () {
        if (!putBack()) return;
        var mo = new MutationObserver(function () { if (!putBack()) mo.disconnect(); });
        mo.observe(document.documentElement, { childList: true, subtree: true });
        var tidy = setInterval(function () { if (!putBack()) { mo.disconnect(); clearInterval(tidy); } }, GRACE);
        setTimeout(function () { mo.disconnect(); clearInterval(tidy); }, DRAFT_MAX_AGE);
      };
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watch);
      else watch();
    } else {
      try { localStorage.removeItem(DRAFTS); } catch (e) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }

  // ---- 8. TalkBack names for symbol-only buttons ------------------------------
  // A few buttons show only a symbol, which TalkBack reads out as "gear" or
  // "multiplication x". Give those a plain name. Buttons that already have a
  // name are left alone.
  try {
    var SYMBOL_NAMES = { "⚙": "Settings", "⚙️": "Settings", "🗑": "Delete", "🗑️": "Delete", "+": "Add", "\uD83C\uDFA4": "Voice entry" };
    var CROSSES = ["✕", "✖", "×", "❌"];
    var inFixed = function (el) {
      for (var p = el; p && p !== document.body; p = p.parentElement) {
        var pos = getComputedStyle(p).position;
        if (pos === "fixed" || pos === "sticky") return true;
      }
      return false;
    };
    var nameButtons = function () {
      var btns = document.querySelectorAll("button:not([aria-label]),[role=button]:not([aria-label])");
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.getAttribute("title")) continue;
        var t = (b.textContent || "").trim();
        if (!t || t.length > 3) continue;
        var name = SYMBOL_NAMES[t];
        // A cross on a pop-up closes it; a cross on a list row deletes the row.
        if (!name && CROSSES.indexOf(t) >= 0) name = inFixed(b) ? "Close" : "Delete";
        if (name) b.setAttribute("aria-label", name);
      }
    };
    var queued = false;
    var nameSoon = function () {
      if (queued) return;
      queued = true;
      setTimeout(function () { queued = false; nameButtons(); }, 250);
    };
    var startNaming = function () {
      nameButtons();
      new MutationObserver(nameSoon).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startNaming);
    else startNaming();
  } catch (e) { /* ignore */ }
})();
