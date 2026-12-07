import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimReplay, type ReplayStore } from "../../../src/lib/paid-seal-verify";

const NONCE_KEY = "x402:nonce:benchmark-race";

function sqliteReplayStore(path: string, barrier?: { parties: number }) {
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE IF NOT EXISTS replay (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  let arrivals = 0;
  let release!: () => void;
  const gate = barrier ? new Promise<void>(resolve => { release = resolve; }) : null;
  const store: ReplayStore = {
    async get(key) {
      const row = db.prepare("SELECT value FROM replay WHERE key = ?").get(key) as { value: string } | undefined;
      if (gate && barrier) {
        arrivals += 1;
        if (arrivals === barrier.parties) release();
        await gate;
      }
      return row?.value ?? null;
    },
    async put(key, value) {
      db.prepare("INSERT OR REPLACE INTO replay(key, value) VALUES (?, ?)").run(key, value);
    },
    async delete(key) {
      db.prepare("DELETE FROM replay WHERE key = ?").run(key);
    },
  };
  return { store, close: () => db.close() };
}

/** Atomic comparison primitive: one SQLite uniqueness decision is the claim. */
function atomicSqliteClaim(db: DatabaseSync, key: string): boolean {
  const result = db.prepare("INSERT OR IGNORE INTO replay(key, value) VALUES (?, 'pending')").run(key);
  return Number(result.changes) === 1;
}

describe("Signals isolated replay benchmark (production claimReplay)", () => {
  let directory: string | undefined;
  afterEach(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
    directory = undefined;
  });

  it("reproduces the existing non-atomic race through production claimReplay", async () => {
    directory = mkdtempSync(join(tmpdir(), "authichain-signal-replay-"));
    const { store, close } = sqliteReplayStore(join(directory, "replay.sqlite"), { parties: 32 });
    try {
      const outcomes = await Promise.all(
        Array.from({ length: 32 }, () => claimReplay(store, [NONCE_KEY]))
      );
      // All contenders read absence before any write; all incorrectly win.
      expect(outcomes.filter(result => result === null)).toHaveLength(32);
    } finally {
      close();
    }
  });

  it("atomic SQLite unique-key claim admits exactly one of 100 concurrent contenders", async () => {
    directory = mkdtempSync(join(tmpdir(), "authichain-signal-atomic-"));
    const db = new DatabaseSync(join(directory, "replay.sqlite"));
    db.exec("CREATE TABLE replay (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    try {
      const outcomes = await Promise.all(
        Array.from({ length: 100 }, async () => atomicSqliteClaim(db, NONCE_KEY))
      );
      expect(outcomes.filter(Boolean)).toHaveLength(1);
      expect(outcomes.filter(value => !value)).toHaveLength(99);
    } finally {
      db.close();
    }
  });

  it("persists the atomic claim across adapter restart", () => {
    directory = mkdtempSync(join(tmpdir(), "authichain-signal-restart-"));
    const path = join(directory, "replay.sqlite");
    let db = new DatabaseSync(path);
    db.exec("CREATE TABLE replay (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    expect(atomicSqliteClaim(db, NONCE_KEY)).toBe(true);
    db.close();
    db = new DatabaseSync(path);
    try {
      expect(atomicSqliteClaim(db, NONCE_KEY)).toBe(false);
      expect(db.prepare("SELECT value FROM replay WHERE key = ?").get(NONCE_KEY)).toBeTruthy();
    } finally {
      db.close();
    }
  });
});
