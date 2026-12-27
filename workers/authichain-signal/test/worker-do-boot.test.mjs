// The Durable Object itself (src/index.mjs) over SQLite, with the real
// vendored server: commit fresh state on one instance, then construct a
// second SignalShop in the same isolate (what workerd does after resetting an
// object) and serve from it. Before the per-isolate boot cache this answered
// 503 "signal boot failed: Signal server already booted in this isolate".
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { baseEnv, loopbackOnlyFetch, mockFacilitator, mockRpc } from './helpers.mjs';

register('./fixtures/workers-hooks.mjs', import.meta.url);
loopbackOnlyFetch();

let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* Node without node:sqlite */ }

const TOKEN = 'test-admin-token-0123456789abcdef';

function doSql(db, state) {
  return {
    exec(query, ...params) {
      if (state.dead) throw new Error('Durable Object reset: this storage handle is no longer valid');
      const stmt = db.prepare(query);
      const rows = /^\s*(SELECT|PRAGMA)/i.test(query) ? stmt.all(...params) : (stmt.run(...params), []);
      return { toArray: () => rows };
    },
  };
}

function makeCtx(db) {
  const state = { dead: false, alarm: null };
  return {
    state,
    ctx: {
      storage: {
        sql: doSql(db, state),
        getAlarm: async () => state.alarm,
        setAlarm: async (t) => { state.alarm = t; },
      },
      waitUntil: () => {},
    },
  };
}

test('DO boots twice in one isolate: a re-created SignalShop serves instead of 503', { skip: !DatabaseSync && 'node:sqlite unavailable' }, async () => {
  const rpc = await mockRpc();
  const fac = await mockFacilitator();
  const saved = { ...process.env };
  try {
    const db = new DatabaseSync(':memory:');
    const env = {
      ...baseEnv({ rpcPort: rpc.address().port, facPort: fac.server.address().port, dir: '/nonexistent' }),
      SIGNAL_ADMIN_TOKEN: TOKEN,
      SIGNAL_TICK_SECONDS: '300',
    };
    const { SignalShop } = await import('../src/index.mjs');
    const auth = { authorization: `Bearer ${TOKEN}` };

    const a = makeCtx(db);
    const shopA = new SignalShop(a.ctx, env);
    const commit = await shopA.fetch(new Request('https://signal.authichain.com/__signal-admin/commit?fresh=start-with-empty-history', { method: 'POST', headers: auth }));
    assert.equal(commit.status, 200, await commit.clone().text());
    assert.equal((await shopA.fetch(new Request('https://signal.authichain.com/api/health'))).status, 200);

    // workerd resets the object: the old storage handle dies, a new instance
    // is constructed in the same isolate.
    a.state.dead = true;
    const b = makeCtx(db);
    const shopB = new SignalShop(b.ctx, env);
    const health = await shopB.fetch(new Request('https://signal.authichain.com/api/health'));
    assert.equal(health.status, 200, await health.clone().text());
    const status = await (await shopB.fetch(new Request('https://signal.authichain.com/__signal-admin/status', { headers: auth }))).json();
    assert.equal(status.booted, true);
    assert.equal(status.bootError, null);

    // The alarm on the new instance runs the captured loops through the new
    // storage handle (the dead one would throw on any read or write).
    await shopB.alarm();
    assert.ok(b.state.alarm > Date.now(), 'alarm re-armed on the new instance');
    const app = await shopB.boot();
    app.vfs.writeFileSync('/signal/state/probe', 'x');
    assert.equal(app.vfs.readFileSync('/signal/state/probe', 'utf8'), 'x');

    // A third instance gets the very same app: no second server in the isolate.
    const c = makeCtx(db);
    const shopC = new SignalShop(c.ctx, env);
    assert.equal(await shopC.boot(), app);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    rpc.close();
    fac.server.close();
  }
});
