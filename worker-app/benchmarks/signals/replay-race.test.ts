import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimReplay, type ReplayStore } from "../../../src/lib/paid-seal-verify";

const NONCE_KEY = "x402:nonce:benchmark-race";

class SQLiteReplayStore implements ReplayStore {
  private readonly db: DatabaseSync;
  private arrivals = 0;
  private releaseBarrier: (() => void) | undefined;
  private barrier: Promise<void> | undefined;

  constructor(path: string, barrierParties = 0) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout = 10000");
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS replay (key TEXT PRIMARY KEY, claim_token TEXT NOT NULL DEFAULT '', value TEXT NOT NULL, expires_at INTEGER NOT NULL)"
    );
    if (barrierParties > 0) {
      this.barrier = new Promise(resolve => { this.releaseBarrier = resolve; });
      this.barrierParties = barrierParties;
    }
  }

  private barrierParties = 0;

  async get(key: string): Promise<string | null> {
    const row = this.db.prepare("SELECT value FROM replay WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    if (this.barrier) {
      this.arrivals += 1;
      if (this.arrivals === this.barrierParties) this.releaseBarrier?.();
      await this.barrier;
    }
    return row?.value ?? null;
  }

  async put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void> {
    const expiresAt = Date.now() + (opts?.expirationTtl ?? 300) * 1000;
    this.db.prepare(
      "INSERT OR REPLACE INTO replay(key, value, expires_at) VALUES (?, ?, ?)"
    ).run(key, value, expiresAt);
  }

  async delete(key: string): Promise<void> {
    this.db.prepare("DELETE FROM replay WHERE key = ?").run(key);
  }

  /** Atomic all-or-none claim in one SQLite write transaction. */
  async claim(
    keys: string[],
    value: string,
    token: string,
    opts?: { expirationTtl?: number }
  ): Promise<boolean> {
    if (keys.length === 0) return false;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const placeholders = keys.map(() => "?").join(",");
      const now = Date.now();
      this.db.prepare(
        `DELETE FROM replay WHERE key IN (${placeholders}) AND expires_at <= ?`
      ).run(...keys, now);
      const existing = this.db.prepare(
        `SELECT key FROM replay WHERE key IN (${placeholders}) LIMIT 1`
      ).get(...keys);
      if (existing) {
        this.db.exec("ROLLBACK");
        return false;
      }
      const expiresAt = now + (opts?.expirationTtl ?? 300) * 1000;
      const insert = this.db.prepare(
        "INSERT INTO replay(key, claim_token, value, expires_at) VALUES (?, ?, ?, ?)"
      );
      for (const key of keys) insert.run(key, token, value, expiresAt);
      this.db.exec("COMMIT");
      return true;
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  async release(keys: string[], token: string): Promise<boolean> {
    const marks = keys.map(() => '?').join(',');
    const row = this.db.prepare('SELECT count(*) AS n FROM replay WHERE key IN (' + marks + ') AND claim_token = ?').get(...keys, token) as { n: number };
    if (row.n !== new Set(keys).size) return false;
    this.db.prepare('DELETE FROM replay WHERE key IN (' + marks + ') AND claim_token = ?').run(...keys, token);
    return true;
  }
  async settle(keys: string[], token: string, value: string, txKey: string | null, opts?: { expirationTtl?: number }): Promise<boolean> {
    const marks = keys.map(() => '?').join(',');
    const row = this.db.prepare('SELECT count(*) AS n FROM replay WHERE key IN (' + marks + ') AND claim_token = ?').get(...keys, token) as { n: number };
    if (row.n !== new Set(keys).size) return false;
    if (txKey && !keys.includes(txKey) && this.db.prepare('SELECT key FROM replay WHERE key = ?').get(txKey)) return false;
    const expiry = Date.now() + (opts?.expirationTtl ?? 604800) * 1000;
    this.db.prepare('UPDATE replay SET value = ?, expires_at = ? WHERE key IN (' + marks + ') AND claim_token = ?').run(value, expiry, ...keys, token);
    if (txKey && !keys.includes(txKey)) this.db.prepare('INSERT INTO replay(key, claim_token, value, expires_at) VALUES (?, ?, ?, ?)').run(txKey, token, value, expiry);
    return true;
  }
  close(): void { this.db.close(); }
}

