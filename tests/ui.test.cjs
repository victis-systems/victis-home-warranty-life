// Runs the real index.html and its scripts in jsdom (no browser, no network) and walks through the app:
// adding an item by hand, reading a receipt (with the OCR engine stood in for), photos, warranty dates,
// deleting with undo, the Back hook, reminders handed to the Android code, backups, the spreadsheet,
// a form kept when the app is closed, and junk saved data.
//   npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const root = path.resolve(__dirname, "..");
const KEY = "homewarrantylife.v1";
const RECEIPT = [
  "HOME DEPOT",
  "1234 MAIN ST",
  "SPRINGFIELD IL 62701",
  "11/02/2026 14:31",
  "DEWALT 20V DRILL 885911425308 129.00",
  "LED BULB 4PK 9.97",
  "SUBTOTAL 138.97",
  "TAX 8.69",
  "TOTAL 147.66",
  "VISA 147.66",
  "Includes 3 year limited warranty",
].join("\n");

function inline(html) {
  return html.replace(/<script src="([^"]+)"><\/script>/g, (m, src) => {
    const code = fs.readFileSync(path.join(root, src), "utf8");
    return "<script>" + code.replace(/<\/script/gi, "<\\/script") + "</script>";
  });
}

function open(opts) {
  opts = opts || {};
  const html = inline(fs.readFileSync(path.join(root, "index.html"), "utf8"));
  const errors = [], sent = [], downloads = [], native = [], printed = [];
  native.pending = opts.action || null;
  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    url: opts.url || "http://localhost/",
    pretendToBeVisual: true,
    beforeParse(w) {
      if (opts.seed) w.localStorage.setItem(KEY, typeof opts.seed === "string" ? opts.seed : JSON.stringify(opts.seed));
      if (opts.draft) w.localStorage.setItem("homewarrantylife.draft", JSON.stringify(opts.draft));
      if (opts.undo) w.localStorage.setItem(KEY + ".undo", JSON.stringify(opts.undo));
      if (opts.devTab != null) w.__victisDevTab = opts.devTab;
      w.confirm = () => true;
      w.scrollTo = () => {};
      w.fetch = (url, o) => { sent.push({ url, o }); return Promise.reject(new Error("offline")); };
      w.XMLHttpRequest = function () { sent.push({ xhr: true }); throw new Error("offline"); };
      w.URL.createObjectURL = (blob) => { downloads.push(blob); return "blob:x" + downloads.length; };
      w.URL.revokeObjectURL = () => {};
      w.HTMLAnchorElement.prototype.click = function () { downloads.push({ name: this.download }); };
      w.addEventListener("error", (e) => errors.push(e.message));
      if (opts.native) {
        // A stand-in for the Android app's own code (HomeWarrantyPlugin.java, PrintPlugin.java).
        w.Capacitor = {
          isNativePlatform: () => true,
          nativePromise: (plugin, method, args) => {
            native.push({ plugin, method, args });
            if (method === "allowNotifications") return Promise.resolve({ granted: opts.allow !== false });
            if (method === "takeAction") { const a = native.pending; native.pending = null; return Promise.resolve(a ? { action: a } : {}); }
            if (plugin === "VictisPrint") printed.push(args);
            return Promise.resolve();
          },
        };
      }
    },
  });
  const w = dom.window, d = w.document;
  // jsdom has no canvas: photos are stored as they come, with a stand-in thumbnail.
  w.Photos.shrink = (file) => Promise.resolve(new w.Blob([file.bytes || "jpegbytes"], { type: "image/jpeg" }));
  w.Photos.makeThumb = () => Promise.resolve("data:image/jpeg;base64,AAAA");
  w.ReceiptReader.read = (blob, o) => { if (o && o.onProgress) o.onProgress(0.5, "Reading the words"); return Promise.resolve({ text: opts.receiptText || RECEIPT, confidence: 90, ms: 5 }); };
  open.all.push(w);
  const api = {
    w, d, errors, sent, downloads, native, printed,
    click(sel) { const el = d.querySelector(sel); assert.ok(el, "missing " + sel); el.click(); },
    set(id, v) {
      const el = d.getElementById(id); assert.ok(el, "missing #" + id);
      if (el.type === "checkbox") el.checked = v; else el.value = v;
      el.dispatchEvent(new w.Event("input", { bubbles: true }));
      el.dispatchEvent(new w.Event("change", { bubbles: true }));
    },
    file(sel, name) {
      const el = d.querySelector(sel); assert.ok(el, "missing " + sel);
      const f = new w.File(["photo:" + (name || "x")], name || "photo.jpg", { type: "image/jpeg" });
      Object.defineProperty(el, "files", { value: [f], configurable: true });
      el.dispatchEvent(new w.Event("change", { bubbles: true }));
    },
    text() { return d.getElementById("app").textContent.replace(/\s+/g, " "); },
    stored() { return JSON.parse(w.localStorage.getItem(KEY)); },
    btn(label) {
      const b = Array.from(d.querySelectorAll("button,label.btn")).find((x) => x.textContent.trim() === label);
      assert.ok(b, "no button " + label + " in: " + api.text().slice(0, 300));
      return b;
    },
  };
  return api;
}
open.all = [];
function readBlob(w, blob, how) {
  return new Promise((resolve, reject) => {
    const r = new w.FileReader();
    r.onload = () => resolve(how === "bytes" ? new Uint8Array(r.result) : r.result);
    r.onerror = () => reject(r.error);
    if (how === "bytes") r.readAsArrayBuffer(blob); else r.readAsText(blob);
  });
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 20));
test.after(() => open.all.forEach((w) => w.close()));

