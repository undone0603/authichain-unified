// Durable Object–backed rate limiter.
//
// Replaces the Express in-memory Map rate limiter (server/_core/rate-limit.ts)
// on the Workers path with durable, distributed storage — same count/resetAt
// sliding-window algorithm, one Durable Object instance per rate-limit key
// (e.g. "oauth:1.2.3.4") instead of a process-local Map entry.
//
// Communication with the DO instance goes through the classic fetch() stub
// method rather than Durable Object RPC (calling stub.check(...) directly).
// RPC-style calls require the class to `extends DurableObject` from
// "cloudflare:workers" (confirmed against real workerd via `wrangler dev`:
// without that base class you get "TypeError: The receiving Durable Object
// does not support RPC, because its class was not declared with `extends
// DurableObject`"). That import only resolves inside the workerd runtime,
// but worker-app/index.ts (which re-exports RateLimiter) is also imported
// directly by worker-app/routes.test.ts under the plain Node vitest
// environment (see vitest.config.ts's "worker-app/**/*.test.ts" include) —
// importing "cloudflare:workers" there throws ERR_UNSUPPORTED_ESM_URL_SCHEME
// and breaks that test file's `await import("./index")` at module-load
// time. The fetch() stub method is the original, always-supported way to
// talk to a Durable Object and needs no special base class, so it keeps
// this file Node-import-safe while still working correctly under workerd.

export class RateLimiter {
  private readonly state: DurableObjectState;

