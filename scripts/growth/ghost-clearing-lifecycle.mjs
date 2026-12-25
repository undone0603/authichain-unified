// Isolated local HTTP lifecycle lab. Synthetic records only: no chain, wallet, funds, or production APIs.
import { createHash, createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import { createServer } from 'node:http';
import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync,
  renameSync, writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

const digest = value => createHash('sha256').update(value).digest('hex');
const validId = value => typeof value === 'string' && /^[A-Za-z0-9:_-]{1,128}$/.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
const send = (res, status, value) => {
  if (res.destroyed) return;
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
};

export function ghostKeyFingerprint(pem) {
  return digest(createPublicKey(pem).export({ format: 'der', type: 'spki' }));
}

function canonicalRequest(method, path, body, nonce, expiresAt) {
  return [
    'authichain-ghost-clearing-lab-v1',
    method,
    path,
    digest(JSON.stringify(body ?? null)),
    nonce,
    String(expiresAt),
  ].join('\n');
}

export function signGhostRequest({
  method, path, body = null, privateKey, publicKeyPem, nonce, expiresAt = Date.now() + 30000,
}) {
  const requestNonce = nonce ?? randomBytes(16).toString('hex');
  const message = canonicalRequest(method, path, body, requestNonce, expiresAt);
  return {
    'content-type': 'application/json',
    'x-agent-key': Buffer.from(publicKeyPem).toString('base64url'),
    'x-nonce': requestNonce,
    'x-exp': String(expiresAt),
    'x-signature': sign(null, Buffer.from(message), privateKey).toString('base64url'),
  };
}

// Atomic local JSON persistence for this test lab; not a production database or
// a multi-process locking implementation. All writes are synchronous so one
// Node event loop cannot interleave read/modify/write operations.
export class JsonFileLedger {
  constructor(filePath) {
    this.filePath = filePath;
    mkdirSync(dirname(filePath), { recursive: true });
    this.state = existsSync(filePath)
      ? JSON.parse(readFileSync(filePath, 'utf8'))
      : { records: {}, nonces: {} };
    if (!this.state || typeof this.state !== 'object' ||
        !this.state.records || !this.state.nonces) throw Error('invalid_ledger_file');
    if (!existsSync(filePath)) this.persist();
  }

  persist() {
    const temporary = this.filePath + '.' + process.pid + '.' + randomBytes(8).toString('hex') + '.tmp';
    const fd = openSync(temporary, 'wx', 0o600);
    try {
      writeFileSync(fd, JSON.stringify(this.state));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, this.filePath);
    const directoryFd = openSync(dirname(this.filePath), 'r');
    try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
  }

  getRecord(id) {
    if (!Object.hasOwn(this.state.records, id)) return null;
    const value = this.state.records[id];
    return value ? structuredClone(value) : null;
  }

  setRecord(id, value) {
    const hadPrevious = Object.hasOwn(this.state.records, id);
    const previous = hadPrevious ? this.state.records[id] : undefined;
    this.state.records[id] = structuredClone(value);
    try {
      this.persist();
    } catch (error) {
      if (hadPrevious) this.state.records[id] = previous;
      else delete this.state.records[id];
      throw error;
    }
  }

  consumeNonce(fingerprint, nonce, expiresAt, now) {
    for (const [key, expiry] of Object.entries(this.state.nonces)) {
      if (!Number.isSafeInteger(expiry) || expiry < now) delete this.state.nonces[key];
    }
    const key = fingerprint + ':' + nonce;
    if (Object.hasOwn(this.state.nonces, key)) {
      this.persist();
      return false;
    }
    this.state.nonces[key] = expiresAt;
    this.persist();
    return true;
  }
}

async function readJson(req, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Error('body_too_large');
    chunks.push(chunk);
  }
  if (size === 0) return null;
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('invalid_body');
  return parsed;
}

