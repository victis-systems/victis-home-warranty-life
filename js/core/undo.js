/*
 * The undo copy kept on this device after "Delete everything" (and anything else that removes a lot at once,
 * like bringing back a backup over what's there). Nothing here goes online, and the copy is never put in a
 * backup file.
 *
 *   var u = VictisUndo.create({ key: "homewarrantylife.v1.undo", scrub: function (copy) { return copy; } })
 *   u.snapshot(label, data) -> true, or false when the device has no room (nothing was kept)
 *   u.list()                -> [{ at, label, data }], newest first, at most 3, none older than 30 days
 *   u.drop(at)              -> takes the copy saved at that time off the list
 *   u.clear()               -> deletes every copy
 *   VictisUndo.isDevTab(win) -> true when the app runs as a tab inside Victis Dev (its /apps/ tabs on the dev. site),
 *                              where every app shares one storage and "Delete everything" is never shown.
 *                              Tests can force it with window.__victisDevTab = true (or false).
 *
 * `scrub` gets a deep copy of the data and blanks anything secret (AI keys, a PIN) before it is stored.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.VictisUndo = api;
})(typeof window !== "undefined" ? window : this, function () {
  "use strict";

  var KEEP = 3;
  var DAYS = 30;
  var DAY_MS = 86400000;

  function isDevTab(win) {
    if (!win) return false;
    if (win.__victisDevTab === true) return true;
    if (win.__victisDevTab === false) return false;
    var loc = win.location || {};
    return String(loc.hostname || "").split(".")[0] === "dev" && String(loc.pathname || "").indexOf("/apps/") === 0;
  }

  function create(opts) {
    var key = opts.key;
    var scrub = opts.scrub || function (d) { return d; };
    var now = opts.now || function () { return Date.now(); };
    function store() { return opts.storage || window.localStorage; }

    function readRaw() {
      try {
        var a = JSON.parse(store().getItem(key) || "[]");
        return Array.isArray(a) ? a : [];
      } catch (e) {
        return [];
      }
    }
    function fresh(all) {
      var cut = now() - DAYS * DAY_MS;
      return all.filter(function (s) {
        if (!s || typeof s !== "object" || !s.data || typeof s.data !== "object") return false;
        var t = Date.parse(s.at);
        return isFinite(t) && t > cut;
      }).sort(function (a, b) { return Date.parse(b.at) - Date.parse(a.at); }).slice(0, KEEP);
    }
    function write(all) {
      if (!all.length) store().removeItem(key);
      else store().setItem(key, JSON.stringify(all));
    }
    function list() {
      var raw = readRaw();
      var out = fresh(raw);
      if (out.length !== raw.length) { try { write(out); } catch (e) { /* the read still answers */ } }
      return out;
    }
    function snapshot(label, data) {
      var copy;
      try { copy = scrub(JSON.parse(JSON.stringify(data))); } catch (e) { return false; }
      var entry = { at: new Date(now()).toISOString(), label: String(label == null ? "" : label).slice(0, 200), data: copy };
      var keep = [entry].concat(list()).slice(0, KEEP);
      // Out of room: let the oldest copies go first, and only fail when even this one copy won't fit.
      while (keep.length) {
        try { write(keep); return true; } catch (e) { keep.pop(); }
      }
      return false;
    }
    function drop(at) {
      var all = list();
      for (var i = 0; i < all.length; i++) {
        if (all[i].at === at) { all.splice(i, 1); try { write(all); } catch (e) { /* ignore */ } return true; }
      }
      return false;
    }
    function clear() {
      try { store().removeItem(key); } catch (e) { /* ignore */ }
    }
    return { key: key, snapshot: snapshot, list: list, drop: drop, clear: clear };
  }

  return { create: create, isDevTab: isDevTab, KEEP: KEEP, DAYS: DAYS };
});
