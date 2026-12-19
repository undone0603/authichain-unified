// @vitest-environment node
import { it, expect, vi } from "vitest";
import { Wallet } from "ethers";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deliverGalactic,
  galacticBinding,
  galacticRequirement,
} from "./galactic-settlement";
it("actual settlement adapter with synthetic signed authorizations, atomic claim and restart", async () => {
  const payer = Wallet.createRandom(),
    merchant = Wallet.createRandom();
  const r = galacticRequirement(merchant.address);
  const a = {
    from: payer.address,
    to: merchant.address,
    value: "10000",
    validAfter: "1",
    validBefore: "9999999999",
    nonce: "0x" + "a".repeat(64),
  };
  const types = {
    TransferWithAuthorization: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
    ],
  };
  const signature = await payer.signTypedData(
    {
      name: "USD Coin",
      version: "2",
      chainId: 8453,
      verifyingContract: r.asset,
    },
    types,
    a
  );
  const raw = {
    x402Version: 2,
    resource: { url: r.resource },
    accepted: {
      scheme: "exact",
      network: "eip155:8453",
      asset: r.asset,
      payTo: r.payTo,
      amount: "10000",
    },
    payload: { authorization: a, signature },
  };
  const header = Buffer.from(JSON.stringify(raw)).toString("base64");
  const bindingSignature = await payer.signMessage(galacticBinding(a, r));
  const dir = mkdtempSync(join(tmpdir(), "galactic-adapter-")),
    file = join(dir, "db");
  let db = new DatabaseSync(file);
  db.exec(
    "PRAGMA synchronous=FULL; CREATE TABLE claims(k TEXT PRIMARY KEY,body TEXT)"
  );
  const store = {
    claim: async (k: string) =>
      db.prepare("INSERT OR IGNORE INTO claims VALUES (?,NULL)").run(k)
        .changes === 1,
    read: async (k: string) => {
      const row = db.prepare("SELECT body FROM claims WHERE k=?").get(k);
      return row?.body ? JSON.parse(String(row.body)) : null;
    },
    complete: async (k: string, b: unknown) => {
      db.prepare("UPDATE claims SET body=? WHERE k=? AND body IS NULL").run(
        JSON.stringify(b),
        k
      );
    },
  };
  const input = {
    header,
    bindingSignature,
    payTo: merchant.address,
    store,
    now: 100,
  };
  vi.stubEnv("X402_FACILITATOR_URL", "https://fixture.invalid");
  let calls = 0;
  const stub = vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
    expect(String(url)).toBe("https://fixture.invalid/settle");
    calls++;
    await new Promise(r => setTimeout(r, 15));
    return new Response(
      JSON.stringify({ success: true, transaction: "0x" + "b".repeat(64) })
    );
  });
  try {
    await expect(
      deliverGalactic({
        ...input,
        bindingSignature: await merchant.signMessage(galacticBinding(a, r)),
      })
    ).rejects.toThrow();
    const results = await Promise.all(
      Array.from({ length: 32 }, () => deliverGalactic(input))
    );
    expect(calls).toBe(1);
    expect(results.filter(x => "txHint" in x)).toHaveLength(1);
    db.close();
    db = new DatabaseSync(file);
    const recovered = await deliverGalactic(input);
    expect(recovered.status).toBe("pending");
    expect(calls).toBe(1);
    expect(db.prepare("SELECT count(*) n FROM claims").get()?.n).toBe(1);
  } finally {
    stub.mockRestore();
    vi.unstubAllEnvs();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