export function createGhostClearingServer({
  ledger,
  buyerPublicKey,
  receiptPrivateKey,
  receiptKid,
  revokedKeyFingerprints = [],
  now = Date.now,
  nonceTtlMs = 30000,
  maxBodyBytes = 4096,
} = {}) {
  if (!ledger || typeof ledger.getRecord !== 'function' ||
      typeof ledger.setRecord !== 'function' || typeof ledger.consumeNonce !== 'function') {
    throw Error('ledger_adapter_required');
  }
  if (!buyerPublicKey || !receiptPrivateKey || !validId(receiptKid) ||
      typeof now !== 'function' || !Number.isSafeInteger(nonceTtlMs) || nonceTtlMs < 1000 || nonceTtlMs > 60000 ||
      !Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1 || maxBodyBytes > 1048576) {
    throw Error('pinned_buyer_and_receipt_keys_required');
  }
  const buyerFingerprint = ghostKeyFingerprint(buyerPublicKey);
  const revoked = new Set(revokedKeyFingerprints);
  const counters = {
    provider_simulations: 0,
    fee_simulations: 0,
    executions: 0,
    recovery_reads: 0,
    acknowledgements: 0,
  };

  function authenticate(req, path, body) {
    const encodedKey = String(req.headers['x-agent-key'] || '');
    let pem;
    let fingerprint;
    try {
      pem = Buffer.from(encodedKey, 'base64url').toString('utf8');
      fingerprint = ghostKeyFingerprint(pem);
    } catch {
      throw Error('bad_agent_key');
    }
    if (revoked.has(fingerprint)) throw Error('revoked_agent_key');
    if (fingerprint !== buyerFingerprint) throw Error('wrong_buyer');

    const nonce = String(req.headers['x-nonce'] || '');
    const expiresAt = Number(req.headers['x-exp']);
    const currentTime = now();
    if (!/^[0-9a-f]{32}$/.test(nonce) || !Number.isSafeInteger(expiresAt) ||
        expiresAt < currentTime || expiresAt > currentTime + nonceTtlMs) {
      throw Error('auth_expired_or_invalid');
    }
    const signature = String(req.headers['x-signature'] || '');
    const message = canonicalRequest(req.method, path, body, nonce, expiresAt);
    let valid = false;
    try {
      valid = verify(null, Buffer.from(message), createPublicKey(pem), Buffer.from(signature, 'base64url'));
    } catch {
      valid = false;
    }
    if (!valid) throw Error('bad_signature');
    if (!ledger.consumeNonce(fingerprint, nonce, expiresAt, currentTime)) throw Error('replayed_nonce');
  }

  const server = createServer(async (req, res) => {
    let path = '/';
    try {
      const parsedUrl = new URL(req.url, 'http://127.0.0.1');
      path = parsedUrl.pathname;
      if (parsedUrl.search || parsedUrl.hash) throw Error('query_not_supported');
      const body = req.method === 'POST' ? await readJson(req, maxBodyBytes) : null;
      if (req.method !== 'GET' && req.method !== 'POST') throw Error('method_not_supported');
      authenticate(req, path, body);

      if (req.method === 'POST' && path === '/intent') {
        const id = body?.tx_ref;
        if (!validId(id)) throw Error('invalid_tx_ref');
        if (ledger.getRecord(id)) throw Error('duplicate_intent');
        if (body.amount_atomic !== undefined && !/^[1-9][0-9]*$/.test(String(body.amount_atomic))) {
          throw Error('invalid_amount_atomic');
        }
        const record = {
          tx_ref: id,
          state: 'QUOTED',
          amount_atomic: String(body.amount_atomic ?? '0'),
          created_at: now(),
        };
        ledger.setRecord(id, record);
        return send(res, 200, { ...record, network: 'synthetic-local-only', no_funds: true });
      }

      const recoveryMatch = /^\/recover\/([A-Za-z0-9:_-]{1,128})$/.exec(path);
      const id = recoveryMatch?.[1] ?? body?.tx_ref;
      if (!validId(id)) throw Error('missing_intent');
      const row = ledger.getRecord(id);
      if (!row) throw Error('missing_intent');

      if (req.method === 'POST' && path === '/settle') {
        if (row.state !== 'QUOTED') throw Error('duplicate_payment_denied');
        row.state = 'SIMULATED_SETTLED';
        ledger.setRecord(id, row);
        counters.provider_simulations += 1;
        counters.fee_simulations += 1;
        return send(res, 200, { state: row.state, real_chain_transfers: 0 });
      }

      if (req.method === 'POST' && path === '/execute') {
        if (row.state !== 'SIMULATED_SETTLED') throw Error('duplicate_execution_denied');
        row.result = { operation: 'synthetic_safe_preflight', verdict: 'ALLOW', tx_ref: id };
        row.result_sha256 = digest(JSON.stringify(row.result));
        row.state = 'RESULT_PERSISTED';
        ledger.setRecord(id, row);
        counters.executions += 1;
        // Persist first, then intentionally simulate a dropped client connection.
        req.socket.destroy();
        return;
      }

      if (req.method === 'GET' && recoveryMatch) {
        counters.recovery_reads += 1;
        const delivered = row.state === 'SETTLED_AND_DELIVERED';
        let signedReceipt = null;
        if (delivered) {
          const record = {
            tx_ref: id,
            state: row.state,
            result_sha256: row.result_sha256,
            receipt_kid: receiptKid,
            real_chain_transfers: 0,
          };
          const payload = Buffer.from(JSON.stringify(record));
          signedReceipt = {
            algorithm: 'Ed25519',
            kid: receiptKid,
            payload: payload.toString('base64url'),
            signature: sign(null, payload, receiptPrivateKey).toString('base64url'),
          };
        }
        return send(res, 200, {
          state: row.state,
          result: row.result ?? null,
          result_sha256: row.result_sha256 ?? null,
          buyer_acknowledged: delivered,
          signed_receipt: signedReceipt,
          no_new_payment: true,
        });
      }

      if (req.method === 'POST' && path === '/ack') {
        if (row.state !== 'RESULT_PERSISTED' || body?.result_sha256 !== row.result_sha256) {
          throw Error('bad_ack');
        }
        row.state = 'SETTLED_AND_DELIVERED';
        row.acknowledged_at = now();
        ledger.setRecord(id, row);
        counters.acknowledgements += 1;
        return send(res, 200, { state: row.state });
      }
      throw Error('unknown_operation');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'request_failed';
      const status = message === 'wrong_buyer' || message === 'revoked_agent_key' ||
        message === 'bad_agent_key' ? 403 : message.startsWith('auth_') || message === 'bad_signature' ? 401 : 409;
      send(res, status, { ok: false, error: message });
    }
  });
  server.labCounters = counters;
  return server;
}