async function legacyCheckThenPut(
  store: { get(key: string): Promise<string | null>; put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void> },
  keys: string[]
): Promise<null | { status: number }> {
  const seen = await Promise.all(keys.map(key => store.get(key)));
  if (seen.some(value => value !== null)) return { status: 409 };
  await Promise.all(keys.map(key => store.put(key, "pending", { expirationTtl: 300 })));
  return null;
}

function concurrentSQLiteClaim(path: string, key: string): Promise<boolean> {
  const source = `
    const { parentPort, workerData } = require("node:worker_threads");
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(workerData.path);
    db.exec("PRAGMA busy_timeout = 10000");
    db.exec("CREATE TABLE IF NOT EXISTS replay (key TEXT PRIMARY KEY, claim_token TEXT NOT NULL DEFAULT '', value TEXT NOT NULL, expires_at INTEGER NOT NULL)");
    db.exec("BEGIN IMMEDIATE");
    try {
      const now = Date.now();
      db.prepare("DELETE FROM replay WHERE key = ? AND expires_at <= ?").run(workerData.key, now);
      const existing = db.prepare("SELECT key FROM replay WHERE key = ?").get(workerData.key);
      if (existing) {
        db.exec("ROLLBACK");
        parentPort.postMessage(false);
      } else {
        db.prepare("INSERT INTO replay(key, value, expires_at) VALUES (?, 'pending', ?)").run(workerData.key, now + 300000);
        db.exec("COMMIT");
        parentPort.postMessage(true);
      }
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    } finally { db.close(); }
  `;
  return new Promise((resolve, reject) => {
    const worker = new Worker(source, { eval: true, workerData: { path, key } });
    worker.once("message", value => resolve(value));
    worker.once("error", reject);
    worker.once("exit", code => { if (code !== 0) reject(new Error(`worker exited ${code}`)); });
  });
}

describe("Signals isolated replay benchmark (actual claimReplay)", () => {
  let directory: string | undefined;
  afterEach(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
    directory = undefined;
  });

  it("deterministically reproduces the legacy check-then-put race", async () => {
    directory = mkdtempSync(join(tmpdir(), "authichain-signal-race-"));
    const store = new SQLiteReplayStore(join(directory, "replay.sqlite"), 32);
    try {
      const outcomes = await Promise.all(
        Array.from({ length: 32 }, () => legacyCheckThenPut(store, [NONCE_KEY]))
      );
      expect(outcomes.filter(result => result === null)).toHaveLength(32);
    } finally {
      store.close();
    }
  });

  it("allows exactly one winner across 32 independent SQLite connections", async () => {
    directory = mkdtempSync(join(tmpdir(), "authichain-signal-multiprocess-"));
    const path = join(directory, "replay.sqlite");
    const outcomes = await Promise.all(
      Array.from({ length: 32 }, () => concurrentSQLiteClaim(path, NONCE_KEY))
    );
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(outcomes.filter(value => !value)).toHaveLength(31);
  });

  it("routes the actual claimReplay function through an atomic persistent adapter", async () => {
    directory = mkdtempSync(join(tmpdir(), "authichain-signal-atomic-"));
    const path = join(directory, "replay.sqlite");
    const store = new SQLiteReplayStore(path);
    try {
      expect(await claimReplay(store, [NONCE_KEY], "test-token")).toBeNull();
      expect(await claimReplay(store, [NONCE_KEY], "test-token-2")).toMatchObject({ status: 409 });
    } finally {
      store.close();
    }
  });

  it("retains claims across adapter restart", async () => {
    directory = mkdtempSync(join(tmpdir(), "authichain-signal-restart-"));
    const path = join(directory, "replay.sqlite");
    const first = new SQLiteReplayStore(path);
    expect(await claimReplay(first, [NONCE_KEY], "restart-token")).toBeNull();
    first.close();

    const restarted = new SQLiteReplayStore(path);
    try {
      expect(await claimReplay(restarted, [NONCE_KEY], "restart-token-2")).toMatchObject({ status: 409 });
    } finally {
      restarted.close();
    }
  });

  it("fails closed for eventual-consistency KV stores without atomic claim", async () => {
    const kvOnly: ReplayStore = {
      get: async () => null,
      put: async () => {},
      delete: async () => {},
    };
    expect(await claimReplay(kvOnly, [NONCE_KEY], "kv-token")).toMatchObject({
      status: 503,
      body: { error: "replay_store_unavailable", settled: false },
    });
  });
});
