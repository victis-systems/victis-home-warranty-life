/*
 * Victis NN: runs the two small PaddleOCR models (text finder and text reader) on the device, in plain JavaScript.
 *
 * Victis's own code (Apache-2.0). It has no dependencies, downloads nothing and talks to no server. It reads the
 * ONNX model file itself (a small protobuf reader, below) and runs only the operations those two models use, on
 * the CPU. It replaces ONNX Runtime, so no code written or compiled by Google ships with the reader.
 *
 * It looks like the part of ONNX Runtime Web that ocr-engine.js uses, so the engine works unchanged:
 *   const s = await VictisNN.InferenceSession.create(bytes);
 *   const out = await s.run({ [s.inputNames[0]]: new VictisNN.Tensor("float32", data, [1, 3, H, W]) });
 *   out[s.outputNames[0]].data, .dims
 *
 * Runs in a Web Worker, on a page and in Node (for the tests).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.VictisNN = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ---- Reading the model file (protobuf wire format) ------------------------------------------------------
  var utf8 = new TextDecoder();
  function Reader(b, p, e) { this.b = b; this.p = p; this.e = e; }
  Reader.prototype.varint = function () {
    var x = 0, mul = 1, c, b = this.b;
    do { c = b[this.p++]; x += (c & 0x7f) * mul; mul *= 128; } while (c & 0x80);
    return x;
  };
  // A signed 64-bit varint. Negative numbers take 10 bytes; their value is read back with two's complement.
  Reader.prototype.int64 = function () {
    var start = this.p, x = this.varint();
    if (this.p - start < 10) return x;
    var lo = 0, hi = 0, b = this.b, q = start, shift = 0, c;
    do {
      c = b[q++];
      if (shift < 28) lo |= (c & 0x7f) << shift;
      else if (shift === 28) { lo |= (c & 0x0f) << 28; hi |= (c & 0x7f) >> 4; }
      else if (shift < 64) hi |= (c & 0x7f) << (shift - 32);
      shift += 7;
    } while (c & 0x80);
    return (hi | 0) * 4294967296 + (lo >>> 0);
  };
  function walk(b, s, e, fn) {
    var r = new Reader(b, s, e);
    while (r.p < r.e) {
      var key = r.varint(), f = Math.floor(key / 8), wt = key & 7, at = r.p;
      if (wt === 0) { fn(f, 0, r, at); if (r.p === at) r.varint(); }
      else if (wt === 1) { fn(f, 1, r, at); r.p = at + 8; }
      else if (wt === 2) { var len = r.varint(); var ps = r.p; fn(f, 2, r, ps, ps + len); r.p = ps + len; }
      else if (wt === 5) { fn(f, 5, r, at); r.p = at + 4; }
      else throw new Error("The reader's model file is damaged.");
    }
  }
  function text(b, s, e) { return utf8.decode(b.subarray(s, e)); }
  function f32(b, p) { return new DataView(b.buffer, b.byteOffset + p, 4).getFloat32(0, true); }
  function ints(b, wt, r, s, e, out) {
    if (wt === 2) { var q = new Reader(b, s, e); while (q.p < q.e) out.push(q.int64()); }
    else out.push(r.int64());
  }
  function floats(b, wt, s, e, out) {
    if (wt === 2) for (var q = s; q < e; q += 4) out.push(f32(b, q));
    else out.push(f32(b, s));
  }
  var FLOAT = 1, INT32 = 6, INT64 = 7;
  function readTensor(b, s, e) {
    var dims = [], type = 0, fl = [], it = [], raw = null;
    walk(b, s, e, function (f, wt, r, ps, pe) {
      if (f === 1) ints(b, wt, r, ps, pe, dims);
      else if (f === 2) type = r.varint();
      else if (f === 4) floats(b, wt, ps, pe, fl);
      else if (f === 5 || f === 7) ints(b, wt, r, ps, pe, it);
      else if (f === 9) raw = b.subarray(ps, pe);
    });
    var n = 1, i;
    for (i = 0; i < dims.length; i++) n *= dims[i];
    var data;
    if (type === FLOAT) {
      data = new Float32Array(n);
      if (raw) { var dv = new DataView(raw.buffer, raw.byteOffset, raw.length); for (i = 0; i < n; i++) data[i] = dv.getFloat32(i * 4, true); }
      else data.set(fl);
      return new Tensor("float32", data, dims);
    }
    if (type === INT32 || type === INT64) {
      data = new Float64Array(n);
      if (raw) {
        var dv2 = new DataView(raw.buffer, raw.byteOffset, raw.length);
        for (i = 0; i < n; i++) data[i] = type === INT32 ? dv2.getInt32(i * 4, true) : dv2.getInt32(i * 8 + 4, true) * 4294967296 + dv2.getUint32(i * 8, true);
      } else data.set(it);
      return new Tensor(type === INT32 ? "int32" : "int64", data, dims);
    }
    throw new Error("The reader's model uses a number type this reader doesn't know (" + type + ").");
  }
  function readAttr(b, s, e) {
    var a = { name: "" };
    walk(b, s, e, function (f, wt, r, ps, pe) {
      if (f === 1) a.name = text(b, ps, pe);
      else if (f === 2) a.f = f32(b, ps);
      else if (f === 3) a.i = r.int64();
      else if (f === 4) a.s = text(b, ps, pe);
      else if (f === 5) a.t = readTensor(b, ps, pe);
      else if (f === 7) floats(b, wt, ps, pe, a.floats = a.floats || []);
      else if (f === 8) ints(b, wt, r, ps, pe, a.ints = a.ints || []);
    });
    return a;
  }
  function readNode(b, s, e) {
    var n = { inputs: [], outputs: [], op: "", attrs: {} };
    walk(b, s, e, function (f, wt, r, ps, pe) {
      if (f === 1) n.inputs.push(text(b, ps, pe));
      else if (f === 2) n.outputs.push(text(b, ps, pe));
      else if (f === 4) n.op = text(b, ps, pe);
      else if (f === 5) { var a = readAttr(b, ps, pe); n.attrs[a.name] = a; }
    });
    return n;
  }
  function readModel(bytes) {
    var b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var m = { nodes: [], inits: {}, inputs: [], outputs: [], meta: {}, opset: 0 };
    walk(b, 0, b.length, function (f, wt, r, ps, pe) {
      if (f === 7) walk(b, ps, pe, function (g, w2, r2, s2, e2) {
        if (g === 1) m.nodes.push(readNode(b, s2, e2));
        else if (g === 5) { var nm = ""; walk(b, s2, e2, function (h, w3, r3, s3, e3) { if (h === 8) nm = text(b, s3, e3); }); m.inits[nm] = readTensor(b, s2, e2); }
        else if (g === 11 || g === 12) { var vn = ""; walk(b, s2, e2, function (h, w3, r3, s3, e3) { if (h === 1) vn = text(b, s3, e3); }); (g === 11 ? m.inputs : m.outputs).push(vn); }
      });
      else if (f === 8) walk(b, ps, pe, function (g, w2, r2) { if (g === 2) m.opset = Math.max(m.opset, r2.varint()); });
      else if (f === 14) { var k = "", v = ""; walk(b, ps, pe, function (g, w2, r2, s2, e2) { if (g === 1) k = text(b, s2, e2); else if (g === 2) v = text(b, s2, e2); }); m.meta[k] = v; }
    });
    return m;
  }

  // ---- Tensors ------------------------------------------------------------------------------------------
  function Tensor(type, data, dims) {
    if (!(this instanceof Tensor)) return new Tensor(type, data, dims);
    this.type = type; this.data = data; this.dims = dims.slice(); this.size = data.length;
  }
  Tensor.prototype.dispose = function () { this.data = null; };
  function sizeOf(d) { var n = 1; for (var i = 0; i < d.length; i++) n *= d[i]; return n; }
  function stridesOf(d) { var s = new Array(d.length), k = 1; for (var i = d.length - 1; i >= 0; i--) { s[i] = k; k *= d[i]; } return s; }
  function like(t, data, dims) { return new Tensor(t.type, data, dims); }
  function newData(type, n) { return type === "float32" ? new Float32Array(n) : new Float64Array(n); }

  // ---- Operations ---------------------------------------------------------------------------------------
  // Elementwise with numpy broadcasting. Fast paths for the shapes these models use: same shape, a scalar, and a
  // per-channel value ([1, C, 1, 1] against [N, C, H, W]).
  var ADD = 0, SUB = 1, MUL = 2, DIV = 3, POW = 4, IDIV = 5;
  function apply(op, A, ia, B, ib, out, o, n, sa, sb) {
    var j;
    // sa / sb are 0 (one value used n times) or 1 (n values in a row).
    if (sa && sb) {
      if (op === ADD) for (j = 0; j < n; j++) out[o + j] = A[ia + j] + B[ib + j];
      else if (op === SUB) for (j = 0; j < n; j++) out[o + j] = A[ia + j] - B[ib + j];
      else if (op === MUL) for (j = 0; j < n; j++) out[o + j] = A[ia + j] * B[ib + j];
      else if (op === DIV) for (j = 0; j < n; j++) out[o + j] = A[ia + j] / B[ib + j];
      else if (op === IDIV) for (j = 0; j < n; j++) out[o + j] = Math.trunc(A[ia + j] / B[ib + j]);
      else for (j = 0; j < n; j++) out[o + j] = Math.pow(A[ia + j], B[ib + j]);
    } else if (sa) {
      var bv = B[ib];
      if (op === ADD) for (j = 0; j < n; j++) out[o + j] = A[ia + j] + bv;
      else if (op === SUB) for (j = 0; j < n; j++) out[o + j] = A[ia + j] - bv;
      else if (op === MUL) for (j = 0; j < n; j++) out[o + j] = A[ia + j] * bv;
      else if (op === DIV) for (j = 0; j < n; j++) out[o + j] = A[ia + j] / bv;
      else if (op === IDIV) for (j = 0; j < n; j++) out[o + j] = Math.trunc(A[ia + j] / bv);
      else if (bv === 2) for (j = 0; j < n; j++) out[o + j] = A[ia + j] * A[ia + j];
      else for (j = 0; j < n; j++) out[o + j] = Math.pow(A[ia + j], bv);
    } else if (sb) {
      var av = A[ia];
      if (op === ADD) for (j = 0; j < n; j++) out[o + j] = av + B[ib + j];
      else if (op === SUB) for (j = 0; j < n; j++) out[o + j] = av - B[ib + j];
      else if (op === MUL) for (j = 0; j < n; j++) out[o + j] = av * B[ib + j];
      else if (op === DIV) for (j = 0; j < n; j++) out[o + j] = av / B[ib + j];
      else if (op === IDIV) for (j = 0; j < n; j++) out[o + j] = Math.trunc(av / B[ib + j]);
      else for (j = 0; j < n; j++) out[o + j] = Math.pow(av, B[ib + j]);
    } else {
      var v = op === ADD ? A[ia] + B[ib] : op === SUB ? A[ia] - B[ib] : op === MUL ? A[ia] * B[ib] : op === DIV ? A[ia] / B[ib] : op === IDIV ? Math.trunc(A[ia] / B[ib]) : Math.pow(A[ia], B[ib]);
      for (j = 0; j < n; j++) out[o + j] = v;
    }
  }
  // Elementwise with numpy broadcasting, a row at a time along the last axis (or along a whole plane when only
  // the axes before it differ, as with a per-channel value [1, C, 1, 1] against [N, C, H, W]).
  function binary(a, b, op) {
    var ad = a.dims, bd = b.dims, A = a.data, B = b.data, i;
    var type = a.type === "float32" || b.type === "float32" ? "float32" : a.type;
    if (op === DIV && type !== "float32") op = IDIV;
    var nd = Math.max(ad.length, bd.length), od = new Array(nd), pa = new Array(nd), pb = new Array(nd);
    for (i = 0; i < nd; i++) {
      var x = ad[i - (nd - ad.length)], y = bd[i - (nd - bd.length)];
      x = x === undefined ? 1 : x; y = y === undefined ? 1 : y;
      if (x !== y && x !== 1 && y !== 1) throw new Error("Shapes don't fit together: " + ad + " and " + bd);
      od[i] = Math.max(x, y); pa[i] = x; pb[i] = y;
    }
    var n = sizeOf(od), out = newData(type, n);
    // Fold the trailing axes where both sides agree on "full" or "single" into one run.
    var tail = 1, k = nd - 1, fa = pa[k] !== 1 || od[k] === 1, fb = pb[k] !== 1 || od[k] === 1;
    while (k >= 0) {
      var ca = pa[k] === od[k], cb = pb[k] === od[k];
      if (od[k] !== 1 && (ca !== fa || cb !== fb)) break;
      tail *= od[k]; k--;
    }
    var sa = stridesOf(pa), sb = stridesOf(pb);
    for (i = 0; i < nd; i++) { if (pa[i] === 1) sa[i] = 0; if (pb[i] === 1) sb[i] = 0; }
    var idx = new Array(nd).fill(0), ia = 0, ib = 0, ra = fa ? 1 : 0, rb = fb ? 1 : 0;
    if (tail === n) { apply(op, A, 0, B, 0, out, 0, n, ra && A.length > 1 ? 1 : 0, rb && B.length > 1 ? 1 : 0); return new Tensor(type, out, od); }
    for (var o = 0; o < n; o += tail) {
      apply(op, A, ia, B, ib, out, o, tail, ra, rb);
      for (var q = k; q >= 0; q--) {
        idx[q]++; ia += sa[q]; ib += sb[q];
        if (idx[q] < od[q]) break;
        ia -= sa[q] * od[q]; ib -= sb[q] * od[q]; idx[q] = 0;
      }
    }
    return new Tensor(type, out, od);
  }
  function unary(a, fn) { var A = a.data, out = newData(a.type, A.length); for (var i = 0; i < A.length; i++) out[i] = fn(A[i]); return like(a, out, a.dims); }

  // Matrix multiply into out: out[M x N] += W[M x K] . X[K x N] (rows of X added in, so memory is read in order).
  function gemm(W, wOff, X, xOff, out, oOff, M, K, N) {
    for (var m = 0; m < M; m++) {
      var o = oOff + m * N, w = wOff + m * K;
      var k = 0;
      for (; k + 3 < K; k += 4) {
        var a0 = W[w + k], a1 = W[w + k + 1], a2 = W[w + k + 2], a3 = W[w + k + 3];
        var x0 = xOff + k * N, x1 = x0 + N, x2 = x1 + N, x3 = x2 + N;
        for (var j = 0; j < N; j++) out[o + j] += a0 * X[x0 + j] + a1 * X[x1 + j] + a2 * X[x2 + j] + a3 * X[x3 + j];
      }
      for (; k < K; k++) {
        var a = W[w + k];
        if (a === 0) continue;
        var xk = xOff + k * N;
        for (var j2 = 0; j2 < N; j2++) out[o + j2] += a * X[xk + j2];
      }
    }
  }


  // ---- The fast path: a small WebAssembly SIMD kernel for the matrix multiply ------------------------------
  // The kernel's bytes are put together here, from the instruction list below; nothing is downloaded and no
  // compiler made them. out[M x N] += W[M x K] . X[K x N], four rows by eight columns at a time. Where the
  // browser has no WebAssembly SIMD (very old phones), the plain JavaScript gemm above is used instead.
  function leb(n){const o=[];n|=0;while(true){const b=n&0x7f;n>>=7;if((n===0&&!(b&0x40))||(n===-1&&(b&0x40))){o.push(b);return o;}o.push(b|0x80);}}
  function uleb(n){const o=[];do{let b=n&0x7f;n>>>=7;if(n)b|=0x80;o.push(b);}while(n);return o;}
  function vec(items){return [...uleb(items.length),...items.flat()];}
  function section(id,bytes){return [id,...uleb(bytes.length),...bytes];}
  function str(s){return vec([...s].map(c=>[c.charCodeAt(0)]));}
  function buildKernel(){
    // params: 0 wp,1 xp,2 op,3 M,4 K,5 N   (byte pointers; M multiple of 4; N multiple of 8, in floats)
    // i32 locals: 6 m,7 j,8 k,9 wr,10 xk,11 oa,12 Kb,13 Nb,14 o1,15 o2,16 o3,17 r1,18 r2,19 r3
    // v128 locals: 20..27 acc, 28 x0, 29 x1, 30 w
    const G=i=>[0x20,...uleb(i)], S=i=>[0x21,...uleb(i)], C=n=>[0x41,...leb(n)];
    const add=[0x6a], mul=[0x6c], geu=[0x4f];
    const V=op=>[0xfd,...uleb(op)];
    const vload=(off)=>[...V(0),4,...uleb(off)], vstore=(off)=>[...V(11),4,...uleb(off)];
    const f32load=[0x2a,2,0], splat=V(19), fadd=V(228), fmul=V(230);
    const c=[];
    const e=(...xs)=>xs.forEach(x=>c.push(...x));
    e(G(4),C(4),mul,S(12)); e(G(5),C(4),mul,S(13));
    e(G(12),S(17)); e(G(12),C(1),[0x74],S(18)); e(G(17),G(18),add,S(19));
    e(C(0),S(6));
    e([0x02,0x40],[0x03,0x40]);           // block B1, loop L1
    e(G(6),G(3),geu,[0x0d,1]);            // m>=M -> br B1
    e(C(0),S(7));
    e([0x02,0x40],[0x03,0x40]);           // block B2, loop L2
    e(G(7),G(13),geu,[0x0d,1]);           // j>=Nb -> br B2
    e(G(2),G(6),G(13),mul,add,G(7),add,S(11)); // oa = op + m*Nb + j
    e(G(11),G(13),add,S(14)); e(G(14),G(13),add,S(15)); e(G(15),G(13),add,S(16));
    const rows=[11,14,15,16];
    rows.forEach((r,i)=>{ e(G(r),vload(0),S(20+2*i)); e(G(r),vload(16),S(21+2*i)); });
    e(G(0),G(6),G(12),mul,add,S(9));      // wr = wp + m*Kb
    e(G(1),G(7),add,S(10));               // xk = xp + j
    e(C(0),S(8));
    e([0x02,0x40],[0x03,0x40]);           // block B3, loop L3
    e(G(8),G(4),geu,[0x0d,1]);
    e(G(10),vload(0),S(28)); e(G(10),vload(16),S(29));
    const roff=[null,17,18,19];
    for(let i=0;i<4;i++){
      if(i===0) e(G(9)); else e(G(9),G(roff[i]),add);
      e(f32load,splat,S(30));
      e(G(20+2*i),G(30),G(28),fmul,fadd,S(20+2*i));
      e(G(21+2*i),G(30),G(29),fmul,fadd,S(21+2*i));
    }
    e(G(9),C(4),add,S(9)); e(G(10),G(13),add,S(10)); e(G(8),C(1),add,S(8));
    e([0x0c,0],[0x0b,0x0b]);              // br L3; end loop; end block
    rows.forEach((r,i)=>{ e(G(r),G(20+2*i),vstore(0)); e(G(r),G(21+2*i),vstore(16)); });
    e(G(7),C(32),add,S(7),[0x0c,0],[0x0b,0x0b]);
    e(G(6),C(4),add,S(6),[0x0c,0],[0x0b,0x0b]);
    e([0x0b]);
    const locals=vec([[...uleb(14),0x7f],[...uleb(11),0x7b]]);
    const body=[...locals,...c];
    // Depthwise, stride 1, four output pixels at a time. params: 0 padp, 1 wp, 2 offp, 3 taps, 4 outp, 5 OH,
    // 6 OWb (output row bytes, a multiple of 16), 7 PWb (padded input row bytes), 8 bias (f32).
    // i32 locals: 9 oy, 10 ox, 11 q, 12 in, 13 orow, 14 wq, 15 oq; v128: 16 acc
    const d=[]; const E=(...xs)=>xs.forEach(x=>d.push(...x));
    E(C(0),S(9));
    E([0x02,0x40],[0x03,0x40]);
    E(G(9),G(5),geu,[0x0d,1]);
    E(G(4),G(9),G(6),mul,add,S(13));
    E(C(0),S(10));
    E([0x02,0x40],[0x03,0x40]);
    E(G(10),G(6),geu,[0x0d,1]);
    E(G(8),V(19),S(16));                 // acc = splat(bias)
    E(G(0),G(9),G(7),mul,add,G(10),add,S(12)); // in = padp + oy*PWb + ox
    E(G(1),S(14),G(2),S(15),C(0),S(11));
    E([0x02,0x40],[0x03,0x40]);
    E(G(11),G(3),geu,[0x0d,1]);
    E(G(16),G(14),f32load,splat,G(12),G(15),[0x28,2,0],add,vload(0),fmul,fadd,S(16));
    E(G(14),C(4),add,S(14),G(15),C(4),add,S(15),G(11),C(1),add,S(11),[0x0c,0],[0x0b,0x0b]);
    E(G(13),G(10),add,G(16),vstore(0));
    E(G(10),C(16),add,S(10),[0x0c,0],[0x0b,0x0b]);
    E(G(9),C(1),add,S(9),[0x0c,0],[0x0b,0x0b]);
    E([0x0b]);
    const body2=[...vec([[...uleb(7),0x7f],[...uleb(1),0x7b]]),...d];
    const code=vec([[...uleb(body.length),...body],[...uleb(body2.length),...body2]]);
    const mod=[0x00,0x61,0x73,0x6d,1,0,0,0,
      ...section(1,vec([[0x60,...vec([[0x7f],[0x7f],[0x7f],[0x7f],[0x7f],[0x7f]]),0],
                        [0x60,...vec([[0x7f],[0x7f],[0x7f],[0x7f],[0x7f],[0x7f],[0x7f],[0x7f],[0x7d]]),0]])),
      ...section(3,vec([[0],[1]])),
      ...section(5,vec([[0,1]])),
      ...section(7,vec([[...str("gemm"),0,0],[...str("dw"),0,1],[...str("mem"),2,0]])),
      ...section(10,code)];
    return new Uint8Array(mod);
  }
  var wasm = null;
  try {
    var kb = buildKernel();
    if (typeof WebAssembly === "object" && WebAssembly.validate(kb)) {
      var inst = new WebAssembly.Instance(new WebAssembly.Module(kb));
      wasm = { gemm: inst.exports.gemm, dw: inst.exports.dw, mem: inst.exports.mem };
    }
  } catch (e) { wasm = null; }
  function fastGemm(W, wOff, X, xOff, out, oOff, M, K, N) {
    if (!wasm || M * K * N < 32768) return gemm(W, wOff, X, xOff, out, oOff, M, K, N);
    var Mp = (M + 3) & ~3, Np = (N + 7) & ~7;
    var wp = 0, xp = Mp * K, op = xp + K * Np, need = (op + Mp * Np) * 4;
    var have = wasm.mem.buffer.byteLength;
    if (need > have) wasm.mem.grow(Math.ceil((need - have) / 65536));
    var f = new Float32Array(wasm.mem.buffer), m, k;
    f.set(W.subarray(wOff, wOff + M * K), wp);
    if (Mp > M) f.fill(0, wp + M * K, xp);
    if (Np === N) f.set(X.subarray(xOff, xOff + K * N), xp);
    else for (k = 0; k < K; k++) { var xr = xp + k * Np; f.set(X.subarray(xOff + k * N, xOff + k * N + N), xr); f.fill(0, xr + N, xr + Np); }
    for (m = 0; m < M; m++) { var orow = op + m * Np; f.set(out.subarray(oOff + m * N, oOff + m * N + N), orow); if (Np > N) f.fill(0, orow + N, orow + Np); }
    if (Mp > M) f.fill(0, op + M * Np, op + Mp * Np);
    wasm.gemm(wp * 4, xp * 4, op * 4, Mp, K, Np);
    if (Np === N) out.set(f.subarray(op, op + M * N), oOff);
    else for (m = 0; m < M; m++) out.set(f.subarray(op + m * Np, op + m * Np + N), oOff + m * N);
  }

  // A convolution as tiles of matrix multiplies straight in the kernel's memory: for each run of output pixels, the
  // input values each kernel tap needs are laid out (im2col), multiplied by the weights, and copied out. Tiles keep
  // memory small and in cache.
  var TILE = 512;
  function convTiled(X, xOff, Wt, wOff, B, bOff, out, oOff, Cg, H, Wd, Mg, kh, kw, st, pd, dl, OH, OW) {
    var K = Cg * kh * kw, plane = OH * OW, inPlane = H * Wd, Mp = (Mg + 3) & ~3;
    var wp = 0, xp = Mp * K, op = xp + K * (TILE + 8), need = (op + Mp * (TILE + 8)) * 4;
    var have = wasm.mem.buffer.byteLength;
    if (need > have) wasm.mem.grow(Math.ceil((need - have) / 65536));
    var f = new Float32Array(wasm.mem.buffer);
    f.set(Wt.subarray(wOff, wOff + Mg * K), wp);
    if (Mp > Mg) f.fill(0, wp + Mg * K, xp);
    var rowsPer = Math.max(1, Math.floor(TILE / OW)), maxT = rowsPer * OW;
    if (maxT > TILE) {
      need = (Mp * K + K * ((maxT + 7) & ~7) + Mp * ((maxT + 7) & ~7)) * 4; have = wasm.mem.buffer.byteLength;
      if (need > have) wasm.mem.grow(Math.ceil((need - have) / 65536));
      f = new Float32Array(wasm.mem.buffer);
    }
    op = xp + K * ((maxT + 7) & ~7);
    for (var y0 = 0; y0 < OH; y0 += rowsPer) {
      var nr = Math.min(rowsPer, OH - y0), T = nr * OW, Tp = (T + 7) & ~7, p0 = y0 * OW;
      var r = 0;
      for (var c = 0; c < Cg; c++) {
        var cb = xOff + c * inPlane;
        for (var ky = 0; ky < kh; ky++) for (var kx = 0; kx < kw; kx++, r++) {
          var row = xp + r * Tp, dy = ky * dl[0], dx = kx * dl[1] - pd[1];
          // the output columns whose input column is inside the picture
          var lo = Math.max(0, Math.ceil(-dx / st[1])), hi = Math.min(OW, Math.floor((Wd - 1 - dx) / st[1]) + 1);
          for (var yy = 0; yy < nr; yy++) {
            var iy = (y0 + yy) * st[0] - pd[0] + dy, dst = row + yy * OW;
            if (iy < 0 || iy >= H || hi <= lo) { f.fill(0, dst, dst + OW); continue; }
            if (lo > 0) f.fill(0, dst, dst + lo);
            if (hi < OW) f.fill(0, dst + hi, dst + OW);
            var src = cb + iy * Wd + dx;
            if (st[1] === 1) f.set(X.subarray(src + lo, src + hi), dst + lo);
            else for (var ox = lo; ox < hi; ox++) f[dst + ox] = X[src + ox * st[1]];
          }
          if (Tp > T) f.fill(0, row + T, row + Tp);
        }
      }
      for (var m = 0; m < Mp; m++) f.fill(B && m < Mg ? B[bOff + m] : 0, op + m * Tp, op + m * Tp + Tp);
      wasm.gemm(wp * 4, xp * 4, op * 4, Mp, K, Tp);
      for (var m2 = 0; m2 < Mg; m2++) out.set(f.subarray(op + m2 * Tp, op + m2 * Tp + T), oOff + m2 * plane + p0);
    }
  }
  function depthwiseSimd(X, xOff, Wt, B, out, oOff, C, H, Wd, kh, kw, pd, dl, OH, OW) {
    var taps = kh * kw, OW4 = (OW + 3) & ~3, PH = H + pd[0] + pd[2], PW = Math.max(Wd + pd[1] + pd[3], OW4 + (kw - 1) * dl[1]) + 4;
    var inPlane = H * Wd, plane = OH * OW;
    // memory: taps weights, taps offsets, padded plane (with slack rows), output plane
    var wp = 0, offp = wp + taps, padp = (offp + taps + 3) & ~3, outp = (padp + (PH + 1) * PW + 3) & ~3, need = (outp + OH * OW4) * 4;
    var have = wasm.mem.buffer.byteLength;
    if (need > have) wasm.mem.grow(Math.ceil((need - have) / 65536));
    var f = new Float32Array(wasm.mem.buffer), u = new Int32Array(wasm.mem.buffer), q;
    for (var ky = 0, j = 0; ky < kh; ky++) for (var kx = 0; kx < kw; kx++, j++) u[offp + j] = (ky * dl[0] * PW + kx * dl[1]) * 4;
    f.fill(0, padp, outp);
    for (var c = 0; c < C; c++) {
      var base = xOff + c * inPlane;
      for (var y = 0; y < H; y++) f.set(X.subarray(base + y * Wd, base + y * Wd + Wd), padp + (y + pd[0]) * PW + pd[1]);
      for (q = 0; q < taps; q++) f[wp + q] = Wt[c * taps + q];
      wasm.dw(padp * 4, wp * 4, offp * 4, taps, outp * 4, OH, OW4 * 4, PW * 4, B ? B[c] : 0);
      var ob = oOff + c * plane;
      if (OW4 === OW) out.set(f.subarray(outp, outp + plane), ob);
      else for (var oy = 0; oy < OH; oy++) out.set(f.subarray(outp + oy * OW4, outp + oy * OW4 + OW), ob + oy * OW);
    }
  }
  // Depthwise: each channel with its own small kernel, on a copy of the plane with its border padded, so the inner
  // loop needs no edge checks.
  function depthwise(X, xOff, Wt, B, out, oOff, C, H, Wd, kh, kw, st, pd, dl, OH, OW) {
    if (wasm && st[0] === 1 && st[1] === 1) return depthwiseSimd(X, xOff, Wt, B, out, oOff, C, H, Wd, kh, kw, pd, dl, OH, OW);
    var PH = H + pd[0] + pd[2], PW = Wd + pd[1] + pd[3], pad = new Float32Array(PH * PW), inPlane = H * Wd, plane = OH * OW;
    var taps = kh * kw, offs = new Int32Array(taps), wv = new Float32Array(taps), s0 = st[0], s1 = st[1];
    for (var ky = 0, q = 0; ky < kh; ky++) for (var kx = 0; kx < kw; kx++, q++) offs[q] = ky * dl[0] * PW + kx * dl[1];
    for (var c = 0; c < C; c++) {
      var base = xOff + c * inPlane;
      for (var y = 0; y < H; y++) pad.set(X.subarray(base + y * Wd, base + y * Wd + Wd), (y + pd[0]) * PW + pd[1]);
      for (q = 0; q < taps; q++) wv[q] = Wt[c * taps + q];
      var bv = B ? B[c] : 0, ob = oOff + c * plane;
      if (taps === 9) {
        var w0 = wv[0], w1 = wv[1], w2 = wv[2], w3 = wv[3], w4 = wv[4], w5 = wv[5], w6 = wv[6], w7 = wv[7], w8 = wv[8];
        var o1 = offs[1], o2 = offs[2], o3 = offs[3], o4 = offs[4], o5 = offs[5], o6 = offs[6], o7 = offs[7], o8 = offs[8];
        for (var oy = 0; oy < OH; oy++) {
          var rb = oy * s0 * PW, orow = ob + oy * OW;
          for (var ox = 0; ox < OW; ox++) {
            var i0 = rb + ox * s1;
            out[orow + ox] = bv + pad[i0] * w0 + pad[i0 + o1] * w1 + pad[i0 + o2] * w2 + pad[i0 + o3] * w3 + pad[i0 + o4] * w4 +
              pad[i0 + o5] * w5 + pad[i0 + o6] * w6 + pad[i0 + o7] * w7 + pad[i0 + o8] * w8;
          }
        }
      } else {
        // One tap at a time over the whole plane: a tight loop the JIT handles well.
        out.fill(bv, ob, ob + plane);
        for (q = 0; q < taps; q++) {
          var wq = wv[q], oq = offs[q];
          for (var oy2 = 0; oy2 < OH; oy2++) {
            var i1 = oy2 * s0 * PW + oq, orow2 = ob + oy2 * OW;
            if (s1 === 1) for (var ox2 = 0; ox2 < OW; ox2++) out[orow2 + ox2] += pad[i1 + ox2] * wq;
            else for (var ox3 = 0; ox3 < OW; ox3++) out[orow2 + ox3] += pad[i1 + ox3 * s1] * wq;
          }
        }
      }
    }
  }

  function conv(x, w, bias, at) {
    var N = x.dims[0], C = x.dims[1], H = x.dims[2], Wd = x.dims[3];
    var M = w.dims[0], Cg = w.dims[1], kh = w.dims[2], kw = w.dims[3];
    var g = at.group ? at.group.i : 1;
    var st = at.strides ? at.strides.ints : [1, 1], dl = at.dilations ? at.dilations.ints : [1, 1];
    var pd = at.pads ? at.pads.ints : [0, 0, 0, 0];
    if (at.auto_pad && at.auto_pad.s && at.auto_pad.s !== "NOTSET") throw new Error("auto_pad isn't supported");
    var OH = Math.floor((H + pd[0] + pd[2] - dl[0] * (kh - 1) - 1) / st[0]) + 1;
    var OW = Math.floor((Wd + pd[1] + pd[3] - dl[1] * (kw - 1) - 1) / st[1]) + 1;
    var X = x.data, Wt = w.data, B = bias ? bias.data : null, out = new Float32Array(N * M * OH * OW);
    var Mg = M / g, plane = OH * OW, inPlane = H * Wd;
    for (var n = 0; n < N; n++) {
      var xo = n * C * inPlane, oo = n * M * plane;
      if (g === C && Cg === 1 && Mg === 1) { depthwise(X, xo, Wt, B, out, oo, C, H, Wd, kh, kw, st, pd, dl, OH, OW); continue; }
      if (wasm && Mg * Cg * kh * kw * plane >= 32768) {
        for (var gt = 0; gt < g; gt++) convTiled(X, xo + gt * Cg * inPlane, Wt, gt * Mg * Cg * kh * kw, B, gt * Mg, out, oo + gt * Mg * plane, Cg, H, Wd, Mg, kh, kw, st, pd, dl, OH, OW);
        continue;
      }
      if (false) {
        for (var c = 0; c < C; c++) {
          var base = xo + c * inPlane, ob = oo + c * plane, wb = c * kh * kw, bv = B ? B[c] : 0;
          for (var oy = 0; oy < OH; oy++) {
            var iy0 = oy * st[0] - pd[0];
            for (var ox = 0; ox < OW; ox++) {
              var ix0 = ox * st[1] - pd[1], s = bv;
              for (var ky = 0; ky < kh; ky++) {
                var iy = iy0 + ky * dl[0];
                if (iy < 0 || iy >= H) continue;
                var row = base + iy * Wd, wr = wb + ky * kw;
                for (var kx = 0; kx < kw; kx++) {
                  var ix = ix0 + kx * dl[1];
                  if (ix >= 0 && ix < Wd) s += X[row + ix] * Wt[wr + kx];
                }
              }
              out[ob + oy * OW + ox] = s;
            }
          }
        }
        continue;
      }
      var K = Cg * kh * kw;
      var pointwise = kh === 1 && kw === 1 && st[0] === 1 && st[1] === 1 && pd[0] === 0 && pd[1] === 0 && pd[2] === 0 && pd[3] === 0;
      var col = pointwise ? null : new Float32Array(K * plane);
      for (var gi = 0; gi < g; gi++) {
        var src = X, srcOff = xo + gi * Cg * inPlane;
        if (!pointwise) {
          // im2col: one row per (channel, ky, kx), one column per output pixel.
          var r = 0;
          for (var cc = 0; cc < Cg; cc++) {
            var cb = srcOff + cc * inPlane;
            for (var ky2 = 0; ky2 < kh; ky2++) for (var kx2 = 0; kx2 < kw; kx2++, r++) {
              var co = r * plane;
              for (var oy2 = 0; oy2 < OH; oy2++) {
                var iy2 = oy2 * st[0] - pd[0] + ky2 * dl[0], cr = co + oy2 * OW;
                if (iy2 < 0 || iy2 >= H) { for (var q = 0; q < OW; q++) col[cr + q] = 0; continue; }
                var rb = cb + iy2 * Wd;
                for (var ox2 = 0; ox2 < OW; ox2++) {
                  var ix2 = ox2 * st[1] - pd[1] + kx2 * dl[1];
                  col[cr + ox2] = ix2 >= 0 && ix2 < Wd ? X[rb + ix2] : 0;
                }
              }
            }
          }
          src = col; srcOff = 0;
        }
        var ogo = oo + gi * Mg * plane;
        if (B) for (var m = 0; m < Mg; m++) { var bb = B[gi * Mg + m]; for (var p = 0; p < plane; p++) out[ogo + m * plane + p] = bb; }
        fastGemm(Wt, gi * Mg * K, src, srcOff, out, ogo, Mg, K, plane);
      }
    }
    return new Tensor("float32", out, [N, M, OH, OW]);
  }

  function convTranspose(x, w, bias, at) {
    var N = x.dims[0], C = x.dims[1], H = x.dims[2], Wd = x.dims[3];
    var g = at.group ? at.group.i : 1, Mg = w.dims[1], kh = w.dims[2], kw = w.dims[3], M = Mg * g, Cg = C / g;
    var st = at.strides ? at.strides.ints : [1, 1], dl = at.dilations ? at.dilations.ints : [1, 1];
    var pd = at.pads ? at.pads.ints : [0, 0, 0, 0], op = at.output_padding ? at.output_padding.ints : [0, 0];
    if (at.output_shape) throw new Error("output_shape isn't supported");
    var OH = st[0] * (H - 1) + op[0] + ((kh - 1) * dl[0] + 1) - pd[0] - pd[2];
    var OW = st[1] * (Wd - 1) + op[1] + ((kw - 1) * dl[1] + 1) - pd[1] - pd[3];
    var X = x.data, Wt = w.data, out = new Float32Array(N * M * OH * OW), plane = OH * OW, inPlane = H * Wd;
    if (g === 1) {
      // As one matrix multiply: every (output channel, tap) row of the weights times the input, then each result
      // added into its place in the output.
      var R = M * kh * kw, taps = kh * kw;
      if (!w._rows) {
        w._rows = new Float32Array(R * C);
        for (var c0 = 0; c0 < C; c0++) for (var m0 = 0; m0 < M; m0++) for (var q0 = 0; q0 < taps; q0++) w._rows[(m0 * taps + q0) * C + c0] = Wt[(c0 * M + m0) * taps + q0];
      }
      var T = Math.max(1, Math.min(inPlane, 4096)), xs = new Float32Array(C * T), ys = new Float32Array(R * T);
      for (var n0 = 0; n0 < N; n0++) {
        var ob0 = n0 * M * plane;
        if (bias) for (var mb = 0; mb < M; mb++) out.fill(bias.data[mb], ob0 + mb * plane, ob0 + (mb + 1) * plane);
        for (var p0 = 0; p0 < inPlane; p0 += T) {
          var t = Math.min(T, inPlane - p0);
          for (var c1 = 0; c1 < C; c1++) xs.set(X.subarray((n0 * C + c1) * inPlane + p0, (n0 * C + c1) * inPlane + p0 + t), c1 * t);
          ys.fill(0, 0, R * t);
          fastGemm(w._rows, 0, xs, 0, ys, 0, R, C, t);
          for (var m1 = 0; m1 < M; m1++) for (var ky0 = 0; ky0 < kh; ky0++) for (var kx0 = 0; kx0 < kw; kx0++) {
            var yr = (m1 * taps + ky0 * kw + kx0) * t, obm = ob0 + m1 * plane;
            for (var j = 0; j < t; j++) {
              var pp = p0 + j, y0 = (pp / Wd) | 0, x0 = pp - y0 * Wd;
              var oy0 = y0 * st[0] - pd[0] + ky0 * dl[0], ox0 = x0 * st[1] - pd[1] + kx0 * dl[1];
              if (oy0 >= 0 && oy0 < OH && ox0 >= 0 && ox0 < OW) out[obm + oy0 * OW + ox0] += ys[yr + j];
            }
          }
        }
      }
      return new Tensor("float32", out, [N, M, OH, OW]);
    }
    for (var n = 0; n < N; n++) for (var gi = 0; gi < g; gi++) for (var m = 0; m < Mg; m++) {
      var mo = gi * Mg + m, ob = (n * M + mo) * plane;
      if (bias) for (var p = 0; p < plane; p++) out[ob + p] = bias.data[mo];
      for (var c = 0; c < Cg; c++) {
        var ci = gi * Cg + c, xb = (n * C + ci) * inPlane, wb = (ci * Mg + m) * kh * kw;
        for (var ky = 0; ky < kh; ky++) for (var kx = 0; kx < kw; kx++) {
          var wv = Wt[wb + ky * kw + kx];
          if (wv === 0) continue;
          for (var y = 0; y < H; y++) {
            var oy = y * st[0] - pd[0] + ky * dl[0];
            if (oy < 0 || oy >= OH) continue;
            var xr = xb + y * Wd, orow = ob + oy * OW;
            for (var xx = 0; xx < Wd; xx++) {
              var ox = xx * st[1] - pd[1] + kx * dl[1];
              if (ox >= 0 && ox < OW) out[orow + ox] += X[xr + xx] * wv;
            }
          }
        }
      }
    }
    return new Tensor("float32", out, [N, M, OH, OW]);
  }

  function batchNorm(x, sc, b, mean, v, at) {
    var eps = at.epsilon ? at.epsilon.f : 1e-5, N = x.dims[0], C = x.dims[1], plane = sizeOf(x.dims.slice(2));
    var X = x.data, out = new Float32Array(X.length);
    for (var n = 0; n < N; n++) for (var c = 0; c < C; c++) {
      var k = sc.data[c] / Math.sqrt(v.data[c] + eps), s = b.data[c] - mean.data[c] * k, o = (n * C + c) * plane;
      for (var i = 0; i < plane; i++) out[o + i] = X[o + i] * k + s;
    }
    return new Tensor("float32", out, x.dims);
  }

  function globalAvg(x) {
    var N = x.dims[0], C = x.dims[1], plane = sizeOf(x.dims.slice(2)), out = new Float32Array(N * C);
    for (var i = 0; i < N * C; i++) { var s = 0, o = i * plane; for (var j = 0; j < plane; j++) s += x.data[o + j]; out[i] = s / plane; }
    var d = [N, C]; for (var k = 2; k < x.dims.length; k++) d.push(1);
    return new Tensor("float32", out, d);
  }

  function avgPool(x, at) {
    var N = x.dims[0], C = x.dims[1], H = x.dims[2], W = x.dims[3];
    var k = at.kernel_shape.ints, st = at.strides ? at.strides.ints : [1, 1], pd = at.pads ? at.pads.ints : [0, 0, 0, 0];
    var ceil = at.ceil_mode && at.ceil_mode.i, incl = at.count_include_pad && at.count_include_pad.i;
    var rnd = ceil ? Math.ceil : Math.floor;
    var OH = rnd((H + pd[0] + pd[2] - k[0]) / st[0]) + 1, OW = rnd((W + pd[1] + pd[3] - k[1]) / st[1]) + 1;
    var out = new Float32Array(N * C * OH * OW);
    for (var nc = 0; nc < N * C; nc++) for (var oy = 0; oy < OH; oy++) for (var ox = 0; ox < OW; ox++) {
      var s = 0, cnt = 0;
      for (var ky = 0; ky < k[0]; ky++) for (var kx = 0; kx < k[1]; kx++) {
        var iy = oy * st[0] - pd[0] + ky, ix = ox * st[1] - pd[1] + kx;
        if (iy < 0 || ix < 0 || iy >= H + pd[2] || ix >= W + pd[3]) continue;
        if (iy >= H || ix >= W) { if (incl) cnt++; continue; }
        s += x.data[(nc * H + iy) * W + ix]; cnt++;
      }
      out[(nc * OH + oy) * OW + ox] = cnt ? s / (incl ? k[0] * k[1] : cnt) : 0;
    }
    return new Tensor("float32", out, [N, C, OH, OW]);
  }

  function resize(x, scales, sizes, at) {
    var mode = at.mode ? at.mode.s : "nearest", ct = at.coordinate_transformation_mode ? at.coordinate_transformation_mode.s : "half_pixel";
    var nm = at.nearest_mode ? at.nearest_mode.s : "round_prefer_floor";
    if (mode !== "nearest" || ct !== "asymmetric" || nm !== "floor") throw new Error("This kind of Resize isn't supported (" + mode + ", " + ct + ", " + nm + ")");
    var d = x.dims, od = new Array(d.length), sc = new Array(d.length), i;
    for (i = 0; i < d.length; i++) {
      if (sizes && sizes.data.length) { od[i] = sizes.data[i]; sc[i] = od[i] / d[i]; }
      else { sc[i] = scales.data[i]; od[i] = Math.floor(d[i] * sc[i]); }
    }
    var N = d[0], C = d[1], H = d[2], W = d[3], OH = od[2], OW = od[3];
    if (od[0] !== N || od[1] !== C) throw new Error("Resize may only change height and width");
    var out = new Float32Array(N * C * OH * OW), xs = new Int32Array(OW);
    for (var ox = 0; ox < OW; ox++) xs[ox] = Math.min(W - 1, Math.floor(ox / sc[3]));
    for (var nc = 0; nc < N * C; nc++) for (var oy = 0; oy < OH; oy++) {
      var iy = Math.min(H - 1, Math.floor(oy / sc[2])), src = (nc * H + iy) * W, dst = (nc * OH + oy) * OW;
      for (var ox2 = 0; ox2 < OW; ox2++) out[dst + ox2] = x.data[src + xs[ox2]];
    }
    return new Tensor("float32", out, od);
  }

  function concat(ts, axis) {
    var d = ts[0].dims.slice(); if (axis < 0) axis += d.length;
    var total = 0; ts.forEach(function (t) { total += t.dims[axis]; });
    d[axis] = total;
    var outer = sizeOf(d.slice(0, axis)), inner = sizeOf(d.slice(axis + 1));
    var out = newData(ts[0].type, sizeOf(d)), o = 0;
    for (var a = 0; a < outer; a++) ts.forEach(function (t) {
      var len = t.dims[axis] * inner, s = a * len;
      out.set(t.data.subarray(s, s + len), o); o += len;
    });
    return new Tensor(ts[0].type, out, d);
  }

  function transpose(x, perm) {
    var d = x.dims, nd = d.length;
    if (!perm) { perm = []; for (var p = nd - 1; p >= 0; p--) perm.push(nd - 1 - p); perm.reverse(); perm = perm.map(function (v, i) { return nd - 1 - i; }); }
    var od = perm.map(function (a) { return d[a]; }), is = stridesOf(d), ps = perm.map(function (a) { return is[a]; });
    var n = sizeOf(d), out = newData(x.type, n), idx = new Array(nd).fill(0), src = 0;
    var last = nd - 1, L = od[last], sl = ps[last];
    for (var o = 0; o < n; o += L) {
      for (var j = 0; j < L; j++) out[o + j] = x.data[src + j * sl];
      for (var k = last - 1; k >= 0; k--) {
        idx[k]++; src += ps[k];
        if (idx[k] < od[k]) break;
        src -= ps[k] * od[k]; idx[k] = 0;
      }
    }
    return new Tensor(x.type, out, od);
  }

  function matmul(a, b) {
    var ad = a.dims.slice(), bd = b.dims.slice(), aVec = false, bVec = false;
    if (ad.length === 1) { ad = [1, ad[0]]; aVec = true; }
    if (bd.length === 1) { bd = [bd[0], 1]; bVec = true; }
    var M = ad[ad.length - 2], K = ad[ad.length - 1], N = bd[bd.length - 1];
    if (bd[bd.length - 2] !== K) throw new Error("MatMul shapes don't fit: " + a.dims + " and " + b.dims);
    var ab = ad.slice(0, -2), bb = bd.slice(0, -2), nb = Math.max(ab.length, bb.length), ob = [];
    var pa = [], pb = [];
    for (var i = 0; i < nb; i++) {
      var x = ab[i - (nb - ab.length)], y = bb[i - (nb - bb.length)];
      x = x === undefined ? 1 : x; y = y === undefined ? 1 : y;
      ob.push(Math.max(x, y)); pa.push(x); pb.push(y);
    }
    var batches = sizeOf(ob), out = new Float32Array(batches * M * N), sa = stridesOf(pa), sb = stridesOf(pb), os = stridesOf(ob);
    // B is used row by row: for each row of A, its row in out gets each A value times the matching B row.
    for (var t = 0; t < batches; t++) {
      var ia = 0, ib = 0, rem = t;
      for (var k = 0; k < nb; k++) { var q = Math.floor(rem / os[k]); rem -= q * os[k]; if (pa[k] > 1) ia += q * sa[k]; if (pb[k] > 1) ib += q * sb[k]; }
      fastGemm(a.data, ia * M * K, b.data, ib * K * N, out, t * M * N, M, K, N);
    }
    var od = ob.slice(); if (!aVec) od.push(M); if (!bVec) od.push(N);
    return new Tensor("float32", out, od);
  }

  function softmax(x, axis, opset) {
    var d = x.dims; if (axis < 0) axis += d.length;
    // Before opset 13, Softmax works on everything from axis on as one row; from 13 on, along that one axis.
    var inner = opset < 13 ? sizeOf(d.slice(axis)) : d[axis], after = opset < 13 ? 1 : sizeOf(d.slice(axis + 1));
    var outer = sizeOf(d) / (inner * after), X = x.data, out = new Float32Array(X.length);
    for (var o = 0; o < outer; o++) for (var a = 0; a < after; a++) {
      var base = o * inner * after + a, mx = -Infinity, s = 0, i;
      for (i = 0; i < inner; i++) if (X[base + i * after] > mx) mx = X[base + i * after];
      for (i = 0; i < inner; i++) { var e = Math.exp(X[base + i * after] - mx); out[base + i * after] = e; s += e; }
      for (i = 0; i < inner; i++) out[base + i * after] /= s;
    }
    return new Tensor("float32", out, d);
  }

  function reduceMean(x, axes, keep) {
    var d = x.dims, nd = d.length;
    axes = axes ? axes.map(function (a) { return a < 0 ? a + nd : a; }) : d.map(function (_, i) { return i; });
    var red = d.map(function (_, i) { return axes.indexOf(i) >= 0; });
    // Only a run of trailing axes is needed here.
    var first = Math.min.apply(null, axes);
    for (var i = first; i < nd; i++) if (!red[i]) throw new Error("ReduceMean over these axes isn't supported");
    var inner = sizeOf(d.slice(first)), outer = sizeOf(d) / inner, out = new Float32Array(outer);
    for (var o = 0; o < outer; o++) { var s = 0, b = o * inner; for (var j = 0; j < inner; j++) s += x.data[b + j]; out[o] = s / inner; }
    var od = keep ? d.map(function (v, k) { return red[k] ? 1 : v; }) : d.slice(0, first);
    return new Tensor("float32", out, od);
  }

  function slice(x, starts, ends, axes, steps) {
    var d = x.dims, nd = d.length, st = new Array(nd), sp = new Array(nd), od = d.slice(), i;
    for (i = 0; i < nd; i++) { st[i] = 0; sp[i] = 1; }
    for (i = 0; i < starts.length; i++) {
      var ax = axes ? axes[i] : i; if (ax < 0) ax += nd;
      var step = steps ? steps[i] : 1, dim = d[ax], s = starts[i], e = ends[i];
      if (s < 0) s += dim; if (e < 0) e += dim;
      if (step > 0) { s = Math.max(0, Math.min(dim, s)); e = Math.max(0, Math.min(dim, e)); od[ax] = Math.max(0, Math.ceil((e - s) / step)); }
      else { s = Math.max(-1, Math.min(dim - 1, s)); e = Math.max(-1, Math.min(dim - 1, e)); od[ax] = Math.max(0, Math.ceil((s - e) / -step)); }
      st[ax] = s; sp[ax] = step;
    }
    var n = sizeOf(od), out = newData(x.type, n), is = stridesOf(d), idx = new Array(nd).fill(0);
    for (var o = 0; o < n; o++) {
      var src = 0;
      for (i = 0; i < nd; i++) src += (st[i] + idx[i] * sp[i]) * is[i];
      out[o] = x.data[src];
      for (var k = nd - 1; k >= 0; k--) { if (++idx[k] < od[k]) break; idx[k] = 0; }
    }
    return new Tensor(x.type, out, od);
  }

  function reshape(x, shape) {
    var d = Array.prototype.slice.call(shape.data), known = 1, neg = -1, i;
    for (i = 0; i < d.length; i++) {
      if (d[i] === 0) d[i] = x.dims[i];
      if (d[i] === -1) neg = i; else known *= d[i];
    }
    if (neg >= 0) d[neg] = x.data.length / known;
    return new Tensor(x.type, x.data, d);
  }

  function squeeze(x, axes) {
    var nd = x.dims.length;
    axes = axes ? axes.map(function (a) { return a < 0 ? a + nd : a; }) : null;
    var od = x.dims.filter(function (v, i) { return axes ? axes.indexOf(i) < 0 : v !== 1; });
    return new Tensor(x.type, x.data, od);
  }
  function unsqueeze(x, axes) {
    var nd = x.dims.length + axes.length, od = [], k = 0;
    axes = axes.map(function (a) { return a < 0 ? a + nd : a; });
    for (var i = 0; i < nd; i++) od.push(axes.indexOf(i) >= 0 ? 1 : x.dims[k++]);
    return new Tensor(x.type, x.data, od);
  }

  function cast(x, to) {
    if (to === FLOAT) return new Tensor("float32", Float32Array.from(x.data), x.dims);
    if (to === INT32 || to === INT64) return new Tensor(to === INT32 ? "int32" : "int64", Float64Array.from(x.data, Math.trunc), x.dims);
    throw new Error("Cast to type " + to + " isn't supported");
  }

  function list(t) { return t ? Array.prototype.slice.call(t.data) : null; }
  function attrInts(at, name) { return at[name] && at[name].ints ? at[name].ints : null; }
  function clipBound(t, fallback) { return t && t.data && t.data.length ? t.data[0] : fallback; }

  var OPS = {
    Add: function (i) { return binary(i[0], i[1], ADD); },
    Sub: function (i) { return binary(i[0], i[1], SUB); },
    Mul: function (i) { return binary(i[0], i[1], MUL); },
    Div: function (i) { return binary(i[0], i[1], DIV); },
    Pow: function (i) { return binary(i[0], i[1], POW); },
    Relu: function (i) { return unary(i[0], function (v) { return v > 0 ? v : 0; }); },
    Sigmoid: function (i) { return unary(i[0], function (v) { return 1 / (1 + Math.exp(-v)); }); },
    Sqrt: function (i) { return unary(i[0], Math.sqrt); },
    HardSigmoid: function (i, at) {
      var al = at.alpha ? at.alpha.f : 0.2, be = at.beta ? at.beta.f : 0.5;
      return unary(i[0], function (v) { v = al * v + be; return v < 0 ? 0 : v > 1 ? 1 : v; });
    },
    Clip: function (i, at) {
      var lo = at.min ? at.min.f : clipBound(i[1], -Infinity), hi = at.max ? at.max.f : clipBound(i[2], Infinity);
      return unary(i[0], function (v) { return v < lo ? lo : v > hi ? hi : v; });
    },
    Conv: function (i, at) { return conv(i[0], i[1], i[2], at); },
    ConvTranspose: function (i, at) { return convTranspose(i[0], i[1], i[2], at); },
    BatchNormalization: function (i, at) { return batchNorm(i[0], i[1], i[2], i[3], i[4], at); },
    GlobalAveragePool: function (i) { return globalAvg(i[0]); },
    AveragePool: function (i, at) { return avgPool(i[0], at); },
    Resize: function (i, at) { return resize(i[0], i[2], i[3], at); },
    Concat: function (i, at) { return concat(i, at.axis.i); },
    Transpose: function (i, at) { return transpose(i[0], attrInts(at, "perm")); },
    MatMul: function (i) { return matmul(i[0], i[1]); },
    Softmax: function (i, at, opset) { return softmax(i[0], at.axis ? at.axis.i : opset < 13 ? 1 : -1, opset); },
    ReduceMean: function (i, at) { return reduceMean(i[0], attrInts(at, "axes"), at.keepdims ? at.keepdims.i : 1); },
    Shape: function (i) { return new Tensor("int64", Float64Array.from(i[0].dims), [i[0].dims.length]); },
    Cast: function (i, at) { return cast(i[0], at.to.i); },
    Slice: function (i, at) {
      if (i.length > 1) return slice(i[0], list(i[1]), list(i[2]), list(i[3]), list(i[4]));
      return slice(i[0], attrInts(at, "starts"), attrInts(at, "ends"), attrInts(at, "axes"), null);
    },
    Reshape: function (i) { return reshape(i[0], i[1]); },
    Squeeze: function (i, at) { return squeeze(i[0], attrInts(at, "axes") || list(i[1])); },
    Unsqueeze: function (i, at) { return unsqueeze(i[0], attrInts(at, "axes") || list(i[1])); },
    Flatten: function (i, at) {
      var ax = at.axis ? at.axis.i : 1, d = i[0].dims; if (ax < 0) ax += d.length;
      return new Tensor(i[0].type, i[0].data, [sizeOf(d.slice(0, ax)), sizeOf(d.slice(ax))]);
    },
    Identity: function (i) { return i[0]; },
    // x * clip(x + 3, 0, 6) / 6, put together from four nodes when the model is read (see fuse below).
    HardSwish: function (i, at, opset, reuse) {
      var A = i[0].data, out = reuse ? A : new Float32Array(A.length), k;
      var a = at.scale ? at.scale.f : 1, b = at.shift ? at.shift.f : 0;
      if (a === 1 && b === 0) for (k = 0; k < A.length; k++) { var v = A[k], c = v + 3; out[k] = c <= 0 ? 0 : c >= 6 ? v : (v * c) / 6; }
      else for (k = 0; k < A.length; k++) { var v2 = A[k], c2 = v2 + 3; out[k] = (c2 <= 0 ? 0 : c2 >= 6 ? v2 : (v2 * c2) / 6) * a + b; }
      return new Tensor("float32", out, i[0].dims);
    },
  };

  // Puts the four nodes of a hard-swish (Add 3, Clip 0..6, Mul by the input, Div by 6) together as one, so the
  // picture is gone over once instead of four times. Anything that doesn't match exactly is left as it is.
  function fuse(nodes, consts, outputs) {
    var uses = {}, made = {};
    nodes.forEach(function (n, i) { n.inputs.forEach(function (v) { if (v) uses[v] = (uses[v] || 0) + 1; }); n.outputs.forEach(function (o) { made[o] = i; }); });
    outputs.forEach(function (o) { uses[o] = (uses[o] || 0) + 100; });
    var byInput = {};
    nodes.forEach(function (n, i) { n.inputs.forEach(function (v) { (byInput[v] = byInput[v] || []).push(i); }); });
    function scalar(v, want) { var t = consts[v]; return t && t.data.length === 1 && Math.abs(t.data[0] - want) < 1e-6; }
    function only(v) { var l = byInput[v]; return l && l.length === 1 && uses[v] === 1 ? nodes[l[0]] : null; }
    var drop = {}, out = [];
    nodes.forEach(function (n, i) {
      if (drop[i] || n.op !== "Add" || !scalar(n.inputs[1], 3)) return;
      var x = n.inputs[0], clip = only(n.outputs[0]);
      if (!clip || clip.op !== "Clip") return;
      var lo = clip.attrs.min ? clip.attrs.min.f : clip.inputs[1] && consts[clip.inputs[1]] ? consts[clip.inputs[1]].data[0] : null;
      var hi = clip.attrs.max ? clip.attrs.max.f : clip.inputs[2] && consts[clip.inputs[2]] ? consts[clip.inputs[2]].data[0] : null;
      if (lo !== 0 || hi !== 6) return;
      var mul = only(clip.outputs[0]);
      if (!mul || mul.op !== "Mul" || (mul.inputs[0] !== x && mul.inputs[1] !== x)) return;
      var div = only(mul.outputs[0]);
      if (!div || div.op !== "Div" || div.inputs[0] !== mul.outputs[0] || !scalar(div.inputs[1], 6)) return;
      var ci = nodes.indexOf(clip), mi = nodes.indexOf(mul), di = nodes.indexOf(div);
      drop[i] = drop[ci] = drop[mi] = true;
      nodes[di] = { op: "HardSwish", inputs: [x], outputs: div.outputs, attrs: {} };
    });
    nodes.forEach(function (n, i) { if (!drop[i]) out.push(n); });
    return fuseAffine(out, consts, outputs);
  }
  // PP-LCNetV3 scales and shifts by one learned number after most layers (Mul by a, then Add b). After a
  // convolution that is folded into the convolution's own weights; after a hard-swish it is done in the same pass.
  function fuseAffine(nodes, consts, outputs) {
    var uses = {}, byInput = {}, made = {}, k = 0;
    nodes.forEach(function (n, i) {
      n.inputs.forEach(function (v) { if (v) { uses[v] = (uses[v] || 0) + 1; (byInput[v] = byInput[v] || []).push(i); } });
      n.outputs.forEach(function (o) { made[o] = i; });
    });
    outputs.forEach(function (o) { uses[o] = (uses[o] || 0) + 100; });
    function one(v) { var t = consts[v]; return t && t.type === "float32" && t.data.length === 1 ? t.data[0] : null; }
    function only(v) { var l = byInput[v]; return l && l.length === 1 && uses[v] === 1 ? l[0] : -1; }
    var drop = {};
    nodes.forEach(function (n, i) {
      if (drop[i] || n.op !== "Mul") return;
      var a = one(n.inputs[0]), x = n.inputs[1];
      if (a === null) { a = one(n.inputs[1]); x = n.inputs[0]; }
      if (a === null) return;
      var b = 0, last = i, ai = only(n.outputs[0]);
      if (ai >= 0 && nodes[ai].op === "Add" && !drop[ai]) {
        var add = nodes[ai], bv = add.inputs[0] === n.outputs[0] ? one(add.inputs[1]) : one(add.inputs[0]);
        if (bv !== null) { b = bv; last = ai; }
      }
      var pi = made[x], p = pi === undefined ? null : nodes[pi];
      if (!p || drop[pi] || only(x) !== i) return;
      if (p.op === "Conv" && consts[p.inputs[1]] && (!p.inputs[2] || consts[p.inputs[2]])) {
        var w = consts[p.inputs[1]], M = w.dims[0], per = w.data.length / M;
        var nw = new Float32Array(w.data.length), nb = new Float32Array(M), ob = p.inputs[2] ? consts[p.inputs[2]].data : null;
        for (var q = 0; q < w.data.length; q++) nw[q] = w.data[q] * a;
        for (var m = 0; m < M; m++) nb[m] = (ob ? ob[m] : 0) * a + b;
        var wn = "\u0000w" + (k), bn = "\u0000b" + (k++);
        consts[wn] = new Tensor("float32", nw, w.dims); consts[bn] = new Tensor("float32", nb, [M]);
        nodes[pi] = { op: "Conv", inputs: [p.inputs[0], wn, bn], outputs: nodes[last].outputs, attrs: p.attrs };
      } else if (p.op === "HardSwish" && !p.attrs.scale) {
        nodes[pi] = { op: "HardSwish", inputs: p.inputs, outputs: nodes[last].outputs, attrs: { scale: { f: a }, shift: { f: b } } };
      } else return;
      drop[i] = true; if (last !== i) drop[last] = true;
    });
    return nodes.filter(function (n, i) { return !drop[i]; });
  }

  // ---- Sessions -----------------------------------------------------------------------------------------
  function InferenceSession(m) {
    this.inputNames = m.inputs.filter(function (n) { return !m.inits[n]; });
    this.outputNames = m.outputs.slice();
    this.metadata = m.meta;
    this._m = m;
    var consts = {}, nodes = [];
    for (var k in m.inits) consts[k] = m.inits[k];
    m.nodes.forEach(function (n) {
      if (n.op === "Constant") { consts[n.outputs[0]] = n.attrs.value.t; return; }
      if (!OPS[n.op]) throw new Error("The reader's model uses an operation this reader doesn't know (" + n.op + ").");
      nodes.push(n);
    });
    nodes = fuse(nodes, consts, this.outputNames);
    // When each value is last needed, so it can be let go and memory stays small.
    var lastUse = {};
    nodes.forEach(function (n, idx) { n.inputs.forEach(function (v) { if (v) lastUse[v] = idx; }); });
    this.outputNames.forEach(function (v) { lastUse[v] = Infinity; });
    this._consts = consts; this._nodes = nodes; this._lastUse = lastUse;
  }
  InferenceSession.create = function (bytes) {
    try { return Promise.resolve(new InferenceSession(readModel(bytes))); } catch (e) { return Promise.reject(e); }
  };
  InferenceSession.prototype.run = function (feeds) {
    var self = this;
    return new Promise(function (resolve, reject) {
      try { resolve(self.runSync(feeds)); } catch (e) { reject(e); }
    });
  };
  InferenceSession.prototype.runSync = function (feeds) {
    var vals = Object.create(null), consts = this._consts, lastUse = this._lastUse, opset = this._m.opset, k;
    for (k in feeds) {
      var f = feeds[k];
      if (!(f.data instanceof Float32Array)) throw new Error("The reader takes float32 input");
      vals[k] = new Tensor("float32", f.data, f.dims);
    }
    var nodes = this._nodes;
    for (var idx = 0; idx < nodes.length; idx++) {
      var n = nodes[idx];
      var ins = n.inputs.map(function (v) {
        if (!v) return null;
        var t = vals[v] || consts[v];
        if (!t) throw new Error("The reader's model is missing a value (" + v + ").");
        return t;
      });
      var reuse = n.op === "HardSwish" && lastUse[n.inputs[0]] === idx && vals[n.inputs[0]] && !feeds[n.inputs[0]];
      var out = OPS[n.op](ins, n.attrs, opset, reuse);
      vals[n.outputs[0]] = out;
      for (var j = 0; j < n.inputs.length; j++) { var v = n.inputs[j]; if (v && lastUse[v] === idx && vals[v]) delete vals[v]; }
    }
    var res = {};
    this.outputNames.forEach(function (o) { res[o] = vals[o]; });
    return res;
  };
  InferenceSession.prototype.release = function () { this._consts = null; this._nodes = null; };

  // _noSimd is for the tests: it switches off the WebAssembly kernel so the plain JavaScript path is checked too.
  return { InferenceSession: InferenceSession, Tensor: Tensor, simd: !!wasm, _noSimd: function () { wasm = null; } };
});
