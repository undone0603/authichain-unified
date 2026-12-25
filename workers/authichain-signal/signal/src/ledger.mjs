import fs from '../../src/runtime/fs.mjs';
import crypto from 'node:crypto';
import { canonical } from './canonical.mjs';

export function genesisHash() {
  return '0'.repeat(64);
}

export function hashBody(body) {
  return crypto.createHash('sha256').update(canonical(body)).digest('hex');
}

export function verifyLines(lines) {
  let prev = genesisHash();
  let count = 0;
  for (const raw of lines) {
    const trimmed = String(raw).trim();
    if (!trimmed) continue;
    let row;
    try {
      row = JSON.parse(trimmed);
    } catch {
      return { valid: false, count, brokenAt: count + 1, reason: 'invalid json', head: prev };
    }
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      return { valid: false, count, brokenAt: count + 1, reason: 'row is not an object', head: prev };
    }
    const { receiptHash, ...rest } = row;
    const seq = rest.seq ?? count + 1;
    if (rest.prevHash !== prev) {
      return { valid: false, count, brokenAt: seq, reason: 'prev hash mismatch', head: prev };
    }
    const expected = hashBody(rest);
    if (expected !== receiptHash) {
      return { valid: false, count, brokenAt: seq, reason: 'receipt hash mismatch', head: prev };
    }
    prev = receiptHash;
    count += 1;
  }
  return { valid: true, count, head: prev };
}

// Same result as buf.toString('utf8').split('\n'), without first building one
// string for the whole file: V8 caps a string at ~512 MB, and 1M PAYMENT
// receipts (~640 B each) is ~644 MB, which made readChain throw
// ERR_STRING_TOO_LONG at boot (measured Dec 11 2026, throughput fix #2).
export function bufferLines(buf) {
  const lines = [];
  let start = 0;
  for (;;) {
    const nl = buf.indexOf(10, start);
    if (nl === -1) {
      lines.push(buf.toString('utf8', start));
      return lines;
    }
    lines.push(buf.toString('utf8', start, nl));
    start = nl + 1;
  }
}

export function readChain(file) {
  if (!fs.existsSync(file)) return { valid: true, count: 0, head: genesisHash(), rows: [] };
  const lines = bufferLines(fs.readFileSync(file));
  const result = verifyLines(lines);
  const rows = [];
  if (result.valid) {
    for (const raw of lines) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      rows.push(JSON.parse(trimmed));
    }
  }
  return { ...result, rows };
}

// Appends one receipt. Caller must pass prevHash equal to the current head.
export function appendReceipt(file, body) {
  const receiptHash = hashBody(body);
  fs.appendFileSync(file, `${canonical({ ...body, receiptHash })}\n`, 'utf8');
  return receiptHash;
}
