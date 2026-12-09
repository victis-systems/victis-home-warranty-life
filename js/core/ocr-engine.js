/*
 * Victis OCR engine: reads the text in a photo, on the device, with no internet.
 *
 * Two small PaddleOCR models (Baidu, Apache-2.0), run with Victis NN (victis-nn.js, Victis's own engine):
 *   1. a text finder (PP-OCRv4 mobile "DB" detector) marks where the text is;
 *   2. a text reader (PP-OCRv4 mobile recogniser) reads each piece it found.
 * Neither model was trained by Google, and nothing here talks to a server.
 *
 * This file is shared by Victis Nutrition, Payday Life, Victis Budget and Home and Warranty Life; here it runs on
 * Victis NN instead of ONNX Runtime, through the same few calls. It is plain
 * JavaScript with no DOM: it runs in a Web Worker (victis-ocr.js starts one) and in Node for the tests.
 *
 *   const engine = await VictisOcrEngine.create(VictisNN, { det: bytes, rec: bytes, dict: text });
 *   const result = await engine.read({ data: rgba, width, height }, onProgress);
 *     -> { text, confidence, lines: [{ text, confidence, box: { x0, y0, x1, y1 }, words: [...] }], width, height }
 *
 * Confidence is 0 to 100, like Tesseract's. Lines come top to bottom; pieces of one line (a name on the left and
 * its price on the right) are joined with a space, left to right.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.VictisOcrEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var DET = {
    minSide: 736, // small pictures are made bigger, so small print is found (RapidOCR's default)
    maxSide: 2000, // big photos are made smaller, so the phone isn't slow
    mean: [0.485, 0.456, 0.406], // PaddleOCR's normalisation for the detector (channel order B, G, R)
    std: [0.229, 0.224, 0.225],
    thresh: 0.3, // a pixel is text when the model is at least this sure
    boxThresh: 0.55, // a found piece is kept when its pixels average at least this
    unclip: 1.6, // the detector marks a shrunk core of each piece; grow it back by this much
    minHeight: 3, // in detector pixels
  };
  var REC = { height: 48, minWidth: 320, maxWidth: 3200 };
  var MIN_CONFIDENCE = 0.5; // pieces read with less than this (0 to 1) are dropped as noise
  var MAX_SIDE = 2560; // bigger photos are made this size first (the reader doesn't need more, and it saves memory)
  var SMALL_PRINT = 24; // pieces less tall than this (in picture pixels) are read without the speck clean-up

  // ---- Characters ----------------------------------------------------------------------------------------
  // The reader knows 6,623 characters (Chinese, Latin, digits, symbols). These apps read English receipts and
  // paystubs, so only Latin text can come out: full-width forms are folded to plain ones and anything else is
  // never picked.
  var EXTRA = "€£¥¢°§©®±×÷µ";
  var FOLD = { "‘": "'", "’": "'", "‚": ",", "“": "\"", "”": "\"", "–": "-", "—": "-", "−": "-", "·": ".", "•": "*", "　": " " };
  function fold(ch) {
    if (FOLD[ch]) return FOLD[ch];
    var c = ch.charCodeAt(0);
    if (ch.length === 1 && c >= 0xff01 && c <= 0xff5e) return String.fromCharCode(c - 0xfee0);
    return ch;
  }
  function allowed(ch) {
    if (ch.length !== 1) return false;
    var c = ch.charCodeAt(0);
    return (c >= 32 && c <= 126) || EXTRA.indexOf(ch) >= 0;
  }
  // Class 0 is the CTC blank; then the dictionary in order; the last class is a space.
  function charTable(dictText, classes) {
    var list = String(dictText).replace(/\r/g, "").split("\n");
    if (list.length && list[list.length - 1] === "") list.pop();
    var table = [""].concat(list).concat([" "]);
    if (classes && table.length !== classes) throw new Error("The reader's character list doesn't match its model (" + table.length + " for " + classes + ").");
    var out = new Array(table.length), ok = new Uint8Array(table.length);
    for (var i = 1; i < table.length; i++) { out[i] = fold(table[i]); ok[i] = allowed(out[i]) ? 1 : 0; }
    out[0] = ""; ok[0] = 1;
    return { chars: out, ok: ok };
  }

  // The reader's own character list is stored inside its model file (ONNX metadata "character", one per line), so
  // no separate list has to be shipped. A tiny reader for that one protobuf field (ModelProto.metadata_props = 14).
  function modelCharacters(bytes) {
    var b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), found = null;
    function varint(o) {
      var x = 0, mul = 1, c;
      do { c = b[o.at++]; x += (c & 0x7f) * mul; mul *= 128; } while (c & 0x80);
      return x;
    }
    function text(s, e) { return new TextDecoder().decode(b.subarray(s, e)); }
    function walk(start, end, fn) {
      var o = { at: start };
      while (o.at < end) {
        var key = varint(o), f = Math.floor(key / 8), wt = key & 7;
        if (wt === 0) varint(o);
        else if (wt === 1) o.at += 8;
        else if (wt === 5) o.at += 4;
        else if (wt === 2) { var len = varint(o); fn(f, o.at, o.at + len); o.at += len; }
        else throw new Error("The reader's model file is damaged.");
      }
    }
    walk(0, b.length, function (f, s, e) {
      if (f !== 14 || found !== null) return;
      var k = "", v = null;
      walk(s, e, function (g, s2, e2) { if (g === 1) k = text(s2, e2); else if (g === 2) v = [s2, e2]; });
      if (k === "character" && v) found = text(v[0], v[1]);
    });
    if (found === null) throw new Error("The reader's model has no character list.");
    return found;
  }

  // ---- Image helpers -------------------------------------------------------------------------------------
  // Bilinear sample of one channel set at (x, y), in source pixels. Out-of-picture reads as white.
  function sampler(img) {
    var d = img.data, w = img.width, h = img.height;
    return function (x, y, out) {
      x -= 0.5; y -= 0.5;
      var x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
      for (var c = 0; c < 3; c++) out[c] = 0;
      for (var k = 0; k < 4; k++) {
        var xx = x0 + (k & 1), yy = y0 + (k >> 1);
        var wgt = ((k & 1) ? fx : 1 - fx) * ((k >> 1) ? fy : 1 - fy);
        if (wgt === 0) continue;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) { out[0] += 255 * wgt; out[1] += 255 * wgt; out[2] += 255 * wgt; continue; }
        var p = (yy * w + xx) * 4;
        out[0] += d[p] * wgt; out[1] += d[p + 1] * wgt; out[2] += d[p + 2] * wgt;
      }
    };
  }

  // ---- Cleaning ------------------------------------------------------------------------------------------
  // Phone photos and thermal receipts are often faint and speckled. The picture is made grey and its greys are
  // stretched so the darkest 1% is black and the lightest 1% is white ("plain"). A second copy first has each
  // pixel set to the middle value of its 3 x 3 neighbourhood, which wipes out specks but keeps strokes ("smooth").
  // Text is found on the smooth copy. Pieces are read from it too, except small print (see SMALL_PRINT).
  function clean(img) {
    var w = img.width, h = img.height, d = img.data, n = w * h, g = new Uint8Array(n), m = new Uint8Array(n);
    var x, y, i, v = new Array(9);
    for (i = 0; i < n; i++) g[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) { m[y * w + x] = g[y * w + x]; continue; }
        var k = 0;
        for (var dy = -1; dy <= 1; dy++) { var row = (y + dy) * w + x; v[k++] = g[row - 1]; v[k++] = g[row]; v[k++] = g[row + 1]; }
        m[y * w + x] = median9(v);
      }
    }
    return { smooth: stretch(m, w, h), plain: stretch(g, w, h) };
  }
  function stretch(grey, w, h) {
    var n = w * h, hist = new Uint32Array(256), i, acc, lo = 0, hi = 255, cut = n * 0.01;
    for (i = 0; i < n; i++) hist[grey[i]]++;
    for (acc = 0; lo < 255 && acc + hist[lo] <= cut; lo++) acc += hist[lo];
    for (acc = 0; hi > 0 && acc + hist[hi] <= cut; hi--) acc += hist[hi];
    var lut = new Uint8Array(256), out = new Uint8ClampedArray(n * 4);
    for (i = 0; i < 256; i++) lut[i] = hi > lo ? Math.max(0, Math.min(255, Math.round(((i - lo) * 255) / (hi - lo)))) : i;
    for (i = 0; i < n; i++) { var q = lut[grey[i]]; out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = q; out[i * 4 + 3] = 255; }
    return { data: out, width: w, height: h };
  }
  // A big photo made smaller, each new pixel the average of the old pixels it covers.
  function shrink(img, W, H) {
    var w = img.width, h = img.height, d = img.data, out = new Uint8ClampedArray(W * H * 4);
    var fx = w / W, fy = h / H;
    for (var Y = 0; Y < H; Y++) {
      var y0 = Math.floor(Y * fy), y1 = Math.max(y0 + 1, Math.floor((Y + 1) * fy));
      for (var X = 0; X < W; X++) {
        var x0 = Math.floor(X * fx), x1 = Math.max(x0 + 1, Math.floor((X + 1) * fx)), r = 0, g = 0, b = 0, n = 0;
        for (var y = y0; y < y1 && y < h; y++) for (var x = x0; x < x1 && x < w; x++) { var p = (y * w + x) * 4; r += d[p]; g += d[p + 1]; b += d[p + 2]; n++; }
        var q = (Y * W + X) * 4;
        out[q] = r / n; out[q + 1] = g / n; out[q + 2] = b / n; out[q + 3] = 255;
      }
    }
    return { data: out, width: W, height: H };
  }
  function median9(v) {
    // A small sorting network: after it, v[4] is the middle value.
    function s(a, b) { if (v[a] > v[b]) { var t = v[a]; v[a] = v[b]; v[b] = t; } }
    s(1, 2); s(4, 5); s(7, 8); s(0, 1); s(3, 4); s(6, 7); s(1, 2); s(4, 5); s(7, 8);
    s(0, 3); s(5, 8); s(4, 7); s(3, 6); s(1, 4); s(2, 5); s(4, 7); s(4, 2); s(6, 4); s(4, 2);
    return v[4];
  }

  // The detector's input: the picture resized to multiples of 32, normalised, channels B, G, R.
  function detInput(img) {
    var w = img.width, h = img.height;
    var r = 1;
    if (Math.max(w, h) > DET.maxSide) r = DET.maxSide / Math.max(w, h);
    if (Math.min(w, h) * r < DET.minSide) r = Math.min(DET.minSide / Math.min(w, h), DET.maxSide * 1.5 / Math.max(w, h));
    var W = Math.max(32, Math.round((w * r) / 32) * 32), H = Math.max(32, Math.round((h * r) / 32) * 32);
    var t = new Float32Array(3 * W * H), plane = W * H;
    var sx = w / W, sy = h / H, px = [0, 0, 0], sample = sampler(img);
    var n = Math.max(1, Math.min(3, Math.round(Math.max(sx, sy)))); // average n x n samples when shrinking
    for (var y = 0; y < H; y++) {
      for (var x = 0; x < W; x++) {
        var r0 = 0, g0 = 0, b0 = 0;
        for (var j = 0; j < n; j++) for (var i = 0; i < n; i++) {
          sample((x + (i + 0.5) / n) * sx, (y + (j + 0.5) / n) * sy, px);
          r0 += px[0]; g0 += px[1]; b0 += px[2];
        }
        var q = y * W + x, nn = n * n;
        t[q] = (b0 / nn / 255 - DET.mean[0]) / DET.std[0];
        t[plane + q] = (g0 / nn / 255 - DET.mean[1]) / DET.std[1];
        t[2 * plane + q] = (r0 / nn / 255 - DET.mean[2]) / DET.std[2];
      }
    }
    return { tensor: t, W: W, H: H, sx: sx, sy: sy };
  }

  // ---- Finding the text ----------------------------------------------------------------------------------
  // Threshold the probability map, grow it by one pixel (2x2), label connected pieces, and give each piece a
  // rectangle along its own slant (from its second moments), grown back by the unclip ratio.
  function findBoxes(prob, W, H) {
    var mask = new Uint8Array(W * H), i, x, y;
    for (i = 0; i < W * H; i++) if (prob[i] > DET.thresh) mask[i] = 1;
    var grown = new Uint8Array(W * H);
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
      i = y * W + x;
      if (mask[i] || (x > 0 && mask[i - 1]) || (y > 0 && mask[i - W]) || (x > 0 && y > 0 && mask[i - W - 1])) grown[i] = 1;
    }
    var label = new Int32Array(W * H), stack = new Int32Array(W * H), pieces = [], next = 0;
    for (var start = 0; start < W * H; start++) {
      if (!grown[start] || label[start]) continue;
      next++;
      var sp = 0, n = 0, sum = 0, mx = 0, my = 0, mxx = 0, myy = 0, mxy = 0, minX = W, maxX = 0, minY = H, maxY = 0;
      stack[sp++] = start; label[start] = next;
      while (sp) {
        var p = stack[--sp], px = p % W, py = (p - px) / W;
        n++; sum += prob[p]; mx += px; my += py; mxx += px * px; myy += py * py; mxy += px * py;
        if (px < minX) minX = px; if (px > maxX) maxX = px; if (py < minY) minY = py; if (py > maxY) maxY = py;
        for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
          var nx = px + dx, ny = py + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          var q = ny * W + nx;
          if (grown[q] && !label[q]) { label[q] = next; stack[sp++] = q; }
        }
      }
      if (n < 6) continue;
      var score = sum / n;
      if (score < DET.boxThresh) continue;
      mx /= n; my /= n;
      var cxx = mxx / n - mx * mx, cyy = myy / n - my * my, cxy = mxy / n - mx * my;
      pieces.push({ id: next, n: n, score: score, cx: mx, cy: my, angle: 0.5 * Math.atan2(2 * cxy, cxx - cyy), minX: minX, maxX: maxX, minY: minY, maxY: maxY });
    }
    if (!pieces.length) return { boxes: [], slant: 0 };
    // The page's slant: the median slant of the long pieces (true lines of text).
    var slants = [];
    pieces.forEach(function (pc) {
      var bw = pc.maxX - pc.minX + 1, bh = pc.maxY - pc.minY + 1;
      if (bw > 3 * bh && Math.abs(pc.angle) < 0.35) slants.push(pc.angle);
    });
    slants.sort(function (a, b) { return a - b; });
    var page = slants.length ? slants[slants.length >> 1] : 0;
    // Each piece's extent along its slant. Short pieces (a single digit) and odd ones use the page's slant.
    var ext = {};
    pieces.forEach(function (pc) { pc.a = page; ext[pc.id] = pc; });
    pieces.forEach(function (pc) {
      var bw = pc.maxX - pc.minX + 1, bh = pc.maxY - pc.minY + 1;
      if (bw > 2.5 * bh && Math.abs(pc.angle - page) < 0.2) pc.a = pc.angle;
      pc.ux = Math.cos(pc.a); pc.uy = Math.sin(pc.a);
      pc.u0 = Infinity; pc.u1 = -Infinity; pc.v0 = Infinity; pc.v1 = -Infinity;
    });
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
      var l = label[y * W + x];
      if (!l) continue;
      var pc2 = ext[l];
      if (!pc2) continue;
      var u = (x - pc2.cx) * pc2.ux + (y - pc2.cy) * pc2.uy, v = -(x - pc2.cx) * pc2.uy + (y - pc2.cy) * pc2.ux;
      if (u < pc2.u0) pc2.u0 = u; if (u > pc2.u1) pc2.u1 = u; if (v < pc2.v0) pc2.v0 = v; if (v > pc2.v1) pc2.v1 = v;
    }
    var out = [];
    pieces.forEach(function (pc) {
      var len = pc.u1 - pc.u0 + 1, hgt = pc.v1 - pc.v0 + 1;
      if (Math.min(len, hgt) < DET.minHeight) return;
      var d = (len * hgt * DET.unclip) / (2 * (len + hgt));
      var mu = (pc.u0 + pc.u1) / 2, mv = (pc.v0 + pc.v1) / 2;
      out.push({
        cx: pc.cx + mu * pc.ux - mv * pc.uy, cy: pc.cy + mu * pc.uy + mv * pc.ux,
        len: len + 2 * d, hgt: hgt + 2 * d, ux: pc.ux, uy: pc.uy, score: pc.score,
      });
    });
    return { boxes: out, slant: page };
  }

  // A box from detector pixels to picture pixels (the two scales can differ a little after rounding to 32).
  function toPicture(b, sx, sy) {
    var ux = b.ux * sx, uy = b.uy * sy, vx = -b.uy * sx, vy = b.ux * sy;
    var lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
    return {
      cx: (b.cx + 0.5) * sx, cy: (b.cy + 0.5) * sy, len: b.len * lu, hgt: b.hgt * lv,
      ux: ux / lu, uy: uy / lu, vx: vx / lv, vy: vy / lv, score: b.score,
    };
  }

  // ---- Reading one piece ---------------------------------------------------------------------------------
  // Cut the piece out along its slant straight into the reader's input: 48 pixels high, as wide as it needs,
  // padded to at least 320 (the size the reader was trained on), values from -1 to 1, channels B, G, R.
  function recInput(img, b) {
    var Hh = REC.height, w = Math.max(8, Math.min(REC.maxWidth, Math.ceil((Hh * b.len) / b.hgt)));
    var W = Math.max(REC.minWidth, w), plane = W * Hh, t = new Float32Array(3 * plane);
    var sample = sampler(img), px = [0, 0, 0];
    var stepU = b.len / w, stepV = b.hgt / Hh, n = Math.max(1, Math.min(3, Math.round(Math.max(stepU, stepV))));
    var ox = b.cx - (b.ux * b.len) / 2 - (b.vx * b.hgt) / 2, oy = b.cy - (b.uy * b.len) / 2 - (b.vy * b.hgt) / 2;
    for (var y = 0; y < Hh; y++) {
      for (var x = 0; x < w; x++) {
        var r0 = 0, g0 = 0, b0 = 0;
        for (var j = 0; j < n; j++) for (var i = 0; i < n; i++) {
          var u = (x + (i + 0.5) / n) * stepU, v = (y + (j + 0.5) / n) * stepV;
          sample(ox + b.ux * u + b.vx * v, oy + b.uy * u + b.vy * v, px);
          r0 += px[0]; g0 += px[1]; b0 += px[2];
        }
        var q = y * W + x, nn = n * n;
        t[q] = b0 / nn / 127.5 - 1;
        t[plane + q] = g0 / nn / 127.5 - 1;
        t[2 * plane + q] = r0 / nn / 127.5 - 1;
      }
    }
    return { tensor: t, W: W, w: w };
  }

  // CTC: the best allowed class at each step, repeats merged, blanks dropped. Keeps where each character sits.
  function decode(probs, steps, classes, table) {
    var out = [], prev = -1, space = 0, sp = classes - 1;
    for (var t = 0; t < steps; t++) {
      var base = t * classes, best = 0, bestP = -1;
      for (var c = 0; c < classes; c++) {
        var p = probs[base + c];
        if (p > bestP && table.ok[c]) { bestP = p; best = c; }
      }
      if (best === 0) { if (probs[base + sp] > space) space = probs[base + sp]; }
      else if (best === prev && out.length) out[out.length - 1].t1 = t;
      else { out.push({ ch: table.chars[best], c: best, p: bestP, t0: t, t1: t, space: space }); space = 0; }
      prev = best;
    }
    // Where each character sits, finer than one step: the middle of its probability around its steps.
    out.forEach(function (o) {
      var sw = 0, st = 0;
      for (var u = Math.max(0, o.t0 - 1); u <= Math.min(steps - 1, o.t1 + 1); u++) { var q = probs[u * classes + o.c]; sw += q; st += q * (u + 0.5); }
      o.at = sw ? st / sw : (o.t0 + o.t1 + 1) / 2;
    });
    return out; // space: how sure the reader was of a space in the gap before each character
  }

  // The reader sometimes runs two words together ("PayPeriod:"). Where the picture has a clear gap between two
  // characters (no ink across at least 0.45 of the letters' height) and no space came out, put one in.
  function inkColumns(t, W, w) {
    var H = REC.height, plane = W * H, lum = new Float32Array(w * H), hist = new Uint32Array(64), x, y, i;
    for (y = 0; y < H; y++) for (x = 0; x < w; x++) {
      var q = y * W + x, v = (t[q] + t[plane + q] + t[2 * plane + q]) / 3;
      lum[y * w + x] = v;
      hist[Math.max(0, Math.min(63, Math.floor((v + 1) * 32)))]++;
    }
    // Otsu's threshold, and which side is ink (the smaller side).
    var total = w * H, sum = 0, sumB = 0, wB = 0, best = 0, cut = 32;
    for (i = 0; i < 64; i++) sum += i * hist[i];
    for (i = 0; i < 64; i++) {
      wB += hist[i]; if (!wB) continue;
      var wF = total - wB; if (!wF) break;
      sumB += i * hist[i];
      var between = wB * wF * Math.pow(sumB / wB - (sum - sumB) / wF, 2);
      if (between > best) { best = between; cut = i + 1; }
    }
    var dark = 0;
    for (i = 0; i < cut; i++) dark += hist[i];
    var inkDark = dark <= total / 2, level = cut / 32 - 1;
    var rows = new Uint32Array(H), cols = new Uint8Array(w);
    for (y = 0; y < H; y++) for (x = 0; x < w; x++) {
      var v2 = lum[y * w + x];
      if (inkDark ? v2 < level : v2 >= level) rows[y]++;
    }
    var top = 0, bottom = H - 1;
    while (top < H && rows[top] < 2) top++;
    while (bottom > top && rows[bottom] < 2) bottom--;
    var glyph = Math.max(1, bottom - top + 1);
    var y0 = Math.round(top + glyph * 0.12), y1 = Math.round(bottom - glyph * 0.12);
    for (x = 0; x < w; x++) {
      var n = 0;
      for (y = y0; y <= y1; y++) { var v3 = lum[y * w + x]; if (inkDark ? v3 < level : v3 >= level) n++; }
      cols[x] = n >= 1 ? 1 : 0;
    }
    return { cols: cols, glyph: glyph };
  }
  var NO_SPACE_BEFORE = ".,;:%)!?'", NO_SPACE_AFTER = "($#'";
  // A space goes in where the reader itself half-saw one (15% sure or more), or where the gap is wide for its letters'
  // height and the two characters sit further apart than characters in this piece usually do (so the wide gap after a
  // narrow "I" or "L" in a typewriter font isn't one), or after a label's colon or a narrow mark, or around a dash
  // between two numbers. The rules were tuned on made-up receipts and paystubs in many fonts.
  function spell(chars, ink, W, steps) {
    var per = W / steps, mid = function (c) { return c.at * per; };
    var gaps = [];
    for (var g = 1; g < chars.length; g++) if (chars[g].ch !== " " && chars[g - 1].ch !== " ") gaps.push(mid(chars[g]) - mid(chars[g - 1]));
    gaps.sort(function (x, y) { return x - y; });
    var pitch = gaps.length >= 3 ? gaps[gaps.length >> 1] : (ink ? ink.glyph * 0.6 : Infinity);
    var text = "", conf = 0, n = 0;
    for (var k = 0; k < chars.length; k++) {
      var c = chars[k];
      if (k && ink && c.ch !== " " && chars[k - 1].ch !== " " && NO_SPACE_BEFORE.indexOf(c.ch) < 0 && NO_SPACE_AFTER.indexOf(chars[k - 1].ch) < 0) {
        var a = Math.floor(mid(chars[k - 1])), b = Math.ceil(mid(c));
        var run = 0, longest = 0;
        for (var x = Math.max(0, a); x < Math.min(ink.cols.length, b); x++) { if (ink.cols[x]) run = 0; else if (++run > longest) longest = run; }
        var far = mid(c) - mid(chars[k - 1]) >= 1.5 * pitch;
        // "Paid; thanks" and "No. 20417": after a narrow mark a small gap is a space
        var mark = ";,".indexOf(chars[k - 1].ch) >= 0 || (chars[k - 1].ch === "." && k >= 2 && /[A-Za-z]/.test(chars[k - 2].ch));
        var afterMark = mark && longest >= ink.glyph * 0.3;
        // "Period: 08/10/2026": after a label's colon any clear gap is a space (a time like "2:15" has a digit before it)
        if (chars[k - 1].ch === ":" && k >= 2 && /[A-Za-z]/.test(chars[k - 2].ch) && longest >= ink.glyph * 0.15) afterMark = true;
        // "11/02/2026 - 11/15/2026": a dash between two numbers that sit well apart gets a space on each side
        // (in "7-1/4" they sit only two characters apart).
        var d0 = c.ch === "-" ? k : chars[k - 1].ch === "-" ? k - 1 : -1, dl = d0 - 1, dr = d0 + 1;
        if (dl > 0 && chars[dl].ch === " ") dl--;
        if (dr + 1 < chars.length && chars[dr].ch === " ") dr++;
        if (d0 > 0 && dl >= 0 && dr < chars.length && /[0-9]/.test(chars[dl].ch) && /[0-9]/.test(chars[dr].ch) &&
            mid(chars[dr]) - mid(chars[dl]) >= 2.3 * pitch) afterMark = true;
        // "4,118.40": a comma between digits is a thousands mark, so only a sure space goes after it
        var thousands = chars[k - 1].ch === "," && k >= 2 && /[0-9]/.test(chars[k - 2].ch) && /[0-9]/.test(c.ch);
        if (thousands ? c.space >= 0.5 : (c.space >= 0.15 || afterMark || (longest >= ink.glyph * 0.4 && far) || longest >= ink.glyph * 0.9)) text += " ";
      }
      text += c.ch; conf += c.p; n++;
    }
    // "5..29": the reader saw one dot twice. Between digits only one dot can be meant.
    text = text.replace(/\s+/g, " ").trim().replace(/(\d)\.{2,}(?=\d)/g, "$1.");
    return { text: text, confidence: n ? conf / n : 0 };
  }

  // ---- Lines ---------------------------------------------------------------------------------------------
  // Pieces that sit side by side (after taking out the page's slant) make one line, read left to right.
  function makeLines(words, slant) {
    var c = Math.cos(-slant), s = Math.sin(-slant);
    words.forEach(function (wd) {
      wd.x = wd.cx * c - wd.cy * s; wd.y = wd.cx * s + wd.cy * c;
      wd.left = wd.x - wd.len / 2; wd.right = wd.x + wd.len / 2;
    });
    words.sort(function (a, b) { return a.y - b.y; });
    var lines = [];
    words.forEach(function (wd) {
      var best = null, bestOverlap = 0;
      lines.forEach(function (ln) {
        var top = Math.max(wd.y - wd.hgt / 2, ln.y - ln.hgt / 2), bottom = Math.min(wd.y + wd.hgt / 2, ln.y + ln.hgt / 2);
        var overlap = (bottom - top) / Math.min(wd.hgt, ln.hgt);
        if (overlap < 0.5) return;
        for (var i = 0; i < ln.words.length; i++) {
          var o = ln.words[i], ov = Math.min(o.right, wd.right) - Math.max(o.left, wd.left);
          if (ov > 0.3 * Math.min(o.len, wd.len)) return;
        }
        if (overlap > bestOverlap) { bestOverlap = overlap; best = ln; }
      });
      if (!best) { lines.push({ y: wd.y, hgt: wd.hgt, words: [wd] }); return; }
      best.words.push(wd);
      var k = best.words.length;
      best.y = (best.y * (k - 1) + wd.y) / k;
      best.hgt = (best.hgt * (k - 1) + wd.hgt) / k;
    });
    lines.sort(function (a, b) { return a.y - b.y; });
    return lines.map(function (ln) {
      ln.words.sort(function (a, b) { return a.left - b.left; });
      trimOverlaps(ln.words);
      var chars = 0, conf = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      ln.words.forEach(function (wd) {
        var n = Math.max(1, wd.text.length);
        chars += n; conf += wd.confidence * n;
        x0 = Math.min(x0, wd.box.x0); y0 = Math.min(y0, wd.box.y0); x1 = Math.max(x1, wd.box.x1); y1 = Math.max(y1, wd.box.y1);
      });
      return {
        text: ln.words.map(function (wd) { return wd.text; }).join(" "),
        confidence: Math.round(conf / chars),
        box: { x0: x0, y0: y0, x1: x1, y1: y1 },
        words: ln.words.map(function (wd) { return { text: wd.text, confidence: wd.confidence, box: wd.box }; }),
      };
    });
  }

  // Two boxes on a row can overlap by a letter or so, and then both read it ("DORITOS N" and "NACHO"). Where they
  // overlap, the left piece's last letters are dropped when they are the right piece's first letters.
  function trimOverlaps(words) {
    for (var i = 1; i < words.length; i++) {
      var a = words[i - 1], b = words[i], ov = a.right - b.left;
      var aText = a.text.replace(/\s+$/, ""), pitch = a.len / Math.max(1, a.text.length);
      if (ov < 0.4 * pitch || !aText || !b.text) continue;
      var most = Math.min(Math.round(ov / pitch) + 1, aText.length - 1, b.text.length);
      for (var n = most; n >= 1; n--) {
        if (aText.slice(-n) === b.text.slice(0, n)) { a.text = aText.slice(0, -n).replace(/\s+$/, ""); break; }
      }
    }
  }

  function boundsOf(b, k) {
    var hx = (Math.abs(b.ux) * b.len + Math.abs(b.vx) * b.hgt) / 2, hy = (Math.abs(b.uy) * b.len + Math.abs(b.vy) * b.hgt) / 2;
    return { x0: Math.round((b.cx - hx) * k), y0: Math.round((b.cy - hy) * k), x1: Math.round((b.cx + hx) * k), y1: Math.round((b.cy + hy) * k) };
  }

  // ---- The engine ----------------------------------------------------------------------------------------
  function create(ort, files) {
    var opts = { executionProviders: ["wasm"], graphOptimizationLevel: "all" };
    return Promise.all([
      ort.InferenceSession.create(files.det, opts),
      ort.InferenceSession.create(files.rec, opts),
    ]).then(function (s) {
      var det = s[0], rec = s[1], table = null;
      function tick(fn, stage, f) { if (fn) { try { fn(stage, f); } catch (e) { /* a progress display can't stop the read */ } } }
      function read(img, onProgress) {
        var w = img.width, h = img.height;
        if (!w || !h || !img.data || img.data.length < w * h * 4) return Promise.reject(new Error("That picture is empty."));
        function readPiece(src, b) {
          var ri = recInput(src, b), f = {};
          f[rec.inputNames[0]] = new ort.Tensor("float32", ri.tensor, [1, 3, REC.height, ri.W]);
          return rec.run(f).then(function (o) {
            var p = o[rec.outputNames[0]], dims = p.dims;
            if (!table) table = charTable(files.dict != null ? files.dict : modelCharacters(files.rec), dims[2]);
            var r = spell(decode(p.data, dims[1], dims[2], table), inkColumns(ri.tensor, ri.W, Math.min(ri.w, ri.W)), ri.W, dims[1]);
            if (p.dispose) p.dispose();
            return r;
          });
        }
        tick(onProgress, "finding", 0);
        if (Math.max(w, h) > MAX_SIDE) {
          var r0 = MAX_SIDE / Math.max(w, h);
          img = shrink(img, Math.max(1, Math.round(w * r0)), Math.max(1, Math.round(h * r0)));
        }
        var back = w / img.width; // boxes are given in the photo's own pixels
        var cl = clean(img), di = detInput(cl.smooth);
        var feeds = {};
        feeds[det.inputNames[0]] = new ort.Tensor("float32", di.tensor, [1, 3, di.H, di.W]);
        return det.run(feeds).then(function (out) {
          var map = out[det.outputNames[0]];
          var found = findBoxes(map.data, di.W, di.H);
          if (map.dispose) map.dispose();
          var boxes = (found.boxes || []).map(function (b) { return toPicture(b, di.sx, di.sy); })
            .filter(function (b) { return b.hgt >= 6 && b.len >= 4; });
          tick(onProgress, "reading", 0);
          var words = [], i = 0;
          function step() {
            if (i >= boxes.length) return Promise.resolve();
            var b = boxes[i++];
            // Small print is read from the stretched picture: on it the 3 x 3 clean-up can wipe out thin strokes.
            return readPiece(b.hgt < SMALL_PRINT ? cl.plain : cl.smooth, b).then(function (r) {
              if (r.text && r.confidence >= MIN_CONFIDENCE) {
                words.push({ text: r.text, confidence: Math.round(r.confidence * 100), box: boundsOf(b, back), cx: b.cx, cy: b.cy, len: b.len, hgt: b.hgt });
              }
              tick(onProgress, "reading", i / boxes.length);
              return step();
            });
          }
          return step().then(function () {
            var lines = makeLines(words, found.slant || 0);
            var chars = 0, conf = 0;
            lines.forEach(function (l) { var n = Math.max(1, l.text.length); chars += n; conf += l.confidence * n; });
            return {
              text: lines.map(function (l) { return l.text; }).join("\n"),
              confidence: chars ? Math.round(conf / chars) : 0,
              lines: lines, width: w, height: h,
            };
          });
        });
      }
      return {
        read: read,
        release: function () { try { det.release(); rec.release(); } catch (e) { /* already gone */ } },
      };
    });
  }

  return { create: create, charTable: charTable, modelCharacters: modelCharacters, _test: { clean: clean, median9: median9, detInput: detInput, findBoxes: findBoxes, decode: decode, makeLines: makeLines, trimOverlaps: trimOverlaps } };
});
