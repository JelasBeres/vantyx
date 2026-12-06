// Animated-QR frames "VX1/<i>/<n>/<crc32 hex>/<base32>", the same format as vantyx-core's qr module.
const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const CHUNK = 480;

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(b) {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function b32encode(b) {
  let out = "", bits = 0, v = 0;
  for (const x of b) {
    v = (v << 8) | x;
    bits += 8;
    while (bits >= 5) {
      out += ALPHA[(v >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHA[(v << (5 - bits)) & 31];
  return out;
}

export function b32decode(s) {
  const out = [];
  let bits = 0, v = 0;
  for (const ch of s) {
    const i = ALPHA.indexOf(ch);
    if (i < 0) throw new Error("bad base32");
    v = (v << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((v >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

export function frames(payload) {
  const bytes = typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
  const crc = crc32(bytes).toString(16).padStart(8, "0").toUpperCase();
  const body = b32encode(bytes);
  const parts = [];
  for (let i = 0; i < body.length; i += CHUNK) parts.push(body.slice(i, i + CHUNK));
  return parts.map((p, i) => `VX1/${i + 1}/${parts.length}/${crc}/${p}`);
}

export class Joiner {
  constructor() { this.n = 0; this.crc = ""; this.got = []; }
  push(frame) {
    const f = frame.trim().split("/");
    if (f.length !== 5 || f[0] !== "VX1") throw new Error("not a Vantyx frame");
    const i = +f[1], n = +f[2];
    if (!(i >= 1 && i <= n)) throw new Error("bad frame number");
    const crc = f[3].toUpperCase();
    if (n !== this.n || crc !== this.crc) { this.n = n; this.crc = crc; this.got = new Array(n).fill(null); }
    this.got[i - 1] = f[4];
    if (this.got.every(Boolean)) {
      const data = b32decode(this.got.join(""));
      if (crc32(data).toString(16).padStart(8, "0").toUpperCase() !== this.crc) throw new Error("frames are from different payloads");
      return data;
    }
    return null;
  }
  progress() { return [this.got.filter(Boolean).length, this.n]; }
}