function isoDaysFrom(days) {
  const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + days);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

test("starts empty, offline, with no errors", async () => {
  const a = open();
  await tick();
  assert.match(a.text(), /Read a receipt/);
  assert.match(a.text(), /Free\. No account\. Works with no internet\./);
  assert.equal(a.d.querySelectorAll("#nav button").length, 3);
  for (const t of ["home", "items", "more"]) { a.click('[data-tab="' + t + '"]'); await tick(); }
  assert.match(a.text(), /YouTube/);
  assert.deepEqual(a.errors, []);
  assert.deepEqual(a.sent, [], "nothing goes online");
});

test("adds an item by hand and works out the warranty end", async () => {
  const a = open();
  a.click('[data-act="add"]');
  a.set("f-name", "");
  a.click('[data-act="save-item"]');
  assert.match(a.text(), /Give it a name/);
  a.set("f-name", "Fridge");
  a.set("f-room", "Kitchen");
  a.set("f-bought", "");
  a.set("f-wtype", "12");
  a.click('[data-act="save-item"]');
  assert.match(a.text(), /Add the date you bought it/);
  a.set("f-bought", "2026-03-15");
  a.set("f-price", "abc");
  a.click('[data-act="save-item"]');
  assert.match(a.text(), /doesn't look like an amount/);
  a.set("f-price", "1,299.00");
  a.set("f-model", "RF28R7351SR");
  a.set("f-serial", "0B4K4BAT600123");
  a.set("f-hasplan", true);
  a.set("f-pname", "Store plan");
  a.set("f-ptype", "36");
  a.click('[data-act="save-item"]');
  await tick();
  const item = a.stored().items[0];
  assert.equal(item.name, "Fridge");
  assert.equal(item.price, 1299);
  assert.deepEqual(item.warranty, { months: 12 });
  assert.deepEqual(item.plan, { name: "Store plan", months: 36 });
  assert.match(a.text(), /Maker's warranty/);
  assert.match(a.text(), /Covered until Mar 14, 2027/);
  assert.match(a.text(), /Store plan/);
  assert.match(a.text(), /Covered until Mar 14, 2029/);
  assert.match(a.text(), /RF28R7351SR/);
  // Back from the saved item goes home, not to the form.
  assert.equal(a.w.homeWarrantyBack(), true);
  assert.match(a.text(), /1 thing saved/);
  assert.equal(a.w.homeWarrantyBack(), false, "nothing to close at the top");
  assert.deepEqual(a.errors, []);
});

test("an end date the person knows, and lifetime", async () => {
  const a = open();
  a.click('[data-act="add"]');
  a.set("f-name", "Knife set");
  a.set("f-wtype", "life");
  a.click('[data-act="save-item"]');
  await tick();
  assert.match(a.text(), /Covered for life/);
  a.click('[data-act="edit"]');
  a.set("f-wtype", "date");
  a.click('[data-act="save-item"]');
  assert.match(a.text(), /Pick the last day the warranty covers/);
  a.set("f-wends", isoDaysFrom(10));
  a.click('[data-act="save-item"]');
  await tick();
  assert.match(a.text(), /10 days left/);
  a.click('[data-tab="home"]');
  assert.match(a.text(), /1 warranty ends soon/);
  assert.deepEqual(a.errors, []);
});

test("reads a receipt into an item, then a second item from the same receipt", async () => {
  const a = open();
  a.click('[data-act="scan"]');
  assert.match(a.text(), /Take a photo of the receipt/);
  a.file('input[data-change="receipt"]', "receipt.jpg");
  await tick(60);
  const t = a.text();
  assert.match(t, /Home Depot/i);
  assert.match(t, /Nov 2, 2026/);
  assert.match(t, /\$147\.66/);
  assert.match(t, /36 months/);
  assert.match(t, /Which of these is the item\?/);
  assert.match(t, /Dewalt 20V Drill/);
  a.click('[data-act="scan-use"]');
  await tick(40);
  assert.equal(a.d.getElementById("f-name").value, "Dewalt 20V Drill");
  assert.equal(a.d.getElementById("f-price").value, "129.00");
  assert.equal(a.d.getElementById("f-bought").value, "2026-11-02");
  assert.equal(a.d.getElementById("f-wtype").value, "36");
  assert.match(a.text(), /Filled in from the receipt/);
  assert.equal(a.d.querySelectorAll(".photos.edit .photo").length, 1);
  a.click('[data-act="save-item"]');
  await tick(40);
  let items = a.stored().items;
  assert.equal(items.length, 1);
  assert.equal(items[0].store.toLowerCase(), "home depot");
  assert.equal(items[0].photos[0].kind, "receipt");
  assert.match(a.text(), /Covered until Nov 1, 2029/);
  a.click('[data-act="scan-more"]');
  await tick();
  assert.doesNotMatch(a.text(), /Dewalt/);
  assert.match(a.text(), /Led Bulb 4PK|LED Bulb 4PK/i);
  a.click('[data-act="scan-use"]');
  await tick(40);
  a.set("f-wtype", "none");
  a.click('[data-act="save-item"]');
  await tick(40);
  items = a.stored().items;
  assert.equal(items.length, 2);
  assert.notEqual(items[0].photos[0].id, items[1].photos[0].id, "each item keeps its own copy of the receipt");
  const ids = await a.w.Photos.ids();
  assert.equal(ids.length, 2);
  // Back from the second item goes to where the person started, not into the form or the receipt.
  a.w.homeWarrantyBack();
  assert.ok(!a.d.getElementById("f-name"));
  assert.doesNotMatch(a.text(), /Which of these/);
  assert.deepEqual(a.errors, []);
  assert.deepEqual(a.sent, []);
});

test("a receipt the reader can't make out still leads somewhere useful", async () => {
  const a = open({ receiptText: "~~ ## ..\n,,,," });
  a.click('[data-act="scan"]');
  a.file('input[data-change="receipt"]');
  await tick(60);
  assert.match(a.text(), /couldn't make out this receipt/);
  a.click('[data-act="scan-use"]');
  await tick(40);
  assert.equal(a.d.getElementById("f-name").value, "");
  assert.equal(a.d.querySelectorAll(".photos.edit .photo").length, 1, "the photo is kept");
  // Leaving the form without saving removes the photo it added.
  a.w.homeWarrantyBack();
  await tick(20);
  assert.equal((await a.w.Photos.ids()).length, 0);
  assert.deepEqual(a.errors, []);
});

test("photos: add, label, remove, and they go when the item is deleted", async () => {
  const a = open();
  a.click('[data-act="add"]');
  a.set("f-name", "Washer");
  a.file('.photos.edit + .two input[capture]', "a.jpg");
  await tick(30);
  a.file('.photos.edit + .two input:not([capture])', "b.jpg");
  await tick(30);
  assert.equal(a.d.getElementById("f-name").value, "Washer", "typing survives adding a photo");
  assert.equal(a.d.querySelectorAll(".photos.edit .photo").length, 2);
  a.set("f-pk-1", "label");
  a.click('[data-act="photo-remove"][data-i="0"]');
  await tick();
  a.click('[data-act="save-item"]');
  await tick(30);
  const it = a.stored().items[0];
  assert.deepEqual(it.photos.map((p) => p.kind), ["label"]);
  assert.equal((await a.w.Photos.ids()).length, 1);
  a.click("[data-photo]");
  assert.match(a.text(), /Model and serial label/);
  a.w.homeWarrantyBack();
  a.click('[data-act="delete"]');
  assert.equal(a.stored().items.length, 0);
  assert.match(a.d.getElementById("toast").textContent, /Washer deleted/);
  a.click('[data-act="toast-undo"]');
  assert.equal(a.stored().items.length, 1);
  assert.deepEqual(a.errors, []);
});

test("search, sort by room and the spreadsheet", async () => {
  const seed = {
    items: [
      { id: "a", name: "TV", room: "Living room", brand: "Sony", price: 899, boughtOn: "2026-01-01", warranty: { months: 12 } },
      { id: "b", name: "=HYPERLINK(evil)", room: "Garage", price: 50 },
      { id: "c", name: "Mower", room: "Garage", model: "X1", boughtOn: "2025-04-01", warranty: { months: 24 } },
    ],
  };
  const a = open({ seed });
  a.click('[data-tab="items"]');
  a.set("f-q", "sony");
  assert.equal(a.d.querySelectorAll("#list button.item").length, 1);
  a.set("f-q", "zzz");
  assert.match(a.text(), /Nothing matches/);
  a.set("f-q", "");
  a.set("f-sort", "room");
  assert.match(a.text(), /Garage.*Living room/);
  a.click('[data-tab="more"]');
  a.click('[data-act="csv"]');
  await tick();
  const blob = a.downloads.find((x) => x && x.type === "text/csv");
  assert.ok(blob);
  const csv = await readBlob(a.w, blob);
  assert.match(csv, /'=HYPERLINK/, "a name can't run as a formula");
  assert.match(csv, /Total,,,,,,,,949\.00/);
  assert.deepEqual(a.errors, []);
});

test("reminders go to the phone's own code, and a tapped reminder opens the item", async () => {
  const end = isoDaysFrom(40);
  const seed = { items: [{ id: "k1", name: "Laptop", warranty: { ends: end } }, { id: "k2", name: "Old radio", warranty: { ends: "2020-01-01" } }] };
  const a = open({ seed, native: true });
  await tick();
  assert.match(a.text(), /Turn on reminders/);
  a.click('[data-act="remind-on"]');
  await tick(400);
  assert.equal(a.stored().settings.remind.on, true);
  const upd = a.native.filter((n) => n.method === "update").pop();
  assert.ok(upd, "reminders handed to the phone");
  assert.equal(upd.args.remindersOn, true);
  assert.equal(upd.args.reminders.length, 2, "30 and 7 days before, nothing for the ended one");
  assert.match(upd.args.reminders[0].title, /Laptop: warranty ends in 30 days/);
  assert.equal(upd.args.reminders[0].action, "item:k1");
  a.click('[data-tab="more"]');
  const box = a.d.querySelector('.f-lead[value="1"]');
  box.checked = true;
  box.dispatchEvent(new a.w.Event("change", { bubbles: true }));
  await tick(400);
  assert.deepEqual(a.stored().settings.remind.leads.sort((x, y) => x - y), [1, 7, 30]);
  assert.equal(a.native.filter((n) => n.method === "update").pop().args.reminders.length, 3);

  const b = open({ seed, native: true, action: "item:k1" });
  await tick(30);
  assert.match(b.text(), /Laptop/);
  assert.match(b.text(), /Covered until/);
  assert.deepEqual(a.errors.concat(b.errors), []);
});

test("claim sheet prints through the phone, calendar file has the end date", async () => {
  const end = isoDaysFrom(100);
  const seed = { items: [{ id: "c1", name: "Dryer", model: "DV45", serial: "SN9", warranty: { ends: end }, claim: "Call the maker", photos: [{ id: "p1", kind: "receipt" }] }] };
  const a = open({ seed, native: true });
  await a.w.Photos.put("p1", new a.w.Blob(["jpg"], { type: "image/jpeg" }), "data:image/jpeg;base64,AAAA");
  a.click("[data-item]");
  a.click('[data-act="claim"]');
  await tick(60);
  assert.equal(a.printed.length, 1);
  assert.match(a.printed[0].html, /Warranty claim: Dryer/);
  assert.match(a.printed[0].html, /DV45/);
  assert.match(a.printed[0].html, /Call the maker/);
  assert.match(a.printed[0].html, /<img class="photo" src="data:image\/jpeg/);
  assert.doesNotMatch(a.printed[0].html, /https?:\/\//, "the sheet loads nothing from the internet");
  a.click('[data-act="ics-one"]');
  await tick();
  const ics = a.downloads.find((x) => x && x.type === "text/calendar");
  assert.ok(ics);
  const text = await readBlob(a.w, ics);
  assert.match(text, new RegExp("DTSTART;VALUE=DATE:" + end.replace(/-/g, "")));
  assert.deepEqual(a.errors, []);
});

test("backup with photos, then bring it back on a fresh copy", async () => {
  const seed = { items: [{ id: "z1", name: "Bike", price: 400, photos: [{ id: "ph1", kind: "item" }] }] };
  const a = open({ seed });
  await a.w.Photos.put("ph1", new a.w.Blob(["bike-photo-bytes"], { type: "image/jpeg" }), "data:image/jpeg;base64,AAAA");
  a.click('[data-tab="more"]');
  a.click('[data-act="backup"]');
  await tick(80);
  const zip = a.downloads.find((x) => x && x.type === "application/zip");
  assert.ok(zip, "zip saved");
  const bytes = await readBlob(a.w, zip, "bytes");
  const entries = require("../js/core/zip.js").read(bytes).map((e) => e.name);
  assert.deepEqual(entries.sort(), ["READ ME.txt", "data.json", "photos/ph1.jpg"]);

  const b = open();
  b.click('[data-tab="more"]');
  const input = b.d.getElementById("f-import");
  const f = new b.w.File([bytes], "home-warranty-life.zip", { type: "application/zip" });
  Object.defineProperty(input, "files", { value: [f], configurable: true });
  input.dispatchEvent(new b.w.Event("change", { bubbles: true }));
  await tick(120);
  assert.equal(b.stored().items[0].name, "Bike");
  const got = await b.w.Photos.get("ph1");
  assert.ok(got && got.blob, "photo came back");
  assert.equal(await readBlob(b.w, got.blob), "bike-photo-bytes");

  // Someone else's file is turned away and nothing changes.
  const c = open({ seed: { items: [{ id: "q", name: "Keep me" }] } });
  c.click('[data-tab="more"]');
  const in2 = c.d.getElementById("f-import");
  Object.defineProperty(in2, "files", { value: [new c.w.File(['{"app":"payday-life"}'], "x.json", { type: "application/json" })], configurable: true });
  in2.dispatchEvent(new c.w.Event("change", { bubbles: true }));
  await tick(60);
  assert.equal(c.stored().items[0].name, "Keep me");
  assert.match(c.d.getElementById("toast").textContent, /isn't a Home and Warranty Life backup/);
  assert.deepEqual(a.errors.concat(b.errors, c.errors), []);
});

test("a half-filled form survives the app being closed, and junk data doesn't break it", async () => {
  const a = open();
  a.click('[data-act="add"]');
  a.set("f-name", "Dishwasher");
  a.set("f-model", "SHX878");
  Object.defineProperty(a.d, "visibilityState", { value: "hidden", configurable: true });
  a.d.dispatchEvent(new a.w.Event("visibilitychange"));
  const draft = JSON.parse(a.w.localStorage.getItem("homewarrantylife.draft"));
  assert.equal(draft.draft.name, "Dishwasher");

  const b = open({ draft });
  await tick();
  assert.equal(b.d.getElementById("f-name").value, "Dishwasher");
  assert.equal(b.d.getElementById("f-model").value, "SHX878");

  for (const junk of ["not json", JSON.stringify({ items: "x", settings: 5 }), JSON.stringify({ items: [null, { id: "1", name: 5, price: "abc", warranty: { months: -3 }, photos: "no" }, { name: "no id" }] })]) {
    const c = open({ seed: junk });
    await tick();
    c.click('[data-tab="items"]');
    c.click('[data-tab="more"]');
    assert.deepEqual(c.errors, [], "junk: " + junk);
  }
  assert.deepEqual(a.errors.concat(b.errors), []);
});


test("delete everything asks twice, keeps an undo copy with its photos, and Undo brings it all back", async () => {
  const seed = {
    items: [{ id: "a", name: "Lamp", photos: [{ id: "x", kind: "item" }] }, { id: "b", name: "Fridge", price: 900, photos: [{ id: "y", kind: "receipt" }] }],
    settings: { soonDays: 90 },
  };
  const a = open({ seed });
  await a.w.Photos.put("x", new a.w.Blob(["lamp-photo"]), null);
  await a.w.Photos.put("y", new a.w.Blob(["fridge-receipt"]), null);
  a.click('[data-tab="more"]');
  const asked = [];
  a.w.confirm = (m) => { asked.push(m); return true; };
  a.click('[data-act="wipe"]');
  await tick(40);
  assert.equal(asked.length, 2);
  assert.match(asked[1], /kept on this device for 30 days/);
  assert.doesNotMatch(asked.join(" "), /can't be undone/);
  assert.equal(a.stored().items.length, 0);
  // The photos stay on the device for the undo copy.
  assert.deepEqual(([...await a.w.Photos.ids()]).sort(), ["x", "y"]);
  const undo = JSON.parse(a.w.localStorage.getItem(KEY + ".undo"));
  assert.equal(undo.length, 1);
  assert.equal(undo[0].label, "Delete everything");
  assert.equal(undo[0].data.items.length, 2);
  assert.ok(!isNaN(Date.parse(undo[0].at)));
  // The toast offers Undo, and it brings everything back.
  assert.match(a.d.getElementById("toast").textContent, /Everything deleted/);
  a.click('[data-act="toast-undo"]');
  await tick(40);
  assert.deepEqual(a.stored().items.map((i) => i.name), ["Lamp", "Fridge"]);
  assert.equal(a.stored().settings.soonDays, 90);
  assert.equal(await readBlob(a.w, (await a.w.Photos.get("x")).blob), "lamp-photo");
  assert.equal(await readBlob(a.w, (await a.w.Photos.get("y")).blob), "fridge-receipt");
  assert.equal(a.w.localStorage.getItem(KEY + ".undo"), null, "a copy brought back leaves the list");
  assert.deepEqual(a.errors, []);
});

test("More shows the undo copy, brings it back later, and Clear lets its photos go", async () => {
  const a = open({ seed: { items: [{ id: "a", name: "Drill", photos: [{ id: "p1", kind: "item" }] }] } });
  await a.w.Photos.put("p1", new a.w.Blob(["drill"]), null);
  a.click('[data-tab="more"]');
  a.click('[data-act="wipe"]');
  await tick(40);
  // Opened again later: More has the card.
  const b = open({ undo: JSON.parse(a.w.localStorage.getItem(KEY + ".undo")) });
  await b.w.Photos.put("p1", new b.w.Blob(["drill"]), null); // jsdom keeps photos per page
  b.w.HomeWarrantyLife.tidyPhotos();
  await tick(30);
  assert.deepEqual([...await b.w.Photos.ids()], ["p1"], "the tidy keeps photos an undo copy holds");
  b.click('[data-tab="more"]');
  assert.match(b.text(), /Bring back what was deleted/);
  assert.match(b.text(), /Delete everything \(1 thing\)/);
  b.click('[data-act="undo-bring"][data-i="0"]');
  await tick(30);
  assert.deepEqual(b.stored().items.map((i) => i.name), ["Drill"]);
  assert.match(b.d.getElementById("toast").textContent, /Brought back: 1 thing/);

  // Bringing a copy back over a list keeps that list as a copy too.
  const c = open({ seed: { items: [{ id: "n", name: "New TV" }] }, undo: JSON.parse(a.w.localStorage.getItem(KEY + ".undo")) });
  c.click('[data-tab="more"]');
  c.click('[data-act="undo-bring"][data-i="0"]');
  await tick(30);
  assert.deepEqual(c.stored().items.map((i) => i.name), ["Drill"]);
  const left = JSON.parse(c.w.localStorage.getItem(KEY + ".undo"));
  assert.deepEqual(left.map((s) => s.data.items[0].name), ["New TV"]);

  // Clear the undo copy deletes the copies and the photos held only for them.
  const d = open({ undo: JSON.parse(a.w.localStorage.getItem(KEY + ".undo")) });
  await d.w.Photos.put("p1", new d.w.Blob(["drill"]), null);
  d.click('[data-tab="more"]');
  d.click('[data-act="undo-clear"]');
  await tick(30);
  assert.equal(d.w.localStorage.getItem(KEY + ".undo"), null);
  assert.deepEqual([...await d.w.Photos.ids()], []);
  assert.doesNotMatch(d.text(), /Bring back what was deleted/);
  assert.deepEqual(a.errors.concat(b.errors, c.errors, d.errors), []);
});

test("an undo copy older than 30 days is gone, and so are its photos", async () => {
  const old = new Date(Date.now() - 31 * 86400000).toISOString();
  const a = open({ undo: [{ at: old, label: "Delete everything", data: { items: [{ id: "a", name: "Old", photos: [{ id: "q", kind: "item" }] }] } }] });
  await a.w.Photos.put("q", new a.w.Blob(["old"]), null);
  a.w.HomeWarrantyLife.tidyPhotos(); // runs at start-up too
  await tick(30);
  assert.equal(a.w.localStorage.getItem(KEY + ".undo"), null);
  assert.deepEqual([...await a.w.Photos.ids()], []);
  a.click('[data-tab="more"]');
  assert.doesNotMatch(a.text(), /Bring back what was deleted/);
});

test("at most 3 undo copies, and no room means nothing is deleted without saying so", async () => {
  const a = open({ seed: { items: [{ id: "a", name: "One" }] } });
  const H = a.w.HomeWarrantyLife;
  for (let i = 0; i < 4; i++) { assert.equal(H.snapshot("copy " + i), true); await tick(3); }
  assert.equal(H.undoList().length, 3);
  assert.equal(H.undoList()[0].label, "copy 3");

  const b = open({ seed: { items: [{ id: "a", name: "Keep me" }] } });
  const real = b.w.Storage.prototype.setItem;
  b.w.Storage.prototype.setItem = function (k, v) { if (/\.undo$/.test(k)) throw new b.w.DOMException("full", "QuotaExceededError"); return real.call(this, k, v); };
  const asked = [];
  b.w.confirm = (m) => { asked.push(m); return asked.length < 3; };
  b.click('[data-tab="more"]');
  b.click('[data-act="wipe"]');
  await tick(30);
  assert.equal(asked.length, 3);
  assert.match(asked[2], /no room/);
  assert.equal(b.stored().items[0].name, "Keep me");
  assert.match(b.d.getElementById("toast").textContent, /Nothing was deleted/);
  b.w.Storage.prototype.setItem = real;
  assert.deepEqual(a.errors.concat(b.errors), []);
});

test("inside a Victis Dev tab there's no Delete everything and the wipe does nothing", async () => {
  for (const opts of [{ devTab: true }, { url: "https://dev.victis.systems/apps/home-warranty-life/" }]) {
    const a = open(Object.assign({ seed: { items: [{ id: "a", name: "Couch" }] }, undo: [{ at: new Date().toISOString(), label: "Delete everything", data: { items: [] } }] }, opts));
    a.click('[data-tab="more"]');
    assert.equal(a.d.querySelector('[data-act="wipe"]'), null);
    assert.equal(a.d.querySelector('[data-act="undo-clear"]'), null);
    assert.ok(a.d.querySelector('[data-act="undo-bring"]'), "bringing a copy back still works in Dev");
    assert.equal(a.w.HomeWarrantyLife.isDevTab(), true);
    let asked = 0;
    a.w.confirm = () => { asked++; return true; };
    assert.equal(a.w.HomeWarrantyLife.wipe(), false);
    assert.equal(asked, 0);
    assert.equal(a.stored() ? a.stored().items.length : 1, 1);
    assert.deepEqual(a.errors, []);
  }
  const b = open({ seed: { items: [{ id: "a", name: "Couch" }] } });
  b.click('[data-tab="more"]');
  assert.ok(b.d.querySelector('[data-act="wipe"]'), "outside Dev the button stays");
});

test("deleting one item or one photo leaves everything else, and an undo copy's photos are safe", async () => {
  const seed = { items: [
    { id: "a", name: "Lamp", photos: [{ id: "pa", kind: "item" }] },
    { id: "b", name: "Bike", photos: [{ id: "pb1", kind: "item" }, { id: "pb2", kind: "receipt" }] },
  ] };
  const undo = [{ at: new Date().toISOString(), label: "Delete everything", data: { items: [{ id: "old", name: "Old lamp", photos: [{ id: "pa", kind: "item" }] }] } }];
  const a = open({ seed, undo });
  for (const id of ["pa", "pb1", "pb2"]) await a.w.Photos.put(id, new a.w.Blob([id]), null);
  a.click('[data-item="a"]');
  a.click('[data-act="delete"]');
  await new Promise((r) => setTimeout(r, 8300));
  assert.deepEqual(a.stored().items.map((i) => i.name), ["Bike"]);
  assert.deepEqual(([...await a.w.Photos.ids()]).sort(), ["pa", "pb1", "pb2"], "the undo copy still needs pa");
  assert.equal(JSON.parse(a.w.localStorage.getItem(KEY + ".undo")).length, 1, "the undo copy is untouched");
  // Taking one photo off an item removes only that photo.
  a.click('[data-item="b"]');
  a.click('[data-act="edit"]');
  a.click('[data-act="photo-remove"][data-i="1"]');
  a.click('[data-act="save-item"]');
  await tick(40);
  assert.deepEqual(a.stored().items[0].photos.map((p) => p.id), ["pb1"]);
  assert.deepEqual(([...await a.w.Photos.ids()]).sort(), ["pa", "pb1"]);
  assert.equal(a.stored().settings.soonDays, 60);
  assert.deepEqual(a.errors, []);
});

test("backups never carry the undo copy, and a backup brought back keeps the old list as a copy", async () => {
  const seed = { items: [{ id: "z1", name: "Bike", photos: [{ id: "ph1", kind: "item" }] }] };
  const a = open({ seed, undo: [{ at: new Date().toISOString(), label: "Delete everything", data: { items: [{ id: "s", name: "Secret old thing", photos: [] }] } }] });
  await a.w.Photos.put("ph1", new a.w.Blob(["bike"]), null);
  a.click('[data-tab="more"]');
  a.click('[data-act="backup"]');
  await tick(80);
  const zip = a.downloads.find((x) => x && x.type === "application/zip");
  const Z = require("../js/core/zip.js");
  const entries = Z.read(await readBlob(a.w, zip, "bytes"));
  const all = entries.map((e) => Z.fromUtf8(e.data)).join("\n");
  assert.doesNotMatch(all, /Secret old thing|\.undo/);
  const json = JSON.parse(Z.fromUtf8(entries.find((e) => e.name === "data.json").data));
  assert.equal(json.undo, undefined);

  const b = open({ seed: { items: [{ id: "c", name: "Couch", photos: [{ id: "pc", kind: "item" }] }] } });
  await b.w.Photos.put("pc", new b.w.Blob(["couch"]), null);
  b.click('[data-tab="more"]');
  const input = b.d.getElementById("f-import");
  Object.defineProperty(input, "files", { value: [new b.w.File([await readBlob(a.w, zip, "bytes")], "b.zip", { type: "application/zip" })], configurable: true });
  input.dispatchEvent(new b.w.Event("change", { bubbles: true }));
  await tick(150);
  assert.deepEqual(b.stored().items.map((i) => i.name), ["Bike"]);
  const kept = JSON.parse(b.w.localStorage.getItem(KEY + ".undo"));
  assert.deepEqual(kept[0].data.items.map((i) => i.name), ["Couch"]);
  assert.deepEqual(([...await b.w.Photos.ids()]).sort(), ["pc", "ph1"], "the couch photo stays for its undo copy");
  assert.deepEqual(a.errors.concat(b.errors), []);
});