  constructor(state: DurableObjectState, _env: unknown) {
    this.state = state;
    // Same SQLite-backed Durable Object namespace also serializes one
    // append-once receipt per logical payment. Receipt IDs use a disjoint
    // object-name prefix, so they cannot collide with rate-limit instances.
    this.state.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS coffee_receipts (
        receipt_id TEXT PRIMARY KEY,
        record_json TEXT NOT NULL
      )`
    );
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/coffee-receipt") {
      return this.handleCoffeeReceipt(request);
    }
    const { limit, windowMs, refund } = await request.json<{
      limit: number;
      windowMs: number;
      refund?: boolean;
    }>();
    const allowed = refund
      ? await this.refund()
      : await this.check(limit, windowMs);
    return new Response(JSON.stringify({ allowed }), {
      headers: { "content-type": "application/json" },
    });
  }

  private async handleCoffeeReceipt(request: Request): Promise<Response> {
    if (request.method !== "POST") {
      return Response.json({ error: "method_not_allowed" }, { status: 405 });
    }
    let input: {
      action?: string;
      receiptId?: string;
      record?: Record<string, unknown>;
    };
    try {
      input = await request.json();
    } catch {
      return Response.json({ error: "invalid_json" }, { status: 400 });
    }
    const receiptId = String(input.receiptId || "");
    if (!/^poc_[a-f0-9]{64}$/.test(receiptId)) {
      return Response.json({ error: "invalid_receipt_id" }, { status: 400 });
    }

    if (input.action === "get") {
      const row = this.state.storage.sql
        .exec<{ record_json: string }>(
          "SELECT record_json FROM coffee_receipts WHERE receipt_id = ?",
          receiptId
        )
        .toArray()[0];
      return Response.json({
        record: row ? JSON.parse(row.record_json) : null,
      });
    }

    if (input.action !== "put-if-absent" || !input.record) {
      return Response.json({ error: "unsupported_action" }, { status: 400 });
    }
    const candidate = input.record;
    if (
      candidate.version !== 1 ||
      candidate.receiptId !== receiptId ||
      !["signed", "paid_unbound"].includes(String(candidate.status)) ||
      !Number.isSafeInteger(candidate.amountCents) ||
      typeof candidate.issuedAt !== "string"
    ) {
      return Response.json({ error: "invalid_receipt_record" }, { status: 400 });
    }

    const result = this.state.storage.transactionSync(() => {
      const row = this.state.storage.sql
        .exec<{ record_json: string }>(
          "SELECT record_json FROM coffee_receipts WHERE receipt_id = ?",
          receiptId
        )
        .toArray()[0];
      if (!row) {
        this.state.storage.sql.exec(
          "INSERT INTO coffee_receipts (receipt_id, record_json) VALUES (?, ?)",
          receiptId,
          JSON.stringify(candidate)
        );
        return candidate;
      }

      const existing = JSON.parse(row.record_json) as Record<string, unknown>;
      if (
        existing.version !== 1 ||
        existing.receiptId !== receiptId ||
        existing.amountCents !== candidate.amountCents ||
        existing.issuedAt !== candidate.issuedAt
      ) {
        return null;
      }

      // Do not downgrade a signed receipt. Upgrade paid_unbound only after
      // the caller has freshly verified the same Stripe session and supplied
      // a newly signed candidate for the same deterministic receipt ID.
      if (existing.status === "paid_unbound" && candidate.status === "signed") {
        this.state.storage.sql.exec(
          "UPDATE coffee_receipts SET record_json = ? WHERE receipt_id = ?",
          JSON.stringify(candidate),
          receiptId
        );
        return candidate;
      }
      return existing;
    });

    if (!result) {
      return Response.json({ error: "receipt_conflict" }, { status: 409 });
    }
    return Response.json({ record: result });
  }

  /**
   * Gives back one slot taken in the current window (count - 1, never below
   * 0). Returns true when a slot was returned. An expired or missing entry has
   * nothing to give back.
   */
  private async refund(): Promise<boolean> {
    const stored = await this.state.storage.get<{
      count: number;
      resetAt: number;
    }>("entry");
    if (!stored || Date.now() >= stored.resetAt || stored.count <= 0)
      return false;
    await this.state.storage.put("entry", {
      count: stored.count - 1,
      resetAt: stored.resetAt,
    });
    return true;
  }

  /**
   * Returns true if the request is allowed under `limit` requests per
   * `windowMs`, false if the caller should be rate limited. Mirrors the
   * fixed-window logic in server/_core/rate-limit.ts's in-memory
   * RateLimiter.check() (that file separately evicts expired Map entries
   * when store.size > 10_000 — not needed here since each DO instance holds
   * exactly one key's entry in its own storage).
   */
  private async check(limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    const stored = await this.state.storage.get<{
      count: number;
      resetAt: number;
    }>("entry");

    if (!stored || now >= stored.resetAt) {
      await this.state.storage.put("entry", {
        count: 1,
        resetAt: now + windowMs,
      });
      return true;
    }

    if (stored.count >= limit) {
      return false;
    }

    await this.state.storage.put("entry", {
      count: stored.count + 1,
      resetAt: stored.resetAt,
    });
    return true;
  }
}

/**
 * Looks up (or creates) the Durable Object instance for `key` and checks it
 * against `limit` requests per `windowMs`. `key` should already be scoped to
 * the specific limiter (e.g. "oauth:<ip>", "global:<ip>") so unrelated
 * limiters never collide on the same DO instance.
 */
export async function checkRateLimit(
  namespace: DurableObjectNamespace,
  key: string,
  limit: number,
  windowMs: number
): Promise<boolean> {
  const id = namespace.idFromName(key);
  const stub = namespace.get(id);
  const res = await stub.fetch("https://rate-limiter/check", {
    method: "POST",
    body: JSON.stringify({ limit, windowMs }),
  });
  const { allowed } = await res.json<{ allowed: boolean }>();
  return allowed;
}

/** Returns one slot taken under `key` in the current window. */
export async function refundRateLimit(
  namespace: DurableObjectNamespace,
  key: string
): Promise<boolean> {
  const stub = namespace.get(namespace.idFromName(key));
  const res = await stub.fetch("https://rate-limiter/check", {
    method: "POST",
    body: JSON.stringify({ limit: 0, windowMs: 0, refund: true }),
  });
  const { allowed } = await res.json<{ allowed: boolean }>();
  return allowed;
}
