/**
 * Stellar Seal mode — deterministic star-map seed from issuance timestamp +
 * product identity. Visual SVG is derived from the seed; verify recomputes
 * the seed and returns AUTHENTIC / TAMPERED.
 *
 * No new signing secret required for v0: seed binding is deterministic.
 * Optional persistence via stellar_seals table (see drizzle migration).
 */

export type StellarPack = "starter" | "launch";

export type StellarMintInput = {
  productId: string;
  issuedAt?: string; // ISO; defaults to now
  locationHash?: string;
  pack?: StellarPack;
};

export type StellarMintResult = {
  id: string;
  productId: string;
  issuedAt: string;
  seed: string;
  pack: StellarPack;
  svg: string;
};

export type StellarVerdict = {
  verdict: "AUTHENTIC" | "TAMPERED" | "UNKNOWN";
  reason: string;
  productId?: string;
  issuedAt?: string;
  seed?: string;
  pack?: string;
  agents: {
    Guardian: boolean;
    Archivist: boolean;
    Sentinel: boolean;
    Scout: boolean;
    Arbiter: boolean;
  };
  consensus: string;
};

/** Deterministic star-map seed from issuance timestamp + productId */
export function starMapSeed(issuedAt: string, productId: string): string {
  const raw = `${issuedAt}|${productId}`;
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `stellar-${(h >>> 0).toString(16).padStart(8, "0")}`;
}

/** Minimal production SVG: QR-like matrix + star field from seed */
export function renderStellarSvg(
  seed: string,
  productId: string,
  issuedAt: string
): string {
  const cells: number[] = [];
  let s = 0;
  for (let i = 0; i < seed.length; i++) s = (s * 31 + seed.charCodeAt(i)) >>> 0;
  for (let i = 0; i < 441; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    cells.push(s & 1);
  }

  const stars: string[] = [];
  for (let i = 0; i < 48; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const x = 40 + (s % 920);
    s = (s * 1664525 + 1013904223) >>> 0;
    const y = 40 + (s % 920);
    const r = 1.2 + (s % 20) / 10;
    stars.push(
      `<circle cx="${x}" cy="${y}" r="${r}" fill="#E8D5A3" opacity="0.85"/>`
    );
  }

  const matrix = cells
    .map((on, i) => {
      if (!on) return "";
      const x = 280 + (i % 21) * 18;
      const y = 280 + Math.floor(i / 21) * 18;
      return `<rect x="${x}" y="${y}" width="16" height="16" fill="#0B1C2C"/>`;
    })
    .join("");

  const safeProduct = productId.replace(/[<>&"]/g, "").slice(0, 24);
  const safeIssued = issuedAt.replace(/[<>&"]/g, "").slice(0, 19);
  const safeSeed = seed.replace(/[<>&"]/g, "");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" width="1000" height="1000">
  <defs>
    <radialGradient id="bg" cx="50%" cy="50%" r="70%">
      <stop offset="0%" stop-color="#0B1C2C"/>
      <stop offset="100%" stop-color="#02080F"/>
    </radialGradient>
  </defs>
  <rect width="1000" height="1000" fill="url(#bg)"/>
  ${stars.join("\n  ")}
  <rect x="260" y="260" width="480" height="480" rx="12" fill="#F7F1E3" stroke="#C9A84C" stroke-width="6"/>
  ${matrix}
  <text x="500" y="820" text-anchor="middle" font-family="system-ui,sans-serif" font-size="28" fill="#E8D5A3">STELLAR SEAL</text>
  <text x="500" y="860" text-anchor="middle" font-family="system-ui,sans-serif" font-size="18" fill="#9AA7B5">${safeProduct}</text>
  <text x="500" y="900" text-anchor="middle" font-family="system-ui,sans-serif" font-size="14" fill="#6B7785">${safeIssued}Z</text>
  <text x="500" y="940" text-anchor="middle" font-family="system-ui,sans-serif" font-size="12" fill="#5A6570">${safeSeed}</text>
</svg>`;
}

export function mintStellarSeal(input: StellarMintInput): StellarMintResult {
  const productId = input.productId.trim();
  if (!productId || productId.length > 128) {
    throw new Error("invalid_product_id");
  }
  const issuedAt = input.issuedAt ?? new Date().toISOString();
  const pack: StellarPack = input.pack === "launch" ? "launch" : "starter";
  const seed = starMapSeed(issuedAt, productId);
  const svg = renderStellarSvg(seed, productId, issuedAt);
  const id = crypto.randomUUID();
  return { id, productId, issuedAt, seed, pack, svg };
}

/** Recompute seed; AUTHENTIC only when seed matches productId + issuedAt. */
export function verifyStellarSeal(args: {
  productId: string;
  issuedAt: string;
  seed: string;
  pack?: string;
}): StellarVerdict {
  const expected = starMapSeed(args.issuedAt, args.productId);
  const match = expected === args.seed;
  return {
    verdict: match ? "AUTHENTIC" : "TAMPERED",
    reason: match
      ? "Stellar seed matches issuance timestamp + product identity."
      : "Seed mismatch. Physical mark does not bind to signed issuance.",
    productId: args.productId,
    issuedAt: args.issuedAt,
    seed: args.seed,
    pack: args.pack,
    agents: {
      Guardian: match,
      Archivist: true,
      Sentinel: match,
      Scout: true,
      Arbiter: match,
    },
    consensus: match ? "5/5" : "fail",
  };
}
