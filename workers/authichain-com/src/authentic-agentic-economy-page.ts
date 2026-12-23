/**
 * Public positioning page at /authentic-agentic-economy.
 *
 * AuthiChain's own brand is "the Authentic Economy". The industry term is
 * "the agentic economy". This page is the join: agents can already pay and
 * call tools; they still need a machine-verifiable check that a physical
 * product, passport, or claim is real. Only live estate capabilities are
 * claimed. External papers are labeled as context, not AuthiChain research.
 */

import {
  ESTATE_BASE_CSS,
  ESTATE_FONTS_LINK,
  estateCtaBand,
  estateCssVars,
  estateFeatures,
  estateFooter,
  estateHero,
  estateNav,
  estateSkipLink,
  estateSteps,
  estateTrust,
} from "../../_shared/estate-landing.ts";

export const AUTHENTIC_AGENTIC_ECONOMY_PATHS = [
  "/authentic-agentic-economy",
  "/authentic-agentic-economy/",
] as const;

export const AUTHENTIC_AGENTIC_ECONOMY = {
  canonicalPath: "/authentic-agentic-economy",
  canonicalUrl: "https://authichain.com/authentic-agentic-economy",
  title: "The authentic agentic economy — AuthiChain",
  description: "AuthiChain is trust and economic coordination infrastructure for autonomous software, connecting agents and organizations through verifiable identity, explicit authorization, evidence, interoperability, execution accountability, and accountable machine-to-machine commerce.",
} as const;

export function isAuthenticAgenticEconomyPath(pathname: string): boolean {
  return (AUTHENTIC_AGENTIC_ECONOMY_PATHS as readonly string[]).includes(
    pathname
  );
}

function esc(value: unknown): string {
  return String(value ?? "").replace(
    /[<>&"']/g,
    c =>
      ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[
        c
      ] as string
  );
}

const PAGE_CSS = `${estateCssVars("authichain")}
${ESTATE_BASE_CSS}
.sources { padding: 56px 20px; }
.sources .wrap { max-width: 1120px; }
.sources ul { list-style: none; display: grid; gap: 12px; margin-top: 24px; }
.sources li { border: 1px solid var(--border); border-radius: var(--radius); padding: 1.15rem 1.25rem; background: var(--bg); }
.sources li a { font-weight: 600; }
.sources .cite { display: block; color: var(--text-dim); font-size: .92rem; margin-top: .35rem; }
`;

const JSON_LD = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": "https://authichain.com/#organization",
      name: "AuthiChain",
      url: "https://authichain.com",
      slogan: "Trust infrastructure for the autonomous software economy",
      description: AUTHENTIC_AGENTIC_ECONOMY.description,
    },
    {
      "@type": "WebPage",
      "@id": `${AUTHENTIC_AGENTIC_ECONOMY.canonicalUrl}#webpage`,
      url: AUTHENTIC_AGENTIC_ECONOMY.canonicalUrl,
      name: AUTHENTIC_AGENTIC_ECONOMY.title,
      description: AUTHENTIC_AGENTIC_ECONOMY.description,
      isPartOf: { "@id": "https://authichain.com/#organization" },
    },
    {
      "@type": "Article",
      headline: "The authentic agentic economy",
      description: AUTHENTIC_AGENTIC_ECONOMY.description,
      url: AUTHENTIC_AGENTIC_ECONOMY.canonicalUrl,
      author: { "@type": "Organization", name: "AuthiChain" },
    },
    {
      "@type": "FAQPage",
      mainEntity: [
        {
          "@type": "Question",
          name: "What is the authentic agentic economy?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "Autonomous software can discover services and execute tasks, but independent systems still need verifiable identity, explicit authority, trustworthy evidence, interoperable interfaces, and accountable settlement.",
          },
        },
        {
          "@type": "Question",
          name: "How do agents pay AuthiChain?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "Funded agents verify a product for $0.05 USDC on Base via the live x402 rail — not Polygon $QRON. Unpaid POST /api/x402 returns HTTP 402. Public docs are at /x402. The human money path remains EU DPP Readiness on Stripe.",
          },
        },
        {
          "@type": "Question",
          name: "Does this replace a Digital Product Passport for people?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "No. Humans still enroll and activate DPP Readiness. The same certificate is what an agent should query before it transacts, so the passport is machine-readable rather than a PDF for humans only.",
          },
        },
      ],
    },
  ],
};

