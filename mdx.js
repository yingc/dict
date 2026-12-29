/* MDX (MDict) 词典解析核心 — 不依赖任何外部库 */
(function (root) {
'use strict';

// ---------------------------------------------------------------- inflate
const LBASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LEXT  = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DBASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DEXT  = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
const CLORD = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

function buildHuff(lens, off, n) {
  const count = new Uint16Array(16), next = new Uint16Array(16);
  let max = 0;
  for (let i = 0; i < n; i++) { const l = lens[off + i]; if (l) { count[l]++; if (l > max) max = l; } }
  let code = 0;
  for (let b = 1; b <= 15; b++) { code = (code + count[b - 1]) << 1; next[b] = code; }
  const size = 1 << max, table = new Uint32Array(size);
  for (let i = 0; i < n; i++) {
    const l = lens[off + i];
    if (!l) continue;
    let c = next[l]++, r = 0;
    for (let k = 0; k < l; k++) { r = (r << 1) | (c & 1); c >>= 1; }
    const e = (l << 16) | i;
    for (let j = r; j < size; j += 1 << l) table[j] = e;
  }
  return { table, max, mask: size - 1 };
}

let FIXED = null;
function fixedTrees() {
  if (!FIXED) {
    const l = new Uint8Array(288 + 30);
    for (let i = 0; i < 144; i++) l[i] = 8;
    for (let i = 144; i < 256; i++) l[i] = 9;
    for (let i = 256; i < 280; i++) l[i] = 7;
    for (let i = 280; i < 288; i++) l[i] = 8;
    for (let i = 288; i < 318; i++) l[i] = 5;
    FIXED = [buildHuff(l, 0, 288), buildHuff(l, 288, 30)];
  }
  return FIXED;
}

/** 解压 zlib 流（带 2 字节头）。sizeHint 为预期解压后大小。 */
function inflate(src, sizeHint) {
  let pos = 2, bitBuf = 0, bitCnt = 0, op = 0;
  let out = new Uint8Array(sizeHint > 0 ? sizeHint : Math.max(1024, src.length * 4));
  const limit = src.length + 16;
  function grow(n) {
    const o = new Uint8Array(Math.max(out.length * 2, op + n + 1024));
    o.set(out.subarray(0, op)); out = o;
  }
  function bits(n) {
    while (bitCnt < n) { bitBuf |= src[pos++] << bitCnt; bitCnt += 8; }
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n; bitCnt -= n;
    return v;
  }
  function dec(t) {
    while (bitCnt < t.max) { bitBuf |= src[pos++] << bitCnt; bitCnt += 8; }
    const e = t.table[bitBuf & t.mask], l = e >>> 16;
    if (!l) throw new Error('inflate: 无效编码');
    bitBuf >>>= l; bitCnt -= l;
    return e & 0xffff;
  }
  let last = 0;
  while (!last) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      const drop = bitCnt & 7; bitBuf >>>= drop; bitCnt -= drop;
      while (bitCnt >= 8) { pos--; bitCnt -= 8; }
      bitBuf = 0; bitCnt = 0;
      const len = src[pos] | (src[pos + 1] << 8); pos += 4;
      if (op + len > out.length) grow(len);
      out.set(src.subarray(pos, pos + len), op);
      op += len; pos += len;
    } else if (type === 1 || type === 2) {
      let lt, dt;
      if (type === 1) { const f = fixedTrees(); lt = f[0]; dt = f[1]; }
      else {
        const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
        const cl = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) cl[CLORD[i]] = bits(3);
        const ct = buildHuff(cl, 0, 19);
        const lens = new Uint8Array(hlit + hdist);
        for (let i = 0; i < hlit + hdist;) {
          const s = dec(ct);
          if (s < 16) lens[i++] = s;
          else {
            let rep, val = 0;
            if (s === 16) { if (!i) throw new Error('inflate: 数据损坏'); val = lens[i - 1]; rep = 3 + bits(2); }
            else if (s === 17) rep = 3 + bits(3);
            else rep = 11 + bits(7);
            if (i + rep > hlit + hdist) throw new Error('inflate: 数据损坏');
            while (rep--) lens[i++] = val;
          }
        }
        lt = buildHuff(lens, 0, hlit); dt = buildHuff(lens, hlit, hdist);
      }
      for (;;) {
        let s = dec(lt);
        if (s < 256) { if (op >= out.length) grow(1); out[op++] = s; }
        else if (s === 256) break;
        else {
          s -= 257;
          if (s > 28) throw new Error('inflate: 数据损坏');
          const len = LBASE[s] + bits(LEXT[s]);
          const ds = dec(dt);
          if (ds > 29) throw new Error('inflate: 数据损坏');
          const dist = DBASE[ds] + bits(DEXT[ds]);
          if (dist > op) throw new Error('inflate: 数据损坏');
          if (op + len > out.length) grow(len);
          for (let k = 0; k < len; k++, op++) out[op] = out[op - dist];
        }
        if (pos > limit) throw new Error('inflate: 数据不完整');
      }
    } else throw new Error('inflate: 数据损坏');
    if (pos > limit) throw new Error('inflate: 数据不完整');
  }
  return op === out.length ? out : out.subarray(0, op);
}

