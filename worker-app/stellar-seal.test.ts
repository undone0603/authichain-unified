import { describe, expect, it } from "vitest";
import {
  mintStellarSeal,
  starMapSeed,
  verifyStellarSeal,
} from "./stellar-seal";

describe("stellar-seal", () => {
  it("seed is deterministic", () => {
    const a = starMapSeed("2026-12-21T18:00:00.000Z", "sku-1");
    const b = starMapSeed("2026-12-21T18:00:00.000Z", "sku-1");
    expect(a).toBe(b);
    expect(a.startsWith("stellar-")).toBe(true);
  });

  it("different product or time yields different seed", () => {
    const base = starMapSeed("2026-12-21T18:00:00.000Z", "sku-1");
    expect(starMapSeed("2026-12-21T18:00:01.000Z", "sku-1")).not.toBe(base);
    expect(starMapSeed("2026-12-21T18:00:00.000Z", "sku-2")).not.toBe(base);
  });

  it("mint + verify AUTHENTIC", () => {
    const m = mintStellarSeal({ productId: "luxury-watch-001", pack: "launch" });
    expect(m.svg).toContain("STELLAR SEAL");
    expect(m.svg).toContain("luxury-watch-001");
    const v = verifyStellarSeal({
      productId: m.productId,
      issuedAt: m.issuedAt,
      seed: m.seed,
      pack: m.pack,
    });
    expect(v.verdict).toBe("AUTHENTIC");
    expect(v.consensus).toBe("5/5");
  });

  it("tampered seed is TAMPERED", () => {
    const m = mintStellarSeal({ productId: "sku-x" });
    const v = verifyStellarSeal({
      productId: m.productId,
      issuedAt: m.issuedAt,
      seed: "stellar-deadbeef",
    });
    expect(v.verdict).toBe("TAMPERED");
  });

  it("rejects empty productId", () => {
    expect(() => mintStellarSeal({ productId: "  " })).toThrow("invalid_product_id");
  });
});
