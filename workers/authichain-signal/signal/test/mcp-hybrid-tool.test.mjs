import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendReceipt, genesisHash } from '../src/ledger.mjs';
import {
  classifyPhysicalIdentifier,
  executeHybridDigitalTwinLookup,
  gtinCheckDigitValid,
  hybridDigitalTwinToolDefinition,
} from '../src/mcp-hybrid-tool.mjs';

function tmpChain(rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hybrid-'));
  const file = path.join(dir, 'chain.jsonl');
  let prev = genesisHash();
  rows.forEach((row, i) => {
    prev = appendReceipt(file, { ...row, seq: i + 1, prevHash: prev });
  });
  return file;
}

test('classifier distinguishes UHF EPC, Base addresses and GS1 Digital Link strings', () => {
  const rfid = classifyPhysicalIdentifier('E28011606000020497A3B1C2', 'auto');
  assert.equal(rfid.medium, 'UHF_RFID_EPC_GEN2');
  assert.equal(rfid.formatValid, true);
  assert.ok(rfid.unknowns.includes('tag_tid_not_read'));

  const addr = classifyPhysicalIdentifier('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 'auto');
  assert.equal(addr.medium, 'ONCHAIN_CONTRACT_QR');
  assert.match(addr.urn, /^urn:eip155:8453:address:0x/);
  assert.ok(addr.unknowns.includes('bytecode_not_fetched'));
  assert.equal(
    classifyPhysicalIdentifier('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 'qr').medium,
    'ONCHAIN_CONTRACT_QR'
  );

  const gs1 = classifyPhysicalIdentifier('01/09506000134352/21/SN99812', 'qr');
  assert.equal(gs1.medium, 'OPTICAL_GS1_QR');
  assert.equal(gs1.gtin, '09506000134352');
  assert.equal(gs1.formatValid, true);
});

test('GTIN check digit is validated, not assumed', () => {
  assert.equal(gtinCheckDigitValid('09506000134352'), true);
  assert.equal(gtinCheckDigitValid('09506000134353'), false);
  assert.equal(classifyPhysicalIdentifier('01/09506000134353/21/X', 'qr').formatValid, false);
});

test('a lookup never claims verification and lists what it did not check', async () => {
  const result = await executeHybridDigitalTwinLookup({
    identifier: 'E28011606000020497A3B1C2',
    scanType: 'rfid',
    chainFile: path.join(os.tmpdir(), 'does-not-exist-chain.jsonl'),
  });
  const raw = result._raw;
  assert.equal(raw.verified, false);
  assert.equal(raw.status, 'NO_RECORD');
  assert.ok(raw.unknowns.includes('physical_authenticity_not_inspected'));
  assert.equal(raw.ledger.anchoredOnChain, false);
  assert.equal(raw.dppJsonLd.signed, false);
  assert.equal(raw.dppJsonLd['@type'][0], 'DigitalProductPassport');
  assert.ok(!('issuer' in raw.dppJsonLd));
  assert.ok(raw.dppJsonLd.missingData.includes('product_compliance_data'));
  assert.equal(raw.lookupDigest.length, 64);
  assert.ok(!('digitalTwin' in raw), 'trading state must not leak into a product passport');
  assert.equal(JSON.parse(result.content[0].text).status, 'NO_RECORD');
});

test('matches come only from an intact receipt chain', async () => {
  const epc = 'E28011606000020497A3B1C2';
  const file = tmpChain([
    { tag: 'BOOT', symbol: 'AGENTZ', reason: 'boot' },
    { tag: 'SCAN', symbol: 'ITEM', reason: `scanned ${epc}` },
  ]);
  const found = await executeHybridDigitalTwinLookup({ identifier: epc, chainFile: file });
  assert.equal(found._raw.status, 'RECORD_FOUND');
  assert.equal(found._raw.ledger.valid, true);
  assert.equal(found._raw.provenanceHistory.length, 1);
  assert.equal(found._raw.verified, false);

  // Tamper with the chain: the lookup must refuse to report matches.
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  lines[1] = lines[1].replace('scanned', 'SCANNED');
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const tampered = await executeHybridDigitalTwinLookup({ identifier: epc, chainFile: file });
  assert.equal(tampered._raw.status, 'LEDGER_INVALID');
  assert.equal(tampered._raw.provenanceHistory.length, 0);
});

test('short identifiers do not match every receipt', async () => {
  const file = tmpChain([{ tag: 'BOOT', symbol: 'AGENTZ', reason: 'boot' }]);
  const res = await executeHybridDigitalTwinLookup({ identifier: 'a', scanType: 'qr', chainFile: file });
  assert.equal(res._raw.status, 'NO_RECORD');
  assert.ok(res._raw.unknowns.includes('identifier_too_short_to_match'));
});

test('tool definition keeps the requested name and schema', () => {
  assert.equal(hybridDigitalTwinToolDefinition.name, 'query_hybrid_digital_twin');
  assert.deepEqual(hybridDigitalTwinToolDefinition.inputSchema.required, ['identifier']);
});
