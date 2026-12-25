// Keccak-256 (the Ethereum variant: original Keccak padding 0x01, not SHA3's
// 0x06). Pure JS on 32-bit lanes, no dependency. node:crypto on Workers
// (BoringSSL) has no `keccak-256` digest, so pass-proof.mjs uses this one on
// every runtime. Returns a Buffer like createHash(...).digest() did.

const RC = [
  [0x00000001, 0x00000000], [0x00008082, 0x00000000], [0x0000808a, 0x80000000], [0x80008000, 0x80000000],
  [0x0000808b, 0x00000000], [0x80000001, 0x00000000], [0x80008081, 0x80000000], [0x00008009, 0x80000000],
  [0x0000008a, 0x00000000], [0x00000088, 0x00000000], [0x80008009, 0x00000000], [0x8000000a, 0x00000000],
  [0x8000808b, 0x00000000], [0x0000008b, 0x80000000], [0x00008089, 0x80000000], [0x00008003, 0x80000000],
  [0x00008002, 0x80000000], [0x00000080, 0x80000000], [0x0000800a, 0x00000000], [0x8000000a, 0x80000000],
  [0x80008081, 0x80000000], [0x00008080, 0x80000000], [0x80000001, 0x00000000], [0x80008008, 0x80000000],
];
// Rotation offsets r[x + 5y] and pi destination for each lane.
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];

function rotl(lo, hi, n) {
  if (n === 0) return [lo, hi];
  if (n === 32) return [hi, lo];
  if (n > 32) { [lo, hi] = [hi, lo]; n -= 32; }
  return [((lo << n) | (hi >>> (32 - n))) >>> 0, ((hi << n) | (lo >>> (32 - n))) >>> 0];
}

function keccakF(s) {
  // s: Uint32Array(50), lane i = (s[2i] low, s[2i+1] high)
  const c = new Uint32Array(10);
  const b = new Uint32Array(50);
  for (let round = 0; round < 24; round += 1) {
    for (let x = 0; x < 5; x += 1) {
      c[2 * x] = s[2 * x] ^ s[2 * x + 10] ^ s[2 * x + 20] ^ s[2 * x + 30] ^ s[2 * x + 40];
      c[2 * x + 1] = s[2 * x + 1] ^ s[2 * x + 11] ^ s[2 * x + 21] ^ s[2 * x + 31] ^ s[2 * x + 41];
    }
    for (let x = 0; x < 5; x += 1) {
      const x1 = (x + 1) % 5;
      const x4 = (x + 4) % 5;
      const [rlo, rhi] = rotl(c[2 * x1], c[2 * x1 + 1], 1);
      const dlo = c[2 * x4] ^ rlo;
      const dhi = c[2 * x4 + 1] ^ rhi;
      for (let y = 0; y < 25; y += 5) {
        s[2 * (x + y)] ^= dlo;
        s[2 * (x + y) + 1] ^= dhi;
      }
    }
    // rho + pi: B[y, 2x+3y] = rot(A[x, y], r[x, y])
    for (let x = 0; x < 5; x += 1) {
      for (let y = 0; y < 5; y += 1) {
        const i = x + 5 * y;
        const j = y + 5 * ((2 * x + 3 * y) % 5);
        const [lo, hi] = rotl(s[2 * i], s[2 * i + 1], ROT[i]);
        b[2 * j] = lo;
        b[2 * j + 1] = hi;
      }
    }
    // chi
    for (let y = 0; y < 25; y += 5) {
      for (let x = 0; x < 5; x += 1) {
        const i = y + x;
        const i1 = y + ((x + 1) % 5);
        const i2 = y + ((x + 2) % 5);
        s[2 * i] = b[2 * i] ^ (~b[2 * i1] & b[2 * i2]);
        s[2 * i + 1] = b[2 * i + 1] ^ (~b[2 * i1 + 1] & b[2 * i2 + 1]);
      }
    }
    // iota
    s[0] ^= RC[round][0];
    s[1] ^= RC[round][1];
  }
}

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  throw new TypeError('keccak256: data must be a string, Buffer, or Uint8Array');
}

export function keccak256(data) {
  const input = toBytes(data);
  const rate = 136;
  const blocks = Math.floor(input.length / rate) + 1;
  const padded = new Uint8Array(blocks * rate);
  padded.set(input);
  padded[input.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const s = new Uint32Array(50);
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 4; i += 1) {
      const k = off + 4 * i;
      s[i] ^= (padded[k] | (padded[k + 1] << 8) | (padded[k + 2] << 16) | (padded[k + 3] << 24)) >>> 0;
    }
    keccakF(s);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i += 1) {
    out[4 * i] = s[i] & 0xff;
    out[4 * i + 1] = (s[i] >>> 8) & 0xff;
    out[4 * i + 2] = (s[i] >>> 16) & 0xff;
    out[4 * i + 3] = (s[i] >>> 24) & 0xff;
  }
  return Buffer.from(out);
}
