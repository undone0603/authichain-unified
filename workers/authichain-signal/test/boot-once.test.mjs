// bootSignalAppOnce: the Signal server boots once per isolate. Every later
// call (a second request, or a new Durable Object instance in the same
// isolate) gets the same app; only a rejected boot clears the cache.
// Regression for the 2026-12-23 deploy: "Signal server already booted in this
// isolate" (503 on every request until the isolate died).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/runtime/memory-store.mjs';
import {
  bindSignalStore, bootSignalApp, bootSignalAppOnce, resetSignalBootForTests, signalAppBooted,
} from '../src/runtime/signal-app.mjs';

// Stand-in for server.mjs: what its module evaluation does to the runtime.
function fakeServer({ calls, fail = null }) {
  return async () => {
    calls.push(Date.now());
    await new Promise((r) => setTimeout(r, 5));
    if (fail && fail.remaining-- > 0) throw new Error('boot failed: paid ledger short');
    const rt = globalThis.__SIGNAL_RUNTIME__;
    rt.createServer((req, res) => {
      rt.fs.writeFileSync('/signal/state/hit', req.url);
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
    }).listen(3099, '127.0.0.1', () => { setInterval(() => {}, 9000); });
  };
}

function fresh() {
  resetSignalBootForTests();
  delete globalThis.__SIGNAL_RUNTIME__;
}

test('boot twice in one isolate: same app, server imported once, no "already booted"', async () => {
  fresh();
  const calls = [];
  const storeA = new MemoryStore();
  const opts = (store) => ({ store, terminalHtml: '<html></html>', importServer: fakeServer({ calls }) });

  // Two concurrent first requests share one boot.
  const [a1, a2] = await Promise.all([bootSignalAppOnce(opts(storeA)), bootSignalAppOnce(opts(storeA))]);
  assert.equal(a1, a2);
  assert.equal(calls.length, 1);
  assert.equal(signalAppBooted(), true);

  // A later boot in the same isolate (what a re-created Durable Object
  // instance does) returns the same instance instead of throwing.
  const again = await bootSignalAppOnce(opts(storeA));
  assert.equal(again, a1);
  assert.equal(calls.length, 1);
  assert.equal((await again.fetch(new Request('https://signal.authichain.com/x'))).status, 200);

  // The unguarded boot still refuses a second server in the isolate.
  await assert.rejects(bootSignalApp(opts(storeA)), /already booted in this isolate/);
});

test('a new instance rebinds storage: writes go to the newest store', async () => {
  fresh();
  const calls = [];
  const storeA = new MemoryStore();
  const storeB = new MemoryStore();
  const app = await bootSignalAppOnce({ store: storeA, terminalHtml: '', importServer: fakeServer({ calls }) });
  await app.fetch(new Request('https://signal.authichain.com/first'));
  assert.ok(storeA.meta('/signal/state/hit'));

  // Instance B constructed in the same isolate after A was reset.
  bindSignalStore(storeB);
  const same = await bootSignalAppOnce({ store: storeB, terminalHtml: '', importServer: fakeServer({ calls }) });
  assert.equal(same, app);
  await same.fetch(new Request('https://signal.authichain.com/second'));
  assert.equal(new TextDecoder().decode(storeB.chunks('/signal/state/hit')[0]), '/second');
  assert.equal(calls.length, 1);
});

test('a rejected boot clears the cache so a retry can succeed', async () => {
  fresh();
  const calls = [];
  const fail = { remaining: 1 };
  const opts = { store: new MemoryStore(), terminalHtml: '', importServer: fakeServer({ calls, fail }) };
  await assert.rejects(bootSignalAppOnce(opts), /paid ledger short/);
  assert.equal(signalAppBooted(), false);
  const app = await bootSignalAppOnce(opts);
  assert.equal(calls.length, 2);
  assert.equal(signalAppBooted(), true);
  assert.equal((await app.fetch(new Request('https://signal.authichain.com/'))).status, 200);
  assert.equal(await bootSignalAppOnce(opts), app);
  assert.equal(calls.length, 2);
});