// ---------------------------------------------------------------- LZO1X
function lzo1x(src, outLen) {
  const out = new Uint8Array(outLen);
  let ip = 0, op = 0, t, mpos, state = 0;
  function copyLit(n) { while (n--) out[op++] = src[ip++]; }
  function copyMatch(n) { while (n--) out[op++] = out[mpos++]; }
  t = src[ip];
  if (t > 17) {
    ip++; t -= 17;
    if (t < 4) { copyLit(t); state = 3; }       // -> match_next
    else { copyLit(t); state = 1; }              // -> first_literal_run
  }
  for (;;) {
    if (state === 0) {
      t = src[ip++];
      if (t >= 16) state = 2;
      else {
        if (t === 0) { while (src[ip] === 0) { t += 255; ip++; } t += 15 + src[ip++]; }
        copyLit(t + 3);
        state = 1;
      }
    }
    if (state === 1) {
      t = src[ip++];
      if (t >= 16) state = 2;
      else {
        mpos = op - 0x801 - (t >> 2) - (src[ip++] << 2);
        copyMatch(3);
        state = 4;
      }
    }
    for (;;) {
      if (state === 2) {
        if (t >= 64) {
          mpos = op - 1 - ((t >> 2) & 7) - (src[ip++] << 3);
          copyMatch((t >> 5) + 1);
        } else if (t >= 32) {
          t &= 31;
          if (t === 0) { while (src[ip] === 0) { t += 255; ip++; } t += 31 + src[ip++]; }
          mpos = op - 1 - ((src[ip] | (src[ip + 1] << 8)) >> 2); ip += 2;
          copyMatch(t + 2);
        } else if (t >= 16) {
          mpos = op - ((t & 8) << 11);
          t &= 7;
          if (t === 0) { while (src[ip] === 0) { t += 255; ip++; } t += 7 + src[ip++]; }
          mpos -= (src[ip] | (src[ip + 1] << 8)) >> 2; ip += 2;
          if (mpos === op) return op === out.length ? out : out.subarray(0, op);
          mpos -= 0x4000;
          copyMatch(t + 2);
        } else {
          mpos = op - 1 - (t >> 2) - (src[ip++] << 2);
          copyMatch(2);
        }
        state = 4;
      }
      if (state === 4) {            // match_done
        t = src[ip - 2] & 3;
        if (t === 0) { state = 0; break; }
        copyLit(t);
      }
      // match_next
      t = src[ip++];
      state = 2;
    }
  }
}

