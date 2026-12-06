/*
 * Home and Warranty Life: warranty dates, status and reminders.
 *
 * Plain functions, no page and no storage, so they can be tested in Node and reused by other
 * Victis apps. Dates are "YYYY-MM-DD" strings in the phone's own time zone.
 *
 * An item can have two coverages: the maker's warranty, and an extra plan (a store protection
 * plan or an extended warranty). Each one either has an end date, runs for a number of months
 * from the day it was bought, is for life, or isn't there.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Warranty = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var LIFETIME = "lifetime";

  function pad(n) { return (n < 10 ? "0" : "") + n; }

  function isDate(s) {
    if (typeof s !== "string" || !/^\d{4}-\d\d-\d\d$/.test(s)) return false;
    var d = parse(s);
    return !!d && toISO(d) === s;
  }

  function parse(s) {
    var m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(s || ""));
    if (!m) return null;
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
    return isNaN(d.getTime()) ? null : d;
  }

  function toISO(d) {
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  function today(now) {
    var d = now ? new Date(now) : new Date();
    return toISO(d);
  }

  // Adds whole months. A warranty bought on Jan 31 for one month ends on the last day of
  // February, not on March 3.
  function addMonths(iso, months) {
    var d = parse(iso);
    if (!d) return null;
    var day = d.getDate();
    var target = new Date(d.getFullYear(), d.getMonth() + Number(months), 1, 12);
    var last = new Date(target.getFullYear(), target.getMonth() + 1, 0, 12).getDate();
    target.setDate(Math.min(day, last));
    return toISO(target);
  }

  function addDays(iso, days) {
    var d = parse(iso);
    if (!d) return null;
    d.setDate(d.getDate() + Number(days));
    return toISO(d);
  }

  // Whole days from a to b (b later is positive).
  function daysBetween(a, b) {
    var x = parse(a), y = parse(b);
    if (!x || !y) return NaN;
    var ux = Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
    var uy = Date.UTC(y.getFullYear(), y.getMonth(), y.getDate());
    return Math.round((uy - ux) / 86400000);
  }

  // A coverage is { months, ends, lifetime, name }. Returns its last covered day, LIFETIME, or null.
  function coverageEnd(cov, boughtOn) {
    if (!cov || typeof cov !== "object") return null;
    if (cov.lifetime) return LIFETIME;
    if (isDate(cov.ends)) return cov.ends;
    var m = Number(cov.months);
    if (isDate(boughtOn) && isFinite(m) && m > 0) {
      // Covered through the day before the same date m months later.
      return addDays(addMonths(boughtOn, m), -1);
    }
    return null;
  }

  // Every coverage the item has, each with its end date, latest first. Lifetime counts as latest.
  function coverages(item) {
    var out = [];
    if (!item) return out;
    var main = coverageEnd(item.warranty, item.boughtOn);
    if (main) out.push({ key: "warranty", name: "Maker's warranty", ends: main });
    var extra = coverageEnd(item.plan, item.boughtOn);
    if (extra) out.push({ key: "plan", name: (item.plan && item.plan.name) ? String(item.plan.name) : "Extra plan", ends: extra });
    out.sort(function (a, b) {
      if (a.ends === b.ends) return 0;
      if (a.ends === LIFETIME) return -1;
      if (b.ends === LIFETIME) return 1;
      return a.ends < b.ends ? 1 : -1;
    });
    return out;
  }

  // The item's status on a given day.
  //   none     no warranty dates known
  //   lifetime covered for life
  //   active   covered, ends later than soonDays from now
  //   soon     covered, ends within soonDays (0 means it ends today)
  //   ended    every coverage has ended
  function status(item, onDay, soonDays) {
    var day = onDay || today();
    var soon = soonDays == null ? 60 : Number(soonDays);
    var covs = coverages(item);
    if (!covs.length) return { state: "none", ends: null, daysLeft: null, coverage: null };
    var best = covs[0];
    if (best.ends === LIFETIME) return { state: "lifetime", ends: null, daysLeft: null, coverage: best };
    var left = daysBetween(day, best.ends);
    if (left < 0) return { state: "ended", ends: best.ends, daysLeft: left, coverage: best };
    // The soonest coverage still running is the one to warn about.
    var running = covs.filter(function (c) { return c.ends !== LIFETIME && daysBetween(day, c.ends) >= 0; });
    running.sort(function (a, b) { return a.ends < b.ends ? -1 : a.ends > b.ends ? 1 : 0; });
    var next = running[0];
    var nextLeft = daysBetween(day, next.ends);
    var lastLeft = left;
    return {
      state: lastLeft <= soon ? "soon" : "active",
      ends: best.ends,
      daysLeft: lastLeft,
      coverage: best,
      next: next,
      nextDaysLeft: nextLeft,
    };
  }

  function fmtDate(iso) {
    var d = parse(iso);
    if (!d) return "";
    return MONTHS[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear();
  }

  function leftWords(days) {
    if (days == null || isNaN(days)) return "";
    if (days < 0) {
      var ago = -days;
      if (ago === 1) return "ended yesterday";
      if (ago < 60) return "ended " + ago + " days ago";
      if (ago < 730) return "ended " + Math.round(ago / 30.44) + " months ago";
      return "ended " + Math.round(ago / 365.25) + " years ago";
    }
    if (days === 0) return "ends today";
    if (days === 1) return "ends tomorrow";
    if (days < 60) return days + " days left";
    if (days < 730) return Math.round(days / 30.44) + " months left";
    return Math.round(days / 365.25) + " years left";
  }

  // Reminders to set on the phone: for each running coverage, one per lead time (days before the
  // last covered day) at the chosen time of day, only if still in the future.
  //   settings: { on, leads: [30, 7], time: "10:00" }
  function reminders(items, settings, now) {
    var out = [];
    if (!settings || !settings.on) return out;
    var nowMs = now == null ? Date.now() : Number(now);
    var leads = (settings.leads || [30, 7]).filter(function (n) { return isFinite(n) && n >= 0; });
    var tm = /^(\d\d):(\d\d)$/.exec(settings.time || "10:00") || [0, "10", "00"];
    (items || []).forEach(function (item) {
      if (!item || item.remind === false) return;
      coverages(item).forEach(function (c) {
        if (c.ends === LIFETIME) return;
        leads.forEach(function (lead) {
          var day = addDays(c.ends, -lead);
          var d = parse(day);
          if (!d) return;
          d.setHours(Number(tm[1]), Number(tm[2]), 0, 0);
          if (d.getTime() <= nowMs) return;
          var name = item.name || "An item";
          var when = lead === 0 ? "ends today" : lead === 1 ? "ends tomorrow" : "ends in " + lead + " days";
          out.push({
            id: "w:" + item.id + ":" + c.key + ":" + lead,
            at: d.getTime(),
            title: name + ": " + (c.key === "plan" ? "plan " : "warranty ") + when,
            text: "Last covered day: " + fmtDate(c.ends) + ". Check it works now, so you can still claim.",
            action: "item:" + item.id,
          });
        });
      });
    });
    out.sort(function (a, b) { return a.at - b.at; });
    return out;
  }

  // A calendar file (.ics) with an event on each last covered day and alarms before it, for
  // people on a computer or who keep reminders in their calendar app.
  function ics(items, leads, stamp) {
    var now = stamp ? new Date(stamp) : new Date();
    var dtstamp = now.getUTCFullYear() + pad(now.getUTCMonth() + 1) + pad(now.getUTCDate()) + "T" +
      pad(now.getUTCHours()) + pad(now.getUTCMinutes()) + pad(now.getUTCSeconds()) + "Z";
    var lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Victis//Home and Warranty Life//EN", "CALSCALE:GREGORIAN"];
    var useLeads = (leads && leads.length ? leads : [30, 7]).filter(function (n) { return isFinite(n) && n >= 0; });
    (items || []).forEach(function (item) {
      coverages(item).forEach(function (c) {
        if (c.ends === LIFETIME) return;
        var start = c.ends.replace(/-/g, "");
        var end = addDays(c.ends, 1).replace(/-/g, "");
        lines.push("BEGIN:VEVENT");
        lines.push("UID:" + icsText(item.id + "-" + c.key) + "@homewarrantylife.victis.systems");
        lines.push("DTSTAMP:" + dtstamp);
        lines.push("DTSTART;VALUE=DATE:" + start);
        lines.push("DTEND;VALUE=DATE:" + end);
        lines.push("SUMMARY:" + icsText((item.name || "Item") + ": last day of " + (c.key === "plan" ? c.name : "warranty")));
        var desc = [];
        if (item.brand || item.model) desc.push([item.brand, item.model].filter(Boolean).join(" "));
        if (item.serial) desc.push("Serial: " + item.serial);
        if (item.store) desc.push("Bought at: " + item.store + (item.boughtOn ? ", " + fmtDate(item.boughtOn) : ""));
        if (desc.length) lines.push("DESCRIPTION:" + icsText(desc.join("\n")));
        useLeads.forEach(function (lead) {
          lines.push("BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:" + icsText((item.name || "Item") + " warranty"),
            "TRIGGER:-P" + Math.max(0, lead) + "D", "END:VALARM");
        });
        lines.push("END:VEVENT");
      });
    });
    lines.push("END:VCALENDAR");
    return lines.map(fold).join("\r\n") + "\r\n";
  }

  function icsText(s) {
    return String(s == null ? "" : s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  }

  // Lines over 75 octets are folded, as calendar apps expect.
  function fold(line) {
    var out = "";
    var bytes = 0;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      var code = line.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < line.length) { ch += line[i + 1]; i++; }
      var n = unescape(encodeURIComponent(ch)).length;
      if (bytes + n > 75) { out += "\r\n "; bytes = 1; }
      out += ch;
      bytes += n;
    }
    return out;
  }

  // Sorts items for the home screen: soonest-ending running coverage first, then the rest.
  function byUrgency(items, onDay) {
    var day = onDay || today();
    var rank = { soon: 0, active: 1, lifetime: 2, none: 3, ended: 4 };
    return (items || []).slice().sort(function (a, b) {
      var sa = status(a, day, 60), sb = status(b, day, 60);
      if (rank[sa.state] !== rank[sb.state]) return rank[sa.state] - rank[sb.state];
      if (sa.state === "soon" || sa.state === "active") return sa.daysLeft - sb.daysLeft;
      if (sa.state === "ended") return sb.daysLeft - sa.daysLeft;
      return String(a.name || "").localeCompare(String(b.name || ""));
    });
  }

  return {
    LIFETIME: LIFETIME,
    isDate: isDate,
    today: today,
    addMonths: addMonths,
    addDays: addDays,
    daysBetween: daysBetween,
    coverageEnd: coverageEnd,
    coverages: coverages,
    status: status,
    fmtDate: fmtDate,
    leftWords: leftWords,
    reminders: reminders,
    ics: ics,
    byUrgency: byUrgency,
  };
});
