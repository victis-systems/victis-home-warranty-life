/*
 * Victis receipt parser: turns the text read off a receipt photo into the store, the date, the
 * total, the item lines with their prices, and any warranty or protection plan the receipt names.
 *
 * Plain code, no page, no network and no AI: it only reads the text it is given. Made for Home and
 * Warranty Life and written to be reused as is by Budget Life's receipt reader. The text comes
 * from receipt-reader.js (the reader on the phone), or from anything else that reads receipts.
 *
 *   ReceiptParse.parse(text, { today: "2026-12-06", order: "mdy" })
 *     -> { store, date, total, subtotal, tax, lines: [{ name, price, raw }], warranty, text }
 *
 * Amounts are numbers in the receipt's own currency (12.99), never strings. Anything the parser
 * can't find is null, so the page can leave that box for the person to fill in.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ReceiptParse = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var MONTH_NAMES = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
    jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
    nov: 11, november: 11, dec: 12, december: 12,
  };
  var WORD_NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, eighteen: 18, twenty: 20, "twenty-four": 24, thirty: 30, "thirty-six": 36, sixty: 60 };

  // A money amount at the end of a line, with an optional tax letter after it ("12.99 T", "4,50 A").
  // OCR often reads a decimal point as a comma or drops the space before the tax letter.
  var END_PRICE = /(?:^|[\s$€£])(-)?\s*[$€£]?\s*(\d{1,3}(?:[,.]\d{3})+|\d+)\s?[.,]\s?(\d{2})\s*(-)?\s*(?:[A-Z]{1,2}|\*|[A-Z]?\d)?\s*$/;

  // Lines that are never the thing bought.
  var NOT_ITEM = new RegExp([
    "sub\\s*-?\\s*total", "\\btotal\\b", "\\btax\\b", "\\bvat\\b", "\\bgst\\b", "\\bhst\\b", "\\bpst\\b",
    "change\\s*due", "\\bchange\\b", "\\bcash\\b", "\\bvisa\\b", "master\\s*card", "\\bamex\\b", "american express",
    "discover", "\\bdebit\\b", "\\bcredit\\b", "\\bcard\\b", "tender", "balance", "amount due", "\\bpaid\\b",
    "you saved", "savings", "\\bsaved\\b", "\\bauth", "approval", "approved", "\\bref\\b", "\\bacct\\b", "account",
    "thank", "items sold", "item count", "# of items", "number of items", "\\bcoupon\\b", "\\bdeposit\\b", "rounding",
    "\\bloyalty\\b", "rewards?\\b", "points\\b", "\\bmember\\b", "\\bcashier\\b", "\\bterminal\\b", "\\bstore\\s*#",
    "\\btrans", "\\binvoice\\b", "\\breceipt\\b", "\\breturn policy\\b", "\\btip\\b", "gratuity",
  ].join("|"), "i");

  var TOTAL_LINE = /\b(grand\s*total|total\s*due|amount\s*due|balance\s*due|total\s*amount|total\s*sale|total)\b/i;
  var NOT_TOTAL = /sub\s*-?\s*total|total\s*(tax|savings|saved|discount|items?|qty|quantity|points)|tax\s*total|items?\s*total|total\s*number/i;
  var SUBTOTAL_LINE = /sub\s*-?\s*total/i;
  var TAX_LINE = /\b(sales\s*tax|tax|vat|gst|hst|pst)\b/i;

  function clean(s) {
    return String(s || "").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\t\u00a0]+/g, " ").replace(/ {2,}/g, " ").trim();
  }

  function pad(n) { return (n < 10 ? "0" : "") + n; }

  function validDate(y, m, d) {
    if (y < 100) y += y < 70 ? 2000 : 1900;
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    var dt = new Date(y, m - 1, d, 12);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    return y + "-" + pad(m) + "-" + pad(d);
  }

  // Reads one money amount, allowing for comma or point as the decimal mark.
  function money(intPart, cents, neg) {
    var whole = String(intPart).replace(/[ ,.]/g, "");
    var n = Number(whole + "." + cents);
    if (!isFinite(n)) return null;
    return neg ? -n : n;
  }

  function priceAtEnd(line) {
    // OCR often leaves stray marks after the price ("153.69 :", "4.99 '").
    var m = END_PRICE.exec(String(line).replace(/[\s:;'`|_~^]+$/, ""));
    if (!m) return null;
    var value = money(m[2], m[3], !!(m[1] || m[4]));
    if (value == null) return null;
    return { value: value, index: m.index };
  }

  // Every date on the receipt, in the order found. order is "mdy" (US, the default) or "dmy".
  function findDates(lines, order) {
    var out = [];
    var dmy = order === "dmy";
    lines.forEach(function (line) {
      var m, re;
      // 2026-12-06 or 2026/12/06
      re = /\b(20\d\d|19\d\d)[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
      while ((m = re.exec(line))) {
        var iso = validDate(Number(m[1]), Number(m[2]), Number(m[3]));
        if (iso) out.push(iso);
      }
      // 12/06/2026, 12-06-26, 06.12.2026
      re = /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/g;
      while ((m = re.exec(line))) {
        var a = Number(m[1]), b = Number(m[2]), y = Number(m[3]);
        var mon = dmy ? b : a, day = dmy ? a : b;
        // A first number over 12 can only be the day.
        if (!dmy && a > 12 && b <= 12) { mon = b; day = a; }
        if (dmy && b > 12 && a <= 12) { mon = a; day = b; }
        var iso2 = validDate(y, mon, day);
        if (iso2) out.push(iso2);
      }
      // Dec 6, 2026 / December 06 2026
      re = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g;
      while ((m = re.exec(line))) {
        var mn = MONTH_NAMES[m[1].toLowerCase()];
        if (mn) { var iso3 = validDate(Number(m[3]), mn, Number(m[2])); if (iso3) out.push(iso3); }
      }
      // 6 Dec 2026 / 06-DEC-26
      re = /\b(\d{1,2})[\s-]([A-Za-z]{3,9})\.?[\s-,]+(\d{4}|\d{2})\b/g;
      while ((m = re.exec(line))) {
        var mn2 = MONTH_NAMES[m[2].toLowerCase()];
        if (mn2) { var iso4 = validDate(Number(m[3]), mn2, Number(m[1])); if (iso4) out.push(iso4); }
      }
    });
    return out;
  }

  // The day of the purchase: the first date that isn't in the future and isn't before 1990.
  // Return-by and warranty-until dates come later on a receipt and are in the future, so they
  // are skipped.
  function pickDate(dates, todayIso) {
    var limit = todayIso || null;
    for (var i = 0; i < dates.length; i++) {
      var d = dates[i];
      if (d < "1990-01-01") continue;
      if (limit && d > limit) continue;
      return d;
    }
    return null;
  }

  function titleCase(s) {
    var letters = s.replace(/[^A-Za-z]/g, "");
    if (!letters || letters !== letters.toUpperCase()) return s;
    return s.toLowerCase().replace(/(^|[\s\-/&(])([a-z])/g, function (_, a, b) { return a + b.toUpperCase(); })
      .replace(/\b(Tv|Usb|Hd|Led|Lcd|Uhd|Ssd|Hdmi|Pc|Ac|Dc|Xl|Qt|Lb|Oz)\b/g, function (w) { return w.toUpperCase(); })
      .replace(/\b(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]+\b/gi, function (w) { return w.toUpperCase(); });
  }

  // The store's name: the first line near the top that looks like a name, not a date, a phone
  // number, an address or a run of numbers.
  function pickStore(lines) {
    var top = lines.slice(0, 8);
    for (var i = 0; i < top.length; i++) {
      var l = top[i];
      var letters = (l.match(/[A-Za-z]/g) || []).length;
      if (letters < 3) continue;
      if (letters < l.replace(/\s/g, "").length * 0.5) continue;
      if (/^\d+\s+\w+/.test(l) && /\b(st|street|ave|avenue|rd|road|blvd|dr|drive|hwy|highway|ln|lane|way|pkwy|suite|ste)\b\.?/i.test(l)) continue;
      if (/\b(tel|phone|fax|www\.|http|\.com|@)\b/i.test(l)) continue;
      if (/\(\d{3}\)|\d{3}[-. ]\d{3}[-. ]\d{4}/.test(l)) continue;
      if (/\b(welcome|receipt|invoice|order|store\s*#|thank)/i.test(l) && letters < 20) continue;
      if (findDates([l]).length) continue;
      return titleCase(l.replace(/[*=_~#|]+/g, " ").replace(/\s+/g, " ").trim()).slice(0, 60);
    }
    return null;
  }

  // A warranty or protection plan the receipt names: { months } or { lifetime: true }, with the
  // words it came from.
  function findWarranty(text) {
    var flat = String(text || "").replace(/\s+/g, " ");
    if (/lifetime\s+(warranty|guarantee|protection)/i.test(flat)) return { lifetime: true, months: null, words: (flat.match(/lifetime\s+\w+/i) || [""])[0] };
    var num = "(\\d{1,2}|" + Object.keys(WORD_NUMBERS).join("|") + ")";
    var unit = "(years?|yrs?|months?|mos?)";
    var cover = "(warranty|warranties|protection|protect|plan|coverage|guarantee|replacement|service\\s*plan)";
    var res = [
      new RegExp(num + "\\s*-?\\s*" + unit + "\\.?\\s*(?:[A-Za-z]+\\s+){0,3}?" + cover, "i"),
      new RegExp(cover + "\\s*(?:[A-Za-z:\\-]+\\s+){0,3}?" + num + "\\s*-?\\s*" + unit + "\\b", "i"),
    ];
    for (var r = 0; r < res.length; r++) {
      var m = res[r].exec(flat);
      if (!m) continue;
      var n, u;
      if (r === 0) { n = m[1]; u = m[2]; } else { n = m[2]; u = m[3]; }
      var count = /^\d+$/.test(n) ? Number(n) : WORD_NUMBERS[n.toLowerCase()];
      if (!count) continue;
      var months = /^y/i.test(u) ? count * 12 : count;
      if (months > 0 && months <= 240) return { lifetime: false, months: months, words: m[0].trim() };
    }
    return null;
  }

  // Cleans an item line down to a name a person would recognize.
  function itemName(raw) {
    var s = raw;
    s = s.replace(/^\s*\d+\s*[@xX]\s*[$]?\d+[.,]\d{2}\s*/, ""); // "2 @ 4.99"
    s = s.replace(/^\s*(qty|qt)\.?\s*\d+\s*/i, "");
    s = s.replace(/\b\d{6,}\b/g, " "); // SKU and UPC numbers
    s = s.replace(/\b[A-Z]{0,3}\d{5,}[A-Z]?\b/g, " ");
    s = s.replace(/[*#=_~|]+/g, " ");
    s = s.replace(/\s+[A-Z]$/, "");
    s = s.replace(/\s{2,}/g, " ").trim();
    s = s.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9)"']+$/g, "");
    return titleCase(s).slice(0, 80);
  }

  function parse(text, opts) {
    opts = opts || {};
    var lines = String(text || "").split(/\r?\n/).map(clean).filter(function (l) { return l.length > 0; });
    var result = { store: null, date: null, total: null, subtotal: null, tax: null, lines: [], warranty: null, text: lines.join("\n") };
    if (!lines.length) return result;

    result.store = pickStore(lines);
    result.date = pickDate(findDates(lines, opts.order), opts.today);
    result.warranty = findWarranty(lines.join("\n"));

    var totals = [];
    var stopAt = lines.length;
    lines.forEach(function (line, i) {
      var p = priceAtEnd(line);
      if (!p) return;
      var label = line.slice(0, p.index);
      if (SUBTOTAL_LINE.test(label)) { if (result.subtotal == null) result.subtotal = p.value; stopAt = Math.min(stopAt, i); return; }
      if (TOTAL_LINE.test(label) && !NOT_TOTAL.test(label)) { totals.push(p.value); stopAt = Math.min(stopAt, i); return; }
      if (TAX_LINE.test(label) && !/tax\s*free|no\s*tax|non-?tax/i.test(label)) { if (result.tax == null && p.value >= 0) result.tax = p.value; stopAt = Math.min(stopAt, i); return; }
    });
    if (totals.length) {
      // The total paid is the biggest of the total lines (the others are often "total savings").
      result.total = Math.max.apply(null, totals.filter(function (t) { return t > 0; }).concat([0])) || null;
    }

    // Item lines: above the subtotal or total, with a price and a name.
    for (var i = 0; i < stopAt; i++) {
      var line = lines[i];
      var p = priceAtEnd(line);
      if (!p || p.value <= 0) continue;
      var label = line.slice(0, p.index);
      if (NOT_ITEM.test(label)) continue;
      var name = itemName(label);
      if ((name.match(/[A-Za-z]/g) || []).length < 2) continue;
      result.lines.push({ name: name, price: p.value, raw: line });
    }

    if (result.total == null && result.lines.length) {
      var sum = result.lines.reduce(function (a, l) { return a + l.price; }, 0);
      result.total = Math.round((sum + (result.tax || 0)) * 100) / 100;
      result.totalGuessed = true;
    }
    return result;
  }

  return { parse: parse, findWarranty: findWarranty, findDates: findDates, itemName: itemName };
});
