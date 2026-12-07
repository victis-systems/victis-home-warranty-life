/*
 * Home and Warranty Life: photos of your things, their receipts and warranty end dates, with a
 * reminder before a warranty runs out.
 *
 * Free and offline. Everything lives on this device: the list in localStorage, the photos in
 * IndexedDB (js/core/photos.js). Nothing is ever sent anywhere, except a bug report the person writes
 * and sends from More > Report a bug (js/victis-report-bug.js, the Victis kit). Receipts are read on the device
 * by Tesseract (js/core/receipt-reader.js) and turned into an item by js/core/receipt-parse.js.
 * Warranty dates and reminders are worked out in js/core/warranty.js.
 */
(function () {
  "use strict";

  var W = window.Warranty;
  var RP = window.ReceiptParse;
  var PH = window.Photos;
  var Z = window.Zip;

  var VERSION = "1.0.0";
  var STORE_KEY = "homewarrantylife.v1";
  var DRAFT_KEY = "homewarrantylife.draft";
  var APP_ID = "home-warranty-life";
  var LEADS = [60, 30, 14, 7, 1];
  var ROOMS = ["Kitchen", "Living room", "Bedroom", "Bathroom", "Laundry", "Garage", "Office", "Outside", "Basement", "Car"];
  var KINDS = ["Appliance", "Electronics", "Phone or computer", "Tools", "Furniture", "Heating and cooling", "Outdoor", "Other"];
  var PHOTO_KINDS = { item: "The item", receipt: "Receipt", label: "Model and serial label", other: "Other" };
  var WARRANTY_CHOICES = [
    ["none", "No warranty, or not sure"], ["3", "3 months"], ["6", "6 months"], ["12", "1 year"], ["24", "2 years"],
    ["36", "3 years"], ["60", "5 years"], ["120", "10 years"], ["life", "For life"], ["date", "It ends on a date I know"],
  ];
  var PLAN_CHOICES = [["12", "1 year"], ["24", "2 years"], ["36", "3 years"], ["48", "4 years"], ["60", "5 years"], ["date", "It ends on a date I know"]];

  // ---- Storage -------------------------------------------------------------------------------------------
  function blank() {
    return { v: 1, items: [], settings: { remind: { on: false, leads: [30, 7], time: "10:00" }, soonDays: 60, dateOrder: "mdy" } };
  }
  function str(v, max) { return String(v == null ? "" : v).slice(0, max || 500); }
  function cleanCoverage(c, plan) {
    if (!c || typeof c !== "object") return null;
    if (c.lifetime && !plan) return { lifetime: true };
    if (W.isDate(c.ends)) return plan ? { name: str(c.name, 80), ends: c.ends } : { ends: c.ends };
    var m = Math.round(Number(c.months));
    if (isFinite(m) && m > 0 && m <= 600) return plan ? { name: str(c.name, 80), months: m } : { months: m };
    return null;
  }
  function cleanItem(x) {
    var price = x.price == null || x.price === "" ? NaN : Number(x.price);
    return {
      id: str(x.id, 40), name: str(x.name, 120) || "Item", room: str(x.room, 60), kind: str(x.kind, 60),
      brand: str(x.brand, 80), model: str(x.model, 80), serial: str(x.serial, 80), store: str(x.store, 80),
      boughtOn: W.isDate(x.boughtOn) ? x.boughtOn : null, price: isFinite(price) && price >= 0 ? Math.round(price * 100) / 100 : null,
      warranty: cleanCoverage(x.warranty, false), plan: cleanCoverage(x.plan, true),
      claim: str(x.claim, 2000), notes: str(x.notes, 4000), remind: x.remind !== false,
      photos: Array.isArray(x.photos) ? x.photos.filter(function (p) { return p && p.id; }).slice(0, 30).map(function (p) {
        return { id: str(p.id, 40), kind: PHOTO_KINDS[p.kind] ? p.kind : "other" };
      }) : [],
      added: str(x.added, 40) || new Date().toISOString(), updated: str(x.updated, 40) || new Date().toISOString(),
    };
  }
  function clean(d) {
    var b = blank();
    if (!d || typeof d !== "object") return b;
    b.items = Array.isArray(d.items) ? d.items.filter(function (x) { return x && x.id; }).map(cleanItem) : [];
    var s = d.settings && typeof d.settings === "object" ? d.settings : {};
    var r = s.remind && typeof s.remind === "object" ? s.remind : {};
    var leads = Array.isArray(r.leads) ? r.leads.map(Number).filter(function (n) { return LEADS.indexOf(n) >= 0; }) : [30, 7];
    b.settings.remind = { on: !!r.on, leads: leads.length ? leads : [30, 7], time: /^\d\d:\d\d$/.test(r.time || "") ? r.time : "10:00" };
    b.settings.soonDays = [30, 60, 90].indexOf(Number(s.soonDays)) >= 0 ? Number(s.soonDays) : 60;
    b.settings.dateOrder = s.dateOrder === "dmy" ? "dmy" : "mdy";
    return b;
  }
  function load() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      return raw ? clean(JSON.parse(raw)) : blank();
    } catch (e) {
      return blank();
    }
  }
  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(data));
      phoneSoon();
      return true;
    } catch (e) {
      toast("Couldn't save. This device may be out of space.");
      return false;
    }
  }
  var data = load();

  // ---- The undo copy -------------------------------------------------------------------------------------
  // Before "Delete everything" (or a backup brought back over the list), the whole list is kept on this device
  // for 30 days under homewarrantylife.v1.undo, so it can be brought back from More. Never in a backup file.
  // The photos it uses stay in IndexedDB until the copy expires or is cleared (tidyPhotos lets them go then).
  var U = window.VictisUndo.create({ key: STORE_KEY + ".undo" });
  // Inside Victis Dev every app shares one storage, so "Delete everything" is never offered there.
  function isDevTab() { return window.VictisUndo.isDevTab(window); }
  function snapshot(label) { return U.snapshot(label, data); }
  function undoList() { return U.list(); }
  function heldBySnapshots() {
    var held = {};
    U.list().forEach(function (s) {
      (Array.isArray(s.data.items) ? s.data.items : []).forEach(function (it) {
        (it && Array.isArray(it.photos) ? it.photos : []).forEach(function (p) { if (p && p.id) held[p.id] = 1; });
      });
    });
    return held;
  }
  // Brings back the copy at `index` in undoList(). What's in the list now is kept as a copy first.
  function undo(index) {
    var entry = U.list()[index];
    if (!entry) return false;
    if (data.items.length) {
      if (!confirm("Bring back the copy from " + whenText(entry.at) + "? It replaces the " + plural(data.items.length, "thing") + " saved now, and those are kept as an undo copy.")) return false;
      if (!snapshot("The list before a copy was brought back")) {
        toast("There's no room on this device for a copy of what's here now, so nothing was changed.");
        return false;
      }
    }
    var before = data;
    data = clean(entry.data);
    if (!save()) { data = before; return false; }
    U.drop(entry.at);
    tab = "home"; view = null; stack = [];
    render();
    tidyPhotos();
    toast("Brought back: " + plural(data.items.length, "thing"));
    return true;
  }
  function clearUndo() {
    U.clear();
    tidyPhotos();
  }
  function whenText(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return "";
    var t = "";
    try { t = d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); } catch (e) { t = d.toISOString().slice(0, 16).replace("T", " "); }
    return t;
  }

  // ---- Small helpers -------------------------------------------------------------------------------------
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function today() { return W.today(); }
  function fmt(d) { return W.fmtDate(d); }
  // Reads an amount the way people type it: "10.50", "10,50", "1,050", "1.050,50" or "$12".
  function amount(v) {
    var t = String(v == null ? "" : v).trim().replace(/[\s$\u20ac\u00a3]/g, "");
    if (t === "") return NaN;
    if (/^\d+,\d{1,2}$/.test(t)) t = t.replace(",", ".");
    else if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
    else t = t.replace(/,/g, "");
    return /^\d*\.?\d+$/.test(t) ? Number(t) : NaN;
  }
  function money(n) {
    if (n == null || !isFinite(n)) return "";
    try { return Number(n).toLocaleString(undefined, { style: "currency", currency: "USD" }); }
    catch (e) { return "$" + Number(n).toFixed(2); }
  }
  function val(id) { var el = document.getElementById(id); return el ? el.value : ""; }
  function checked(id) { var el = document.getElementById(id); return !!(el && el.checked); }
  function find(id) { for (var i = 0; i < data.items.length; i++) if (data.items[i].id === id) return data.items[i]; return null; }
  function soonDays() { return data.settings.soonDays; }
  function statusOf(item) { return W.status(item, today(), soonDays()); }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many || one + "s"); }

  var toastTimer = null, toastUndo = null;
  // A short message at the bottom. With undo, it carries an Undo button for a few seconds, so deleting
  // something by mistake is one tap to fix instead of an "Are you sure?" box every time.
  function toast(msg, undo) {
    var t = document.getElementById("toast");
    toastUndo = undo || null;
    t.innerHTML = esc(msg) + (undo ? ' <button class="toast-undo" data-act="toast-undo">Undo</button>' : "");
    t.style.display = "block";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.style.display = "none"; toastUndo = null; }, undo ? 7000 : 3200);
  }
  function runUndo() {
    var f = toastUndo;
    toastUndo = null;
    document.getElementById("toast").style.display = "none";
    if (f) f();
  }

  // ---- Navigation ----------------------------------------------------------------------------------------
  var tab = "home";
  var view = null;   // a screen on top of the tab: { name, ... }
  var stack = [];
  var flash = null;  // { kind: "error" | "ok", text }
  var query = "";
  var sortBy = "soon";
  var scan = null;   // the receipt being read: { state, blob, thumb, result, error, progress, words, used: [] }

  function go(name, opts) {
    if (view) stack.push(view);
    view = Object.assign({ name: name }, opts || {});
    flash = null;
    render();
    window.scrollTo(0, 0);
  }
  function back() {
    if (!view) return false;
    if (view.name === "edit") dropDraftPhotos(view);
    view = stack.pop() || null;
    flash = null;
    render();
    window.scrollTo(0, 0);
    return true;
  }
  function setTab(t) {
    if (view && view.name === "edit") dropDraftPhotos(view);
    tab = t; view = null; stack = []; flash = null; render(); window.scrollTo(0, 0);
  }
  // Android's Back button asks this first (see android-app/web-extra/victis-android.js).
  window.homeWarrantyBack = function () {
    // The Report a bug screen is on top: close it first (the kit closes on Escape).
    if (document.querySelector(".vrb-back")) { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })); return true; }
    return back();
  };

  // ---- Render --------------------------------------------------------------------------------------------
  function render() {
    var app = document.getElementById("app");
    var html;
    if (view) html = ({ item: viewItem, edit: viewEdit, receipt: viewReceipt, photo: viewPhoto })[view.name]();
    else html = ({ home: viewHome, items: viewItems, more: viewMore })[tab]();
    app.innerHTML = html;
    renderNav();
    fillThumbs();
  }
  function renderNav() {
    var nav = document.getElementById("nav");
    var tabs = [["home", "Home"], ["items", "My things"], ["more", "More"]];
    nav.innerHTML = '<div class="inner">' + tabs.map(function (t) {
      return '<button data-tab="' + t[0] + '"' + (tab === t[0] && !view ? ' aria-current="page"' : "") + ">" + t[1] + "</button>";
    }).join("") + "</div>";
  }
  function backBtn() { return '<button class="link back" data-act="back">&larr; Back</button>'; }
  function flashHtml() {
    return flash ? '<div class="' + (flash.kind === "error" ? "error" : "notice") + '" role="alert">' + esc(flash.text) + "</div>" : "";
  }
  // Thumbnails are drawn as empty boxes first and filled in from the photo store.
  function fillThumbs() {
    var imgs = document.querySelectorAll("img[data-thumb]");
    Array.prototype.forEach.call(imgs, function (img) {
      var id = img.getAttribute("data-thumb");
      PH.thumb(id).then(function (src) {
        if (src && img.isConnected) { img.src = src; img.classList.add("loaded"); }
      });
    });
  }
  function thumbImg(id, alt, cls) {
    return '<img class="' + (cls || "thumb") + '" data-thumb="' + esc(id) + '" alt="' + esc(alt || "") + '" />';
  }
  function itemThumb(item) {
    var p = item.photos.filter(function (x) { return x.kind === "item"; })[0] || item.photos[0];
    return p ? thumbImg(p.id, "", "thumb") : '<span class="thumb none" aria-hidden="true">' + esc((item.name || "?").charAt(0).toUpperCase()) + "</span>";
  }

  function statusTag(item) {
    var s = statusOf(item);
    if (s.state === "soon") return '<span class="tag bad">' + esc(W.leftWords(s.daysLeft)) + "</span>";
    if (s.state === "active") return '<span class="tag">Covered</span>';
    if (s.state === "lifetime") return '<span class="tag">For life</span>';
    if (s.state === "ended") return '<span class="tag off">Ended</span>';
    return '<span class="tag off">No dates</span>';
  }
  function statusLine(item) {
    var s = statusOf(item);
    if (s.state === "soon" || s.state === "active") return "Covered until " + fmt(s.ends) + " (" + W.leftWords(s.daysLeft) + ")";
    if (s.state === "lifetime") return "Covered for life";
    if (s.state === "ended") return "Warranty ended " + fmt(s.ends);
    return "No warranty dates";
  }
  function itemRow(item, sub) {
    var bits = sub != null ? sub : [item.room, item.brand].filter(Boolean).join(" \u00b7 ");
    return '<button class="item" data-item="' + esc(item.id) + '">' + itemThumb(item) +
      '<span class="what"><b>' + esc(item.name) + "</b>" + (bits ? '<span class="faint">' + esc(bits) + "</span>" : "") + "</span>" +
      '<span class="amt">' + statusTag(item) + "</span></button>";
  }

  // ---- Home ----------------------------------------------------------------------------------------------
  function viewHome() {
    var html = "<h1>Home and Warranty Life</h1>";
    if (!data.items.length) {
      return html + '<p class="soft">Keep photos of your things, their receipts and warranty dates in one place. Get a reminder before a warranty runs out.</p>' +
        '<button class="btn primary huge" data-act="scan">Read a receipt</button>' +
        '<button class="btn wide" data-act="add" style="margin-top:10px">Add an item by hand</button>' +
        '<div class="card"><p style="margin-top:0"><b>Free. No account. Works with no internet.</b></p>' +
        '<p class="small soft" style="margin-bottom:0">Your photos and receipts stay on this device. Receipts are read right here, never sent anywhere.</p></div>' +
        '<p class="faint">Start with the things that cost the most: the fridge, the washer, the TV, the laptop, the lawn mower.</p>';
    }
    var t = today(), soon = [], ended = [], covered = 0;
    data.items.forEach(function (it) {
      var s = statusOf(it);
      if (s.state === "soon") soon.push(it);
      if (s.state === "soon" || s.state === "active" || s.state === "lifetime") covered++;
      if (s.state === "ended" && s.daysLeft >= -30) ended.push(it);
    });
    soon = W.byUrgency(soon, t);
    var verdict = soon.length ? plural(soon.length, "warranty ends", "warranties end") + " soon"
      : "Nothing ends in the next " + soonDays() + " days";
    html += '<div class="card' + (soon.length ? " warn" : " good") + '"><div class="verdict">' + esc(verdict) + "</div>" +
      '<p class="soft" style="margin:0">' + esc(plural(data.items.length, "thing") + " saved, " + covered + " still covered.") + "</p>";
    if (soon.length) {
      html += '<div class="list" style="margin-top:6px">' + soon.map(function (it) {
        var s = statusOf(it);
        return itemRow(it, (s.coverage && s.coverage.key === "plan" ? s.coverage.name : "Warranty") + " ends " + fmt(s.ends));
      }).join("") + "</div>" +
        '<p class="faint" style="margin-bottom:0">Check each one works properly now, while you can still claim.</p>';
    }
    html += "</div>";
    if (inApp() && !data.settings.remind.on) {
      html += '<div class="notice"><b>Want a reminder before a warranty runs out?</b><br />' +
        '<button class="btn primary" data-act="remind-on" style="margin-top:8px">Turn on reminders</button></div>';
    }
    html += '<div class="two"><button class="btn primary" data-act="scan">Read a receipt</button><button class="btn" data-act="add">Add by hand</button></div>';
    if (ended.length) {
      html += "<h2>Ended in the last 30 days</h2><div class=\"card\"><div class=\"list\">" + ended.map(function (it) { return itemRow(it, "Ended " + fmt(statusOf(it).ends)); }).join("") + "</div></div>";
    }
    var recent = data.items.slice().sort(function (a, b) { return a.added < b.added ? 1 : -1; }).slice(0, 3);
    html += '<h2>Added lately</h2><div class="card"><div class="list">' + recent.map(function (it) { return itemRow(it); }).join("") + "</div>" +
      '<button class="link" data-tab="items">See all ' + data.items.length + "</button></div>";
    return html;
  }

  // ---- My things -----------------------------------------------------------------------------------------
  function filtered() {
    var q = query.trim().toLowerCase();
    var list = data.items.filter(function (it) {
      if (!q) return true;
      return [it.name, it.room, it.kind, it.brand, it.model, it.serial, it.store, it.notes].join(" ").toLowerCase().indexOf(q) >= 0;
    });
    if (sortBy === "soon") return W.byUrgency(list, today());
    if (sortBy === "name") return list.sort(function (a, b) { return a.name.localeCompare(b.name); });
    if (sortBy === "room") return list.sort(function (a, b) { return (a.room || "\uffff").localeCompare(b.room || "\uffff") || a.name.localeCompare(b.name); });
    return list.sort(function (a, b) { return a.added < b.added ? 1 : -1; });
  }
  function listHtml() {
    var list = filtered();
    if (!data.items.length) return '<p class="soft">Nothing saved yet.</p>';
    if (!list.length) return '<p class="soft">Nothing matches "' + esc(query) + '".</p>';
    var total = 0;
    list.forEach(function (it) { if (it.price) total += it.price; });
    var html = "";
    if (sortBy === "room") {
      var groups = {};
      list.forEach(function (it) { var r = it.room || "No room set"; (groups[r] = groups[r] || []).push(it); });
      Object.keys(groups).forEach(function (r) {
        html += "<h2>" + esc(r) + '</h2><div class="card"><div class="list">' + groups[r].map(function (it) { return itemRow(it, it.brand || ""); }).join("") + "</div></div>";
      });
    } else {
      html = '<div class="card"><div class="list">' + list.map(function (it) { return itemRow(it); }).join("") + "</div></div>";
    }
    return html + '<p class="faint">' + esc(plural(list.length, "thing")) + (total ? ", worth " + esc(money(total)) + " when bought" : "") + "</p>";
  }
  function viewItems() {
    var sorts = [["soon", "Ending soonest"], ["name", "Name"], ["room", "Room"], ["new", "Newest"]];
    return "<h1>My things</h1>" +
      '<div class="two"><button class="btn primary" data-act="scan">Read a receipt</button><button class="btn" data-act="add">Add by hand</button></div>' +
      (data.items.length ? '<label for="f-q" class="sr">Search</label><input type="search" id="f-q" placeholder="Search name, room, model, store" value="' + esc(query) + '" autocomplete="off" />' +
        '<div class="row" style="margin-top:8px"><label for="f-sort" style="margin:0">Sort by</label><select id="f-sort" data-change="sort" style="flex:1">' +
        sorts.map(function (s) { return '<option value="' + s[0] + '"' + (sortBy === s[0] ? " selected" : "") + ">" + s[1] + "</option>"; }).join("") + "</select></div>" : "") +
      '<div id="list">' + listHtml() + "</div>";
  }

  // ---- One item ------------------------------------------------------------------------------------------
  function viewItem() {
    var it = find(view.id);
    if (!it) return backBtn() + '<p class="soft">This item isn\'t here any more.</p>';
    var html = backBtn() + "<h1>" + esc(it.name) + "</h1>";
    var sub = [it.room, it.kind].filter(Boolean).join(" \u00b7 ");
    if (sub) html += '<p class="soft" style="margin-top:0">' + esc(sub) + "</p>";
    html += flashHtml();
    if (it.photos.length) {
      html += '<div class="photos">' + it.photos.map(function (p, i) {
        return '<button class="photo" data-photo="' + esc(p.id) + '" data-of="' + esc(it.id) + '" aria-label="Open photo ' + (i + 1) + ": " + esc(PHOTO_KINDS[p.kind]) + '">' +
          thumbImg(p.id, "", "big-thumb") + '<span class="faint">' + esc(PHOTO_KINDS[p.kind]) + "</span></button>";
      }).join("") + "</div>";
    }
    var covs = W.coverages(it), t = today();
    html += '<div class="card' + (statusOf(it).state === "soon" ? " warn" : "") + '">';
    if (!covs.length) {
      html += '<div class="verdict">No warranty dates yet</div><p class="soft" style="margin-bottom:0">Add how long the warranty lasts and the date you bought it, and the app works out when it ends.</p>' +
        '<button class="btn" data-act="edit" data-id="' + esc(it.id) + '" style="margin-top:10px">Add warranty</button>';
    } else {
      html += covs.map(function (c) {
        if (c.ends === W.LIFETIME) return '<div class="cov"><b>' + esc(c.name) + '</b><div class="verdict good-t">Covered for life</div></div>';
        var left = W.daysBetween(t, c.ends);
        return '<div class="cov"><b>' + esc(c.name) + "</b>" +
          (left >= 0 ? '<div class="verdict' + (left <= soonDays() ? " bad-t" : " good-t") + '">Covered until ' + esc(fmt(c.ends)) + "</div>" +
            '<p class="soft" style="margin:0">' + esc(W.leftWords(left)) + "</p>"
            : '<div class="verdict">Ended ' + esc(fmt(c.ends)) + "</div>") + "</div>";
      }).join("");
      if (!it.remind) html += '<p class="faint" style="margin-bottom:0">No reminder for this one.</p>';
    }
    html += "</div>";
    var rows = [["Brand", it.brand], ["Model", it.model], ["Serial number", it.serial], ["Bought at", it.store],
      ["Bought on", it.boughtOn ? fmt(it.boughtOn) : ""], ["Paid", it.price != null ? money(it.price) : ""]].filter(function (r) { return r[1]; });
    if (rows.length) {
      html += '<div class="card"><ul class="list">' + rows.map(function (r) {
        return '<li class="item"><span class="what soft">' + r[0] + '</span><span class="amt selectable">' + esc(r[1]) + "</span></li>";
      }).join("") + "</ul></div>";
    }
    if (it.claim) html += '<h2>How to claim</h2><div class="card"><p class="pre selectable" style="margin:0">' + esc(it.claim) + "</p></div>";
    if (it.notes) html += '<h2>Notes</h2><div class="card"><p class="pre selectable" style="margin:0">' + esc(it.notes) + "</p></div>";
    html += '<div class="two" style="margin-top:14px"><button class="btn primary" data-act="edit" data-id="' + esc(it.id) + '">Edit</button>' +
      '<button class="btn" data-act="claim" data-id="' + esc(it.id) + '">Claim sheet</button></div>';
    if (covs.some(function (c) { return c.ends !== W.LIFETIME && W.daysBetween(t, c.ends) >= 0; })) {
      html += '<button class="btn wide" data-act="ics-one" data-id="' + esc(it.id) + '" style="margin-top:10px">Add the end date to my calendar</button>';
    }
    if (scan && scan.state === "done" && scan.result && scan.forId === it.id && scanLeft().length) {
      html += '<div class="notice" style="margin-top:14px">More things on the same receipt?<br /><button class="btn" data-act="scan-more" style="margin-top:8px">Add another from this receipt</button></div>';
    }
    html += '<p class="faint" style="margin-top:14px">The claim sheet puts the receipt, dates, model and serial number on one page you can print, save as a PDF, or show the store.</p>' +
      '<button class="link danger-link" data-act="delete" data-id="' + esc(it.id) + '">Delete this item</button>';
    return html;
  }

  function viewPhoto() {
    var it = find(view.of);
    var p = it && it.photos.filter(function (x) { return x.id === view.id; })[0];
    if (!p) return backBtn() + '<p class="soft">This photo isn\'t here any more.</p>';
    setTimeout(function () {
      PH.url(p.id).then(function (u) {
        var img = document.getElementById("full-photo");
        if (img && u) img.src = u;
        else if (img) img.alt = "This photo is missing from the device.";
      });
    }, 0);
    return backBtn() + "<h1>" + esc(PHOTO_KINDS[p.kind]) + "</h1>" + '<p class="soft" style="margin-top:0">' + esc(it.name) + "</p>" +
      '<img id="full-photo" class="full" alt="' + esc(PHOTO_KINDS[p.kind] + " for " + it.name) + '" />' +
      '<button class="btn wide" data-act="save-photo" data-id="' + esc(p.id) + '" data-of="' + esc(it.id) + '" style="margin-top:12px">Save a copy</button>';
  }

  // ---- Add or edit ---------------------------------------------------------------------------------------
  function newDraft(prefill) {
    var d = Object.assign({
      id: null, name: "", room: "", kind: "", brand: "", model: "", serial: "", store: "", boughtOn: today(), price: null,
      warranty: null, plan: null, claim: "", notes: "", remind: true, photos: [],
    }, prefill || {});
    return d;
  }
  function wChoice(w) {
    if (!w) return "none";
    if (w.lifetime) return "life";
    if ("ends" in w) return "date";
    if (!w.months) return "none";
    var m = String(w.months);
    return WARRANTY_CHOICES.some(function (c) { return c[0] === m; }) ? m : "months";
  }
  function pChoice(p) {
    if (!p) return "12";
    if ("ends" in p) return "date";
    if (!p.months) return "12";
    var m = String(p.months);
    return PLAN_CHOICES.some(function (c) { return c[0] === m; }) ? m : "months";
  }
  function options(list, cur) {
    return list.map(function (c) { return '<option value="' + c[0] + '"' + (cur === c[0] ? " selected" : "") + ">" + esc(c[1]) + "</option>"; }).join("");
  }
  function viewEdit() {
    var d = view.draft;
    var wc = wChoice(d.warranty), pc = pChoice(d.plan);
    var wOpts = WARRANTY_CHOICES.slice();
    if (wc === "months") wOpts.splice(wOpts.length - 2, 0, ["months", d.warranty.months + " months"]);
    var pOpts = PLAN_CHOICES.slice();
    if (pc === "months") pOpts.splice(pOpts.length - 1, 0, ["months", d.plan.months + " months"]);
    var html = backBtn() + "<h1>" + (d.id ? "Edit " + esc(d.name || "item") : "Add an item") + "</h1>" + flashHtml();
    if (view.fromReceipt) html += '<div class="notice small">Filled in from the receipt. Check it over and fix anything the reader got wrong.</div>';
    html += '<label for="f-name">What is it?</label><input type="text" id="f-name" value="' + esc(d.name) + '" placeholder="Fridge, washer, drill, laptop" maxlength="120" autocomplete="off" />' +
      '<div class="two"><div><label for="f-room">Room</label><input type="text" id="f-room" list="rooms" value="' + esc(d.room) + '" maxlength="60" /></div>' +
      '<div><label for="f-kind">Kind</label><input type="text" id="f-kind" list="kinds" value="' + esc(d.kind) + '" maxlength="60" /></div></div>' +
      '<datalist id="rooms">' + ROOMS.map(function (r) { return '<option value="' + esc(r) + '"></option>'; }).join("") + "</datalist>" +
      '<datalist id="kinds">' + KINDS.map(function (r) { return '<option value="' + esc(r) + '"></option>'; }).join("") + "</datalist>";

    html += "<h2>Photos</h2>" + '<div class="photos edit">' + d.photos.map(function (p, i) {
      return '<div class="photo">' + thumbImg(p.id, "Photo " + (i + 1), "big-thumb") +
        '<label class="sr" for="f-pk-' + i + '">What this photo shows</label><select id="f-pk-' + i + '" data-change="photo-kind" data-i="' + i + '">' +
        Object.keys(PHOTO_KINDS).map(function (k) { return '<option value="' + k + '"' + (p.kind === k ? " selected" : "") + ">" + PHOTO_KINDS[k] + "</option>"; }).join("") + "</select>" +
        '<button class="link small" data-act="photo-remove" data-i="' + i + '">Remove</button></div>';
    }).join("") + "</div>" +
      '<div class="two"><label class="btn file-btn"><input type="file" accept="image/*" capture="environment" data-change="photo-add" class="sr" />Take a photo</label>' +
      '<label class="btn file-btn"><input type="file" accept="image/*" data-change="photo-add" class="sr" />Choose a photo</label></div>' +
      '<p class="faint">The item, its receipt, and the sticker with the model and serial number. A photo of each makes a claim easy.</p>';

    html += "<h2>Warranty</h2>" +
      '<label for="f-bought">Date you bought it</label><input type="date" id="f-bought" value="' + esc(d.boughtOn || "") + '" max="' + today() + '" />' +
      '<label for="f-wtype">How long the warranty lasts <span class="hint">Look on the box, the receipt or the maker\'s website.</span></label>' +
      '<select id="f-wtype" data-change="wtype">' + options(wOpts, wc) + "</select>" +
      '<div id="w-date"' + (wc === "date" ? "" : " hidden") + '><label for="f-wends">Last day covered</label><input type="date" id="f-wends" value="' + esc(d.warranty && d.warranty.ends || "") + '" /></div>' +
      '<label class="check"><input type="checkbox" id="f-hasplan" data-change="hasplan"' + (d.plan ? " checked" : "") + " /> I bought an extra protection plan</label>" +
      '<div id="plan"' + (d.plan ? "" : " hidden") + '>' +
      '<label for="f-pname">Plan name <span class="hint">For example the store\'s protection plan</span></label><input type="text" id="f-pname" value="' + esc(d.plan && d.plan.name || "") + '" maxlength="80" />' +
      '<label for="f-ptype">How long it lasts from the day you bought it</label><select id="f-ptype" data-change="ptype">' + options(pOpts, pc) + "</select>" +
      '<div id="p-date"' + (pc === "date" ? "" : " hidden") + '><label for="f-pends">Last day covered</label><input type="date" id="f-pends" value="' + esc(d.plan && d.plan.ends || "") + '" /></div>' +
      "</div>" +
      '<label class="check"><input type="checkbox" id="f-remind"' + (d.remind ? " checked" : "") + " /> Remind me before it ends</label>";

    html += "<h2>Details</h2>" +
      '<div class="two"><div><label for="f-brand">Brand</label><input type="text" id="f-brand" value="' + esc(d.brand) + '" maxlength="80" /></div>' +
      '<div><label for="f-price">Price paid</label><input type="text" inputmode="decimal" id="f-price" value="' + esc(d.price != null ? d.price.toFixed(2) : "") + '" placeholder="0.00" /></div></div>' +
      '<label for="f-model">Model number</label><input type="text" id="f-model" value="' + esc(d.model) + '" maxlength="80" autocapitalize="characters" />' +
      '<label for="f-serial">Serial number</label><input type="text" id="f-serial" value="' + esc(d.serial) + '" maxlength="80" autocapitalize="characters" />' +
      '<label for="f-store">Where you bought it</label><input type="text" id="f-store" value="' + esc(d.store) + '" maxlength="80" />' +
      '<label for="f-claim">How to claim <span class="hint">The maker\'s phone number or website, an order number, anything you\'ll need.</span></label>' +
      '<textarea id="f-claim" rows="3" maxlength="2000">' + esc(d.claim) + "</textarea>" +
      '<label for="f-notes">Notes</label><textarea id="f-notes" rows="3" maxlength="4000">' + esc(d.notes) + "</textarea>" +
      '<button class="btn primary huge" data-act="save-item" style="margin-top:18px">Save</button>';
    return html;
  }
  // Reads the form into view.draft without saving, so redrawing (adding a photo) keeps the typing.
  function readForm() {
    var d = view.draft;
    if (!document.getElementById("f-name")) return d;
    d.name = val("f-name").trim(); d.room = val("f-room").trim(); d.kind = val("f-kind").trim();
    d.brand = val("f-brand").trim(); d.model = val("f-model").trim(); d.serial = val("f-serial").trim(); d.store = val("f-store").trim();
    d.claim = val("f-claim").trim(); d.notes = val("f-notes").trim(); d.remind = checked("f-remind");
    d.boughtOn = W.isDate(val("f-bought")) ? val("f-bought") : null;
    var p = amount(val("f-price"));
    d.priceText = val("f-price").trim();
    d.price = isFinite(p) ? Math.round(p * 100) / 100 : null;
    var wt = val("f-wtype");
    if (wt === "none") d.warranty = null;
    else if (wt === "life") d.warranty = { lifetime: true };
    else if (wt === "date") d.warranty = { ends: W.isDate(val("f-wends")) ? val("f-wends") : null };
    else if (wt === "months") d.warranty = { months: d.warranty && d.warranty.months };
    else d.warranty = { months: Number(wt) };
    if (!checked("f-hasplan")) d.plan = null;
    else {
      var pt = val("f-ptype"), name = val("f-pname").trim();
      if (pt === "date") d.plan = { name: name, ends: W.isDate(val("f-pends")) ? val("f-pends") : null };
      else if (pt === "months") d.plan = { name: name, months: d.plan && d.plan.months };
      else d.plan = { name: name, months: Number(pt) };
    }
    return d;
  }
  function saveItem() {
    var d = readForm();
    var fail = function (t) { flash = { kind: "error", text: t }; render(); window.scrollTo(0, 0); };
    if (!d.name) return fail("Give it a name, like \"Fridge\".");
    if (d.priceText && d.price == null) return fail("The price doesn't look like an amount. Try 499.99");
    if (d.boughtOn && d.boughtOn > today()) return fail("The date you bought it is in the future.");
    if (d.warranty && d.warranty.ends === null) return fail("Pick the last day the warranty covers.");
    if (d.warranty && d.warranty.months && !d.boughtOn) return fail("Add the date you bought it, so the app can work out when the warranty ends.");
    if (d.plan && d.plan.ends === null) return fail("Pick the last day the extra plan covers.");
    if (d.plan && d.plan.months && !d.boughtOn) return fail("Add the date you bought it, so the app can work out when the plan ends.");
    var now = new Date().toISOString();
    var isNew = !d.id;
    var item = cleanItem(Object.assign({}, d, { id: d.id || uid(), added: d.added || now, updated: now }));
    if (isNew) data.items.push(item);
    else {
      var old = find(item.id);
      if (!old) data.items.push(item);
      else {
        // Photos taken off in the form are let go once the save is done (unless an undo copy still uses them).
        var held = heldBySnapshots();
        old.photos.forEach(function (p) {
          if (!item.photos.some(function (q) { return q.id === p.id; }) && !held[p.id]) PH.remove(p.id);
        });
        data.items[data.items.indexOf(old)] = item;
      }
    }
    if (!save()) return;
    try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ }
    if (view.fromReceipt && scan) {
      scan.forId = item.id;
      if (view.lineIndex != null && scan.used.indexOf(view.lineIndex) < 0) scan.used.push(view.lineIndex);
    }
    // Replace the form with the item, so Back goes where the person came from.
    var under = stack.pop() || null;
    while (under && (under.name === "receipt" || under.name === "edit")) under = stack.pop() || null;
    if (under && under.name === "item" && under.id === item.id) under = stack.pop() || null;
    if (under) stack.push(under);
    view = { name: "item", id: item.id };
    flash = null;
    render();
    window.scrollTo(0, 0);
    toast(isNew ? item.name + " saved" : "Saved");
  }
  // Photos added in a form that was left without saving are removed from the device.
  function dropDraftPhotos(v) {
    if (!v || !v.draft) return;
    var keep = {};
    data.items.forEach(function (it) { it.photos.forEach(function (p) { keep[p.id] = 1; }); });
    v.draft.photos.forEach(function (p) { if (!keep[p.id]) PH.remove(p.id); });
    try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ }
  }
  // Shrinks a photo, makes its thumbnail, stores both, and gives back its record.
  function storePhoto(file, kind) {
    var id = uid();
    return PH.shrink(file, 1600, 0.82).then(function (blob) {
      return PH.makeThumb(blob, 240).then(function (thumb) { return PH.put(id, blob, thumb).then(function () { return { id: id, kind: kind, blob: blob, thumb: thumb }; }); });
    });
  }

  // ---- Reading a receipt ---------------------------------------------------------------------------------
  function scanLeft() {
    if (!scan || !scan.result) return [];
    return scan.result.lines.map(function (l, i) { return { line: l, i: i }; }).filter(function (x) { return scan.used.indexOf(x.i) < 0; });
  }
  function viewReceipt() {
    var html = backBtn() + "<h1>Read a receipt</h1>" + flashHtml();
    if (!scan || scan.state === "pick") {
      return html + '<p class="soft">Take a photo of the receipt, flat and in good light, with the whole thing in the picture. The app reads it right here on this device.</p>' +
        '<label class="btn primary huge file-btn"><input type="file" accept="image/*" capture="environment" data-change="receipt" class="sr" />Take a photo of the receipt</label>' +
        '<label class="btn wide file-btn" style="margin-top:10px"><input type="file" accept="image/*" data-change="receipt" class="sr" />Choose a photo</label>' +
        '<p class="faint">Nothing is sent anywhere. The first receipt takes a few extra seconds while the reader gets ready.</p>' +
        '<button class="link" data-act="add">Type it in instead</button>';
    }
    if (scan.state === "reading") {
      var pct = Math.round((scan.progress || 0) * 100);
      return html + (scan.thumb ? '<img class="receipt-preview" src="' + esc(scan.thumb) + '" alt="The receipt photo" />' : "") +
        '<p class="verdict" id="scan-words">' + esc(scan.words || "Reading the receipt") + "\u2026</p>" +
        '<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '"><span id="scan-bar" style="width:' + pct + '%"></span></div>' +
        '<p class="faint">This usually takes a few seconds.</p>';
    }
    if (scan.state === "failed") {
      return html + '<div class="error">' + esc(scan.error || "The receipt couldn't be read.") + "</div>" +
        '<button class="btn primary wide" data-act="scan-again">Try another photo</button>' +
        '<button class="btn wide" data-act="scan-type" style="margin-top:10px">Type it in, and keep the photo</button>';
    }
    var r = scan.result, left = scanLeft();
    html += '<img class="receipt-preview" src="' + esc(scan.thumb) + '" alt="The receipt photo" />';
    var found = [["Store", r.store], ["Date", r.date ? fmt(r.date) : ""], ["Total", r.total != null ? money(r.total) + (r.totalGuessed ? " (added up)" : "") : ""],
      ["Warranty", r.warranty ? (r.warranty.lifetime ? "For life" : r.warranty.months + " months") + " (" + r.warranty.words + ")" : ""]];
    html += '<div class="card"><ul class="list">' + found.map(function (f) {
      return '<li class="item"><span class="what soft">' + f[0] + '</span><span class="amt">' + (f[1] ? esc(f[1]) : '<span class="faint">Not found</span>') + "</span></li>";
    }).join("") + "</ul></div>";
    if (!r.lines.length && !r.store && !r.total) {
      html += '<div class="error">The reader couldn\'t make out this receipt. A sharper photo, flat and in good light, usually fixes it.</div>' +
        '<button class="btn primary wide" data-act="scan-again">Try another photo</button>';
    }
    html += "<h2>Which of these is the item?</h2>";
    if (left.length) {
      html += '<div class="card"><div class="list">' + left.map(function (x, n) {
        return '<label class="check line-pick"><input type="radio" name="pick" value="' + x.i + '"' + (n === 0 ? " checked" : "") + " /> " +
          '<span class="what">' + esc(x.line.name) + '</span><span class="amt">' + esc(money(x.line.price)) + "</span></label>";
      }).join("") +
        '<label class="check line-pick"><input type="radio" name="pick" value="other"' + (left.length ? "" : " checked") + " /> <span class=\"what\">Something else (I'll type the name)</span></label></div></div>";
    } else {
      html += '<p class="soft">' + (r.lines.length ? "You've added every line from this receipt." : "No item lines found. You can type the name in.") + "</p>" +
        '<input type="radio" name="pick" value="other" checked hidden />';
    }
    html += '<button class="btn primary huge" data-act="scan-use">Next</button>' +
      '<details style="margin-top:14px"><summary class="faint">What the reader saw</summary><p class="pre small faint selectable">' + esc(r.text || "(nothing)") + "</p></details>";
    return html;
  }
  function startScan(file) {
    scan = { state: "reading", progress: 0.02, words: "Getting the photo ready", used: [], blob: null, thumb: null, result: null };
    render();
    var mine = scan;
    PH.shrink(file, 2000, 0.9).then(function (blob) {
      mine.blob = blob;
      return PH.makeThumb(blob, 480).then(function (t) { mine.thumb = t; if (scan === mine) render(); });
    }).then(function () {
      return window.ReceiptReader.read(mine.blob, {
        onProgress: function (f, words) {
          mine.progress = f; mine.words = words;
          var bar = document.getElementById("scan-bar"), w = document.getElementById("scan-words");
          if (bar) bar.style.width = Math.round(f * 100) + "%";
          if (w) w.textContent = words + "\u2026";
        },
      });
    }).then(function (res) {
      if (scan !== mine) return;
      mine.result = RP.parse(res.text, { today: today(), order: data.settings.dateOrder });
      mine.state = "done";
      render();
    }, function (err) {
      if (scan !== mine) return;
      mine.state = "failed";
      mine.error = (err && err.message) || "The receipt couldn't be read.";
      render();
    });
  }
  // Turns the picked line into a filled-in form, with its own copy of the receipt photo.
  function useScan(lineIndex) {
    var r = scan.result || { lines: [], warranty: null };
    var line = lineIndex != null ? r.lines[lineIndex] : null;
    var id = uid();
    var prefill = { store: r.store || "", boughtOn: r.date || today(), photos: [] };
    if (line) { prefill.name = line.name; prefill.price = line.price; }
    if (r.warranty) prefill.warranty = r.warranty.lifetime ? { lifetime: true } : { months: r.warranty.months };
    var put = scan.blob ? PH.makeThumb(scan.blob, 240).then(function (t) { return PH.put(id, scan.blob, t); }).then(function () {
      prefill.photos.push({ id: id, kind: "receipt" });
    }) : Promise.resolve();
    put.then(function () {
      go("edit", { draft: newDraft(prefill), fromReceipt: !!scan.result, lineIndex: lineIndex });
    }, function () {
      toast("Couldn't keep the receipt photo. The device may be out of space.");
      go("edit", { draft: newDraft(prefill), fromReceipt: !!scan.result, lineIndex: lineIndex });
    });
  }

  // ---- More ----------------------------------------------------------------------------------------------
  function viewMore() {
    var s = data.settings;
    var html = "<h1>More</h1>" + remindCard();
    html += '<h2>Ending soon</h2><div class="card"><label for="f-soon" style="margin-top:0">Show a warranty as ending soon when it has less than</label>' +
      '<select id="f-soon" data-change="soon">' + [30, 60, 90].map(function (n) { return '<option value="' + n + '"' + (s.soonDays === n ? " selected" : "") + ">" + n + " days left</option>"; }).join("") + "</select>" +
      '<label for="f-order">Dates on my receipts look like</label><select id="f-order" data-change="order">' +
      '<option value="mdy"' + (s.dateOrder === "mdy" ? " selected" : "") + ">12/31/2026 (month first)</option>" +
      '<option value="dmy"' + (s.dateOrder === "dmy" ? " selected" : "") + ">31/12/2026 (day first)</option></select></div>";
    html += '<h2>For insurance, moving or a claim</h2><div class="card">' +
      '<button class="btn wide" data-act="print-list"' + (data.items.length ? "" : " disabled") + '>Print my home inventory</button>' +
      '<button class="btn wide" data-act="csv" style="margin-top:10px"' + (data.items.length ? "" : " disabled") + '>Save the list as a spreadsheet</button>' +
      '<button class="btn wide" data-act="ics-all" style="margin-top:10px"' + (data.items.length ? "" : " disabled") + '>Save every end date to a calendar file</button>' +
      '<p class="faint" style="margin-bottom:0">The inventory lists every item with its photo, model, serial number and price: what an insurer asks for after a fire or a break-in. The calendar file opens in any calendar app, on a phone or a computer.</p></div>';
    html += '<h2>Backup</h2><div class="card">' +
      '<button class="btn primary wide" data-act="backup"' + (data.items.length ? "" : " disabled") + ">Save everything, with photos</button>" +
      '<label class="btn wide file-btn" style="margin-top:10px"><input type="file" accept=".zip,.json,application/zip,application/json" id="f-import" class="sr" />Bring back a backup</label>' +
      '<p class="faint" style="margin-bottom:0" id="space">Everything lives only on this device. A backup is one file you keep somewhere safe, like a USB stick or your computer. It also moves your things to a new phone, or to the computer version.</p></div>';
    html += undoCard();
    html += '<h2>Learn</h2><div class="card"><ul class="list">' +
      '<li class="item"><a href="https://www.youtube.com/results?search_query=how+to+find+model+and+serial+number+on+appliances">Finding the model and serial number (YouTube)</a></li>' +
      '<li class="item"><a href="https://www.youtube.com/results?search_query=how+to+file+a+warranty+claim">How to make a warranty claim (YouTube)</a></li>' +
      '<li class="item"><a href="https://www.youtube.com/results?search_query=are+extended+warranties+worth+it">Are extended warranties worth it? (YouTube)</a></li>' +
      '<li class="item"><a href="https://www.youtube.com/results?search_query=how+to+make+a+home+inventory+for+insurance">Making a home inventory for insurance (YouTube)</a></li>' +
      "</ul></div>";
    html += '<h2>Something not working?</h2><div class="card"><button class="btn wide" data-act="report-bug">Report a bug</button>' +
      '<p class="faint" style="margin-bottom:0">Tell us what went wrong. You see exactly what is sent before you send it.</p></div>';
    html += '<h2>Privacy</h2><div class="card"><p class="small" style="margin-top:0">Home and Warranty Life has no account. The internet permission is optional and is only ever used to send a bug report you write. Nothing else in the app goes online, and your data stays on your phone. Your list, photos and receipts stay on this device. Receipts are read on the device, never sent anywhere. Nobody else can see them, not even the people who made the app.</p>' +
      '<p class="small soft">Report a bug sends your words, the app version and the Android version to the Victis bug intake (bugs.victis.systems), only when you tap Send.</p>' +
      '<p class="small soft">The video links open in your web browser.</p>' +
      '<p class="small soft" style="margin-bottom:0">After Delete everything, a copy stays on this device for 30 days so it can be brought back here in More. You can clear that copy any time.</p></div>' +
      (isDevTab() ? "" : '<button class="btn danger wide" data-act="wipe" style="margin-top:14px"' + (data.items.length ? "" : " disabled") + ">Delete everything</button>") +
      '<p class="faint" style="text-align:center;margin-top:18px">Home and Warranty Life ' + VERSION + ". Free and open source (Apache-2.0).</p>";
    setTimeout(showSpace, 0);
    return html;
  }
  function undoCard() {
    var list = undoList();
    if (!list.length) return "";
    return '<h2>Bring back what was deleted</h2><div class="card" id="undo-card"><ul class="list">' + list.map(function (s, i) {
      var n = Array.isArray(s.data.items) ? s.data.items.length : 0;
      return '<li class="item"><span class="what">' + esc(whenText(s.at)) + '<br /><span class="small soft">' + esc(s.label) + " (" + plural(n, "thing") + ")</span></span>" +
        '<button class="btn" data-act="undo-bring" data-i="' + i + '">Bring it back</button></li>';
    }).join("") + "</ul>" +
      '<p class="faint">Kept only on this device, for 30 days, and never put in a backup file.</p>' +
      (isDevTab() ? "" : '<button class="link small danger-link" data-act="undo-clear">Clear the undo copy</button>') + "</div>";
  }
  function showSpace() {
    var el = document.getElementById("space");
    if (!el || !navigator.storage || !navigator.storage.estimate) return;
    navigator.storage.estimate().then(function (e) {
      if (!e || !e.usage || !document.getElementById("space")) return;
      var mb = e.usage / 1048576;
      el.textContent += " The app is using about " + (mb < 10 ? mb.toFixed(1) : Math.round(mb)) + " MB on this device.";
    }, function () {});
  }

  // ---- Files: backup, calendar, spreadsheet, printing ----------------------------------------------------
  function download(name, type, content) {
    var blob = content instanceof Blob ? content : new Blob([content], { type: type });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function blobBytes(blob) {
    if (blob.arrayBuffer) return blob.arrayBuffer().then(function (b) { return new Uint8Array(b); });
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(new Uint8Array(r.result)); };
      r.onerror = function () { reject(r.error); };
      r.readAsArrayBuffer(blob);
    });
  }
  function blobDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result)); };
      r.onerror = function () { reject(r.error); };
      r.readAsDataURL(blob);
    });
  }
  function backup() {
    toast("Putting the backup together\u2026");
    var used = {};
    data.items.forEach(function (it) { it.photos.forEach(function (p) { used[p.id] = 1; }); });
    PH.all().then(function (all) {
      var photos = all.filter(function (p) { return used[p.id] && p.blob; });
      return Promise.all(photos.map(function (p) { return blobBytes(p.blob).then(function (b) { return { id: p.id, bytes: b }; }); }));
    }).then(function (photos) {
      var out = JSON.parse(JSON.stringify(data));
      out.app = APP_ID;
      out.savedAt = new Date().toISOString();
      out.version = VERSION;
      var files = [{ name: "data.json", data: JSON.stringify(out, null, 2) }];
      photos.forEach(function (p) { files.push({ name: "photos/" + p.id + ".jpg", data: p.bytes }); });
      files.push({ name: "READ ME.txt", data: "Home and Warranty Life backup, saved " + out.savedAt + ".\r\nTo bring it back, open Home and Warranty Life, go to More, and tap Bring back a backup.\r\nThe photos folder has every photo. data.json has the list.\r\n" });
      download("home-warranty-life-" + today() + ".zip", "application/zip", new Blob([Z.make(files)], { type: "application/zip" }));
    }).catch(function () { toast("Couldn't make the backup. The device may be out of space."); });
  }
  function restore(file) {
    var isZip = /\.zip$/i.test(file.name || "") || file.type === "application/zip" || file.type === "application/x-zip-compressed";
    blobBytes(file).then(function (bytes) {
      var json, photos = [];
      if (isZip || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
        var entries = Z.read(bytes);
        entries.forEach(function (e) {
          if (e.name === "data.json") json = Z.fromUtf8(e.data);
          var m = /^photos\/([A-Za-z0-9_-]{1,40})\.jpg$/.exec(e.name);
          if (m) photos.push({ id: m[1], data: e.data });
        });
      } else {
        json = Z.fromUtf8(bytes);
      }
      var j = JSON.parse(json || "null");
      if (!j || j.app !== APP_ID) throw new Error("not ours");
      if (!confirm("Replace everything in Home and Warranty Life with this backup?" + (data.items.length ? " The " + plural(data.items.length, "thing") + " saved now will be replaced. A copy of them is kept on this device for 30 days, so they can be brought back from More." : ""))) return;
      // What's here now is kept as an undo copy first; its photos stay until that copy is cleared or expires.
      if (data.items.length && !snapshot("The list before a backup was brought back")) {
        if (!confirm("There's no room on this device to keep a copy of what's here now, so it couldn't be brought back. Replace it with the backup anyway?")) { toast("Nothing was changed."); return; }
      }
      var next = clean(j);
      return Promise.resolve().then(function () {
        return photos.reduce(function (p, ph) {
          return p.then(function () {
            var blob = new Blob([ph.data], { type: "image/jpeg" });
            return PH.makeThumb(blob, 240).then(function (t) { return PH.put(ph.id, blob, t); }, function () { return PH.put(ph.id, blob, null); });
          });
        }, Promise.resolve());
      }).then(function () {
        data = next;
        save();
        tab = "home"; view = null; stack = [];
        render();
        tidyPhotos();
        toast("Backup brought back: " + plural(data.items.length, "thing"));
      });
    }).catch(function () {
      toast("That file isn't a Home and Warranty Life backup.");
    });
  }
  function csvCell(v) {
    v = String(v == null ? "" : v);
    if (/^[=+\-@]/.test(v)) v = "'" + v; // stop a spreadsheet treating a note as a formula
    return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }
  function endsText(c) { return !c ? "" : c.ends === W.LIFETIME ? "For life" : c.ends; }
  function exportCsv() {
    var rows = [["Name", "Room", "Kind", "Brand", "Model", "Serial number", "Bought at", "Bought on", "Price", "Warranty ends", "Extra plan", "Plan ends", "How to claim", "Notes", "Photos"]];
    var total = 0;
    data.items.slice().sort(function (a, b) { return (a.room || "").localeCompare(b.room || "") || a.name.localeCompare(b.name); }).forEach(function (it) {
      var covs = W.coverages(it);
      var w = covs.filter(function (c) { return c.key === "warranty"; })[0], p = covs.filter(function (c) { return c.key === "plan"; })[0];
      if (it.price) total += it.price;
      rows.push([it.name, it.room, it.kind, it.brand, it.model, it.serial, it.store, it.boughtOn || "", it.price != null ? it.price.toFixed(2) : "",
        endsText(w), p ? p.name : "", endsText(p), it.claim, it.notes, it.photos.length]);
    });
    rows.push(["Total", "", "", "", "", "", "", "", total.toFixed(2)]);
    var csv = "\ufeff" + rows.map(function (r) { return r.map(csvCell).join(","); }).join("\r\n");
    download("home-inventory-" + today() + ".csv", "text/csv", csv);
  }
  function icsFor(items, name) {
    var text = W.ics(items, data.settings.remind.leads);
    download(name, "text/calendar", text);
  }

  var PRINT_CSS = "body{font:14px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Noto Sans',sans-serif;color:#111;margin:24px}" +
    "h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:18px 0 6px}table{border-collapse:collapse;width:100%}" +
    "td,th{border:1px solid #bbb;padding:6px 8px;text-align:left;vertical-align:top}th{background:#eee}" +
    ".soft{color:#555}.photo{max-width:100%;max-height:520px;border:1px solid #bbb;margin:6px 0;page-break-inside:avoid}" +
    ".thumb{width:64px;height:64px;object-fit:cover}.line{border-bottom:1px solid #888;height:28px}.pre{white-space:pre-wrap}";
  function printHtml(html, name) {
    if (inApp()) {
      return window.Capacitor.nativePromise("VictisPrint", "print", { html: html, name: name }).catch(function () {
        toast("This phone couldn't open printing.");
      });
    }
    var f = document.createElement("iframe");
    f.setAttribute("aria-hidden", "true");
    f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
    document.body.appendChild(f);
    var doc = f.contentWindow.document;
    doc.open(); doc.write(html); doc.close();
    var go = function () {
      try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { toast("This browser couldn't open printing."); }
      setTimeout(function () { f.remove(); }, 60000);
    };
    var imgs = doc.images, left = imgs.length;
    if (!left) setTimeout(go, 50);
    else Array.prototype.forEach.call(imgs, function (im) {
      if (im.complete) { if (--left === 0) setTimeout(go, 50); }
      else im.onload = im.onerror = function () { if (--left === 0) setTimeout(go, 50); };
    });
    return Promise.resolve();
  }
  function claimSheet(it) {
    var covs = W.coverages(it), t = today();
    var order = { receipt: 0, label: 1, item: 2, other: 3 };
    var photos = it.photos.slice().sort(function (a, b) { return order[a.kind] - order[b.kind]; });
    toast("Making the claim sheet\u2026");
    Promise.all(photos.map(function (p) {
      return PH.get(p.id).then(function (r) { return r && r.blob ? blobDataUrl(r.blob).then(function (u) { return { kind: p.kind, url: u }; }) : null; });
    })).then(function (imgs) {
      var rows = [["Item", it.name], ["Brand", it.brand], ["Model number", it.model], ["Serial number", it.serial], ["Bought at", it.store],
        ["Bought on", it.boughtOn ? fmt(it.boughtOn) : ""], ["Price paid", it.price != null ? money(it.price) : ""]].filter(function (r) { return r[1]; });
      covs.forEach(function (c) {
        var txt = c.ends === W.LIFETIME ? "For life" : (W.daysBetween(t, c.ends) >= 0 ? "Covered until " : "Ended ") + fmt(c.ends);
        rows.push([c.name, txt]);
      });
      var html = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>" + esc("Warranty claim: " + it.name) + "</title><style>" + PRINT_CSS + "</style></head><body>" +
        "<h1>" + esc("Warranty claim: " + it.name) + '</h1><p class="soft">Made ' + esc(fmt(t)) + " with Home and Warranty Life.</p>" +
        "<table>" + rows.map(function (r) { return "<tr><th>" + esc(r[0]) + "</th><td>" + esc(r[1]) + "</td></tr>"; }).join("") + "</table>" +
        (it.claim ? "<h2>How to claim</h2><p class=\"pre\">" + esc(it.claim) + "</p>" : "") +
        "<h2>What's wrong</h2><div class=\"line\"></div><div class=\"line\"></div><div class=\"line\"></div>" +
        "<h2>When it started</h2><div class=\"line\"></div>" +
        imgs.filter(Boolean).map(function (im) { return "<h2>" + esc(PHOTO_KINDS[im.kind]) + '</h2><img class="photo" src="' + im.url + '" alt="' + esc(PHOTO_KINDS[im.kind]) + '">'; }).join("") +
        "</body></html>";
      printHtml(html, "Warranty claim - " + it.name);
    });
  }
  function printInventory() {
    var list = data.items.slice().sort(function (a, b) { return (a.room || "\uffff").localeCompare(b.room || "\uffff") || a.name.localeCompare(b.name); });
    var total = 0;
    Promise.all(list.map(function (it) {
      var p = it.photos.filter(function (x) { return x.kind === "item"; })[0] || it.photos[0];
      return p ? PH.thumb(p.id) : Promise.resolve(null);
    })).then(function (thumbs) {
      var rows = list.map(function (it, i) {
        if (it.price) total += it.price;
        var s = statusOf(it);
        return "<tr><td>" + (thumbs[i] ? '<img class="thumb" src="' + thumbs[i] + '" alt="">' : "") + "</td><td><b>" + esc(it.name) + "</b><br>" + esc([it.brand, it.room].filter(Boolean).join(", ")) +
          "</td><td>" + esc(it.model) + (it.serial ? "<br>SN " + esc(it.serial) : "") + "</td><td>" + esc(it.boughtOn ? fmt(it.boughtOn) : "") + (it.store ? "<br>" + esc(it.store) : "") +
          "</td><td>" + esc(it.price != null ? money(it.price) : "") + "</td><td>" + esc(s.state === "lifetime" ? "For life" : s.ends ? fmt(s.ends) : "") + "</td></tr>";
      }).join("");
      var html = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>Home inventory</title><style>" + PRINT_CSS + "</style></head><body>" +
        "<h1>Home inventory</h1><p class=\"soft\">" + esc(plural(list.length, "item") + ", made " + fmt(today()) + " with Home and Warranty Life.") + "</p>" +
        "<table><tr><th></th><th>Item</th><th>Model and serial</th><th>Bought</th><th>Price</th><th>Warranty ends</th></tr>" + rows +
        "<tr><th></th><th>Total</th><th></th><th></th><th>" + esc(money(total)) + "</th><th></th></tr></table></body></html>";
      printHtml(html, "Home inventory");
    });
  }

  // ---- Reminders (Android app only) ----------------------------------------------------------------------
  // The page works out when each reminder goes off and hands the list to the app's own Android code
  // (HomeWarrantyPlugin.java), which posts them even when the app is closed. Nothing here goes online.
  function inApp() {
    var c = window.Capacitor;
    return !!(c && c.nativePromise && c.isNativePlatform && c.isNativePlatform());
  }
  function phone(method, args) {
    if (!inApp()) return Promise.resolve(null);
    try { return window.Capacitor.nativePromise("VictisHomeWarranty", method, args || {}).catch(function () { return null; }); }
    catch (e) { return Promise.resolve(null); }
  }
  function phoneSummary(nowMs) {
    var r = data.settings.remind;
    var list = W.reminders(data.items, r, nowMs || Date.now()).slice(0, 60);
    return { reminders: list, remindersOn: !!r.on };
  }
  var phoneTimer = null;
  function phoneSoon() {
    if (!inApp()) return;
    clearTimeout(phoneTimer);
    phoneTimer = setTimeout(phoneSync, 300);
  }
  function phoneSync() {
    if (!inApp()) return;
    var sum;
    try { sum = phoneSummary(); } catch (e) { return; }
    phone("update", sum);
  }
  function takePhoneAction() {
    phone("takeAction").then(function (res) {
      var act = res && res.action;
      if (!act) return;
      var m = /^item:(.+)$/.exec(act);
      if (m && find(m[1])) { tab = "items"; stack = []; view = { name: "item", id: m[1] }; flash = null; render(); window.scrollTo(0, 0); }
      else setTab("home");
    });
  }
  function setReminders(on) {
    if (!on) { data.settings.remind.on = false; save(); render(); toast("Reminders off"); return; }
    phone("allowNotifications").then(function (res) {
      if (res && res.granted) {
        data.settings.remind.on = true; save(); render(); toast("Reminders on");
      } else {
        data.settings.remind.on = false; save(); render();
        toast("Reminders need notifications allowed for Home and Warranty Life in your phone's settings.");
      }
    });
  }
  function remindCard() {
    var r = data.settings.remind;
    var html = '<h2>Reminders</h2><div class="card">';
    if (!inApp()) {
      return html + '<p class="small soft" style="margin-top:0">Reminders on the phone are in the Home and Warranty Life Android app. Here, save the end dates to your calendar, and it reminds you instead.</p>' +
        '<button class="btn wide" data-act="ics-all"' + (data.items.length ? "" : " disabled") + ">Save end dates to a calendar file</button></div>";
    }
    html += '<label class="check" style="margin-top:0"><input type="checkbox" id="f-ron" data-change="remind-on"' + (r.on ? " checked" : "") + " /> Remind me before a warranty ends</label>";
    if (r.on) {
      html += '<p class="small" style="margin:8px 0 0"><b>How long before</b></p>' + LEADS.map(function (n) {
        var label = n === 1 ? "The day before" : n === 7 ? "1 week before" : n === 14 ? "2 weeks before" : n === 30 ? "1 month before" : "2 months before";
        return '<label class="check"><input type="checkbox" class="f-lead" value="' + n + '" data-change="remind"' + (r.leads.indexOf(n) >= 0 ? " checked" : "") + " /> " + label + "</label>";
      }).join("") +
        '<label for="f-rtime">At</label><input type="time" id="f-rtime" data-change="remind" value="' + esc(r.time) + '" />' +
        '<p class="faint">Reminders come from this phone, even with no internet. On the lock screen they only say "Home and Warranty Life".</p>' +
        '<button class="link small" data-act="notify-settings">Notification settings</button>';
    }
    return html + "</div>";
  }

  // ---- Deleting ------------------------------------------------------------------------------------------
  function deleteItem(id) {
    var it = find(id);
    if (!it) return;
    var at = data.items.indexOf(it);
    data.items.splice(at, 1);
    save();
    if (view && view.id === id) { view = stack.pop() || null; while (view && view.id === id) view = stack.pop() || null; }
    render();
    var undone = false;
    toast(it.name + " deleted", function () {
      undone = true;
      data.items.splice(Math.min(at, data.items.length), 0, it);
      save();
      render();
    });
    // Its photos are removed once the chance to undo has passed (only its own: never one another item or an
    // undo copy still uses).
    setTimeout(function () {
      if (undone || find(id)) return;
      var keep = photosInUse();
      it.photos.forEach(function (p) { if (!keep[p.id]) PH.remove(p.id); });
    }, 8000);
  }
  // Delete everything: never inside Victis Dev. A copy is kept first (with its photos) so it can be brought back.
  function wipe() {
    if (isDevTab()) return false;
    if (!confirm("Delete every item and photo on this device? Save a backup first if you might want them.")) return false;
    if (!confirm("Really delete everything? A copy is kept on this device for 30 days, so it can be brought back from More. You can clear that copy there too.")) return false;
    var kept = snapshot("Delete everything");
    if (!kept && !confirm("There's no room on this device to keep a copy, so this delete couldn't be brought back. Delete everything anyway?")) {
      toast("Nothing was deleted.");
      return false;
    }
    data = blank();
    save();
    scan = null;
    tab = "home"; view = null; stack = [];
    render();
    tidyPhotos();
    if (kept) {
      var at = undoList()[0].at;
      toast("Everything deleted", function () {
        var i = undoList().map(function (s) { return s.at; }).indexOf(at);
        if (i >= 0) undo(i);
      });
    } else {
      toast("Everything deleted");
    }
    return true;
  }
  // Every photo something still needs: the items, a form in progress, and the undo copies.
  function photosInUse() {
    var keep = heldBySnapshots();
    data.items.forEach(function (it) { it.photos.forEach(function (p) { keep[p.id] = 1; }); });
    var draft = readDraft();
    if (draft && draft.draft) draft.draft.photos.forEach(function (p) { keep[p.id] = 1; });
    if (view && view.draft && Array.isArray(view.draft.photos)) view.draft.photos.forEach(function (p) { keep[p.id] = 1; });
    return keep;
  }
  // Photos nothing uses (left by a form that was closed, an app that was closed mid-delete, or an undo copy
  // that expired or was cleared) are let go.
  function tidyPhotos() {
    var keep = photosInUse();
    PH.ids().then(function (ids) { ids.forEach(function (id) { if (!keep[id]) PH.remove(id); }); }, function () {});
  }

  // ---- A form left open when the app was closed ----------------------------------------------------------
  // Taking a photo opens the camera app, and Android sometimes closes this app meanwhile. The half-filled
  // form is kept on the device so it can be picked up again.
  function keepDraft() {
    if (!view || view.name !== "edit") return;
    try {
      readForm();
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ t: Date.now(), draft: view.draft, fromReceipt: !!view.fromReceipt }));
    } catch (e) { /* ignore */ }
  }
  function readDraft() {
    try {
      var d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
      if (d && d.draft && Date.now() - d.t < 6 * 3600000) return d;
    } catch (e) { /* ignore */ }
    return null;
  }

  // ---- Events --------------------------------------------------------------------------------------------
  document.addEventListener("click", function (ev) {
    var el = ev.target.closest("[data-tab],[data-act],[data-item],[data-photo]");
    if (!el) return;
    if (el.dataset.tab) { setTab(el.dataset.tab); return; }
    if (el.dataset.item) { go("item", { id: el.dataset.item }); return; }
    if (el.dataset.photo) { go("photo", { id: el.dataset.photo, of: el.dataset.of }); return; }
    var id = el.dataset.id;
    switch (el.dataset.act) {
      case "toast-undo": runUndo(); break;
      case "back": back(); break;
      case "add": go("edit", { draft: newDraft() }); break;
      case "scan":
        if (!scan || scan.state !== "reading") scan = { state: "pick", used: [] };
        go("receipt");
        break;
      case "scan-again": scan = { state: "pick", used: [] }; flash = null; render(); break;
      case "scan-type": useScan(null); break;
      case "scan-more":
        go("receipt");
        break;
      case "scan-use": {
        var pick = document.querySelector('input[name="pick"]:checked');
        var v = pick ? pick.value : "other";
        useScan(v === "other" ? null : Number(v));
        break;
      }
      case "edit": {
        var it = find(id);
        if (it) go("edit", { draft: newDraft(JSON.parse(JSON.stringify(it))) });
        break;
      }
      case "save-item": saveItem(); break;
      case "photo-remove":
        readForm();
        var gone = view.draft.photos.splice(Number(el.dataset.i), 1)[0];
        // A photo only this form added can go now; one the saved item has goes when the form is saved.
        if (gone) {
          var saved = view.draft.id && find(view.draft.id);
          if (!saved || !saved.photos.some(function (p) { return p.id === gone.id; })) PH.remove(gone.id);
        }
        render();
        break;
      case "delete": deleteItem(id); break;
      case "claim": { var ci = find(id); if (ci) claimSheet(ci); break; }
      case "ics-one": { var oi = find(id); if (oi) icsFor([oi], "warranty-" + oi.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 40) + ".ics"); break; }
      case "ics-all": icsFor(data.items, "warranty-end-dates.ics"); break;
      case "csv": exportCsv(); break;
      case "print-list": printInventory(); break;
      case "backup": backup(); break;
      case "save-photo":
        PH.get(id).then(function (r) {
          var owner = find(el.dataset.of);
          if (r && r.blob) download((owner ? owner.name.replace(/[^A-Za-z0-9]+/g, "-").toLowerCase().slice(0, 40) : "photo") + "-" + id + ".jpg", "image/jpeg", r.blob);
        });
        break;
      case "remind-on": setReminders(true); break;
      case "notify-settings": phone("openNotificationSettings"); break;
      case "wipe": wipe(); break;
      case "report-bug": if (window.VictisReportBug) window.VictisReportBug.open(); break;
      case "undo-bring": undo(Number(el.dataset.i)); break;
      case "undo-clear":
        if (isDevTab()) return;
        if (!confirm("Clear the undo copy? What was deleted, and its photos, can't be brought back after this.")) return;
        clearUndo();
        render();
        toast("Undo copy cleared");
        break;
    }
  });
  document.addEventListener("input", function (ev) {
    if (ev.target.id === "f-q") {
      query = ev.target.value;
      var l = document.getElementById("list");
      if (l) { l.innerHTML = listHtml(); fillThumbs(); }
    }
  });
  document.addEventListener("change", function (ev) {
    var el = ev.target;
    var c = el.dataset && el.dataset.change;
    if (el.id === "f-import" && el.files && el.files[0]) { restore(el.files[0]); el.value = ""; return; }
    if (c === "receipt" && el.files && el.files[0]) { var f = el.files[0]; el.value = ""; startScan(f); return; }
    if (c === "photo-add" && el.files && el.files[0] && view && view.name === "edit") {
      var file = el.files[0];
      el.value = "";
      readForm();
      var v = view;
      toast("Adding the photo\u2026");
      var kind = v.draft.photos.some(function (p) { return p.kind === "item"; }) ? "other" : "item";
      storePhoto(file, kind).then(function (p) {
        v.draft.photos.push({ id: p.id, kind: p.kind });
        if (view === v) { keepDraft(); render(); }
        toast("Photo added. Pick what it shows under it.");
      }, function (err) { toast(err && err.message ? err.message : "Couldn't add that photo."); });
      return;
    }
    if (c === "photo-kind" && view && view.draft) { readForm(); var ph = view.draft.photos[Number(el.dataset.i)]; if (ph) ph.kind = el.value; return; }
    if (c === "wtype") { var wd = document.getElementById("w-date"); if (wd) wd.hidden = el.value !== "date"; return; }
    if (c === "ptype") { var pd = document.getElementById("p-date"); if (pd) pd.hidden = el.value !== "date"; return; }
    if (c === "hasplan") { var pl = document.getElementById("plan"); if (pl) pl.hidden = !el.checked; return; }
    if (c === "sort") { sortBy = el.value; var l = document.getElementById("list"); if (l) { l.innerHTML = listHtml(); fillThumbs(); } return; }
    if (c === "soon") { data.settings.soonDays = Number(el.value) || 60; save(); return; }
    if (c === "order") { data.settings.dateOrder = el.value === "dmy" ? "dmy" : "mdy"; save(); return; }
    if (c === "remind-on") { setReminders(el.checked); return; }
    if (c === "remind") {
      var r = data.settings.remind;
      var leads = Array.prototype.map.call(document.querySelectorAll(".f-lead:checked"), function (x) { return Number(x.value); });
      if (!leads.length) { toast("Keep at least one."); el.checked = true; return; }
      r.leads = leads;
      if (/^\d\d:\d\d$/.test(val("f-rtime"))) r.time = val("f-rtime");
      save();
      return;
    }
  });
  // A new day changes "today" everywhere, so draw again when the app comes back to the front.
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") {
      if (!view) render();
      takePhoneAction();
    } else {
      keepDraft();
      phoneSync();
    }
  });
  window.addEventListener("pagehide", keepDraft);
  // A reminder's tap opens the app with the item to show.
  window.__homeWarrantyAction = takePhoneAction;

  window.HomeWarrantyLife = { // for the tests
    data: function () { return data; }, phoneSummary: phoneSummary, sync: phoneSync, version: VERSION,
    isDevTab: isDevTab, wipe: wipe, snapshot: snapshot, undoList: undoList, undo: undo, clearUndo: clearUndo, tidyPhotos: tidyPhotos,
  };

  // Report a bug (More): the Victis kit, js/victis-report-bug.js. Sends only what the person writes, when they tap Send.
  if (window.VictisReportBug) window.VictisReportBug.init({ app: "victis-home-warranty-life", name: "Home and Warranty Life", version: VERSION });

  var left = readDraft();
  if (left) {
    tab = "items";
    view = { name: "edit", draft: newDraft(left.draft), fromReceipt: left.fromReceipt };
    try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ }
    render();
    toast("Picked up where you left off");
  } else {
    render();
  }
  tidyPhotos();
  phoneSync();
  takePhoneAction();
})();
