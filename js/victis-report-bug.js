/*! Victis "Report a bug" screen for web and Capacitor apps. Apache-2.0. No libraries, nothing loaded from anywhere.
 *
 * Derek, 2026-12-07: "put bug report service live and put it in all the new apps and all the apps being created".
 * The report goes to the Victis bug intake (https://bugs.victis.systems/report), which removes email addresses, IPs,
 * links and long numbers, keeps no sender, and files it for the weekly bug bot. Only what the screen shows is sent:
 * the app, its version, the Android version and the person's words, and only when they tap Send.
 * Offline first: a report made with no connection waits on this device (localStorage) and sends by itself when the
 * device is back online or the app next opens.
 *
 *   <script src="victis-report-bug.js"></script>
 *   VictisReportBug.init({ app: 'victis-caregiver-life', name: 'Caregiver Life', version: '1.2.0' });
 *   button.onclick = () => VictisReportBug.open();
 *
 * Keep this file identical in every app (the master copy is Z:\Workshop\VictisApps\_kits\report-bug\web\).
 */
(function (root) {
  'use strict';
  var ENDPOINT = 'https://bugs.victis.systems/report';
  var KEY = 'victis.bugReports.pending';
  var MAX_PENDING = 10, MAX_TEXT = 4000, MIN_TEXT = 10;
  var cfg = null, sending = false;

  function load() { try { var a = JSON.parse(root.localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  function store(a) { try { root.localStorage.setItem(KEY, JSON.stringify(a.slice(-MAX_PENDING))); return true; } catch (e) { return false; } }
  function androidVersion() { var m = (root.navigator && navigator.userAgent || '').match(/Android (\d+(\.\d+)?)/); return m ? m[1] : null; }

  function report(text) {
    return { app: cfg.app, version: String(cfg.version || 'unknown').slice(0, 24), android: androidVersion(), description: String(text).slice(0, MAX_TEXT) };
  }

  // One POST. Resolves 'sent', 'drop' (the intake will never take it, so don't keep retrying) or 'later'.
  function post(r) {
    if (typeof fetch !== 'function') return Promise.resolve('later');
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 15000) : null;
    return fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(r), signal: ctl ? ctl.signal : undefined, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' })
      .then(function (res) { return res.ok ? 'sent' : res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429 ? 'drop' : 'later'; })
      .catch(function () { return 'later'; })
      .then(function (v) { if (timer) clearTimeout(timer); return v; });
  }

  // Sends whatever is waiting, oldest first; stops at the first one that has to wait.
  var inflight = null;
  function flush() {
    if (sending && inflight) return inflight.then(flush); // a send already running: wait for it, then send what's left
    if (!cfg) return Promise.resolve(0);
    if (root.navigator && navigator.onLine === false) return Promise.resolve(0);
    var pending = load();
    if (!pending.length) return Promise.resolve(0);
    sending = true;
    var sent = 0;
    function next() {
      var a = load();
      if (!a.length) return Promise.resolve();
      return post(a[0]).then(function (v) {
        if (v === 'later') return;
        var b = load(); b.shift(); store(b);
        if (v === 'sent') sent++;
        return next();
      });
    }
    inflight = next().then(function () { sending = false; inflight = null; return sent; }, function () { sending = false; inflight = null; return sent; });
    return inflight;
  }

  function pendingCount() { return load().length; }

  // ---- The screen ----
  var CSS = '.vrb-back{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.55);display:flex;align-items:flex-end;justify-content:center}' +
    '@media (min-width:600px){.vrb-back{align-items:center}}' +
    '.vrb{box-sizing:border-box;width:100%;max-width:560px;max-height:100%;overflow:auto;background:var(--vrb-bg,#16161f);color:var(--vrb-fg,#ececf2);border-radius:18px 18px 0 0;padding:20px 16px calc(20px + env(safe-area-inset-bottom));font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
    '@media (min-width:600px){.vrb{border-radius:18px}}' +
    '@media (prefers-color-scheme:light){.vrb{--vrb-bg:#fff;--vrb-fg:#16161f;--vrb-muted:#55556a;--vrb-line:rgba(0,0,0,.14);--vrb-box:#f3f3f7}}' +
    '.vrb h2{margin:0 0 6px;font-size:21px}.vrb p{margin:0 0 12px}.vrb .vrb-m{color:var(--vrb-muted,#a3a3b8);font-size:14px}' +
    '.vrb label{display:block;font-weight:600;margin:6px 0}' +
    '.vrb textarea{box-sizing:border-box;width:100%;min-height:130px;resize:vertical;font:inherit;color:inherit;background:var(--vrb-box,#20202b);border:1px solid var(--vrb-line,rgba(255,255,255,.16));border-radius:12px;padding:10px 12px}' +
    '.vrb .vrb-what{background:var(--vrb-box,#20202b);border:1px solid var(--vrb-line,rgba(255,255,255,.16));border-radius:12px;padding:10px 12px;margin:12px 0;font-size:14px}' +
    '.vrb .vrb-what pre{white-space:pre-wrap;word-break:break-word;margin:4px 0 0;font:inherit;max-height:140px;overflow:auto}' +
    '.vrb .vrb-row{display:flex;gap:10px;justify-content:flex-end;margin-top:14px}' +
    '.vrb button{font:inherit;font-weight:600;border-radius:12px;padding:11px 18px;min-height:48px;border:1px solid var(--vrb-line,rgba(255,255,255,.16));background:transparent;color:inherit;cursor:pointer}' +
    '.vrb button.vrb-send{background:var(--vrb-accent,#00c9a4);border-color:transparent;color:#06140f}.vrb button:disabled{opacity:.5;cursor:default}' +
    '.vrb button:focus-visible,.vrb textarea:focus-visible{outline:2px solid var(--vrb-accent,#00c9a4);outline-offset:2px}';

  function el(tag, attrs, text) { var e = document.createElement(tag); for (var k in attrs || {}) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; }

  function open() {
    if (!cfg) throw new Error('VictisReportBug.init() first');
    if (document.querySelector('.vrb-back')) return;
    if (!document.getElementById('vrb-css')) { var st = el('style', { id: 'vrb-css' }); st.textContent = CSS; document.head.appendChild(st); }
    var last = document.activeElement;
    var back = el('div', { class: 'vrb-back' });
    var box = el('div', { class: 'vrb', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'vrb-title' });
    box.appendChild(el('h2', { id: 'vrb-title' }, 'Report a bug'));
    box.appendChild(el('p', { class: 'vrb-m' }, 'Tell us what went wrong. It goes to the people who fix ' + cfg.name + '.'));
    box.appendChild(el('label', { for: 'vrb-text' }, 'What happened, and what did you expect?'));
    var ta = el('textarea', { id: 'vrb-text', maxlength: String(MAX_TEXT), placeholder: 'For example: I tapped Save and my entry disappeared.' });
    box.appendChild(ta);
    var what = el('div', { class: 'vrb-what', 'aria-live': 'polite' });
    box.appendChild(what);
    box.appendChild(el('p', { class: 'vrb-m' }, 'That is everything that is sent: no name, email, location or anything that identifies you or this device. Please leave out personal details. It is sent only when you tap Send. With no connection it waits on this device and sends by itself when you are back online.'));
    var status = el('p', { role: 'status', 'aria-live': 'polite' });
    box.appendChild(status);
    var row = el('div', { class: 'vrb-row' });
    var cancel = el('button', { type: 'button' }, 'Cancel');
    var send = el('button', { type: 'button', class: 'vrb-send' }, 'Send');
    row.appendChild(cancel); row.appendChild(send); box.appendChild(row);
    back.appendChild(box); document.body.appendChild(back);

    function paint() {
      var r = report(ta.value.trim() || '(your words go here)');
      what.textContent = '';
      what.appendChild(el('strong', null, 'What gets sent'));
      what.appendChild(el('div', null, 'App: ' + cfg.name + ' · Version: ' + r.version + (r.android ? ' · Android ' + r.android : '')));
      what.appendChild(el('pre', null, r.description));
      send.disabled = ta.value.trim().replace(/\s/g, '').length < MIN_TEXT;
    }
    function close() { document.removeEventListener('keydown', onKey, true); back.remove(); if (last && last.focus) last.focus(); }
    function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } } // the app's own Escape/Back handler doesn't also fire
    document.addEventListener('keydown', onKey, true);
    back.addEventListener('click', function (e) { if (e.target === back) close(); });
    ta.addEventListener('input', paint);
    cancel.onclick = close;
    send.onclick = function () {
      var text = ta.value.trim();
      if (text.replace(/\s/g, '').length < MIN_TEXT) return;
      var a = load(); a.push(report(text));
      if (!store(a)) { status.textContent = "Couldn't keep the report on this device. Storage may be full."; return; }
      send.disabled = true; ta.disabled = true; cancel.textContent = 'Close';
      status.textContent = 'Sending…';
      flush().then(function () {
        var still = load().some(function (x) { return x.description === text; });
        status.textContent = still ? "You're offline, so it's saved on this device. It sends by itself when you're back online." : 'Thanks, it is sent.';
        send.hidden = true;
      });
    };
    paint();
    ta.focus();
  }

  function init(options) {
    if (!options || !options.app || !options.name) throw new Error('VictisReportBug.init needs app (repo name) and name');
    cfg = { app: String(options.app), name: String(options.name), version: options.version };
    if (!init.wired) {
      init.wired = true;
      root.addEventListener('online', function () { flush(); });
      document.addEventListener('visibilitychange', function () { if (!document.hidden) flush(); });
    }
    setTimeout(flush, 3000); // after start-up, so it never slows the app opening
  }

  root.VictisReportBug = { init: init, open: open, flush: flush, pendingCount: pendingCount, ENDPOINT: ENDPOINT, KEY: KEY };
})(typeof window !== 'undefined' ? window : this);
