// Tests for the warranty math and the receipt parser. Plain Node, no browser.
const test = require("node:test");
const assert = require("node:assert/strict");
const W = require("../js/core/warranty.js");
const R = require("../js/core/receipt-parse.js");

test("months are added the way people count them", () => {
  assert.equal(W.addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(W.addMonths("2024-01-31", 1), "2024-02-29");
  assert.equal(W.addMonths("2026-03-15", 12), "2027-03-15");
  assert.equal(W.addMonths("2026-11-30", 3), "2027-02-28");
});

test("a one-year warranty covers through the day before the anniversary", () => {
  assert.equal(W.coverageEnd({ months: 12 }, "2026-03-15"), "2027-03-14");
  assert.equal(W.coverageEnd({ ends: "2028-01-01" }, "2026-03-15"), "2028-01-01");
  assert.equal(W.coverageEnd({ lifetime: true }, null), W.LIFETIME);
  assert.equal(W.coverageEnd({ months: 12 }, null), null);
  assert.equal(W.coverageEnd({}, "2026-03-15"), null);
  assert.equal(W.coverageEnd({ months: "abc" }, "2026-03-15"), null);
});

test("status follows the latest coverage and warns before it ends", () => {
  const item = { id: "a", name: "Fridge", boughtOn: "2026-01-10", warranty: { months: 12 } };
  assert.equal(W.status(item, "2026-06-01", 60).state, "active");
  const s = W.status(item, "2026-12-01", 60);
  assert.equal(s.state, "soon");
  assert.equal(s.daysLeft, 39);
  assert.equal(W.status(item, "2027-01-09", 60).daysLeft, 0);
  assert.equal(W.status(item, "2027-01-10", 60).state, "ended");
  assert.equal(W.status({ id: "b" }, "2026-01-01").state, "none");
  assert.equal(W.status({ id: "c", warranty: { lifetime: true } }).state, "lifetime");
  const planned = { id: "d", boughtOn: "2026-01-10", warranty: { months: 12 }, plan: { months: 36, name: "Store plan" } };
  const p = W.status(planned, "2027-02-01", 60);
  assert.equal(p.state, "active");
  assert.equal(p.coverage.key, "plan");
});

test("bad dates are refused", () => {
  assert.equal(W.isDate("2026-02-30"), false);
  assert.equal(W.isDate("2026-2-3"), false);
  assert.equal(W.isDate("2026-12-06"), true);
  assert.equal(W.isDate(null), false);
});

test("reminders: one per lead time, only in the future, none when off", () => {
  const items = [{ id: "a", name: "Washer", boughtOn: "2026-01-10", warranty: { months: 12 } }];
  const now = new Date(2026, 10, 1, 9, 0).getTime(); // Nov 1 2026
  assert.deepEqual(W.reminders(items, { on: false }, now), []);
  const r = W.reminders(items, { on: true, leads: [30, 7], time: "10:00" }, now);
  assert.equal(r.length, 2);
  assert.equal(new Date(r[0].at).getDate(), 10); // Dec 10 is 30 days before Jan 9
  assert.equal(new Date(r[0].at).getMonth(), 11);
  assert.equal(new Date(r[0].at).getHours(), 10);
  assert.match(r[0].title, /Washer: warranty ends in 30 days/);
  assert.equal(r[0].action, "item:a");
  const late = W.reminders(items, { on: true, leads: [30, 7] }, new Date(2027, 0, 5).getTime());
  assert.equal(late.length, 0);
  assert.equal(W.reminders([{ id: "x", remind: false, boughtOn: "2026-01-10", warranty: { months: 12 } }], { on: true }, now).length, 0);
});

test("calendar file has one event per coverage with alarms", () => {
  const out = W.ics([{ id: "a", name: "TV, 55 inch", serial: "SN1", boughtOn: "2026-01-10", warranty: { months: 12 }, plan: { lifetime: true } }], [30, 7], Date.UTC(2026, 11, 6));
  assert.match(out, /BEGIN:VCALENDAR/);
  assert.equal((out.match(/BEGIN:VEVENT/g) || []).length, 1);
  assert.match(out, /DTSTART;VALUE=DATE:20270109/);
  assert.match(out, /SUMMARY:TV\\, 55 inch: last day of warranty/);
  assert.equal((out.match(/TRIGGER:-P/g) || []).length, 2);
  out.split("\r\n").forEach((l) => assert.ok(Buffer.byteLength(l) <= 75, l));
});

const RECEIPT = `
HOME DEPOT
1234 MAIN ST
SPRINGFIELD, IL 62701
(217) 555-0100
12/02/2026 14:32  STORE 0451
DEWALT 20V DRILL KIT   885911425308   129.00 T
LED BULB 4PK           046677555000    12.98 T
SUBTOTAL                              141.98
SALES TAX 8.25%                        11.71
TOTAL                                $153.69
VISA ************1234                 153.69
2 YEAR PROTECTION PLAN INCLUDED
RETURN BY 03/02/2027
THANK YOU FOR SHOPPING
`;

test("reads store, date, items, total and the plan off a receipt", () => {
  const r = R.parse(RECEIPT, { today: "2026-12-06" });
  assert.equal(r.store, "Home Depot");
  assert.equal(r.date, "2026-12-02");
  assert.equal(r.total, 153.69);
  assert.equal(r.subtotal, 141.98);
  assert.equal(r.tax, 11.71);
  assert.deepEqual(r.lines.map((l) => [l.name, l.price]), [["Dewalt 20V Drill Kit", 129], ["LED Bulb 4PK", 12.98]]);
  assert.equal(r.warranty.months, 24);
});

test("skips future dates, reads other date styles and messy OCR", () => {
  assert.equal(R.parse("Shop\nReturn by 2027-01-01\nDate: 2026-11-30\nTOTAL 5.00", { today: "2026-12-06" }).date, "2026-11-30");
  assert.equal(R.parse("Best Electronics\nDec 1, 2026\nTV 55IN 499,99\nTOTAL 499,99", { today: "2026-12-06" }).total, 499.99);
  assert.equal(R.parse("Corner Store\n25/11/2026\nTOTAL 3.00", { today: "2026-12-06" }).date, "2026-11-25");
  assert.equal(R.parse("Corner Store\n05.11.2026\nTOTAL 3.00", { today: "2026-12-06", order: "dmy" }).date, "2026-11-05");
  const messy = R.parse("Appliance Barn\n11/28/26\nFRONT LOAD WASHER 899 . 00\nTOTAL SAVINGS 100.00\nTOTAL 973.17", { today: "2026-12-06" });
  assert.equal(messy.total, 973.17);
  assert.equal(messy.date, "2026-11-28");
  assert.equal(messy.lines[0].name, "Front Load Washer");
  assert.equal(messy.lines[0].price, 899);
});

test("no total line: adds up the items", () => {
  const r = R.parse("Hardware Hut\nHAMMER 15.00\nNAILS 4.50", {});
  assert.equal(r.total, 19.5);
  assert.equal(r.totalGuessed, true);
});

test("warranty words in different orders", () => {
  assert.equal(R.findWarranty("Includes 1-yr limited warranty").months, 12);
  assert.equal(R.findWarranty("WARRANTY: 6 MONTHS").months, 6);
  assert.equal(R.findWarranty("three year protection plan").months, 36);
  assert.equal(R.findWarranty("Lifetime warranty on tools").lifetime, true);
  assert.equal(R.findWarranty("90 day returns"), null);
  assert.equal(R.findWarranty(""), null);
});

test("empty or junk text gives empty answers, never a crash", () => {
  for (const t of ["", null, undefined, "!!!\n###", "1234567890", "$$$ 0.00"]) {
    const r = R.parse(t, { today: "2026-12-06" });
    assert.ok(Array.isArray(r.lines));
  }
});

// The undo copy kept after "Delete everything" (js/core/undo.js).
const Undo = require("../js/core/undo.js");
function memStore(limit) {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { if (limit && String(v).length > limit) { const e = new Error("QuotaExceededError"); e.name = "QuotaExceededError"; throw e; } m.set(k, String(v)); },
    removeItem: (k) => m.delete(k),
    raw: m,
  };
}

