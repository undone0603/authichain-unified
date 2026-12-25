import fs from '../../src/runtime/fs.mjs';
import path from 'node:path';
import { genesisHash, hashBody } from './ledger.mjs';
import { chainReadCache } from './chain-cache.mjs';

// Re-verifying ~2,000 receipts (~1 MB) on every lookup blocked the event loop
// for ~30 ms. The shared read cache (src/chain-cache.mjs) reuses the last full
// verification while the file is provably unchanged (inode, size, mtime, and
// outside the racy window), and the server extends it on each append. The old
// size+mtime-only key missed a same-size edit inside one timestamp tick.
export function readChainCached(file) {
  return chainReadCache(file).get();
}

// Lookup only: this tool reports what it actually checked. It never reads a
// tag's TID, never fetches contract bytecode, never signs a credential, and
// holds no compliance data, so those facts are always listed as unknowns
// instead of being asserted.

export const hybridDigitalTwinToolDefinition = {
  name: 'query_hybrid_digital_twin',
  description:
    'Classify a physical item identifier (UHF RFID EPC hex, GS1 Digital Link QR string, or Base 0x address), validate its format, and look it up in the local SHA-256 receipt chain. Returns an unsigned EU Digital Product Passport skeleton (JSON-LD) listing only observed facts and explicit unknowns. Does not prove physical authenticity or regulatory compliance.',
  inputSchema: {
    type: 'object',
    properties: {
      identifier: {
        type: 'string',
        description:
          'Physical tag payload: RFID hex EPC (e.g. "3034257BF400B7800004E201"), a GS1 Digital Link path (e.g. "01/09506000134352/21/SN99812"), or a Base 0x address.',
      },
      scanType: {
        type: 'string',
        enum: ['rfid', 'qr', 'auto'],
        description: 'Capture medium: rfid, qr, or auto-detect.',
      },
      includeDppJsonLd: {
        type: 'boolean',
        description: 'Include the unsigned DPP JSON-LD skeleton.',
      },
    },
    required: ['identifier'],
  },
};

const EPC_HEX = /^(30|e2)[0-9a-f]{14,30}$/i;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const GS1_GTIN = /(?:^|\/)01\/(\d{14})(?:\/|$)/;
const MIN_MATCH_LENGTH = 8;
const MAX_IDENTIFIER_LENGTH = 256;
export const SCAN_TYPES = ['rfid', 'qr', 'auto'];

/** GS1 mod-10 check digit over a 14-digit GTIN. */
export function gtinCheckDigitValid(gtin14) {
  if (!/^\d{14}$/.test(gtin14)) return false;
  const digits = [...gtin14].map(Number);
  const body = digits.slice(0, 13);
  const sum = body.reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === digits[13];
}

export function classifyPhysicalIdentifier(identifier, scanType = 'auto') {
  const clean = String(identifier || '').trim();
  if (scanType === 'rfid' || (scanType === 'auto' && EPC_HEX.test(clean))) {
    return {
      medium: 'UHF_RFID_EPC_GEN2',
      urn: `urn:epc:raw:${clean.toUpperCase()}`,
      formatValid: EPC_HEX.test(clean),
      unknowns: ['tag_tid_not_read', 'tag_authenticity_not_tested'],
    };
  }
  // A QR code may carry a Base address, so qr and auto both accept one.
  if (EVM_ADDRESS.test(clean)) {
    return {
      medium: 'ONCHAIN_CONTRACT_QR',
      urn: `urn:eip155:8453:address:${clean.toLowerCase()}`,
      formatValid: true,
      unknowns: ['bytecode_not_fetched', 'contract_identity_not_verified'],
    };
  }
  const gtin = GS1_GTIN.exec(clean)?.[1] ?? null;
  return {
    medium: 'OPTICAL_GS1_QR',
    urn: `urn:authi:qr:${encodeURIComponent(clean)}`,
    formatValid: gtin ? gtinCheckDigitValid(gtin) : false,
    gtin,
    unknowns: [
      ...(gtin ? [] : ['gs1_gtin_not_present']),
      'label_authenticity_not_tested',
    ],
  };
}

export function buildDppJsonLdSkeleton({ identifier, classification, ledger }) {
  return {
    '@context': ['https://vocabulary.uncefact.org/json-ld/dpp/v1'],
    '@type': ['DigitalProductPassport'],
    // Unsigned skeleton: no issuer, no proof. It must not be presented as a
    // verifiable credential until a real issuer signs real product data.
    signed: false,
    credentialSubject: {
      id: classification.urn,
      physicalIdentifier: identifier,
      captureMedium: classification.medium,
      formatValid: classification.formatValid,
      ledger,
    },
    missingData: [
      'issuer_signature',
      'product_compliance_data',
      'circularity_and_recycled_content',
      'repairability',
    ],
  };
}

export async function executeHybridDigitalTwinLookup({
  identifier,
  scanType = 'auto',
  includeDppJsonLd = true,
  chainFile = path.resolve(process.cwd(), 'night-chain.jsonl'),
} = {}) {
  if (!identifier || typeof identifier !== 'string' || !identifier.trim()) {
    throw new Error('identifier is required and must be a non-empty string');
  }
  const clean = identifier.trim();
  if (clean.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(`identifier must be at most ${MAX_IDENTIFIER_LENGTH} characters`);
  }
  const classification = classifyPhysicalIdentifier(clean, scanType);

  // readChain verifies every receipt hash and prev link; rows are only
  // returned when the whole chain is intact.
  const chain = readChainCached(chainFile);
  const needle = clean.toLowerCase();
  const matches =
    chain.valid && needle.length >= MIN_MATCH_LENGTH
      ? chain.rows.filter((row) => JSON.stringify(row).toLowerCase().includes(needle))
      : [];
  const ledger = {
    type: 'local-sha256-hash-chain',
    anchoredOnChain: false,
    valid: chain.valid,
    head: chain.valid ? chain.head : genesisHash(),
    receipts: chain.count,
    ...(chain.valid ? {} : { brokenAt: chain.brokenAt, reason: chain.reason }),
  };

  const status = !chain.valid
    ? 'LEDGER_INVALID'
    : matches.length > 0
      ? 'RECORD_FOUND'
      : 'NO_RECORD';
  const unknowns = [
    ...classification.unknowns,
    'physical_authenticity_not_inspected',
    ...(needle.length < MIN_MATCH_LENGTH ? ['identifier_too_short_to_match'] : []),
  ];
  const lookupDigest = hashBody({
    urn: classification.urn,
    ledgerHead: ledger.head,
    matchCount: matches.length,
  });

  const payload = {
    status,
    verified: false,
    protocol: 'AuthiChain-MCP-hybrid-lookup',
    identifier: clean,
    classification,
    ledger,
    lookupDigest,
    timestamp: new Date().toISOString(),
    unknowns,
    dppJsonLd: includeDppJsonLd ? buildDppJsonLdSkeleton({ identifier: clean, classification, ledger }) : null,
    provenanceHistory: matches.slice(0, 5),
  };

  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    _raw: payload,
  };
}
