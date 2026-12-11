/**
 * EIP-191 (`personal_sign`, version 0x45) address recovery for the paid
 * x402 receipt endpoint (CD-23). Verification only: this file never holds or
 * creates a private key.
 *
 * hash = keccak256("\x19Ethereum Signed Message:\n" + len(message) + message)
 * signature = r (32) || s (32) || v (1), v in {27, 28} or {0, 1}.
 * High-s signatures are refused (EIP-2), so one message has one valid form.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";

const enc = new TextEncoder();

export const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const SIGNATURE_RE = /^0x[0-9a-fA-F]{130}$/;

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let s = "0x";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

/** keccak256 of UTF-8 text, 0x-prefixed lowercase hex. */
export function keccak256Text(text: string): string {
  return bytesToHex(keccak_256(enc.encode(text)));
}

/** EIP-191 personal_sign digest of a UTF-8 message. */
export function personalMessageHash(message: string): Uint8Array {
  const body = enc.encode(message);
  const prefix = enc.encode(`\x19Ethereum Signed Message:\n${body.length}`);
  const joined = new Uint8Array(prefix.length + body.length);
  joined.set(prefix, 0);
  joined.set(body, prefix.length);
  return keccak_256(joined);
}

/** Address (lowercase) of an uncompressed 65-byte secp256k1 public key. */
export function addressFromPublicKey(uncompressed: Uint8Array): string {
  if (uncompressed.length !== 65 || uncompressed[0] !== 4) {
    throw new Error("expected uncompressed secp256k1 public key");
  }
  const digest = keccak_256(uncompressed.slice(1));
  return bytesToHex(digest.slice(12));
}

const HALF_N = secp256k1.Point.CURVE().n >> 1n;

/**
 * Recover the signer of a personal_sign signature. Returns the lowercase
 * address, or null for any malformed, high-s or unrecoverable signature.
 */
export function recoverPersonalSignAddress(
  message: string,
  signature: string
): string | null {
  if (typeof message !== "string" || typeof signature !== "string") return null;
  if (!SIGNATURE_RE.test(signature)) return null;
  try {
    const raw = hexToBytes(signature);
    const r = BigInt(bytesToHex(raw.slice(0, 32)));
    const s = BigInt(bytesToHex(raw.slice(32, 64)));
    let v = raw[64];
    if (v >= 27) v -= 27;
    if (v !== 0 && v !== 1) return null;
    if (r === 0n || s === 0n || s > HALF_N) return null;
    const sig = new secp256k1.Signature(r, s, v);
    const point = sig.recoverPublicKey(personalMessageHash(message));
    return addressFromPublicKey(point.toBytes(false));
  } catch {
    return null;
  }
}

/** True when `signature` over `message` recovers exactly `address`. */
export function isPersonalSignBy(
  message: string,
  signature: string,
  address: string
): boolean {
  if (!EVM_ADDRESS_RE.test(address)) return false;
  const recovered = recoverPersonalSignAddress(message, signature);
  return recovered !== null && recovered === address.toLowerCase();
}