// ---------------------------------------------------------------- RIPEMD-128
const RL = [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15, 7,4,13,1,10,6,15,3,12,0,9,5,2,14,11,8,
            3,10,14,4,9,15,8,1,2,7,0,6,13,11,5,12, 1,9,11,10,0,8,12,4,13,3,7,15,14,5,6,2];
const RR = [5,14,7,0,9,2,11,4,13,6,15,8,1,10,3,12, 6,11,3,7,0,13,5,10,14,15,8,12,4,9,1,2,
            15,5,1,3,7,14,6,9,11,8,12,2,10,0,4,13, 8,6,4,1,3,11,15,0,5,12,2,13,9,7,10,14];
const SL = [11,14,15,12,5,8,7,9,11,13,14,15,6,7,9,8, 7,6,8,13,11,9,7,15,7,12,15,9,11,7,13,12,
            11,13,6,7,14,9,13,15,14,8,13,6,5,12,7,5, 11,12,14,15,14,15,9,8,9,14,5,6,8,6,5,12];
const SR = [8,9,9,11,13,15,15,5,7,7,8,11,14,14,12,6, 9,13,15,7,12,8,9,11,7,7,12,7,6,15,13,11,
            9,7,15,11,8,6,6,14,12,13,5,14,13,13,7,5, 15,5,8,11,14,14,6,14,6,9,12,9,12,5,15,8];
const KL = [0, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc], KR = [0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0];
function rmdF(j, x, y, z) {
  return j === 0 ? x ^ y ^ z : j === 1 ? (x & y) | (~x & z) : j === 2 ? (x | ~y) ^ z : (x & z) | (y & ~z);
}
function ripemd128(msg) {
  const n = msg.length, total = ((n + 8) >> 6 << 6) + 64;
  const m = new Uint8Array(total);
  m.set(msg); m[n] = 0x80;
  const dv = new DataView(m.buffer);
  dv.setUint32(total - 8, n * 8, true);
  let h0 = 0x67452301, h1 = 0xefcdab89 | 0, h2 = 0x98badcfe | 0, h3 = 0x10325476;
  const X = new Int32Array(16);
  for (let o = 0; o < total; o += 64) {
    for (let i = 0; i < 16; i++) X[i] = dv.getInt32(o + i * 4, true);
    let a = h0, b = h1, c = h2, d = h3, a2 = h0, b2 = h1, c2 = h2, d2 = h3, t, s;
    for (let i = 0; i < 64; i++) {
      const r = i >> 4;
      t = (a + rmdF(r, b, c, d) + X[RL[i]] + KL[r]) | 0; s = SL[i];
      t = (t << s) | (t >>> (32 - s)); a = d; d = c; c = b; b = t;
      t = (a2 + rmdF(3 - r, b2, c2, d2) + X[RR[i]] + KR[r]) | 0; s = SR[i];
      t = (t << s) | (t >>> (32 - s)); a2 = d2; d2 = c2; c2 = b2; b2 = t;
    }
    t = (h1 + c + d2) | 0; h1 = (h2 + d + a2) | 0; h2 = (h3 + a + b2) | 0; h3 = (h0 + b + c2) | 0; h0 = t;
  }
  const out = new Uint8Array(16), ov = new DataView(out.buffer);
  ov.setInt32(0, h0, true); ov.setInt32(4, h1, true); ov.setInt32(8, h2, true); ov.setInt32(12, h3, true);
  return out;
}

