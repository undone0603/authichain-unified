/**
 * HTTP routes for Stellar Seal mode.
 * POST /api/stellar-seal/mint
 * POST /api/stellar-seal/verify
 */
import type { Hono } from "hono";
import { mintStellarSeal, verifyStellarSeal } from "./stellar-seal";

export function registerStellarSealRoutes(app: Hono<any>) {
  app.post("/api/stellar-seal/mint", async c => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    const b = body as Record<string, unknown>;
    const productId = typeof b.productId === "string" ? b.productId : "";
    const issuedAt =
      typeof b.issuedAt === "string" ? b.issuedAt : undefined;
    const pack =
      b.pack === "launch" || b.pack === "starter" ? b.pack : "starter";
    const locationHash =
      typeof b.locationHash === "string" ? b.locationHash : undefined;

    try {
      const result = mintStellarSeal({
        productId,
        issuedAt,
        pack,
        locationHash,
      });
      return c.json({
        ...result,
        verifyPath: "/api/stellar-seal/verify",
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "mint_failed";
      if (msg === "invalid_product_id") {
        return c.json({ error: msg }, 400);
      }
      return c.json({ error: "mint_failed", detail: msg }, 500);
    }
  });

  app.post("/api/stellar-seal/verify", async c => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    const b = body as Record<string, unknown>;
    const productId = typeof b.productId === "string" ? b.productId : "";
    const issuedAt = typeof b.issuedAt === "string" ? b.issuedAt : "";
    const seed = typeof b.seed === "string" ? b.seed : "";
    const pack = typeof b.pack === "string" ? b.pack : undefined;

    if (!productId || !issuedAt || !seed) {
      return c.json(
        { error: "productId, issuedAt, and seed are required" },
        400
      );
    }

    const verdict = verifyStellarSeal({ productId, issuedAt, seed, pack });
    return c.json(verdict);
  });
}
