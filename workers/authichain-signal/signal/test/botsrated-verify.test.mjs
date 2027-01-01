import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.resolve(__dirname, '../src/server.mjs');

test('GET /.well-known/botsrated-verify.txt returns 200 text/plain with exact verification token', () => {
  const src = fs.readFileSync(serverPath, 'utf8');
  const idx = src.indexOf("if (url.pathname === '/.well-known/botsrated-verify.txt')");
  assert.ok(idx !== -1, 'Expected /.well-known/botsrated-verify.txt route in server.mjs');
  const block = src.slice(idx, idx + 350);
  assert.match(block, /res\.writeHead\(\s*200,/);
  assert.match(block, /'content-type':\s*'text\/plain;\s*charset=utf-8'/);
  assert.match(block, /'access-control-allow-origin':\s*'\*'/);
  assert.match(block, /'cache-control':\s*'public,\s*max-age=300'/);
  assert.match(block, /res\.end\('d0b6c8f9c31ebf9323090f605c471822'\)/);
});
