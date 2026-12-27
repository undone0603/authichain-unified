// Worker-only entry: wrangler precompiles the .wasm import into a
// WebAssembly.Module (Workers forbid compiling wasm from bytes at runtime).
// Loaded through a dynamic import in pq-runtime.ts, only when
// RECEIPT_PQ_SIGNING_KEY is set, so Node tests never evaluate this file.
import temperPqWasm from "./temper_pq.wasm";

export default temperPqWasm as WebAssembly.Module;
