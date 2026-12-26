import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canonicalize } from '../verifier.mjs';

const vectorPath = process.argv[2];
if (!vectorPath) {
  throw new Error('usage: node jcs-vectors.mjs <shared-vector-file.json>');
}
const corpus = JSON.parse(readFileSync(vectorPath, 'utf8'));
for (const vector of corpus.vectors) {
  if (vector.error) {
    assert.throws(() => canonicalize(vector.input), undefined, vector.id);
  } else {
    assert.equal(canonicalize(vector.input), vector.expected, vector.id);
  }
}
console.log(`${corpus.vectors.length}/${corpus.vectors.length} RFC 8785 vectors passed in Node`);
