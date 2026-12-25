/**
 * EXPERIMENTAL: lazy runtime for the Temper PQ co-signer on authichain-com.
 * Nothing here runs unless RECEIPT_PQ_SIGNING_KEY is bound; with it unset the
 * x402 receipt and every other route behave exactly as before.
 */
import {
  instantiatePqTemper,
  loadPqReceiptSigner,
  type PqEnv,
  type PqSignatureEntry,
  type PqTemper,
} from "./pq-temper";

export type PqModuleLoader = () => Promise<WebAssembly.Module>;

const bundledModule: PqModuleLoader = () =>
  import("./pq-temper-module").then(m => m.default);

let cached: { loader: PqModuleLoader; temper: Promise<PqTemper> } | null = null;

export function loadPqTemper(
  loader: PqModuleLoader = bundledModule
): Promise<PqTemper> {
  if (!cached || cached.loader !== loader) {
    const temper = loader().then(instantiatePqTemper);
    // A failed load is not cached, so a later request can retry.
    temper.catch(() => {
      if (cached?.temper === temper) cached = null;
    });
    cached = { loader, temper };
  }
  return cached.temper;
}

export function pqConfigured(env: PqEnv | undefined): boolean {
  return Boolean((env?.RECEIPT_PQ_SIGNING_KEY || "").trim());
}

/**
 * Returns a co-signer for x402 receipts, or undefined when PQ is not
 * configured. The co-signer never throws: any failure yields null, which the
 * receipt route treats as "omit pq_signatures".
 */
export function pqCoSignerFor(
  env: PqEnv | undefined,
  loader: PqModuleLoader = bundledModule
): ((jws: string) => Promise<PqSignatureEntry[] | null>) | undefined {
  if (!pqConfigured(env)) return undefined;
  return async jws => {
    try {
      const t = await loadPqTemper(loader);
      const signer = loadPqReceiptSigner(t, env);
      if (!signer) return null;
      return signer.sign(jws);
    } catch {
      return null;
    }
  };
}
