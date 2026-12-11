import type { GalacticRecoveryStore } from "./galactic-recovery";
import { dailyCapUsd, usdToAtomic } from "./x402";
import type { RecordBody } from "./galactic-settlement";
// All origins must use the same trusted project; never accept client-supplied configuration.
export class GalacticPostgresStore implements GalacticRecoveryStore {
  constructor(
    private url: string,
    private key: string,
    private fetcher: typeof fetch = fetch
  ) {
    const u = new URL(url);
    if (
      u.protocol !== "https:" ||
      u.username ||
      u.password ||
      u.pathname !== "/" ||
      u.search ||
      u.hash ||
      !key
    )
      throw Error("invalid server DB configuration");
  }
  private async rpc(
    op: string,
    k: string,
    binding: string,
    c?: string,
    body?:
      | RecordBody
      | { amountAtomic: string; capAtomic: string; verifyAtomic: string }
  ): Promise<unknown> {
    const r = await this.fetcher(
      new URL("/rest/v1/rpc/x402_atomic_recovery", this.url),
      {
        method: "POST",
        redirect: "error",
        headers: {
          apikey: this.key,
          Authorization: "Bearer " + this.key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          p_op: op,
          p_key: k,
          p_binding: binding,
          p_challenge: c ?? null,
          p_body: body ?? null,
        }),
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!r.ok) throw Error("atomic store unavailable");
    return r.json();
  }
  async claim(k: string, b: string, amountAtomic: string) {
    const verifyUsd =
      Number(process.env.X402_PRICE_USD) > 0
        ? Number(process.env.X402_PRICE_USD)
        : 0.05;
    return (
      (await this.rpc("claim", k, b, undefined, {
        amountAtomic,
        capAtomic: usdToAtomic(dailyCapUsd()),
        verifyAtomic: usdToAtomic(verifyUsd),
      })) === true
    );
  }
  async read(k: string, b: string) {
    return (await this.rpc("read", k, b)) as RecordBody | null;
  }
  async complete(): Promise<void> {
    throw Error("authenticated recovery required");
  }
  async issue(k: string, b: string, _now: number) {
    const c = await this.rpc("issue", k, b);
    if (typeof c !== "string") throw Error("invalid challenge");
    return c;
  }
  async valid(k: string, b: string, c: string, _now: number) {
    return (await this.rpc("valid", k, b, c)) === true;
  }
  async finish(
    k: string,
    b: string,
    c: string,
    _now: number,
    body: RecordBody
  ) {
    return (await this.rpc("finish", k, b, c, body)) as RecordBody;
  }
}

// Explicit server-side binding; no fallback to process-local storage.
export function bindGalacticPostgres(
  env: {
    SUPABASE_URL?: string;
    SUPABASE_SERVICE_ROLE_KEY?: string;
  },
  fetcher: typeof fetch = fetch
) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw Error("shared atomic storage is not bound");
  }
  return new GalacticPostgresStore(
    env.SUPABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY,
    fetcher
  );
}
