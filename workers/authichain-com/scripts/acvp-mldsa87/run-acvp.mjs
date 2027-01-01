// Self-test of @noble/post-quantum ml_dsa87 against NIST ACVP-Server ML-DSA (FIPS 204) vectors.
// This is NOT a CAVP validation. It replays public NIST sample vectors locally.
import { readFileSync, writeFileSync } from 'node:fs';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { getMessagePrehash } from '@noble/post-quantum/utils.js';
import { sha224, sha256, sha384, sha512, sha512_224, sha512_256 } from '@noble/hashes/sha2.js';
import { sha3_224, sha3_256, sha3_384, sha3_512, shake128_32, shake256_64 } from '@noble/hashes/sha3.js';

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
// Resolve the installed package's own package.json (subpath is not exported), walking up from its entry.
const pkgVer = (n, entry) => {
  let d = dirname(fileURLToPath(import.meta.resolve(`${n}/${entry}`)));
  while (!existsSync(join(d, 'package.json')) || JSON.parse(readFileSync(join(d, 'package.json'), 'utf8')).name !== n) d = dirname(d);
  return JSON.parse(readFileSync(join(d, 'package.json'), 'utf8')).version;
};
const PQ_VERSION = pkgVer('@noble/post-quantum', 'ml-dsa.js');
const HASHES_VERSION = pkgVer('@noble/hashes', 'sha2.js');
const DIR = process.env.ACVP_DIR || new URL('./acvp-server/gen-val/json-files/', import.meta.url).pathname;
const PSET = 'ML-DSA-87';

const HASH = {
  'SHA2-224': sha224, 'SHA2-256': sha256, 'SHA2-384': sha384, 'SHA2-512': sha512,
  'SHA2-512/224': sha512_224, 'SHA2-512/256': sha512_256,
  'SHA3-224': sha3_224, 'SHA3-256': sha3_256, 'SHA3-384': sha3_384, 'SHA3-512': sha3_512,
  // FIPS 204 Sec. 5.4: SHAKE128 with 256-bit output, SHAKE256 with 512-bit output
  'SHAKE-128': shake128_32, 'SHAKE-256': shake256_64,
};

const hex = (h) => Uint8Array.from(Buffer.from(h ?? '', 'hex'));
const eq = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
const load = (alg, f) => JSON.parse(readFileSync(`${DIR}ML-DSA-${alg}-FIPS204/${f}`, 'utf8'));

const results = []; // {mode, tgId, tcId, status: pass|fail|skip, path, detail}
const rec = (r) => results.push(r);

function groupLabel(g) {
  const parts = [];
  if (g.deterministic !== undefined) parts.push(g.deterministic ? 'deterministic' : 'hedged');
  if (g.signatureInterface) parts.push(g.signatureInterface);
  if (g.preHash && g.preHash !== 'none') parts.push(g.preHash);
  if (g.externalMu) parts.push('externalMu');
  return parts.join('/');
}

// ---------------- keyGen ----------------
{
  const ip = load('keyGen', 'internalProjection.json');
  for (const g of ip.testGroups.filter((g) => g.parameterSet === PSET)) {
    for (const t of g.tests) {
      const base = { mode: 'keyGen', group: 'AFT', tgId: g.tgId, tcId: t.tcId, path: 'ml_dsa87.keygen(seed)' };
      try {
        const { publicKey, secretKey } = ml_dsa87.keygen(hex(t.seed));
        const okPk = eq(publicKey, hex(t.pk));
        const okSk = eq(secretKey, hex(t.sk));
        rec({ ...base, status: okPk && okSk ? 'pass' : 'fail', detail: okPk && okSk ? '' : `pk ${okPk} sk ${okSk}` });
      } catch (e) {
        rec({ ...base, status: 'fail', detail: 'threw: ' + e.message });
      }
    }
  }
}

// Build a signing/verifying closure per group. Returns {sign, verify, path} or {skip: reason}.
function apiFor(g, t) {
  const ctx = hex(t.context);
  if (g.signatureInterface === 'internal') {
    if (g.externalMu) {
      return {
        path: 'ml_dsa87.internal.sign/verify(mu, ..., {externalMu:true})',
        input: hex(t.mu),
        sign: (m, sk, ee) => ml_dsa87.internal.sign(m, sk, { externalMu: true, extraEntropy: ee }),
        verify: (s, m, pk) => ml_dsa87.internal.verify(s, m, pk, { externalMu: true }),
      };
    }
    return {
      path: "ml_dsa87.internal.sign/verify(M')",
      input: hex(t.message),
      sign: (m, sk, ee) => ml_dsa87.internal.sign(m, sk, { extraEntropy: ee }),
      verify: (s, m, pk) => ml_dsa87.internal.verify(s, m, pk),
    };
  }
  // external interface
  if (g.preHash === 'pure') {
    return {
      path: 'ml_dsa87.sign/verify(msg, ..., {context})',
      input: hex(t.message),
      sign: (m, sk, ee) => ml_dsa87.sign(m, sk, { context: ctx, extraEntropy: ee }),
      verify: (s, m, pk) => ml_dsa87.verify(s, m, pk, { context: ctx }),
    };
  }
  if (g.preHash === 'preHash') {
    const h = HASH[t.hashAlg];
    if (!h) return { skip: `hashAlg ${t.hashAlg} not available in @noble/hashes` };
    let ph;
    try {
      ph = ml_dsa87.prehash(h);
    } catch (e) {
      // Library policy: ml_dsa87.prehash() refuses hashes with < 256-bit collision strength.
      // Still exercise the FIPS 204 core with a spec-formatted M' = 0x01||len(ctx)||ctx||OID||PH(M).
      return {
        path: `HashML-DSA core: internal.sign/verify(getMessagePrehash(${t.hashAlg})) [public prehash() API refuses: ${e.message}]`,
        coreOnly: true,
        input: hex(t.message),
        sign: (m, sk, ee) => ml_dsa87.internal.sign(getMessagePrehash(h, m, ctx), sk, { extraEntropy: ee }),
        verify: (s, m, pk) => ml_dsa87.internal.verify(s, getMessagePrehash(h, m, ctx), pk),
      };
    }
    return {
      path: `ml_dsa87.prehash(${t.hashAlg}).sign/verify(msg, ..., {context})`,
      input: hex(t.message),
      sign: (m, sk, ee) => ph.sign(m, sk, { context: ctx, extraEntropy: ee }),
      verify: (s, m, pk) => ph.verify(s, m, pk, { context: ctx }),
    };
  }
  return { skip: `unknown group shape preHash=${g.preHash}` };
}