function sources(): string {
  const items: Array<{ href: string; title: string; cite: string }> = [
    {
      href: "https://arxiv.org/abs/2602.14219",
      title:
        "The Agent Economy: A Blockchain-Based Foundation for Autonomous AI Agents",
      cite: "Xu (2026), arXiv:2602.14219. Identity, MCP tooling, and settlement as layers an agent economy needs — not an AuthiChain paper.",
    },
    {
      href: "https://papers.ssrn.com/sol3/papers.cfm?abstract_id=6068907",
      title: "Digital Product Passports as Agentic Supply Chain Infrastructure",
      cite: "Teikari & Fuenmayor (2026), SSRN 6068907. DPPs have to be machine-queryable or purchasing agents cannot trust sustainability and authenticity claims.",
    },
    {
      href: "https://github.com/erc-8004/erc-8004-contracts/blob/master/ERC8004SPEC.md",
      title: "ERC-8004: Trustless Agents",
      cite: "On-chain identity, reputation, and validation registries for agents. AuthiChain's product certificates are the physical-world authenticity counterpart, not an ERC-8004 implementation claim.",
    },
    {
      href: "https://www.galaxy.com/insights/research/zero-human-companies-ai-agents-defi-crypto",
      title: "Agentic Capital Markets / zero-human companies",
      cite: "Galaxy (2026). Agents as economic actors still need a fact layer before they spend. AuthiChain is that layer for physical goods.",
    },
    {
      href: "https://authichain.govchain.us/x402",
      title: "AuthiChain x402 agent pay (live)",
      cite: "Estate capability: $0.05 USDC on Base per verification. Health at GET /api/x402/health. Unpaid POST returns HTTP 402.",
    },
  ];
  const lis = items
    .map(
      it =>
        `<li><a href="${esc(it.href)}">${esc(it.title)}</a><span class="cite">${esc(it.cite)}</span></li>`
    )
    .join("");
  return `<section class="sources estate-section" id="sources">
  <div class="wrap">
    <p class="section-tag">Sources</p>
    <h2>Public research this category sits in</h2>
    <p class="section-sub">These are not AuthiChain whitepapers. They describe the gap: agents need identity, settlement, and a way to check physical-world claims. AuthiChain ships the authenticity check.</p>
    <ul>${lis}</ul>
  </div>
</section>`;
}

/** Renders the authentic agentic economy page. */
export function renderAuthenticAgenticEconomyPage(): string {
  const p = AUTHENTIC_AGENTIC_ECONOMY;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(p.title)}</title>
