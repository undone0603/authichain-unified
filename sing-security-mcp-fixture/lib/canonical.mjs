// Canonical JSON and SHA-256 helpers for the synthetic MCP evidence fixture.
//
// canonicalize() follows the RFC 8785 (JCS) rules for the value types this
// package produces: object keys sorted by UTF-16 code units, no whitespace,
// ECMAScript number and string serialization. It has not been run against an
// external JCS conformance suite (see LIMITATIONS.md, L-07).
import { createHash } from 'node:crypto';

export function canonicalize(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('non-finite number cannot be canonicalized');
    return JSON.stringify(value);
  }
  if (t === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  if (t === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalize(value[k])).join(',') + '}';
  }
  throw new TypeError(`unsupported type: ${t}`);
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function canonicalSha256(value) {
  return sha256Hex(Buffer.from(canonicalize(value), 'utf8'));
}