// ---------------- sigGen ----------------
{
  const ip = load('sigGen', 'internalProjection.json');
  for (const g of ip.testGroups.filter((g) => g.parameterSet === PSET)) {
    for (const t of g.tests) {
      const api = apiFor(g, t);
      const base = { mode: 'sigGen', group: groupLabel(g), tgId: g.tgId, tcId: t.tcId, hashAlg: t.hashAlg, ctxLen: (t.context ?? '').length / 2 };
      if (api.skip) { rec({ ...base, status: 'skip', path: '-', detail: api.skip }); continue; }
      try {
        const ee = g.deterministic ? false : hex(t.rnd);
        const sig = api.sign(api.input, hex(t.sk), ee);
        const ok = eq(sig, hex(t.signature));
        // also check the produced signature verifies under pk
        const vok = api.verify(sig, api.input, hex(t.pk));
        rec({ ...base, status: ok && vok ? 'pass' : 'fail', path: api.path, coreOnly: !!api.coreOnly, detail: ok && vok ? '' : `sigMatch ${ok} selfVerify ${vok}` });
      } catch (e) {
        rec({ ...base, status: 'fail', path: api.path, coreOnly: !!api.coreOnly, detail: 'threw: ' + e.message });
      }
    }
  }
}

// ---------------- sigVer ----------------
{
  const ip = load('sigVer', 'internalProjection.json');
  for (const g of ip.testGroups.filter((g) => g.parameterSet === PSET)) {
    for (const t of g.tests) {
      const api = apiFor(g, t);
      const base = { mode: 'sigVer', group: groupLabel(g), tgId: g.tgId, tcId: t.tcId, hashAlg: t.hashAlg, expected: t.testPassed, reason: t.reason };
      if (api.skip) { rec({ ...base, status: 'skip', path: '-', detail: api.skip }); continue; }
      let got;
      try { got = api.verify(hex(t.signature), api.input, hex(t.pk)); }
      catch (e) { got = false; base.threw = e.message; }
      rec({ ...base, status: got === t.testPassed ? 'pass' : 'fail', path: api.path, coreOnly: !!api.coreOnly, detail: got === t.testPassed ? '' : `got ${got} expected ${t.testPassed}` });
    }
  }
}

// Cross-check internalProjection against expectedResults (the official answer file) for keyGen/sigGen/sigVer
const cross = {};
for (const [alg, field] of [['keyGen', 'pk'], ['sigGen', 'signature'], ['sigVer', 'testPassed']]) {
  const er = load(alg, 'expectedResults.json');
  const ip = load(alg, 'internalProjection.json');
  const m = new Map();
  for (const g of er.testGroups) for (const t of g.tests) m.set(`${g.tgId}:${t.tcId}`, t[field]);
  let n = 0, bad = 0;
  for (const g of ip.testGroups.filter((g) => g.parameterSet === PSET)) for (const t of g.tests) { n++; if (m.get(`${g.tgId}:${t.tcId}`) !== t[field]) bad++; }
  cross[alg] = { checked: n, mismatched: bad };
}

const summary = {};
for (const r of results) {
  const k = `${r.mode} | ${r.group} (tg ${r.tgId})`;
  summary[k] ??= { pass: 0, fail: 0, skip: 0, coreOnly: 0 };
  summary[k][r.status]++;
  if (r.coreOnly) summary[k].coreOnly++;
}
const totals = { pass: 0, fail: 0, skip: 0 };
for (const r of results) totals[r.status]++;

const out = { library: { '@noble/post-quantum': PQ_VERSION, '@noble/hashes': HASHES_VERSION }, parameterSet: PSET, node: process.version, totals, cross, summary, failures: results.filter((r) => r.status === 'fail'), skipped: results.filter((r) => r.status === 'skip'), results };
writeFileSync(process.env.ACVP_OUT || new URL('./results.json', import.meta.url), JSON.stringify(out, null, 2));
console.log(JSON.stringify({ library: out.library, totals, cross, summary, failures: out.failures.length }, null, 2));
process.exit(totals.fail ? 1 : 0);