test("undo copies: newest first, at most 3, gone after 30 days, secrets blanked, original untouched", () => {
  let now = Date.parse("2026-12-01T10:00:00Z");
  const store = memStore();
  const u = Undo.create({ key: "homewarrantylife.v1.undo", storage: store, now: () => now, scrub: (c) => { c.secret = ""; return c; } });
  const live = { items: [{ id: "a" }], secret: "pin-1234" };
  for (let i = 1; i <= 4; i++) { now += 60000; live.items[0].id = "a" + i; assert.equal(u.snapshot("wipe " + i, live), true); }
  const l = u.list();
  assert.equal(l.length, 3);
  assert.deepEqual(l.map((s) => s.label), ["wipe 4", "wipe 3", "wipe 2"]);
  assert.equal(l[0].data.items[0].id, "a4");
  assert.equal(l[0].data.secret, "");
  assert.equal(live.secret, "pin-1234", "the app's own data keeps its secret");
  assert.ok(!store.raw.get("homewarrantylife.v1.undo").includes("pin-1234"));
  // 30 days later they are gone, and the stored list is trimmed too.
  now += 30 * 86400000;
  assert.equal(u.list().length, 0);
  assert.equal(store.getItem("homewarrantylife.v1.undo"), null);
  // drop and clear
  u.snapshot("one", { items: [] });
  now += 1000;
  u.snapshot("two", { items: [] });
  assert.equal(u.drop(u.list()[1].at), true);
  assert.deepEqual(u.list().map((s) => s.label), ["two"]);
  u.clear();
  assert.equal(u.list().length, 0);
});

