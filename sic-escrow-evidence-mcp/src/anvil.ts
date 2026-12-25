/**
 * Public Anvil development accounts from the Foundry book. They are shared by every local Anvil,
 * published openly, and hold no value. sic-escrow's script/DeployLocal.s.sol funds #3 with mock USDC.
 * The demo refuses to load these keys unless the RPC is local and reports chain id 31337 or 1337.
 * Never put a real key in this file or in any doc; use SIC_PRIVATE_KEY from your environment.
 */
export const ANVIL = {
  deployer: { address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" },
  treasury: { address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" },
  arbiter: { address: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" },
  poster: {
    address: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
    privateKey: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  },
  worker: {
    address: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
    privateKey: "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  },
} as const;

export const LOCAL_CHAIN_IDS = [31337, 1337];

export function assertLocalRpc(rpcUrl: string): void {
  const host = new URL(rpcUrl).hostname;
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) {
    throw new Error(`The demo uses public Anvil keys and only runs against a local RPC. Refusing ${host}.`);
  }
}
