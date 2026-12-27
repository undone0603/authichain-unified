// node:crypto stand-in for signal/src/x402.mjs. Everything is the real
// node:crypto, except sign(): on Workers, node:crypto.sign() cannot sign with
// an EC (P-256) private key, which the Coinbase CDP facilitator JWT uses when
// the CDP secret is an ECDSA PEM (ES256). In that one case sign() falls back
// to the pure-JS ECDSA P-256 below (deterministic k, RFC 6979), producing the
// same IEEE-P1363 r||s signature the upstream code asks for. Ed25519 CDP keys
// and every other call never reach the fallback. Under Node the real sign()
// always succeeds, so nothing changes there.
import real from 'node:crypto';

const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const GX = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n;
const GY = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n;

const mod = (a, m = P) => { const r = a % m; return r >= 0n ? r : r + m; };

function inv(a, m = P) {
  let [lo, hi] = [mod(a, m), m];
  let [x0, x1] = [1n, 0n];
  while (lo > 1n) {
    const q = hi / lo;
    [lo, hi] = [hi - q * lo, lo];
    [x0, x1] = [x1 - q * x0, x0];
  }
  return mod(x0, m);
}

// Jacobian points [X, Y, Z]; Z = 0 is infinity. a = -3.
function dbl([X, Y, Z]) {
  if (Z === 0n || Y === 0n) return [0n, 1n, 0n];
  const delta = mod(Z * Z);
  const gamma = mod(Y * Y);
  const beta = mod(X * gamma);
  const alpha = mod(3n * (X - delta) * (X + delta));
  const X3 = mod(alpha * alpha - 8n * beta);
  const Z3 = mod((Y + Z) ** 2n - gamma - delta);
  const Y3 = mod(alpha * (4n * beta - X3) - 8n * gamma * gamma);
  return [X3, Y3, Z3];
}

function add(p1, p2) {
  const [X1, Y1, Z1] = p1;
  const [X2, Y2, Z2] = p2;
  if (Z1 === 0n) return p2;
  if (Z2 === 0n) return p1;
  const Z1Z1 = mod(Z1 * Z1);
  const Z2Z2 = mod(Z2 * Z2);
  const U1 = mod(X1 * Z2Z2);
  const U2 = mod(X2 * Z1Z1);
  const S1 = mod(Y1 * Z2 * Z2Z2);
  const S2 = mod(Y2 * Z1 * Z1Z1);
  if (U1 === U2) return S1 === S2 ? dbl(p1) : [0n, 1n, 0n];
  const H = mod(U2 - U1);
  const I = mod(4n * H * H);
  const J = mod(H * I);
  const r = mod(2n * (S2 - S1));
  const V = mod(U1 * I);
  const X3 = mod(r * r - J - 2n * V);
  const Y3 = mod(r * (V - X3) - 2n * S1 * J);
  const Z3 = mod(((Z1 + Z2) ** 2n - Z1Z1 - Z2Z2) * H);
  return [X3, Y3, Z3];
}

function mulG(k) {
  let acc = [0n, 1n, 0n];
  let base = [GX, GY, 1n];
  let e = k;
  while (e > 0n) {
    if (e & 1n) acc = add(acc, base);
    base = dbl(base);
    e >>= 1n;
  }
  const zi = inv(acc[2]);
  return [mod(acc[0] * zi * zi), mod(acc[1] * zi * zi * zi)];
}

const toBig = (buf) => BigInt(`0x${Buffer.from(buf).toString('hex') || '0'}`);
const to32 = (n) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex');
const hmac = (key, ...parts) => {
  const h = real.createHmac('sha256', key);
  for (const p of parts) h.update(p);
  return h.digest();
};

/** ECDSA P-256 / SHA-256 signature as r||s (IEEE P1363), RFC 6979 nonce. */
export function signP256(message, d) {
  const h1 = real.createHash('sha256').update(message).digest();
  const e = mod(toBig(h1), N);
  const x = to32(d);
  const h = to32(e);
  let V = Buffer.alloc(32, 1);
  let K = Buffer.alloc(32, 0);
  K = hmac(K, V, Buffer.from([0]), x, h);
  V = hmac(K, V);
  K = hmac(K, V, Buffer.from([1]), x, h);
  V = hmac(K, V);
  for (;;) {
    V = hmac(K, V);
    const k = toBig(V);
    if (k > 0n && k < N) {
      const [rx] = mulG(k);
      const r = mod(rx, N);
      if (r !== 0n) {
        const s = mod(inv(k, N) * (e + r * d), N);
        if (s !== 0n) return Buffer.concat([to32(r), to32(s)]);
      }
    }
    K = hmac(K, V, Buffer.from([0]));
    V = hmac(K, V);
  }
}

function ecScalar(keyLike) {
  const key = keyLike && typeof keyLike === 'object' && 'key' in keyLike && !('asymmetricKeyType' in keyLike) ? keyLike.key : keyLike;
  const ko = key && typeof key === 'object' && 'asymmetricKeyType' in key ? key : real.createPrivateKey(key);
  if (ko.asymmetricKeyType !== 'ec') return null;
  const jwk = ko.export({ format: 'jwk' });
  if (jwk.crv !== 'P-256' || !jwk.d) return null;
  return toBig(Buffer.from(jwk.d, 'base64url'));
}

export function sign(algorithm, data, key) {
  try {
    return real.sign(algorithm, data, key);
  } catch (error) {
    const alg = String(algorithm || '').toLowerCase().replace(/-/g, '');
    const p1363 = key && typeof key === 'object' && key.dsaEncoding === 'ieee-p1363';
    if (alg !== 'sha256' || !p1363) throw error;
    const d = ecScalar(key);
    if (d === null) throw error;
    return signP256(Buffer.from(data), d);
  }
}

const wrapped = Object.create(real);
wrapped.sign = sign;
export default wrapped;