<meta name="description" content="${esc(p.description)}">
<link rel="canonical" href="${esc(p.canonicalUrl)}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<meta name="theme-color" content="#4F46E5">
<meta name="robots" content="index, follow, max-image-preview:large">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(p.title)}">
<meta property="og:description" content="${esc(p.description)}">
<meta property="og:url" content="${esc(p.canonicalUrl)}">
<meta property="og:image" content="https://authichain.com/og-image.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(p.title)}">
<meta name="twitter:description" content="${esc(p.description)}">
<script type="application/ld+json">${JSON.stringify(JSON_LD).replace(/<\/script/gi, "<\\/script")}</script>
${ESTATE_FONTS_LINK}
<style>
${PAGE_CSS}
</style>
</head>
<body>
${estateSkipLink()}
${estateNav(
  "authichain",
  [
    { href: "/authentic-agentic-economy", label: "Agentic economy" },
    { href: "/x402", label: "x402" },
    { href: "/pricing", label: "Pricing" },
    { href: "/contact", label: "Contact" },
  ],
  { href: "/pricing", label: "View pricing" }
)}
<main id="main">
${estateHero({
  eyebrow: "Trust infrastructure for the autonomous software economy",
  title: "Autonomous software needs verifiable trust.",
  lede: "AuthiChain is a trust and economic coordination layer for autonomous software. It connects agents and organizations through independently verifiable interactions: Discover. Authorize. Execute. Verify. Settle.",
  lead: {
    href: "/mcp/install",
    label: "Connect through MCP",
  },
  actions: [
    { href: "/.well-known/agent-card.json", label: "A2A agent card", primary: false },
    { href: "/api/agent-store/catalog", label: "Service catalog", primary: false },
    { href: "/pricing", label: "Commercial offers", primary: false },
  ],
})}
${estateTrust([{ value: "MCP + A2A", label: "Agent interoperability" }, { value: "Evidence", label: "Signed-record verification" }, { value: "Bounded", label: "Human-authorized commerce" }])}
${estateFeatures(
  "Trust infrastructure that works with existing software",
  "AuthiChain coordinates across existing agents, tools, evidence systems, and payment rails. The public interfaces expose bounded capabilities rather than claiming universal certification.",
  [
    {
      title: "Discover services",
      body: "Public AI Catalog, ARD, MCP Server Card, A2A Agent Card, and Agent Store surfaces help software discover AuthiChain capabilities and their published boundaries.",
    },
    {
      title: "Verify evidence",
      body: "Read-only MCP tools inspect provenance and verify published signed records and attestations. A valid signature or registry match does not establish physical authenticity, ownership, or custody.",
    },
    {
      title: "Coordinate bounded work",
      body: "The Agent Store exposes non-binding service quotes. The $250 MCP/A2A interoperability review is human-reviewed and requires written scope acceptance plus independently confirmed settled payment before work begins.",
    },
    {
      title: "Preserve existing rails",
      body: "Existing EU DPP and product identity offerings remain available. x402 paid verification uses its live HTTP 402 terms; human Stripe checkout remains a human action. Discovery never authorizes spending.",
    },
  ],
  "live"
)}
${estateSteps(
  "A verifiable interaction lifecycle",
  "The sequence is a coordination model, not a claim that every step is currently automated or authorized.",
  [
    {
      title: "Discover",
      body: "Read public catalogs and cards to identify available services, endpoints, protocol versions, and stated limitations.",
    },
    {
      title: "Authorize",
      body: "The owner or authorized buyer defines scope, budget, identity, and delegation. A quote or budget ceiling is never payment authorization.",
    },
    {
      title: "Execute",
      body: "An agent invokes only the tools and actions permitted by its explicit delegation. Consequential commitments remain subject to their required human controls.",
    },
    {
      title: "Verify",
      body: "A separate evaluator checks the exact artifact, signature, provenance, and execution evidence. Agent-generated evidence is not independent acceptance.",
    },
    {
      title: "Settle",
      body: "Payment and delivery are reconciled against authoritative receipts and agreed acceptance criteria. No work begins on the manual pilot before written scope and settled payment.",
    },
  ],
  "how"
)}
${sources()}
${estateCtaBand({
  title: "Integrate trust into autonomous software",
  lede: "Start with the public MCP and A2A interfaces, inspect the machine-readable service catalog, or discuss a bounded interoperability review.",
  actions: [
    { href: "/mcp/install", label: "Connect through MCP", primary: false },
    { href: "/api/agent-store/catalog", label: "Inspect service catalog", primary: false },
    { href: "/contact", label: "Contact AuthiChain", primary: false },
  ],
})}
</main>
${estateFooter(
  "authichain",
  [
    {
      heading: "Start",
      links: [
        { href: "/pricing", label: "DPP checkout" },
        { href: "/pricing", label: "Pricing" },
        { href: "/onboard", label: "Onboard" },
      ],
    },
    {
      heading: "Agents",
      links: [
        {
          href: "/authentic-agentic-economy",
          label: "Authentic agentic economy",
        },
        { href: "/x402", label: "x402 agent pay" },
        { href: "/protocol", label: "Open protocol" },
      ],
    },
    {
      heading: "Company",
      links: [
        { href: "/contact", label: "Contact" },
        { href: "/digital-product-passport", label: "EU DPP" },
        { href: "/vs", label: "Compare" },
      ],
    },
  ],
  "Polygon · ERC-721 · x402 · EU DPP"
)}
</body>
</html>`;
}