test("undo copies: no room means false, and older copies make way first", () => {
  let now = Date.parse("2026-12-01T10:00:00Z");
  const store = memStore(700);
  const u = Undo.create({ key: "k.undo", storage: store, now: () => now });
  const pad = "x".repeat(180);
  assert.equal(u.snapshot("1", { pad }), true);
  now += 1000;
  assert.equal(u.snapshot("2", { pad }), true);
  now += 1000;
  assert.equal(u.snapshot("3", { pad }), true);
  assert.ok(u.list().length < 3, "the oldest made way");
  assert.equal(u.list()[0].label, "3");
  assert.equal(u.snapshot("too big", { pad: "y".repeat(2000) }), false);
  assert.equal(u.list()[0].label, "3", "a failed copy changes nothing");
  assert.deepEqual(JSON.parse(store.getItem("k.undo") || "[]").length > 0, true);
});

test("Victis Dev tab is spotted only on dev.victis.systems/apps/, and can be forced for tests", () => {
  assert.equal(Undo.isDevTab({ location: { hostname: "dev.victis.systems", pathname: "/apps/home-warranty-life/" } }), true);
  assert.equal(Undo.isDevTab({ location: { hostname: "dev.victis.systems", pathname: "/" } }), false);
  assert.equal(Undo.isDevTab({ location: { hostname: "home-warranty-life.victis.systems", pathname: "/apps/x" } }), false);
  assert.equal(Undo.isDevTab({ location: { hostname: "localhost", pathname: "/" }, __victisDevTab: true }), true);
  assert.equal(Undo.isDevTab({ location: { hostname: "dev.victis.systems", pathname: "/apps/x/" }, __victisDevTab: false }), false);
  assert.equal(Undo.isDevTab(null), false);
});
