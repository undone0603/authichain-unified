// Isolated local SQLite implementation; not a production Worker binding.
import { verifyMessage } from "ethers";
import {
  authenticateGalactic,
  type GalacticStore,
  type RecordBody,
} from "./galactic-settlement";
import { reconcileBase, findAuthorization, type Rpc } from "./galactic-chain";
import { GALACTIC_EVIDENCE } from "./galactic-evidence";
type Input = Parameters<typeof authenticateGalactic>[0];
export interface GalacticRecoveryStore extends GalacticStore {
  issue(k: string, binding: string, now: number): string | Promise<string>;
  valid(
    k: string,
    binding: string,
    c: string,
    now: number
  ): boolean | Promise<boolean>;
  finish(
    k: string,
    binding: string,
    c: string,
    now: number,
    body: RecordBody
  ): RecordBody | Promise<RecordBody>;
}
export function recoveryMessage(binding: string, challenge: string) {
  return JSON.stringify(["AuthiChain receipt recovery v1", binding, challenge]);
}
const time = () => Math.floor(Date.now() / 1000);
export function issueRecovery(input: Input, store: GalacticRecoveryStore) {
  const { key, binding } = authenticateGalactic(input);
  return store.issue(key, binding, time());
}
export async function recoverGalactic(
  input: Input & {
    challenge: string;
    recoverySignature: string;
    tx?: string;
    range?: { from: string; to: string };
    store: GalacticRecoveryStore;
    rpc?: Rpc;
  }
) {
  const { key, binding, a, payer } = authenticateGalactic(input);
  if (
    verifyMessage(
      recoveryMessage(binding, input.challenge),
      input.recoverySignature
    ).toLowerCase() !== payer ||
    !(await input.store.valid(key, binding, input.challenge, time()))
  )
    throw Error("recovery authentication");
  const old = await input.store.read(key, binding);
  if (old)
    return {
      status: "delivered",
      body: await input.store.finish(
        key,
        binding,
        input.challenge,
        time(),
        old
      ),
    };
  const tx =
    input.tx ??
    (input.range
      ? await findAuthorization(a, input.range.from, input.range.to, input.rpc)
      : null);
  if (!tx) return { status: "pending" };
  const proof = await reconcileBase(a, tx, input.rpc);
  if (!proof) return { status: "pending" };
  const body = { ...proof, evidence: GALACTIC_EVIDENCE };
  return {
    status: "delivered",
    body: await input.store.finish(key, binding, input.challenge, time(), body),
  };
}
