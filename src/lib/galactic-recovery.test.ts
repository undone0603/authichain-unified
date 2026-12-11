// @vitest-environment node
import { it, expect, vi } from "vitest";
import { Wallet, id, zeroPadValue, toBeHex } from "ethers";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deliverGalactic,
  galacticBinding,
  galacticRequirement,
} from "./galactic-settlement";
import { GalacticSqliteStore } from "./galactic-sqlite-test-store";
import {
  issueRecovery,
  recoverGalactic,
  recoveryMessage,
} from "./galactic-recovery";
import { baseReadRpc, reconcileBase, type Rpc } from "./galactic-chain";
it("recovers paid result without resettlement", async () => {
  const payer = Wallet.createRandom(),
    merchant = Wallet.createRandom(),
    r = galacticRequirement(merchant.address);
  const a = {
    from: payer.address,
    to: merchant.address,
    value: "10000",
    validAfter: "1",
    validBefore: "9999999999",
    nonce: "0x" + "a".repeat(64),
  };
  const types = {
    TransferWithAuthorization: Object.entries({
      from: "address",
      to: "address",
      value: "uint256",
      validAfter: "uint256",
      validBefore: "uint256",
      nonce: "bytes32",
    }).map(([name, type]) => ({ name, type })),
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
  const header = Buffer.from(
    JSON.stringify({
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
    })
  ).toString("base64");
  const binding = galacticBinding(a, r),
    bindingSignature = await payer.signMessage(binding),
    input = { header, bindingSignature, payTo: merchant.address };
  const dir = mkdtempSync(join(tmpdir(), "galactic-")),
    file = join(dir, "db");
  let db = new DatabaseSync(file),
    store = new GalacticSqliteStore(db);
  const tx = "0x" + "b".repeat(64),
    blockHash = "0x" + "c".repeat(64),
    blockNumber = "0x100",
    log = { address: r.asset, transactionHash: tx, blockHash, blockNumber };
  const logs = [
    {
      ...log,
      logIndex: "0x1",
      topics: [
        id("AuthorizationUsed(address,bytes32)"),
        zeroPadValue(a.from, 32),
        a.nonce,
      ],
      data: "0x",
    },
    {
      ...log,
      logIndex: "0x2",
      topics: [
        id("Transfer(address,address,uint256)"),
        zeroPadValue(a.from, 32),
        zeroPadValue(a.to, 32),
      ],
      data: toBeHex(10000, 32),
    },
  ];
  const receipt = {
    transactionHash: tx,
    blockHash,
    blockNumber,
    status: "0x1",
    logs,
  };
  const rpc: Rpc = async (m, p) => {
    if (m === "eth_chainId") return "0x2105";
    if (m === "eth_getLogs") return [logs[0]];
    if (m === "eth_getTransactionReceipt") return receipt;
    if (m === "eth_getBlockByNumber")
      return {
        number: p[0] === "finalized" ? "0x120" : blockNumber,
        hash: blockHash,
        timestamp: "0x64",
      };
    throw Error("unexpected RPC");
  };
  vi.stubEnv("X402_FACILITATOR_URL", "https://fixture.invalid");
  const f = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(Error("lost response"));
  try {
    expect((await deliverGalactic({ ...input, store, now: 100 })).status).toBe(
      "pending"
    );
    expect(f).toHaveBeenCalledTimes(1);
    db.close();
    db = new DatabaseSync(file);
    store = new GalacticSqliteStore(db);
    const challenge = await issueRecovery(input, store),
      recoverySignature = await payer.signMessage(
        recoveryMessage(binding, challenge)
      );
    const args = {
      ...input,
      store,
      challenge,
      recoverySignature,
      range: { from: "0x100", to: "0x120" },
      rpc,
    };
    await expect(
      recoverGalactic({
        ...args,
        recoverySignature: await merchant.signMessage(
          recoveryMessage(binding, challenge)
        ),
      })
    ).rejects.toThrow();
    expect(await recoverGalactic({ ...args, rpc: async () => null })).toEqual({
      status: "pending",
    });
    const wrongNonce = structuredClone(receipt);
    wrongNonce.logs[0].topics[2] = "0x" + "d".repeat(64);
    const wrongAmount = structuredClone(receipt);
    wrongAmount.logs[1].data = toBeHex(9999, 32);
    const wrongPayer = structuredClone(receipt);
    wrongPayer.logs[1].topics[1] = zeroPadValue(merchant.address, 32);
    const wrongOrder = structuredClone(receipt);
    wrongOrder.logs[1].logIndex = "0x3";
    for (const bad of [
      wrongNonce,
      wrongAmount,
      wrongPayer,
      wrongOrder,
      { ...receipt, status: "0x0" },
      { ...receipt, logs: [...logs, logs[0]] },
    ]) {
      expect(
        await reconcileBase(a, tx, async (m, p) =>
          m === "eth_getTransactionReceipt" ? bad : rpc(m, p)
        )
      ).toBeNull();
    }
    expect(
      await reconcileBase(a, tx, async (m, p) =>
        m === "eth_chainId" ? "0x1" : rpc(m, p)
      )
    ).toBeNull();
    expect(
      await reconcileBase(a, tx, async (m, p) =>
        m === "eth_getBlockByNumber" && p[0] === "finalized"
          ? { number: "0xff" }
          : rpc(m, p)
      )
    ).toBeNull();
    expect(
      await reconcileBase(a, tx, async (m, p) =>
        m === "eth_getBlockByNumber" && p[0] !== "finalized"
          ? {
              hash: "0x" + "d".repeat(64),
              number: blockNumber,
              timestamp: "0x64",
            }
          : rpc(m, p)
      )
    ).toBeNull();
    await expect(
      baseReadRpc()("eth_sendRawTransaction", ["0x00"])
    ).rejects.toThrow("read-only");
    const concurrent = await Promise.allSettled(
      Array.from({ length: 24 }, () => recoverGalactic(args))
    );
    const accepted = concurrent.filter(x => x.status === "fulfilled");
    expect(accepted).toHaveLength(1);
    const recovered = (accepted[0] as PromiseFulfilledResult<unknown>).value;
    expect(recovered).toMatchObject({
      status: "delivered",
      body: { txHash: tx },
    });
    await expect(recoverGalactic(args)).rejects.toThrow();
    const c2 = await issueRecovery(input, store);
    expect(
      await recoverGalactic({
        ...args,
        challenge: c2,
        recoverySignature: await payer.signMessage(
          recoveryMessage(binding, c2)
        ),
        rpc: async () => {
          throw Error("no query");
        },
      })
    ).toEqual(recovered);
    expect(f).toHaveBeenCalledTimes(1);
    expect(
      db.prepare("SELECT count(*) n FROM claims WHERE body IS NOT NULL").get()
        ?.n
    ).toBe(1);
  } finally {
    f.mockRestore();
    vi.unstubAllEnvs();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
