import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { GalacticStore, RecordBody } from "./galactic-settlement";
export class GalacticSqliteStore implements GalacticStore {
  constructor(private db: DatabaseSync) {
    db.exec(
      "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS claims(k TEXT PRIMARY KEY,binding TEXT NOT NULL,body TEXT,tx TEXT UNIQUE); CREATE TABLE IF NOT EXISTS challenges(c TEXT PRIMARY KEY,k TEXT NOT NULL,expires INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0)"
    );
  }
  async claim(k: string, binding: string) {
    return (
      this.db
        .prepare("INSERT OR IGNORE INTO claims(k,binding) VALUES (?,?)")
        .run(k, binding).changes === 1
    );
  }
  async read(k: string, binding: string): Promise<RecordBody | null> {
    const r = this.db
      .prepare("SELECT body FROM claims WHERE k=? AND binding=?")
      .get(k, binding);
    return r?.body ? JSON.parse(String(r.body)) : null;
  }
  async complete(): Promise<void> {
    throw Error("use authenticated recovery");
  }
  issue(k: string, binding: string, now: number) {
    if (
      !this.db
        .prepare("SELECT 1 FROM claims WHERE k=? AND binding=?")
        .get(k, binding)
    )
      throw Error("claim not found");
    const c = randomUUID();
    this.db
      .prepare("INSERT INTO challenges(c,k,expires) VALUES (?,?,?)")
      .run(c, k, now + 120);
    return c;
  }
  valid(k: string, binding: string, c: string, now: number) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM challenges c JOIN claims p ON p.k=c.k WHERE c.c=? AND c.k=? AND p.binding=? AND c.used=0 AND c.expires>?"
      )
      .get(c, k, binding, now);
  }
  finish(k: string, binding: string, c: string, now: number, body: RecordBody) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (!this.valid(k, binding, c, now)) throw Error("invalid challenge");
      const old = this.db
        .prepare("SELECT body,tx FROM claims WHERE k=?")
        .get(k)!;
      if (old.tx && old.tx !== body.txHash)
        throw Error("conflicting transaction");
      if (!old.body)
        this.db
          .prepare("UPDATE claims SET body=?,tx=? WHERE k=? AND body IS NULL")
          .run(JSON.stringify(body), body.txHash, k);
      this.db.prepare("UPDATE challenges SET used=1 WHERE c=?").run(c);
      this.db.exec("COMMIT");
      return old.body ? JSON.parse(String(old.body)) : body;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}