// ---------------------------------------------------------------- 工具
function u32(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
function u64(b, o) { return u32(b, o) * 4294967296 + u32(b, o + 4); }

function unescapeXml(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function decompressBlock(blk, decompSize) {
  const type = blk[0];
  const data = blk.subarray(8);
  if (type === 0) return data;
  if (type === 1) return lzo1x(data, decompSize);
  if (type === 2) return inflate(data, decompSize);
  throw new Error('不支持的压缩类型 ' + type);
}

const PUNCT = /[\s\-'’‘`.,·!?()\[\]\/_"«»:;]/g;
const SIMPLE = /^[a-z0-9]*$/;
/** 归一化：忽略大小写、重音符号、空格和标点，便于查词 */
function norm(s) {
  if (SIMPLE.test(s)) return s;
  const t = s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/œ/g, 'oe').replace(/æ/g, 'ae').replace(PUNCT, '');
  return t || s.toLowerCase();
}

// ---------------------------------------------------------------- 解析（导入时）
/**
 * reader: { size, read(offset, length) -> Promise<Uint8Array> }
 * 返回 { meta, index }，两者均可直接存入 IndexedDB。
 */
async function parseMdx(reader, onProgress) {
  const progress = onProgress || function () {};
  let b = await reader.read(0, 4);
  const hl = u32(b, 0);
  if (hl < 10 || hl > 4 * 1024 * 1024) throw new Error('不是有效的 MDX 文件');
  const hb = await reader.read(4, hl);
  const htxt = new TextDecoder('utf-16le').decode(hb);
  const attrs = {};
  htxt.replace(/(\w+)="([\s\S]*?)"/g, function (_, k, v) { attrs[k] = unescapeXml(v); return ''; });
  const ver = parseFloat(attrs.GeneratedByEngineVersion || '2.0');
  if (ver >= 3) throw new Error('暂不支持 MDX 3.0 格式');
  const v2 = ver >= 2;
  const W = v2 ? 8 : 4;
  const num = v2 ? u64 : u32;
  let e = (attrs.Encoding || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const encoding = e === 'UTF16' ? 'utf-16le' : (e === 'GBK' || e === 'GB2312' || e === 'GB18030') ? 'gb18030' : e === 'BIG5' ? 'big5' : 'utf-8';
  const wide = encoding === 'utf-16le';
  let enc = attrs.Encrypted || '0';
  enc = /^yes$/i.test(enc) ? 1 : /^no$/i.test(enc) ? 0 : (parseInt(enc, 10) || 0);
  if (enc & 1) throw new Error('该词典已加密（需要注册码），无法导入');

  let pos = 4 + hl + 4;
  // --- 关键词区头部
  b = await reader.read(pos, v2 ? 44 : 16);
  const nKeyBlocks = num(b, 0), nEntries = num(b, W);
  let kbiDecomp = 0, kbiSize, kbSize;
  if (v2) { kbiDecomp = num(b, 16); kbiSize = num(b, 24); kbSize = num(b, 32); pos += 44; }
  else { kbiSize = num(b, 8); kbSize = num(b, 12); pos += 16; }

  // --- 关键词块信息
  let kbi = await reader.read(pos, kbiSize);
  pos += kbiSize;
  if (v2) {
    if (kbi[0] !== 2) throw new Error('关键词索引格式异常');
    if (enc & 2) {
      const seed = new Uint8Array(8);
      seed.set(kbi.subarray(4, 8)); seed[4] = 0x95; seed[5] = 0x36;
      const key = ripemd128(seed);
      const d = kbi.slice(8);
      let prev = 0x36;
      for (let i = 0; i < d.length; i++) {
        const c = d[i];
        d[i] = (((c >> 4) | (c << 4)) & 0xff) ^ prev ^ (i & 0xff) ^ key[i & 15];
        prev = c;
      }
      kbi = inflate(d, kbiDecomp);
    } else kbi = inflate(kbi.subarray(8), kbiDecomp);
  }
  const kComp = [], kDecomp = [];
  for (let i = 0, p = 0; i < nKeyBlocks; i++) {
    p += W; // 本块词条数
    for (let k = 0; k < 2; k++) {
      let n;
      if (v2) { n = ((kbi[p] << 8) | kbi[p + 1]) + 1; p += 2; } else { n = kbi[p]; p += 1; }
      p += wide ? n * 2 : n;
    }
    kComp.push(num(kbi, p)); kDecomp.push(num(kbi, p + W)); p += 2 * W;
  }

  // --- 关键词块
  const keys = new Array(nEntries);
  const offs = new Float64Array(nEntries);
  const td = new TextDecoder(encoding);
  let cnt = 0;
  for (let i = 0; i < nKeyBlocks; i++) {
    const blk = decompressBlock(await reader.read(pos, kComp[i]), kDecomp[i]);
    pos += kComp[i];
    let p = 0;
    const n = blk.length;
    while (p < n && cnt < nEntries) {
      offs[cnt] = num(blk, p); p += W;
      let q = p;
      if (wide) { while (q + 1 < n && (blk[q] | blk[q + 1])) q += 2; }
      else { while (q < n && blk[q]) q++; }
      keys[cnt++] = td.decode(blk.subarray(p, q));
      p = q + (wide ? 2 : 1);
    }
    if ((i & 15) === 0) { progress(0.1 + 0.5 * (i / nKeyBlocks)); await tick(); }
  }
  if (cnt !== nEntries) { keys.length = cnt; }

  // --- 记录区
  b = await reader.read(pos, 4 * W);
  const nRecBlocks = num(b, 0), rbiSize = num(b, 2 * W);
  pos += 4 * W;
  b = await reader.read(pos, rbiSize);
  pos += rbiSize;
  const blkComp = new Uint32Array(nRecBlocks), blkDecomp = new Uint32Array(nRecBlocks);
  let totalRec = 0;
  for (let i = 0; i < nRecBlocks; i++) {
    blkComp[i] = num(b, i * 2 * W); blkDecomp[i] = num(b, i * 2 * W + W);
    totalRec += blkDecomp[i];
  }
  if (totalRec >= 4294967296) throw new Error('词典过大（超过 4GB），暂不支持');
  const recStart = pos;

  // --- 建立自己的排序索引
  progress(0.65); await tick();
  const n = cnt;
  const norms = new Array(n);
  for (let i = 0; i < n; i++) norms[i] = norm(keys[i]);
  const order = new Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort(function (x, y) {
    const a = norms[x], c = norms[y];
    return a < c ? -1 : a > c ? 1 : x - y;
  });
  progress(0.85); await tick();

  const sortedOffs = Float64Array.from(offs.subarray(0, n)).sort();
  function recEnd(off) { // 下一个更大的偏移
    let lo = 0, hi = n;
    while (lo < hi) { const m = (lo + hi) >> 1; if (sortedOffs[m] <= off) lo = m + 1; else hi = m; }
    return lo < n ? sortedOffs[lo] : totalRec;
  }
  const te = new TextEncoder();
  const parts = new Array(n);
  const keyPos = new Uint32Array(n + 1), recOff = new Uint32Array(n), recLen = new Uint32Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const j = order[i];
    const u = te.encode(keys[j]);
    parts[i] = u; keyPos[i] = total; total += u.length;
    recOff[i] = offs[j]; recLen[i] = recEnd(offs[j]) - offs[j];
  }
  keyPos[n] = total;
  const keysBuf = new Uint8Array(total);
  for (let i = 0; i < n; i++) keysBuf.set(parts[i], keyPos[i]);

  // --- 样式表（Compact 词典）
  let stylesheet = null;
  if (attrs.StyleSheet && attrs.StyleSheet.trim()) {
    const lines = attrs.StyleSheet.split(/\r?\n/);
    stylesheet = {};
    for (let i = 0; i + 2 < lines.length + 1; i += 3) {
      if (lines[i] === undefined || !lines[i].trim()) continue;
      stylesheet[lines[i].trim()] = [lines[i + 1] || '', lines[i + 2] || ''];
    }
  }
  progress(1);
  return {
    meta: {
      title: attrs.Title || '', description: attrs.Description || '', encoding, version: ver,
      entries: n, size: reader.size, recStart, blkComp, blkDecomp, stylesheet
    },
    index: { keysBuf, keyPos, recOff, recLen }
  };
}

function tick() { return new Promise(function (r) { setTimeout(r, 0); }); }

// ---------------------------------------------------------------- 运行时词典
class Dict {
  constructor(meta, index, reader) {
    this.meta = meta; this.ix = index; this.reader = reader;
    this.n = index.recOff.length;
    this.td8 = new TextDecoder('utf-8');
    this.td = new TextDecoder(meta.encoding);
    const nb = meta.blkComp.length;
    this.blkFile = new Float64Array(nb + 1);   // 各记录块在文件中的起点
    this.blkOff = new Float64Array(nb + 1);    // 各记录块在解压空间的起点
    let f = meta.recStart, o = 0;
    for (let i = 0; i < nb; i++) { this.blkFile[i] = f; this.blkOff[i] = o; f += meta.blkComp[i]; o += meta.blkDecomp[i]; }
    this.blkFile[nb] = f; this.blkOff[nb] = o;
    this.cache = new Map();
  }
  keyAt(i) { return this.td8.decode(this.ix.keysBuf.subarray(this.ix.keyPos[i], this.ix.keyPos[i + 1])); }
  lowerBound(nq) {
    let lo = 0, hi = this.n;
    while (lo < hi) { const m = (lo + hi) >> 1; if (norm(this.keyAt(m)) < nq) lo = m + 1; else hi = m; }
    return lo;
  }
  /** 前缀联想：返回 [{key, norm}] */
  prefix(query, limit) {
    const nq = norm(query), res = [];
    if (!nq) return res;
    for (let i = this.lowerBound(nq); i < this.n && res.length < limit; i++) {
      const k = this.keyAt(i).trim(), nk = norm(k);
      if (nk.lastIndexOf(nq, 0) !== 0) break;
      res.push({ key: k, norm: nk });
    }
    return res;
  }
  /** 查词：返回匹配词条的索引数组（优先精确匹配，否则忽略重音/标点匹配） */
  find(word) {
    const nq = norm(word), all = [], exact = [], lw = word.trim().toLowerCase();
    for (let i = this.lowerBound(nq); i < this.n && all.length < 40; i++) {
      const k = this.keyAt(i);
      if (norm(k) !== nq) break;
      all.push(i);
      if (k.trim().toLowerCase() === lw) exact.push(i);
    }
    return exact.length ? exact : all;
  }
  async block(bi) {
    let blk = this.cache.get(bi);
    if (blk) { this.cache.delete(bi); this.cache.set(bi, blk); return blk; }
    const raw = await this.reader.read(this.blkFile[bi], this.meta.blkComp[bi]);
    blk = decompressBlock(raw, this.meta.blkDecomp[bi]);
    this.cache.set(bi, blk);
    if (this.cache.size > 3) this.cache.delete(this.cache.keys().next().value);
    return blk;
  }
  /** 读取第 i 个词条的释义（HTML 字符串） */
  async record(i) {
    const off = this.ix.recOff[i], len = this.ix.recLen[i];
    let lo = 0, hi = this.meta.blkComp.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.blkOff[m] <= off) lo = m; else hi = m - 1; }
    const blk = await this.block(lo);
    const s = off - this.blkOff[lo];
    let txt = this.td.decode(blk.subarray(s, Math.min(s + len, blk.length)));
    txt = txt.replace(/[\0\s]+$/, '');
    const ss = this.meta.stylesheet;
    if (ss && txt.indexOf('`') >= 0) {
      const parts = txt.split(/`(\d+)`/);
      let r = parts[0];
      for (let k = 1; k < parts.length; k += 2) {
        const st = ss[parts[k]] || ['', ''], p = parts[k + 1] || '';
        r += st[0] + p.replace(/\s+$/, '') + st[1];
      }
      txt = r;
    }
    return txt;
  }
}

root.MDX = { parseMdx, Dict, norm, inflate, lzo1x, ripemd128 };
})(typeof self !== 'undefined' ? self : globalThis);
