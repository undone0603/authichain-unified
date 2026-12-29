/**
 * Fixed-price $250 verification pilot landing page at /pilot.
 *
 * Zero imports so it stays self-contained and adds no TS5097 ratchet entries.
 */

export const PILOT_PATHS = ["/pilot", "/pilot/"] as const;

export const PILOT_STRIPE_URL =
  "https://buy.stripe.com/28E8wP3R71gWaCubDC1NE0m";

export const PILOT_REQUEST_SOW_MAILTO =
  "mailto:zachary@authichain.com?subject=AuthiChain%20%24250%20Verification%20Pilot%20%E2%80%94%20Request%201-Page%20SOW";

export function isPilotPath(pathname: string): boolean {
  return (PILOT_PATHS as readonly string[]).includes(pathname);
}

const ACCENT = "#4F46E5";

export function renderPilotPage(): string {
  return `<!DOCTYPE html><html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>$250 Verification Pilot — AuthiChain</title>
<meta name="description" content="Fixed-price $250.00 USD service fee (plus applicable Stripe-calculated checkout tax) read-only verification pilot for one MCP/A2A endpoint or one DPP record. Delivered within two business days.">
<link rel="canonical" href="https://authichain.com/pilot">
<meta property="og:type" content="website">
<meta property="og:title" content="$250 Verification Pilot — AuthiChain">
<meta property="og:description" content="Bounded, read-only MCP/A2A endpoint or single DPP record verification pilot. Fixed $250 USD service fee (+ applicable checkout tax). Evidence-linked report in two business days.">
<meta property="og:url" content="https://authichain.com/pilot">
<meta property="og:image" content="https://authichain.com/og-image.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#fff;color:#0f172a;font-family:'Plus Jakarta Sans',system-ui,sans-serif;line-height:1.6}
a{color:${ACCENT};text-decoration:none}
a:focus-visible{outline:2px solid ${ACCENT};outline-offset:3px}
.nav{display:flex;justify-content:space-between;align-items:center;padding:1.2rem 1.5rem;border-bottom:1px solid #e2e8f0;max-width:1040px;margin:0 auto}
.logo{font-weight:700;letter-spacing:-.02em;color:#0f172a;font-size:1.05rem}
.wrap{max-width:1040px;margin:0 auto;padding:0 1.5rem}
.hero{padding:3.75rem 0 2rem}
.eyebrow{display:inline-block;font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.1em;color:${ACCENT};background:#eef2ff;border:1px solid #c7d2fe;border-radius:999px;padding:.3rem .75rem;margin-bottom:1rem}
h1{font-size:clamp(2rem,5vw,3.1rem);font-weight:700;letter-spacing:-.03em;line-height:1.12;margin-bottom:1rem}
.lede{max-width:680px;color:#475569;font-size:1.05rem}
.price-note{margin-top:.85rem;font-size:.88rem;color:#334155}
.cta-row{display:flex;flex-wrap:wrap;gap:.85rem;align-items:center;margin-top:1.75rem}
.btn{display:inline-flex;align-items:center;justify-content:center;font-weight:700;font-size:.9rem;padding:.78rem 1.15rem;border-radius:8px;background:${ACCENT};color:#fff}
.btn.secondary{background:#fff;color:#0f172a;border:1px solid #cbd5e1}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:1.25rem;margin:2rem 0}
.card{border:1px solid #e2e8f0;border-radius:10px;padding:1.6rem;background:#fff;box-shadow:0 1px 2px rgba(15,23,42,.05)}
.card h2{font-size:.8rem;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:${ACCENT};margin-bottom:.75rem}
.card h2.excl{color:#be123c}
.card p,.card li{font-size:.9rem;color:#334155}
.card ul{padding-left:1.15rem;display:flex;flex-direction:column;gap:.45rem}
.panel{border:1px solid #e2e8f0;border-radius:10px;padding:1.6rem;background:#f8fafc;margin:1.5rem 0}
.panel h2{font-size:.8rem;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:#0f172a;margin-bottom:.85rem}
dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:1rem}
dt{font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:#64748b}
dd{margin-top:.2rem;font-size:.88rem;color:#334155}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.82em;background:#f1f5f9;border:1px solid #e2e8f0;border-radius:4px;padding:.08rem .32rem;color:#0f172a}
footer{border-top:1px solid #e2e8f0;padding:2.5rem 0 3rem;margin-top:3rem;display:flex;flex-wrap:wrap;justify-content:space-between;gap:1rem;color:#64748b;font-size:.8rem}
footer .links{display:flex;gap:1.25rem;flex-wrap:wrap}
</style></head><body>
<div class="nav"><a href="/" class="logo">AuthiChain</a><span><a href="/pricing">Pricing</a> · <a href="/x402">x402</a> · <a href="/contact">Contact</a></span></div>
<div class="wrap">
<section class="hero">
<div class="eyebrow">AuthiChain Trust &amp; Verification</div>
<h1>$250 Fixed-Price Verification Pilot</h1>
<p class="lede">A bounded, read-only technical review for teams shipping an MCP/A2A endpoint or a Digital Product Passport (DPP) record. Evidence-linked findings report delivered within two business days (48 hours) of written scope acceptance, agreed test access, and settled payment.</p>
<p class="price-note"><strong>Pricing &amp; tax:</strong> <strong>$250.00 USD</strong> fixed one-time <strong>service fee</strong>. Stripe calculates applicable checkout/sales tax separately based on buyer jurisdiction.</p>
<div class="cta-row">
<a class="btn" href="${PILOT_REQUEST_SOW_MAILTO}">Request 1-Page SOW →</a>
<a class="btn secondary" href="${PILOT_STRIPE_URL}" target="_blank" rel="noopener noreferrer">Pay $250 Service Fee (+ Tax) After Written Scope Acceptance</a>
</div>
</section>

<section class="grid">
<div class="card">
<h2>Track A — One MCP or A2A Endpoint</h2>
<ul>
<li>One buyer-designated public HTTPS MCP or A2A endpoint URL.</li>
<li>One operator-authorized test session where your operator retains account and OAuth control (no credentials emailed).</li>
<li>Covers initialization metadata, <code>tools/list</code> or Agent Card schema inspection against published descriptions, one agreed non-mutating test call on synthetic data, and observed auth/transport/error behavior.</li>
</ul>
</div>
<div class="card">
<h2>Track B — One DPP Record</h2>
<ul>
<li>One buyer-designated Digital Product Passport (DPP) record or test endpoint.</li>
<li>Read-only review of signed payload integrity, issuer/key reference (JWKS), object/identifier binding, and exposed status/expiry fields.</li>
<li>Checks whether a separate verifier outside the issuer's platform can reproduce the verification result.</li>
</ul>
</div>
</section>

<section class="grid">
<div class="card">
<h2>Deliverable &amp; Rubric</h2>
<ul>
<li>Concise, evidence-linked findings report delivered within two business days / 48 hours after written acceptance, agreed access, and settled payment.</li>
<li>Includes test boundaries, client/server and tool versions, UTC timestamps, redacted request/response artifacts, SHA-256 hashes, reproducible steps, and explicit limitations.</li>
<li>Every check is marked <code>PASS</code>, <code>FAIL</code>, <code>INCONCLUSIVE</code>, or <code>BLOCKED</code>. A blocked or unavailable test is never reported as a pass.</li>
</ul>
</div>
<div class="card">
<h2 class="excl">Explicit Exclusions</h2>
<ul>
<li>No production changes, mutating tool calls, emailed credentials, or customer data access.</li>
<li>No penetration testing, vulnerability assessment, load testing, source-code custody, or ongoing SLA support.</li>
<li>No legal opinion, physical-product inspection, or claim that a signature proves physical product facts.</li>
<li>Not a SOC 2, ISO 27001, FIPS 140-2/140-3, FedRAMP, DHS SVIP, or EU conformity assessment/certification.</li>
</ul>
</div>
</section>

<section class="panel">
<h2>Honest Disclosures, Entity &amp; Licensing Boundaries</h2>
<dl>
<div>
<dt>Legal Entity</dt>
<dd>Zachary Kietzman, Sole Proprietor (DBA AuthiChain) — not AuthiChain, Inc.</dd>
</div>
<div>
<dt>Canonical SAM.gov IDs</dt>
<dd><code>UEI: R34XKWRJY9A5</code> · <code>CAGE: 1PUJ6</code></dd>
</div>
<div>
<dt>Cryptographic Posture</dt>
<dd>Post-quantum status is <code>quantum_safe: false</code> until a live ML-DSA-87 key is deployed and verified. Unsigned outputs report <code>signature: null</code>.</dd>
</div>
<div>
<dt>Three-Way Licensing Separation</dt>
<dd>Verification report deliverables are separate from software licensing. <code>protocol/</code> is licensed under <strong>Apache-2.0</strong>. The remainder of AuthiChain Unified is source-available under <strong>PolyForm Small Business / Noncommercial 1.0.0</strong> (commercial license required for &ge;100 people or &ge; inflation-adjusted US$1M prior-year revenue in 2019 dollars). Paying for a verification report grants no commercial software license rights.</dd>
</div>
</dl>
<p style="margin-top:1rem;font-size:.82rem;color:#475569">Before payment or testing begins, both parties confirm the one-page scope, exclusions, technical contact, and report-acceptance owner in writing. Questions: <a href="mailto:zachary@authichain.com">zachary@authichain.com</a>.</p>
</section>

<footer>
<span>&copy; 2026 Zachary Kietzman (DBA AuthiChain)</span>
<div class="links">
<a href="/">Home</a>
<a href="/pricing">Pricing</a>
<a href="/x402">x402</a>
<a href="/dpp">EU DPP</a>
<a href="/contact">Contact</a>
</div>
</footer>
</div></body></html>`;
}
