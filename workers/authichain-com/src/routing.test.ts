/**
 * authichain.com path routing and sitemap truthfulness.
 *
 * The fault being guarded: this worker used to end with an unconditional
 * `return new Response(HTML)`, so every unmatched URL answered 200 with the
 * homepage. That made the sitemap unfalsifiable — it could list /about, /book
 * and /authichain/pilots, none of which had a handler anywhere, and every one
 * would "work". The last test here is the point of the whole file: it walks the
 * sitemap this worker serves and requires every URL in it to really resolve.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { planPaymentLink } from "../../../src/lib/plans.ts";
import { X402_PUBLISHED_PAY_TO } from "../../../src/lib/x402.ts";
import { LEGAL_EFFECTIVE, TERMS_EFFECTIVE } from "./legal-pages.ts";
import worker from "./index.ts";
import { VS_PAGES } from "./vs-pages.ts";
import { renderContactPage } from "./contact-page.ts";

type Env = Parameters<typeof worker.fetch>[1];

/** APP_WORKER stands in for the service binding, which local tests do not have. */
const ENV = {
  APP_WORKER: { fetch: async () => new Response("app", { status: 200 }) },
} as unknown as Env;

async function get(path: string, env: Env = ENV, headers?: HeadersInit) {
  return worker.fetch(
    new Request(
      `https://authichain.govchain.us${path}`,
      headers ? { headers } : undefined
    ),
    env
  );
}

test("an unknown path is a 404, not the homepage at 200", async () => {
  for (const path of [
    "/nope-xyz123",
    "/about",
    "/book",
    "/authichain/pilots",
    "/deep/unknown",
  ]) {
    const res = await get(path);
    assert.equal(res.status, 404, `${path} should 404`);
  }
});

test("homepage Accept text/markdown states the paid offer", async () => {
  const res = await get("/", ENV, { Accept: "text/markdown" });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/markdown/);
  assert.match(res.headers.get("vary") ?? "", /Accept/i);
  const body = await res.text();
  assert.match(body, /WHAT IS SOLD/);
  assert.match(body, /WHAT IT COSTS/);
  assert.match(body, /HOW TO PAY/);
  assert.match(body, /WHAT YOU RECEIVE/);
  assert.match(body, /HOW DELIVERY IS VERIFIED/);
  assert.match(body, /X-PAYMENT/);
  assert.match(body, /\/api\/v1\/agent-verify/);
  assert.ok(body.length > 20);
});

test("homepage without markdown Accept stays HTML", async () => {
  const res = await get("/", ENV, { Accept: "text/html" });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/html/);
  const body = await res.text();
  assert.match(body, /<!DOCTYPE html>/i);
});

test("unknown path Accept text/markdown is a markdown 404", async () => {
  const res = await get("/__ora-404-probe-s5rhi5v1", ENV, {
    Accept: "text/markdown",
  });
  assert.equal(res.status, 404);
  assert.match(res.headers.get("content-type") ?? "", /text\/markdown/);
  const body = await res.text();
  assert.ok(body.length > 20);
  assert.match(body, /llms\.txt/);
  assert.match(body, /__ora-404-probe-s5rhi5v1/);
});

test("unknown 404s still offer catalogue Payment Links", async () => {
  const res = await get("/nope-xyz123");
  assert.equal(res.status, 404);
  const html = await res.text();
  assert.ok(
    html.includes('href="https://authichain.com/checkout/strainchain_passport"')
  );
  assert.ok(
    html.includes('href="https://authichain.com/checkout/dpp_readiness"')
  );
  assert.equal(html.includes('href="/api/checkout'), false);
  assert.match(
    html,
    /action="https:\/\/authichain\.com\/checkout\/strainchain_passport"/
  );
  assert.match(html, /name="robots" content="noindex"/);
});

// RES-162 (sibling of CFA-147 in #1706): the /vs/* comparison pages and
// /mcp/install make no "certificate contract live/deployed on Polygon" claim
// and show no 0x4da4 contract address until wallet ownership is proven.
// RES-167: also no "Polygon mainnet" anchored-record card and no
// "Certificate contract on Polygon" footer. RES-209: "anchored on Polygon"
// is now cut from /vs/vechain too and banned on every /vs/* page.
test("/vs/* and /mcp/install make no Polygon contract claim (RES-162)", async () => {
  const paths = ["/vs", "/mcp/install", ...VS_PAGES.map(d => `/vs/${d.slug}`)];
  assert.ok(paths.length > 2, "expected at least one /vs/* page");
  for (const path of paths) {
    const res = await get(path);
    assert.equal(res.status, 200, `${path} should be 200`);
    const body = await res.text();
    for (const banned of [
      /live on Polygon/i,
      /deployed on Polygon/i,
      /0x4da4/i,
      // RES-167
      /Certificate contract on Polygon/i,
      // The cut "Polygon mainnet" anchored-record showcase card.
      /class="eyebrow">\s*Polygon mainnet/i,
      // RES-172: the /mcp/install meta now uses the registry line.
      /Polygon-anchored/i,
      // RES-209
      /anchored on Polygon/i,
    ]) {
      assert.doesNotMatch(body, banned, `${path} must not contain ${banned}`);
    }
    // RES-171: the verify_record tool description and the /mcp/install
    // opening no longer name Polygon mainnet, so the bare phrase is banned
    // on /mcp/install as well as /vs/*.
    assert.doesNotMatch(
      body,
      /Polygon\s+mainnet/i,
      `${path} must not contain Polygon mainnet`
    );
  }
});

test("CFA-460: / and /checkout/starter show no Launch $19 copy", async () => {
  const starterDesc =
    "100 AI QR generations for $29, paid once. No subscription.";
  for (const path of ["/", "/checkout/starter"]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    // Launch is retired for new buyers; homepage and Starter confirm stay
    // free of $19/mo Launch copy.
    const launchLinks = ["$19", "qron_launch"];
    for (const banned of [
      ...launchLinks,
      "Launch subscription",
      "unless you switch to a Launch",
      "Pack credits never expire.",
    ]) {
      assert.ok(
        !html.includes(banned),
        `${path} must have 0 hits on ${banned}`
      );
    }
  }
  const starter = await (await get("/checkout/starter")).text();
  assert.ok(starter.includes(starterDesc));
  assert.ok(
    !starter.includes("never-expire"),
    "/checkout/starter must not say never-expire"
  );
  assert.ok(
    !starter.includes("no expiry"),
    "/checkout/starter must not say no expiry"
  );
  assert.ok(
    !starter.includes("no-expiry"),
    "/checkout/starter must not say no-expiry"
  );
  assert.ok(
    !starter.includes("50 workspace generations"),
    "/checkout/starter must not say 50 workspace generations"
  );
  const home = await (await get("/")).text();
  assert.ok(
    home.includes(starterDesc),
    "home JSON-LD Starter offer uses the one-time pack sentence"
  );
  assert.equal(
    home.toLowerCase().includes("never expire"),
    false,
    "home must have 0 hits on never expire"
  );
});

test("CFA-758: money routes have no 50-workspace-generation or bare pack-credit expiry slogan", async () => {
  const banned = [
    "50 workspace generations",
    "50 workspace generation",
    "never-expire",
    "no expiry",
    "no-expiry",
  ];
  for (const path of [
    "/",
    "/pricing",
    "/checkout/starter",
    "/checkout/creator",
    "/checkout/dpp_readiness",
    "/dpp",
    "/battery-passport",
    "/battery-passport/sample",
    "/coffee",
    "/trumark",
    "/docs/dpp-architecture",
  ]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.equal(
      html.includes("Pack credits never expire."),
      false,
      `${path} must have 0 hits on Pack credits never expire.`
    );
    for (const phrase of banned) {
      assert.equal(
        html.toLowerCase().includes(phrase),
        false,
        `${path} must have 0 hits on ${phrase}`
      );
    }
    assert.equal(
      html.toLowerCase().includes("never expire"),
      false,
      `${path} must have 0 hits on never expire`
    );
  }
  const pricing = await (await get("/pricing")).text();
  assert.ok(
    pricing.includes(
      "100 AI QR generations for $29, paid once. No subscription."
    ),
    "/pricing uses the one-time pack sentence"
  );
  assert.ok(
    pricing.includes(
      "<li>Starter and Creator include one-time pack credits.</li>"
    ),
    "/pricing list item names one-time pack credits with no expiry promise"
  );
});

test("the apex still renders the homepage", async () => {
  const res = await get("/");
  assert.equal(res.status, 200);
  const html = await res.text();
  // LOOP-03: share/search snippets lead Starter, not only DPP.
  // CFA-460: Launch $19/mo is unlisted, so snippets name Starter only.
  assert.match(html, /QRON Starter Pack \$29 on Stripe/);
  assert.match(
    html,
    /property="og:description" content="Start with QRON Starter at \$29\. /
  );
  assert.match(html, /href="\/dashboard"/);
  assert.match(html, /href="\/onboard"/);
  assert.match(html, /name="email"/);
  assert.match(
    html,
    /action="https:\/\/authichain\.com\/checkout\/dpp_readiness"/
  );
  assert.doesNotMatch(html, /href="(?:https:\/\/[^"]*)?\/api\/checkout\//);
  assert.ok(
    html.includes('href="https://authichain.com/checkout/dpp_readiness"')
  );
  assert.ok(
    html.includes('href="https://authichain.com/checkout/strainchain_passport"')
  );
  assert.match(html, /href="\/pricing"/);
  assert.match(html, /href="\/x402"/);
  assert.match(html, /href="\/trumark"/);
  assert.match(html, /href="\/made-in-america"/);
  assert.match(html, /href="\/passport"/);
  assert.doesNotMatch(html, /\/m\/mendo|Mendo/);
  assert.match(html, /href="\/partners\/brief"/);
  // LOOP-03: hero + bottom email checkout lead Starter $29; DPP stays lower.
  assert.match(html, /Buy Starter Pack/);
  assert.doesNotMatch(html, /Start Launch/);
  assert.doesNotMatch(
    html,
    /href="https:\/\/authichain\.com\/checkout\/qron_launch"/
  );
  assert.doesNotMatch(html, /QRON Launch \$19\/mo/);
  assert.doesNotMatch(
    html,
    /href="https:\/\/authichain\.com\/checkout\/qron_launch_annual"/
  );
  assert.doesNotMatch(html, /QRON Launch \$190\/yr/);
  assert.match(html, /Start DPP checkout/);
  assert.match(
    html,
    /Make product identity scannable\. Make claims verifiable\./
  );
  assert.doesNotMatch(html, /Agent consensus/);
  assert.match(html, /Try the open verifier/);
  assert.match(html, /Read the open protocol/);
  assert.match(html, /View raw result/);
  assert.match(html, /not a customer product/);
  assert.match(html, /not a physical inspection/);
  assert.match(html, /does not inspect a physical item/);
  assert.ok(html.includes('href="/api/verify?id=polygon-anchor-1"'));
  assert.ok(html.includes('href="/verify?id=polygon-anchor-1"'));
  assert.equal(html.includes("polygonscan.com"), false);
  const starterFirst = planPaymentLink("starter") ?? "";
  const auditLater = planPaymentLink("dpp_readiness") ?? "";
  assert.ok(starterFirst.length > 0 && auditLater.length > 0);
  assert.ok(
    html.indexOf(starterFirst) < html.indexOf(auditLater),
    "the $29 link has to appear before the $299 audit"
  );
  assert.match(html, /Buy a QRON Starter Pack — \$29/);
  assert.match(html, /The first checkout is the \$29 Starter Pack\./);
  assert.match(html, /name="email"/);
  assert.match(html, /action="https:\/\/authichain\.com\/checkout\/starter"/);
  // DPP email form remains on the EU compliance section.
  assert.match(
    html,
    /action="https:\/\/authichain\.com\/checkout\/dpp_readiness"/
  );
  assert.match(html, /The authentic agentic economy/);
  assert.match(html, /id="lead-capture"/);
  assert.match(html, /Request follow-up/);
  assert.match(html, /1-to-1 follow-up/);
  assert.match(html, /consent:"yes"/);
  assert.match(html, /novalidate/);
  assert.match(html, /lead_captures/);
  assert.match(html, /https:\/\/authichain\.com\/api\/leads\/capture/);
  assert.match(html, /https:\/\/authichain\.com\/privacy/);
  // AE-20261002-CFD-09: no Apollo visitor tracker anywhere on authichain.com.
  assert.ok(!html.includes("6ab2b3b358b37e000c06b0fa"));
  assert.ok(!html.includes("tracker.iife.js"));
  assert.ok(!html.toLowerCase().includes("apollo"));
  assert.ok(
    !(res.headers.get("content-security-policy") ?? "").includes("apollo")
  );
  // The homepage Made in America card rewrite (same wrapper) still applies.
  assert.match(html, /https:\/\/authichain\.com\/checkout\/musa_claim_file/);
  const faqStart = html.indexOf('"@type":"FAQPage"');
  assert.ok(faqStart > 0, "homepage JSON-LD should include FAQPage");
  const faqSlice = html.slice(faqStart, faqStart + 4000);
  const dppPay = planPaymentLink("dpp_readiness") ?? "";
  const passportPay = planPaymentLink("strainchain_passport") ?? "";
  const starterPay = planPaymentLink("starter") ?? "";
  const creatorPay = planPaymentLink("creator") ?? "";
  assert.ok(faqSlice.includes(dppPay));
  assert.ok(faqSlice.includes(passportPay));
  assert.ok(faqSlice.includes(starterPay));
  assert.ok(faqSlice.includes(creatorPay));
  const orgStart = html.indexOf('"@type":"Organization"');
  assert.ok(orgStart > 0, "homepage JSON-LD should include Organization");
  const orgSlice = html.slice(orgStart, html.indexOf("</script>", orgStart));
  assert.equal(orgSlice.includes(`"url":"${dppPay}"`), true);
  assert.equal(orgSlice.includes(`"url":"${passportPay}"`), true);
  assert.equal(orgSlice.includes(`"url":"${starterPay}"`), true);
  assert.equal(orgSlice.includes(`"url":"${creatorPay}"`), true);
  assert.equal(orgSlice.includes("/api/checkout"), false);
  assert.match(html, /href="\/authentic-agentic-economy"/);
  assert.doesNotMatch(html, /\$QRON token|Speculative utility/);
  assert.doesNotMatch(html, /GET \/api\/checkout/);
  assert.doesNotMatch(
    html,
    /used for TrueMark minting fees and authentication activity/
  );
  assert.match(html, /--bg: #ffffff/);
  assert.match(html, /--accent: #4F46E5/);
  assert.doesNotMatch(html, /FedRAMP/);
  assert.doesNotMatch(html, /NSF award/);
});

test("/pricing is a real catalogue page, not a 404", async () => {
  const res = await get("/pricing");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<title>Pricing — AuthiChain<\/title>/);
  // Retired AuthiChain Starter $299/mo link belonged to no live Stripe account.
  assert.doesNotMatch(html, /AuthiChain Starter/);
  assert.doesNotMatch(html, /28E8wP0EVf7M6mefTS1Nu1p/);
  assert.match(html, /\$299/);
  // LOOP-03: /pricing hero email checkout is Starter; DPP stays on the grid.
  assert.match(html, /action="https:\/\/authichain\.com\/checkout\/starter"/);
  assert.match(
    html,
    /action="https:\/\/authichain\.com\/checkout\/dpp_readiness"/
  );
  assert.doesNotMatch(html, /href="(?:https:\/\/[^"]*)?\/api\/checkout\//);
  assert.ok(
    html.includes('href="https://authichain.com/checkout/dpp_readiness"')
  );
  // Theater is unlisted since the #1234 catalog freeze.
  assert.equal(html.includes("checkout/theater_1"), false);
  assert.equal(html.includes("checkout/theater_3"), false);
  assert.match(html, /href="\/x402"/);
  assert.doesNotMatch(html, /GET \/api\/checkout/);
});

test("/contact is a real page, not the homepage", async () => {
  const res = await get("/contact");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /hello@authichain\.com/);
  assert.match(html, /<title>Contact AuthiChain<\/title>/);
  assert.match(html, /href="\/privacy"/);
  assert.match(html, /href="\/terms"/);
});

test("/privacy and /terms are the operator's pages, not a placeholder", async () => {
  for (const [path, title, canonical, effective] of [
    [
      "/privacy",
      "Privacy Policy — AuthiChain",
      "https://authichain.com/privacy",
      LEGAL_EFFECTIVE,
    ],
    [
      "/privacy/",
      "Privacy Policy — AuthiChain",
      "https://authichain.com/privacy",
      LEGAL_EFFECTIVE,
    ],
    [
      "/terms",
      "Terms of Service — AuthiChain",
      "https://authichain.com/terms",
      TERMS_EFFECTIVE,
    ],
    [
      "/terms/",
      "Terms of Service — AuthiChain",
      "https://authichain.com/terms",
      TERMS_EFFECTIVE,
    ],
  ] as const) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/, path);
    const html = await res.text();
    assert.match(html, new RegExp(`<title>${title}</title>`), path);
    assert.match(
      html,
      new RegExp(`<link rel="canonical" href="${canonical}">`),
      path
    );
    assert.match(html, /Zachary Kietzman/, path);
    assert.match(html, /sole proprietor/, path);
    assert.match(html, /hello@authichain\.com/, path);
    assert.match(html, /support@authichain\.com/, path);
    assert.match(
      html,
      /not affiliated with, endorsed by, or acting on behalf of any government agency/,
      path
    );
    assert.match(html, new RegExp(`Effective ${effective}`), path);
    assert.doesNotMatch(html, /privacy@authichain\.com/, path);
    assert.doesNotMatch(html, /legal@authichain\.com/, path);
    assert.doesNotMatch(html, /Vercel/, path);
    assert.doesNotMatch(html, /AuthiChain Inc/i, path);
    assert.doesNotMatch(html, /Bitcoin/, path);
  }

  const privacy = await (await get("/privacy")).text();
  assert.match(privacy, /We do not sell personal information/);
  assert.match(privacy, /Stripe/);
  assert.match(privacy, /do not receive your card number/);
  assert.match(privacy, /0\.05 USDC/);
  assert.match(privacy, /\$QRON token is not a way to pay/);
  assert.match(privacy, /simulated/);
  assert.match(privacy, /id="outbound"/);
  assert.match(
    privacy,
    /Zachary J Kietzman d\/b\/a AuthiChain \(sole proprietor\)/
  );
  assert.match(privacy, /authichain@mail\.grokbot\.com/);
  assert.match(
    privacy,
    /we will email you on the basis of your consent \(GDPR Art\. 6\(1\)\(a\)\)/
  );
  assert.match(
    privacy,
    /You will be able to withdraw consent at any time through the unsubscribe link/
  );
  assert.match(
    privacy,
    /Legal basis: legitimate interest \(GDPR Art\. 6\(1\)\(f\)\)/
  );
  assert.match(
    privacy,
    /Where we got your data\.<\/strong> Opt-in sequence: from you\. 1-to-1 business emails: public sources \(such as your company's website\) or Apollo\.io/
  );
  assert.match(
    privacy,
    /Resend, for the opt-in sequence and for 1-to-1 outreach email to business contacts at brands in the EU, sent only from the authichain.com sending subdomain \(send\.authichain\.com\); Google \(Gmail\), which Zachary uses to send and receive 1-to-1 emails with business contacts at US brands;/
  );
  assert.match(
    privacy,
    /Supabase, which stores the contact records for business contacts at US brands and sign-ups from \/is-this-real; and Cloudflare, which stores email opt-in sign-ups in its D1 database\. We do not sell your data\./
  );
  assert.match(
    privacy,
    /We got your work contact details from public sources or Apollo\.io\./
  );
  assert.doesNotMatch(
    privacy,
    /We have two email streams|If we start, there will be two kinds|No outbound marketing email sends are active yet|if we start them|will store the contact records/
  );
  assert.doesNotMatch(
    privacy,
    /we have not yet confirmed their transfer safeguards on this page/
  );
  assert.match(
    privacy,
    /Zenleads Inc\. \(dba Apollo\.io\) is listed as active under the EU-U\.S\. Data Privacy Framework \(https:\/\/www\.dataprivacyframework\.gov\/participant\/5934\)\. Resend \(PLUS FIVE FIVE\) is listed as active, with re-certification under review, under the EU-U\.S\. Data Privacy Framework \(https:\/\/www\.dataprivacyframework\.gov\/participant\/8907\)\. Google LLC is listed as active under the EU-U\.S\. Data Privacy Framework \(https:\/\/www\.dataprivacyframework\.gov\/participant\/5780\)/
  );
  assert.match(
    privacy,
    /We also do not claim a data processing agreement covering a consumer Gmail account/
  );
  assert.match(
    privacy,
    /Reply 'stop' \(or tell us in any words\) and we won't email you again/
  );
  assert.match(
    privacy,
    /reply 'stop' \(or tell us in any words\) to our email/
  );
  assert.doesNotMatch(
    privacy,
    /If we start emailing businesses|Any future outreach/
  );
  assert.match(
    privacy,
    /and, if we start it, the DPP readiness email sequence to people who confirmed a double opt-in/
  );
  assert.equal(
    privacy.split(
      "No automated marketing email sequence is active yet. Zachary does send individual 1-to-1 emails to business contacts at US brands, and may send them to business contacts at brands in the EU, which you can stop by replying 'stop'. If we start the automated sequence, it will go only to recipients in the United States who confirmed a double opt-in, and every message will carry an unsubscribe link."
    ).length - 1,
    2
  );
  assert.doesNotMatch(
    privacy,
    /does send individual 1-to-1 emails to business contacts at US brands and at brands in the EU/
  );
  assert.match(
    privacy,
    /and may send them to business contacts at brands in the EU, which you can stop by replying 'stop'/
  );
  assert.doesNotMatch(privacy, /If we start sending marketing email/);
  assert.match(
    privacy,
    /To limit abuse, we also keep a salted hash of the IP address used to sign up for about a day; we never store the IP address itself\./
  );
  assert.match(
    privacy,
    /We keep your sign-up \(email, country if given, when you agreed, and whether you confirmed\) in AuthiChain's Cloudflare D1 database until you unsubscribe\. When you unsubscribe, we delete your country right away and keep only your email address, when you agreed, and a random unsubscribe code, on a suppression list used only to honour your unsubscribe\./
  );
  assert.match(privacy, /12 months after our last contact/);
  assert.match(privacy, /do not claim one is in place/);
  assert.match(privacy, /AgentMail/);
  assert.match(privacy, /Amazon SES/);
  assert.match(privacy, /section 12\.1/);
  assert.match(
    privacy,
    /No automated marketing email sequence is active yet\./
  );
  assert.doesNotMatch(
    privacy,
    /We send marketing email only|people who opted in|we email you on the basis of your consent/
  );
  assert.doesNotMatch(privacy, /not a newsletter/i);
  assert.match(privacy, /receive-only/);
  assert.match(privacy, /None appointed/);
  assert.doesNotMatch(privacy, /Resend[^<]*(marketing|EU contacts)/);
  assert.doesNotMatch(
    privacy,
    /(sends|sent by|sender)[^<.]*(AgentMail|Resend)|(AgentMail|Resend)[^<.]*sends our/i
  );
  assert.doesNotMatch(privacy, /pending legal check|\[EU representative/);
  assert.doesNotMatch(privacy, /@gmail\.com/);
  assert.doesNotMatch(privacy, /There are no sends to the EU or EEA/);
  assert.doesNotMatch(
    privacy,
    /There are no outreach sends to recipients in the EU or EEA/
  );
  assert.doesNotMatch(
    privacy,
    /1-to-1 emails to business contacts at US brands, which/
  );
  assert.match(
    privacy,
    /1-to-1 outreach email to business contacts at brands in the EU is sent only through Resend, from the authichain.com sending subdomain \(send\.authichain\.com\)/
  );
  assert.match(
    privacy,
    /If you are a business contact at a US brand or at a brand in the EU/
  );
  assert.match(privacy, /at the latest in the first email we send you/);
  assert.match(
    privacy,
    /You can ask us for the balancing test behind this at the contact address above/
  );
  assert.doesNotMatch(privacy, /AuthiChain, Inc\./);
  assert.doesNotMatch(privacy, /POSTAL ADDRESS|street address/i);

  const terms = await (await get("/terms")).text();
  assert.match(terms, /not a GS1 Conformant Resolver/);
  assert.match(terms, /not a legal opinion/);
  assert.match(terms, /charged in USDC on Base/);
  assert.match(terms, /\$QRON token is not accepted as payment/);
  assert.match(terms, /State of Michigan/);
  assert.match(terms, /href="\/privacy"/);

  for (const [from, to] of [
    ["/privacy-policy", "/privacy"],
    ["/legal/privacy", "/privacy"],
    ["/terms-of-service", "/terms"],
    ["/tos", "/terms"],
    ["/legal/terms", "/terms"],
  ] as const) {
    const res = await get(from);
    assert.equal(res.status, 301, from);
    assert.equal(
      new URL(res.headers.get("location") ?? "", "https://authichain.com")
        .pathname,
      to,
      from
    );
  }

  const confirm = await get("/checkout/dpp_readiness");
  assert.equal(confirm.status, 200);
  const confirmHtml = await confirm.text();
  assert.match(
    confirmHtml,
    /By continuing you agree to the <a href="\/terms">Terms of Service<\/a>/
  );
  assert.match(confirmHtml, /href="\/privacy"/);
  assert.match(confirmHtml, /No newsletter/);
});

test("/docs serves the wave-1 pages and leaves /docs/x402 alone", async () => {
  const hub = await get("/docs");
  assert.equal(hub.status, 200);
  const hubHtml = await hub.text();
  assert.match(hubHtml, /AuthiChain Docs/);
  assert.match(hubHtml, /not a GS1 Conformant Resolver/);
  assert.doesNotMatch(hubHtml, /Bitcoin L1/);
  assert.match(hubHtml, /authichain\.com\/qron\/r\//);
  assert.match(hubHtml, /presentation_not_found/);
  assert.match(hubHtml, /This host verifies the signature/);
  assert.match(hubHtml, /Not a customer product/);
  assert.match(hubHtml, /Not a battery passport/);
  assert.match(hubHtml, /does not itself read the anchor transaction/);
  assert.ok(hubHtml.includes('href="/api/verify?id=polygon-anchor-1"'));
  assert.ok(hubHtml.includes('href="/verify?id=polygon-anchor-1"'));
  assert.equal(hubHtml.includes("polygonscan.com"), false);

  for (const path of [
    "/docs/gs1-digital-link",
    "/docs/verification",
    "/docs/dpp-architecture",
    "/docs/examples",
  ]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/, path);
  }

  const verification = await get("/docs/verification");
  const verificationHtml = await verification.text();
  assert.match(verificationHtml, /authichain\.com\/qron\/r\//);
  assert.match(verificationHtml, /presentation_not_found/);
  assert.match(verificationHtml, /does not verify the signature/);
  assert.equal(verificationHtml.includes("freeCalls"), false);

  const examples = await get("/docs/examples");
  const examplesHtml = await examples.text();
  assert.match(examplesHtml, /authichain\.com\/qron\/r\//);
  assert.match(examplesHtml, /presentation_not_found/);
  assert.match(examplesHtml, /This host verifies the signature/);
  assert.match(examplesHtml, /does not verify the signature/);
  assert.match(examplesHtml, /empty body is the unpaid HTTP 402/);
  assert.equal(examplesHtml.includes('{"sealId":"demo"}'), false);
  assert.equal(examplesHtml.includes("freeCalls"), false);
  assert.match(examplesHtml, /not a customer product/);
  assert.match(examplesHtml, /not a physical inspection/);
  assert.match(examplesHtml, /not a battery passport/);
  assert.match(examplesHtml, /does not itself read the anchor transaction/);
  assert.match(examplesHtml, /not a counterfeit finding/);
  const exampleLinks = [...examplesHtml.matchAll(/href="([^"]+)"/g)].map(
    m => new URL(m[1], "https://authichain.com")
  );
  assert.ok(!exampleLinks.some(u => u.hostname === "polygonscan.com"));
  assert.ok(
    exampleLinks.some(
      u =>
        u.pathname === "/api/verify" &&
        u.searchParams.get("id") === "polygon-anchor-1"
    )
  );
  assert.ok(
    exampleLinks.some(
      u =>
        u.pathname === "/verify" &&
        u.searchParams.get("id") === "polygon-anchor-1"
    )
  );
  assert.ok(
    exampleLinks.some(
      u => u.pathname === "/protocol/examples/polygon-anchor-1.record.json"
    )
  );
  assert.ok(
    exampleLinks.some(
      u => u.pathname === "/protocol/examples/polygon-anchor-1.anchor.json"
    )
  );

  const architecture = await get("/docs/dpp-architecture");
  const architectureHtml = await architecture.text();
  assert.match(architectureHtml, /empty body is the unpaid HTTP 402/);
  assert.match(architectureHtml, /non-UUID sealId is HTTP 400/);
  assert.equal(architectureHtml.includes('{"sealId":"demo"}'), false);

  const alias = await get("/docs/resolver");
  assert.equal(alias.status, 301);
  assert.equal(
    new URL(alias.headers.get("location") ?? "", "https://authichain.com")
      .pathname,
    "/docs/gs1-digital-link"
  );

  const protocol = await get("/docs/protocol");
  assert.equal(protocol.status, 301);
  assert.equal(
    new URL(protocol.headers.get("location") ?? "", "https://authichain.com")
      .pathname,
    "/protocol"
  );

  for (const path of [
    "/onboard",
    "/verify",
    "/pricing",
    "/checkout/dpp_readiness",
  ]) {
    const res = await get(path);
    const body = await res.text();
    assert.doesNotMatch(
      body,
      /AuthiChain Docs — verification infrastructure/,
      path
    );
    assert.ok(
      res.status === 200 || res.status === 302 || res.status === 303,
      `${path} ${res.status}`
    );
  }
});

test("/x402 is public HTML for the live agent-pay rail", async () => {
  for (const path of ["/x402", "/x402/", "/docs/x402"]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/, path);
    const html = await res.text();
    assert.match(html, /<title>x402 agent pay — AuthiChain<\/title>/);
    assert.match(html, /<main id="main">/);
    assert.match(html, /--ac-accent:/);
    assert.ok(html.includes(X402_PUBLISHED_PAY_TO), path);
    assert.match(html, /0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913/);
    assert.match(html, /\$0\.05/);
    const urls = (html.match(/https:\/\/[^\s"'<>]+/g) ?? []).map(
      u => new URL(u)
    );
    for (const p of ["/api/x402/health", "/api/x402/catalog"]) {
      assert.ok(
        urls.some(u => u.hostname === "authichain.com" && u.pathname === p),
        `${path} ${p}`
      );
    }
    assert.match(html, /curl -sS https:\/\/authichain\.com\/api\/x402\/health/);
    assert.match(
      html,
      /curl -sS https:\/\/authichain\.com\/api\/x402\/catalog/
    );
    assert.match(
      html,
      /curl -sS -i -X POST https:\/\/authichain\.com\/api\/x402/
    );
    assert.ok(
      !html.toLowerCase().includes("facilitator.payai"),
      `${path} must not publish the facilitator URL`
    );
    assert.ok(
      !html.includes("PRIVATE") && !html.includes("secret"),
      `${path} must not mention secrets`
    );
    const farmPay = planPaymentLink("strainchain_farm") ?? "";
    assert.ok(farmPay, `${path} Farm Payment Link must exist in plans.ts`);
    assert.equal(new URL(farmPay).hostname, "authichain.com");
    assert.equal(
      html.includes(`href="${farmPay}"`),
      false,
      `${path} must not list Farm`
    );
    assert.doesNotMatch(html, /href=["']\/api\/checkout/);
    assert.doesNotMatch(html, /GET \/api\/checkout/);
  }
});

test("homepage and /dpp link to /docs and /x402", async () => {
  const home = await (await get("/")).text();
  assert.match(home, /href="\/docs"/);
  assert.match(home, /href="\/x402"/);
  const dpp = await (await get("/dpp")).text();
  assert.match(dpp, /href="\/docs"/);
  assert.match(dpp, /href="\/x402"/);
  assert.match(dpp, /href="\/battery-passport"/);
  assert.match(dpp, /name="email"/);
  assert.match(
    dpp,
    /action="https:\/\/authichain\.com\/checkout\/dpp_readiness"/
  );
  assert.match(dpp, /id="dpp-cancelled-banner"/);
});

test("/authentic-agentic-economy is a real positioning page", async () => {
  for (const path of [
    "/authentic-agentic-economy",
    "/authentic-agentic-economy/",
  ]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/, path);
    const html = await res.text();
    assert.match(
      html,
      /<title>The authentic agentic economy — AuthiChain<\/title>/
    );
    assert.match(
      html,
      /Agents can pay\. They still need to know if it is real\./
    );
    assert.match(
      html,
      /action="https:\/\/authichain\.com\/checkout\/dpp_readiness"/
    );
    assert.doesNotMatch(html, /href="(?:https:\/\/[^"]*)?\/api\/checkout\//);
    assert.match(html, /href="\/x402"/);
    assert.doesNotMatch(html, /GET \/api\/checkout/);
    assert.match(html, /arxiv\.org\/abs\/2602\.14219/);
    assert.ok(
      !html.toLowerCase().includes("facilitator.payai"),
      `${path} must not publish the facilitator URL`
    );
  }
  assert.equal((await get("/agentic-economy")).status, 404);
});

test("every comparison page renders, including the restored pilot pages", async () => {
  for (const slug of [
    "scantrust",
    "circularise",
    "vechain",
    "everledger",
    "strainsecure",
  ]) {
    const res = await get(`/vs/${slug}`);
    assert.equal(res.status, 200, `/vs/${slug} should render`);
    const html = await res.text();
    assert.match(html, /Head-to-Head Comparison/);
    assert.doesNotMatch(html, /\$299|\$49|Bitcoin|Transparent public pricing/);
  }
  const scantrust = await (await get("/vs/scantrust")).text();
  const dppPay = planPaymentLink("dpp_readiness") ?? "";
  assert.ok(scantrust.includes(`href="${dppPay}"`));
  assert.doesNotMatch(scantrust, /Start Free Trial/);
  assert.doesNotMatch(scantrust, /can be altered or lost|hides pricing/);
  for (const slug of ["everledger", "strainsecure"]) {
    const html = await (await get(`/vs/${slug}`)).text();
    assert.ok(
      html.includes(`href="/onboard?ref=vs-${slug}"`),
      `/vs/${slug} asks for a pilot`
    );
    assert.ok(
      html.includes('href="/verify"'),
      `/vs/${slug} links the verifier`
    );
    if (dppPay)
      assert.ok(
        !html.includes(dppPay),
        `/vs/${slug} must not carry the DPP checkout`
      );
    assert.doesNotMatch(
      html,
      /Start Free Trial|\bcertified\b|METRC (?:sync|integration) (?:is )?live/i
    );
  }
});

test("the /vs index lists every comparison", async () => {
  const html = await (await get("/vs")).text();
  for (const name of [
    "Scantrust",
    "Circularise",
    "VeChain",
    "Everledger",
    "StrainSecure",
  ]) {
    assert.match(html, new RegExp(name));
  }
});

test("an invented competitor slug is a 404, not the index at 200", async () => {
  const res = await get("/vs/not-a-real-company");
  assert.equal(res.status, 404);
});

test("a malformed certificate id is a 404", async () => {
  assert.equal((await get("/cert/AC-1234ABCD")).status, 200);
  assert.equal((await get("/cert/garbage")).status, 404);
});

test("/thanks and /success never claim payment without a checkout reference", async () => {
  for (const path of ["/thanks", "/success"]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.match(html, /No checkout reference provided/);
    assert.doesNotMatch(html, /Payment received|Workspace opened/);
  }
});

/** Absolute URLs in a page, parsed, so tests compare hosts exactly. */
function urlsIn(html: string): URL[] {
  const out: URL[] = [];
  for (const m of html.matchAll(/https?:\/\/[^\s"'<>()]+/g)) {
    try {
      out.push(new URL(m[0]));
    } catch {
      // not a URL
    }
  }
  return out;
}

const ANCHOR_TX =
  "0x24911473b03c19f3b1ee9b0887fd82ef648bf2c85386f9505a0336a9c1ae10b7";

test("anchor is an in-browser fingerprint that claims no anchoring", async () => {
  const res = await get("/anchor");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(!html.includes("app.authichain.com/login"));
  // The demo gateway stored nothing and wrote nothing on-chain; the page must
  // not call it or claim a certificate was anchored.
  assert.ok(!urlsIn(html).some(u => u.hostname === "api.authichain.com"));
  assert.ok(
    !/Certificate Anchored|Anchoring to blockchain|permanent and publicly verifiable/.test(
      html
    )
  );
  assert.match(
    html,
    /does not store anything, issue a certificate, or write to a blockchain/
  );
  // PM-372: wallet ownership of the Polygon anchor is not proven, so the page
  // must not cite a polygonscan link or the anchor transaction.
  assert.ok(!urlsIn(html).some(u => u.hostname === "polygonscan.com"));
  assert.ok(!html.includes(ANCHOR_TX));
  assert.match(html, /Self-serve anchoring from this page is not live yet/);
});

test("a demo certificate id says it is not on record, without fetching the demo gateway", async () => {
  const html = await (await get("/cert/AC-1234ABCD")).text();
  assert.match(html, /not on record/);
  assert.match(html, /noindex/);
  assert.ok(!urlsIn(html).some(u => u.hostname === "api.authichain.com"));
});

test("DPP landing collects email before protocol checkout", async () => {
  const html = await (await get("/digital-product-passport")).text();
  const dppPay = planPaymentLink("dpp_readiness") ?? "";
  assert.match(html, /name="email"/);
  assert.match(
    html,
    /action="https:\/\/authichain\.com\/checkout\/dpp_readiness"/
  );
  assert.match(html, /id="dpp-cancelled-banner"/);
  assert.match(html, /params.get\('visit_id'\)/);
  assert.doesNotMatch(html, /href="\/protocol\/checkout\/dpp"/);
  assert.ok(html.includes(`id="nav-dpp-cta" href="${dppPay}"`));
  assert.ok(html.includes(`href="${dppPay}"`));
  assert.equal(
    html.includes("nav.setAttribute('href', '/protocol/checkout/dpp"),
    false
  );
  assert.ok(
    html.includes('href="https://authichain.com/checkout/dpp_readiness"')
  );
  assert.ok(!html.includes('href="/authenticate"'));
});

test("/dapp redirects to /dashboard (estate CTA)", async () => {
  const res = await get("/dapp");
  assert.equal(res.status, 302);
  assert.equal(
    res.headers.get("location"),
    "https://authichain.govchain.us/dashboard"
  );
});

test("GET /api/x402/listing and /api/x402/growth are answered here", async () => {
  const listing = await get("/api/x402/listing");
  assert.equal(listing.status, 200);
  const listingBody = (await listing.json()) as {
    protocol?: string;
    listing?: string;
  };
  assert.equal(listingBody.protocol, "x402");
  assert.match(listingBody.listing ?? "", /\/api\/x402\/listing$/);

  const growth = await get("/api/x402/growth");
  assert.equal(growth.status, 200);
  const growthBody = (await growth.json()) as { listing?: string };
  assert.match(growthBody.listing ?? "", /\/api\/x402\/listing$/);
});

test("GET /api/x402/health is 200; GET paid aliases are 402 with payTo", async () => {
  const health = await get("/api/x402/health");
  assert.equal(health.status, 200);
  const healthBody = (await health.json()) as {
    status: string;
    catalog?: string;
  };
  assert.equal(healthBody.status, "not_configured");
  assert.equal(healthBody.catalog, "/api/x402/catalog");

  const env = {
    ...ENV,
    X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
  } as unknown as Env;
  for (const path of ["/api/x402", "/api/v1/agent-verify"]) {
    const res = await get(path, env);
    assert.equal(res.status, 402, path);
    const body = (await res.json()) as { x402Version: number };
    assert.equal(body.x402Version, 2, path);
    assert.ok(res.headers.get("PAYMENT-REQUIRED"), path);
  }
});

test("GET /.well-known/402index-verify.txt is the 402 Index hash and nothing else", async () => {
  const res = await get("/.well-known/402index-verify.txt");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/plain/);
  const text = await res.text();
  assert.equal(
    text,
    "423fe4bfe20daf3616465b6f496a3a06e2b03d590e77511d1782bf310b7cb2af"
  );
  assert.equal(text.length, 64);
  const head = await worker.fetch(
    new Request(
      "https://authichain.govchain.us/.well-known/402index-verify.txt",
      {
        method: "HEAD",
      }
    ),
    ENV
  );
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  const posted = await worker.fetch(
    new Request(
      "https://authichain.govchain.us/.well-known/402index-verify.txt",
      {
        method: "POST",
      }
    ),
    ENV
  );
  assert.equal(posted.status, 404);
  const www = await worker.fetch(
    new Request("https://www.authichain.com/.well-known/402index-verify.txt"),
    ENV
  );
  assert.equal(www.status, 301);
  assert.equal(
    www.headers.get("location"),
    "https://authichain.com/.well-known/402index-verify.txt"
  );
});

test("GET /.well-known/agent-tools-verify.txt serves the Agent Tools host verification token", async () => {
  const res = await get("/.well-known/agent-tools-verify.txt");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/plain/);
  assert.equal(await res.text(), "atc_7XZ5wVu5gj6DbkhgJuBLYihc4XF0H2Jh");
  const head = await worker.fetch(
    new Request("https://authichain.com/.well-known/agent-tools-verify.txt", {
      method: "HEAD",
    }),
    ENV
  );
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

test("GET /.well-known/agentvalcon-origin.json serves exact origin payout claim JSON on apex only", async () => {
  const res = await worker.fetch(
    new Request("https://authichain.com/.well-known/agentvalcon-origin.json"),
    ENV
  );
  assert.equal(res.status, 200);
  assert.equal(
    res.headers.get("content-type"),
    "application/json; charset=utf-8"
  );
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(await res.json(), {
    profile: "agentvalcon-origin-payout-v1",
    challenge_id: "oac_427ba7c0d4b99ee06e6af4b5",
    origin_key: "dom:authichain.com",
    nonce: "4Zo8vfqjZLhdS8XCZRZjiCy6d8Axlas9H15Nn7GgwQs",
    canonical_endpoint_url: "https://authichain.com/mcp",
    payout_rail: "base_usdc",
    payout_address: "0xc0d26735fd9e868eacc60400ef3171fa4161177f",
    binding_digest:
      "582f6640caba1a47844bcda635f53757c05b75b89549f05a4735b0ab02a08586",
  });

  const head = await worker.fetch(
    new Request("https://authichain.com/.well-known/agentvalcon-origin.json", {
      method: "HEAD",
    }),
    ENV
  );
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  const opt = await worker.fetch(
    new Request("https://authichain.com/.well-known/agentvalcon-origin.json", {
      method: "OPTIONS",
    }),
    ENV
  );
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get("access-control-allow-origin"), "*");

  const post = await worker.fetch(
    new Request("https://authichain.com/.well-known/agentvalcon-origin.json", {
      method: "POST",
    }),
    ENV
  );
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD, OPTIONS");

  const fallback = await get("/.well-known/agentvalcon-origin.json");
  assert.equal(fallback.status, 404);

  const www = await worker.fetch(
    new Request(
      "https://www.authichain.com/.well-known/agentvalcon-origin.json"
    ),
    ENV
  );
  assert.equal(www.status, 301);
  assert.equal(
    www.headers.get("location"),
    "https://authichain.com/.well-known/agentvalcon-origin.json"
  );
});

test("/llms.txt points agents at Payment Links and unpaid POST x402", async () => {
  for (const path of ["/llms.txt", "/.well-known/llms.txt"]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("content-type") ?? "", /text\/plain/, path);
    const text = await res.text();
    assert.match(text, /POST https:\/\/authichain\.com\/api\/x402/);
    assert.match(text, /18 February 2027/);
    assert.match(text, /battery-passport/);
    assert.match(
      text,
      /GET https:\/\/authichain\.com\/api\/verify\?id=polygon-anchor-1/
    );
    assert.match(
      text,
      /https:\/\/authichain\.com\/protocol\/examples\/polygon-anchor-1\.record\.json/
    );
    assert.match(
      text,
      /https:\/\/authichain\.com\/protocol\/examples\/polygon-anchor-1\.anchor\.json/
    );
    assert.equal(text.includes("polygonscan.com"), false);
    assert.ok(text.includes(planPaymentLink("dpp_readiness") ?? ""));
    assert.ok(text.includes(planPaymentLink("strainchain_passport") ?? ""));
    assert.doesNotMatch(text, /GET \/api\/checkout/);
  }
});

test("/agents.md serves M2M guide, Founder Stewardship, and GET-vs-POST disambiguation", async () => {
  for (const path of ["/agents.md", "/agents.md/"]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("content-type") ?? "", /text\/markdown/, path);
    assert.equal(res.headers.get("access-control-allow-origin"), "*", path);
    const text = await res.text();
    assert.match(text, /Zachary Kietzman/);
    assert.match(text, /GET \/api\/ucp\/mcp -> 404/);
    assert.match(text, /POST \/api\/ucp\/mcp -> 200/);
    assert.match(text, /VERIFIED/);
    assert.match(text, /TAMPERED/);
    assert.match(text, /UNVERIFIED/);
  }

  const head = await worker.fetch(
    new Request("https://authichain.com/agents.md", { method: "HEAD" }),
    ENV
  );
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  const post = await worker.fetch(
    new Request("https://authichain.com/agents.md", { method: "POST" }),
    ENV
  );
  assert.equal(post.status, 405);

  const www = await worker.fetch(
    new Request("https://www.authichain.com/agents.md"),
    ENV
  );
  assert.equal(www.status, 301);
  assert.equal(www.headers.get("location"), "https://authichain.com/agents.md");
});

test("/mcp and /api/mcp discovery lists live Stripe checkouts without a bound x402 path", async () => {
  for (const path of ["/mcp", "/api/mcp", "/.well-known/mcp.json"]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const body = (await res.json()) as {
      pricing: { paidPlans: { status: string; stripe?: { status: string } } };
    };
    assert.equal(body.pricing.paidPlans.status, "live", path);
    const text = JSON.stringify(body);
    assert.equal(text.includes("$0.05"), false, path);
    assert.equal(text.includes("on_hold"), false, path);
    assert.equal(text.includes("wait_buyer"), false, path);
    assert.equal(
      text.includes("https://authichain.com/checkout/starter"),
      true,
      path
    );
    assert.equal(
      text.includes("https://authichain.com/checkout/dpp_readiness"),
      true,
      path
    );
  }
});

test("/mcp and /api/mcp discovery quotes the bound x402 $0.05 rail", async () => {
  const mcpEnv = {
    ...ENV,
    X402_PAID_VERIFY_PATH: "seal_lookup",
    X402_PAY_TO: X402_PUBLISHED_PAY_TO,
    X402_PRICE_USD: "0.05",
  } as unknown as Env;
  for (const path of ["/mcp", "/api/mcp", "/.well-known/mcp.json"]) {
    const res = await get(path, mcpEnv);
    assert.equal(res.status, 200, path);
    const body = (await res.json()) as {
      protocol: string;
      pay: { x402: string };
      pricing: {
        verify: { price: string; mcpTool: string };
        paidPlans: {
          status: string;
          rail?: string;
          pricePerCall?: { usd: number; atomic: string };
          payTo?: string;
          paidVerify?: { bound: boolean; status: string };
          stripe?: { status: string };
        };
        legacySealVerify: { status: string };
        humanCheckout?: unknown;
      };
    };
    assert.equal(body.protocol, "mcp", path);
    assert.equal(body.pay.x402, "POST https://authichain.com/api/x402", path);
    assert.equal(body.pricing.verify.price, "free", path);
    assert.equal(body.pricing.verify.mcpTool, "verify_record", path);
    assert.equal(body.pricing.paidPlans.status, "live", path);
    assert.equal(body.pricing.paidPlans.rail, "x402", path);
    assert.equal(body.pricing.paidPlans.pricePerCall?.usd, 0.05, path);
    assert.equal(body.pricing.paidPlans.pricePerCall?.atomic, "50000", path);
    assert.equal(body.pricing.paidPlans.payTo, X402_PUBLISHED_PAY_TO, path);
    assert.equal(body.pricing.paidPlans.paidVerify?.bound, true, path);
    assert.equal(body.pricing.paidPlans.paidVerify?.status, "bound", path);
    assert.equal(body.pricing.paidPlans.stripe?.status, "live", path);
    assert.equal(body.pricing.legacySealVerify.status, "bound", path);
    const text = JSON.stringify(body);
    assert.equal(text.includes("$0.05"), true, path);
    assert.equal(text.includes("USDC"), true, path);
    assert.equal(text.includes("QRON"), false, path);
    assert.equal(text.includes("on_hold"), false, path);
    assert.equal(text.includes("wait_buyer"), false, path);
    assert.equal(
      text.includes("https://authichain.com/checkout/starter"),
      true,
      path
    );
    assert.equal(
      text.includes("https://authichain.com/checkout/dpp_readiness"),
      true,
      path
    );
    for (const plan of ["strainchain_passport", "strainchain_farm"] as const) {
      const link = planPaymentLink(plan);
      if (link) assert.equal(text.includes(link), false, `${path} ${plan}`);
    }
    assert.equal(text.includes("/api/checkout"), false, path);
  }
});

test("GET /api/x402/catalog, /.well-known/x402.json, and /.well-known/x402 are answered here", async () => {
  for (const path of [
    "/api/x402/catalog",
    "/.well-known/x402.json",
    "/.well-known/x402",
  ]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const body = (await res.json()) as {
      protocol: string;
      catalog: string;
      health: string;
      humanCheckout?: { farmPaymentLink?: string; farmUsd?: number };
    };
    assert.equal(body.protocol, "x402", path);
    assert.equal(body.catalog, "/api/x402/catalog", path);
    assert.equal(body.health, "/api/x402/health", path);
    assert.equal(body.humanCheckout?.farmPaymentLink, undefined, path);
    assert.equal(body.humanCheckout?.farmUsd, undefined, path);
    const checkoutBlob = JSON.stringify(body.humanCheckout ?? {});
    assert.equal(checkoutBlob.includes("farmUsd"), false, path);
    assert.equal(checkoutBlob.includes("strainchain_farm"), false, path);
  }
});

test("GET /.well-known/x402 serves the same v2 catalog as /.well-known/x402.json", async () => {
  const jsonRes = await get("/.well-known/x402.json");
  const bareRes = await get("/.well-known/x402");
  assert.equal(jsonRes.status, 200);
  assert.equal(bareRes.status, 200);
  const jsonBody = (await jsonRes.json()) as {
    catalog: string;
    x402Version: number;
    protocol: string;
    timestamp?: string;
  };
  const bareBody = (await bareRes.json()) as {
    catalog: string;
    x402Version: number;
    protocol: string;
    timestamp?: string;
  };
  const { timestamp: jsonTs, ...jsonRest } = jsonBody;
  const { timestamp: bareTs, ...bareRest } = bareBody;
  assert.deepEqual(bareRest, jsonRest);
  assert.equal(typeof jsonTs, "string");
  assert.equal(typeof bareTs, "string");
  assert.equal(bareBody.catalog, "/api/x402/catalog");
  assert.equal(bareBody.x402Version, 2);
  assert.equal(bareBody.protocol, "x402");
  assert.equal("version" in bareBody, false);
});

test("GET /.well-known/agent-card.json is the A2A Agent Card", async () => {
  for (const path of [
    "/.well-known/agent-card.json",
    "/.well-known/agent.json",
  ]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const body = (await res.json()) as {
      name: string;
      skills?: Array<{ id: string }>;
      x402?: { scheme?: string };
    };
    assert.equal(body.name, "AuthiChain", path);
    assert.ok(
      body.skills?.some(s => s.id === "paid-evidence-check"),
      path
    );
    assert.equal(body.x402?.scheme, "exact", path);
  }
});

test("GET /.well-known/lumi-monitor.txt is the Lumi domain proof", async () => {
  const res = await get("/.well-known/lumi-monitor.txt");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /text\/plain/);
  const text = await res.text();
  assert.match(text, /lumi-monitor-verify=/);
});

test("GET /openapi.json declares x-payment-info for unpaid POST /api/x402", async () => {
  const res = await get("/openapi.json");
  assert.equal(res.status, 200);
  const spec = (await res.json()) as {
    openapi: string;
    paths: {
      "/api/x402": {
        post: {
          "x-payment-info": {
            protocols: Array<Record<string, unknown>>;
            price: { amount: string };
          };
          responses: { "402": unknown };
        };
      };
    };
  };
  assert.equal(spec.openapi, "3.1.0");
  assert.deepEqual(spec.paths["/api/x402"].post["x-payment-info"].protocols, [
    { x402: {} },
  ]);
  assert.ok(spec.paths["/api/x402"].post.responses["402"]);
  const raw = JSON.stringify(spec);
  assert.equal(raw.includes("/api/checkout"), false);
  assert.match(raw, /\/qron\/r\/\{object_id\}/);
  assert.match(raw, /This host verifies the signature/);
  assert.equal(raw.includes("does not verify the signature"), false);
  assert.match(raw, /\/battery-passport/);
  assert.match(JSON.stringify(spec), /18 February 2027/);
  assert.match(JSON.stringify(spec), /LMT/);
});

test("other /api paths still proxy to the app", async () => {
  const res = await get("/api/automation/cron");
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "app");
});

test("GET /api/checkout/* (with or without email) bounces to the confirm page, not APP_WORKER", async () => {
  const dpp = await get("/api/checkout/dpp?visit_id=dpp_live_anon");
  assert.equal(dpp.status, 303);
  assert.equal(
    dpp.headers.get("location"),
    "https://authichain.com/checkout/dpp_readiness?visit_id=dpp_live_anon"
  );
  const withEmail = await get("/api/checkout/dpp?email=ops%40brand.com");
  assert.equal(withEmail.status, 303);
  assert.equal(
    withEmail.headers.get("location"),
    "https://authichain.com/checkout/dpp_readiness?email=ops%40brand.com"
  );
  const passport = await get("/api/checkout/plan/strainchain_passport");
  assert.equal(passport.status, 303);
  assert.equal(
    passport.headers.get("location"),
    "https://authichain.com/checkout/strainchain_passport"
  );
  const head = await worker.fetch(
    new Request("https://authichain.com/api/checkout/dpp", { method: "HEAD" }),
    ENV
  );
  assert.equal(head.status, 204);
});

test("/demo sends buyers to /pricing, not the legacy SPA /subscriptions catalogue", async () => {
  const res = await get("/demo");
  assert.equal(res.status, 302);
  assert.equal(
    res.headers.get("location"),
    "https://authichain.govchain.us/pricing"
  );
});

test("/demo/strainchain lands on the TruMark money surface", async () => {
  const res = await get("/demo/strainchain");
  assert.equal(res.status, 302);
  assert.equal(
    res.headers.get("location"),
    "https://authichain.govchain.us/trumark"
  );
});

test("/gov-gift and /apex-packet send APEX to the GovChain packet", async () => {
  for (const path of ["/gov-gift", "/apex-packet"]) {
    const res = await get(path);
    assert.equal(res.status, 302, path);
    assert.equal(res.headers.get("location"), "https://govchain.us/gift");
  }
});

test("/partners lands on the Made in America money surface", async () => {
  const res = await get("/partners");
  assert.equal(res.status, 302);
  assert.equal(
    res.headers.get("location"),
    "https://authichain.govchain.us/made-in-america"
  );
});

test("/gov-gift and /apex-packet send APEX to the GovChain packet", async () => {
  for (const path of ["/gov-gift", "/apex-packet"]) {
    const res = await get(path);
    assert.equal(res.status, 302, path);
    assert.equal(res.headers.get("location"), "https://govchain.us/gift");
  }
});

test("/telegram and /miniapp serve the Passport Mini App", async () => {
  for (const path of ["/telegram", "/telegram/", "/miniapp", "/miniapp/"]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.match(html, /<title>StrainChain Passport \| AuthiChain<\/title>/);
    assert.match(
      html,
      /action="https:\/\/authichain\.com\/checkout\/strainchain_passport"/
    );
    assert.doesNotMatch(html, /href="(?:https:\/\/[^"]*)?\/api\/checkout\//);
    assert.match(html, /Publish Passport — \$49/);
    assert.match(html, /telegram\.org\/js\/telegram-web-app\.js/);
    assert.doesNotMatch(html, /calendly/i);
    assert.doesNotMatch(html, /AuthiChain Inc/i);
    assert.doesNotMatch(html, /Series A/i);
    assert.match(
      res.headers.get("content-security-policy") ?? "",
      /telegram\.org/
    );
    assert.equal(res.headers.get("x-frame-options"), null);
  }
});

test("/api/telegram is still proxied to the app, not the Mini App", async () => {
  const res = await get("/api/telegram");
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "app");
});

test("retired Mendo microsite no longer serves the breeder's page", async () => {
  // The breeder declined on 2026-09-21, so /m/mendo, its aliases and its
  // hostnames must not render their library or campaign copy.
  for (const path of ["/m/mendo", "/m/realthcv", "/m/lt-63"]) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    const html = await res.text();
    assert.doesNotMatch(html, /RealTHCV|Mendo Love Farms|LT-63/, path);
  }

  const host = await worker.fetch(
    new Request("https://mendo.authichain.com/", {
      headers: { host: "mendo.authichain.com" },
    }),
    ENV
  );
  assert.doesNotMatch(await host.text(), /RealTHCV|LT-63/);

  const genetics = await get("/genetics/mendo-love-farms");
  assert.equal(genetics.status, 404);
});

test("TruMark and Made in America pages are live with checkout CTAs", async () => {
  const trumark = await get("/trumark");
  assert.equal(trumark.status, 200);
  const trumarkHtml = await trumark.text();
  assert.match(
    trumarkHtml,
    /action="https:\/\/authichain\.com\/checkout\/strainchain_passport"/
  );
  assert.match(
    trumarkHtml,
    /action="https:\/\/authichain\.com\/checkout\/dpp_readiness"/
  );
  assert.doesNotMatch(trumarkHtml, /href="\/api\/checkout/);
  assert.doesNotMatch(trumarkHtml, /calendly/i);
  assert.doesNotMatch(trumarkHtml, /schedule a (call|demo)/i);

  for (const path of ["/made-in-america", "/partners/brief", "/ftc-shield"]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.match(
      html,
      /action="https:\/\/authichain\.com\/checkout\/musa_claim_file"/,
      path
    );
    assert.doesNotMatch(html, /href="\/api\/checkout/, path);
    assert.doesNotMatch(html, /calendly/i);
    assert.doesNotMatch(html, /schedule a (call|demo)/i);
  }
});

test("app.authichain.com/ 302s to /dashboard", async () => {
  const res = await worker.fetch(
    new Request("https://app.authichain.com/", {
      headers: { host: "app.authichain.com" },
    }),
    ENV
  );
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/dashboard");
});

test("/dashboard and /generate are proxied to the app", async () => {
  for (const path of [
    "/dashboard",
    "/generate",
    "/api/automation/cron",
    "/api/generate",
  ]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(
      await res.text(),
      "app",
      `${path} should come from APP_WORKER`
    );
  }
});

test("committed /p SEO hubs are served here, not a product-not-found proxy", async () => {
  for (const path of [
    "/p/battery-passport-readiness-assessment-cost",
    "/p/verify-a-product-record-offline-without-a-vendor-account",
    "/p/battery-passport-readiness-assessment-cost/",
  ]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.notEqual(html, "app", path);
    assert.match(html, /<h1>/, path);
    assert.doesNotMatch(html, /Product Not Found/, path);
  }
  const cost = await (
    await get("/p/battery-passport-readiness-assessment-cost")
  ).text();
  assert.match(cost, /Battery Passport Readiness Assessment Cost/);
  assert.match(cost, /not a certification or legal opinion/);
});

test("/p and /p/<serial> are proxied to the app, not marketing 404", async () => {
  for (const path of ["/p", "/p/", "/p/CERT-001", "/p/test"]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(
      await res.text(),
      "app",
      `${path} should come from APP_WORKER`
    );
  }
  // /pricing must stay on the landing worker — prefix /p is boundary-aware.
  const pricing = await get("/pricing");
  assert.equal(pricing.status, 200);
  assert.match(await pricing.text(), /<title>Pricing — AuthiChain<\/title>/);
});

test("hung APP_WORKER /p lookup 404s with Payment Links instead of hanging", async () => {
  const env = {
    APP_WORKER_TIMEOUT_MS: "40",
    APP_WORKER: { fetch: () => new Promise(() => {}) },
  } as unknown as Env;
  const res = await get("/p/not-a-real-serial", env);
  assert.equal(res.status, 404);
  const html = await res.text();
  assert.match(html, /No passport at this URL/);
  assert.ok(
    html.includes('href="https://authichain.com/checkout/strainchain_passport"')
  );
  assert.ok(
    html.includes('href="https://authichain.com/checkout/dpp_readiness"')
  );
  assert.equal(html.includes('href="/api/checkout'), false);
  assert.match(html, /name="robots" content="noindex"/);
});

test("/verify/live is the founder seal, not an app lookup for the id live", async () => {
  const seen: string[] = [];
  const env = {
    APP_WORKER: {
      fetch: async (r: Request) => {
        seen.push(new URL(r.url).pathname);
        return new Response("app", { status: 200 });
      },
    },
  } as unknown as Env;
  for (const path of ["/verify/live", "/verify/live/", "/verify/LIVE"]) {
    const res = await get(path, env);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.match(html, /This seal is already on Base\./);
    assert.match(html, /authichain\.base\.eth/);
    assert.match(html, /0x34370EDA96e0C7e47f46F18e2D3a7298C241E16F/);
    assert.match(
      html,
      /basescan\.org\/tx\/0xa07d0bbadcc958b3f6fc8d81acda16a54c4bcfdb5e86bd2ce186e27f5752ab3b/
    );
    assert.match(html, /What this does not prove/);
    assert.doesNotMatch(html, /No record found/);
    assert.notEqual(html, "app");
  }
  assert.deepEqual(seen, []);
  const manufacturerSeen: string[] = [];
  const manufacturerEnv = {
    APP_WORKER: {
      fetch: async (r: Request) => {
        manufacturerSeen.push(new URL(r.url).pathname);
        return new Response("app", { status: 200 });
      },
    },
  } as unknown as Env;
  for (const path of [
    "/verify/manufacturer",
    "/verify/manufacturer/",
    "/verify/MANUFACTURER",
  ]) {
    const res = await get(path, manufacturerEnv);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.match(html, /<h1>Manufacturer role history<\/h1>/);
    assert.match(html, /This path is not a certificate number\./);
    assert.match(html, /GET \/api\/manufacturer-status\/\{address\}\/history/);
    assert.match(html, /does not invent a role/);
    assert.match(html, /does not sell a role/);
    assert.doesNotMatch(html, /No record found/);
    assert.doesNotMatch(html, /\$49/);
    assert.notEqual(html, "app");
  }
  assert.deepEqual(manufacturerSeen, []);
  const manufacturerWithId = await get(
    "/verify/manufacturer?id=polygon-anchor-1",
    manufacturerEnv
  );
  assert.equal(await manufacturerWithId.text(), "app");
  const manufacturerPost = await worker.fetch(
    new Request("https://authichain.com/verify/manufacturer", {
      method: "POST",
    }),
    manufacturerEnv
  );
  assert.equal(manufacturerPost.status, 405);
  const other = await get("/verify/not-a-real-record", env);
  assert.equal(await other.text(), "app");
  const withId = await get("/verify/live?id=polygon-anchor-1", env);
  assert.equal(await withId.text(), "app");
  const posted = await worker.fetch(
    new Request("https://authichain.govchain.us/verify/live", {
      method: "POST",
    }),
    env
  );
  assert.equal(posted.status, 405);
});

test("hung APP_WORKER /verify lookup 404s with HTML instead of throwing (1101)", async () => {
  const env = {
    APP_WORKER_TIMEOUT_MS: "40",
    APP_WORKER: { fetch: () => new Promise(() => {}) },
  } as unknown as Env;
  for (const path of ["/verify?id=test123", "/verify/CERT-001"]) {
    const res = await get(path, env);
    assert.equal(res.status, 404);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/);
    const html = await res.text();
    assert.match(html, /Lookup did not finish/);
    assert.doesNotMatch(html, /No record found/);
    assert.match(html, /name="robots" content="noindex"/);
    assert.equal(/on-chain|blockchain|polygon/i.test(html), false);
  }
});

test("stale APP_WORKER checkout anchors become catalogue Payment Links", async () => {
  const dpp = planPaymentLink("dpp_readiness") ?? "";
  const passport = planPaymentLink("strainchain_passport") ?? "";
  const env = {
    APP_WORKER: {
      fetch: async () =>
        new Response(
          '<a href="/api/checkout/dpp">DPP</a>' +
            '<a href="https://authichain.govchain.us/api/checkout/plan/strainchain_passport">Passport</a>' +
            '<a href="https://buy.stripe.com/cNi9ATdrH4t811U4ba1ND3y">Raw</a>' +
            '<form action="/api/checkout/dpp"><input name="email"></form>',
          {
            status: 200,
            headers: { "Content-Type": "text/html; charset=UTF-8" },
          }
        ),
    },
  } as unknown as Env;
  // Known /p/<slug> hubs are rendered on this worker, so the rewrite only
  // runs for a serial that still proxies and for /landing/*.
  for (const path of ["/p/CERT-001", "/landing/authichain"]) {
    const html = await (await get(path, env)).text();
    assert.ok(html.includes(`href="${dpp}"`), path);
    assert.ok(html.includes(`href="${passport}"`), path);
    assert.equal(html.includes('href="/api/checkout/dpp"'), false, path);
    const linkHosts = [
      ...html.matchAll(/(?:href|action)="(https?:\/\/[^"]+)"/g),
    ].map(m => new URL(m[1].replace(/&amp;/g, "&")).hostname);
    assert.equal(
      linkHosts.some(h => h === "buy.stripe.com"),
      false,
      path
    );
    assert.ok(html.includes('action="/api/checkout/dpp"'), path);
  }
});

test("seed SEO canonicals 301 to /p/<slug>, except authentic-agentic-economy", async () => {
  const res = await get("/what-is-a-digital-product-passport");
  assert.equal(res.status, 301);
  assert.equal(
    res.headers.get("location"),
    "https://authichain.govchain.us/p/what-is-a-digital-product-passport"
  );
  const live = await get("/authentic-agentic-economy");
  assert.equal(live.status, 200);
  assert.match(await live.text(), /Authentic Agentic Economy|agentic economy/i);
});

test("/authenticate is proxied to the app rather than answered with marketing", async () => {
  const res = await get("/authenticate");
  assert.equal(res.status, 200);
  assert.equal(
    await res.text(),
    "app",
    "should come from APP_WORKER, not the homepage"
  );
});

test("the 404 escapes the path, so a hostile URL cannot inject markup", async () => {
  const res = await get("/%3Cscript%3Ealert(1)%3C/script%3E");
  assert.equal(res.status, 404);
  const html = await res.text();
  assert.ok(
    !html.includes("<script>alert(1)</script>"),
    "path must be escaped"
  );
});

test("sitemap lists the open Launch checkout pages", async () => {
  const res = await get("/sitemap.xml");
  assert.equal(res.status, 200);
  const xml = await res.text();
  assert.ok(xml.includes("<loc>https://authichain.com/checkout/starter</loc>"));
  assert.ok(
    !xml.includes("<loc>https://authichain.com/checkout/qron_launch</loc>")
  );
  assert.ok(
    !xml.includes(
      "<loc>https://authichain.com/checkout/qron_launch_annual</loc>"
    )
  );
});

test("the sitemap no longer lists pages that do not exist", async () => {
  const xml = await (await get("/sitemap.xml")).text();
  for (const gone of [
    "/about",
    "/book",
    "/authichain",
    "/authichain/technology",
    "/authichain/pilots",
  ]) {
    assert.ok(
      !xml.includes(`<loc>https://authichain.com${gone}</loc>`),
      `${gone} should be gone`
    );
  }
  assert.ok(xml.includes("<loc>https://authichain.com/contact</loc>"));
  assert.equal(
    xml.split("<loc>https://authichain.com/privacy</loc>").length - 1,
    1
  );
  assert.equal(
    xml.split("<loc>https://authichain.com/terms</loc>").length - 1,
    1
  );
  assert.equal(
    xml.split("<loc>https://authichain.com/telegram</loc>").length - 1,
    1,
    "canonical Mini App loc once — not also via micrositeSitemapUrls"
  );
  assert.ok(
    !xml.includes("<loc>https://authichain.com/miniapp</loc>"),
    "/miniapp is an alias; sitemap lists /telegram only"
  );
  assert.ok(xml.includes("<loc>https://authichain.com/pricing</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/onboard</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/generate</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/checkout/starter</loc>"));
  assert.ok(
    !xml.includes("<loc>https://authichain.com/checkout/qron_launch</loc>")
  );
  assert.ok(
    !xml.includes(
      "<loc>https://authichain.com/checkout/qron_launch_annual</loc>"
    )
  );
  assert.ok(xml.includes("<loc>https://authichain.com/checkout/creator</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/dpp</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/genetics</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/passport</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/coffee</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/coffee</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/trumark</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/made-in-america</loc>"));
  assert.ok(!xml.includes("mendo"));
  assert.ok(xml.includes("<loc>https://authichain.com/m/trumark</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/m/musa</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/m/strainchain</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/m/bat-2026-001</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/partners/brief</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/verify</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/verify/live</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/x402</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/.well-known/x402</loc>"));
  assert.ok(
    xml.includes("<loc>https://authichain.com/blog/eu-dpp-manufacturer</loc>")
  );
  assert.ok(
    xml.includes(
      "<loc>https://authichain.com/p/battery-passport-qr-code-requirements</loc>"
    )
  );
  assert.ok(
    xml.includes(
      "<loc>https://authichain.com/p/eu-digital-product-passport-batteries</loc>"
    )
  );
  assert.ok(
    xml.includes(
      "<loc>https://authichain.com/p/cannabis-coa-verification-blockchain</loc>"
    )
  );
  assert.ok(
    xml.includes("<loc>https://authichain.com/authentic-agentic-economy</loc>")
  );
  assert.ok(xml.includes("<loc>https://authichain.com/llms.txt</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/agents.md</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/mcp</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/openapi.json</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/vs/everledger</loc>"));
  assert.ok(xml.includes("<loc>https://authichain.com/vs/strainsecure</loc>"));
});

test("EU DPP manufacturer article is a public page with live checkout CTA", async () => {
  for (const path of [
    "/blog/eu-dpp-manufacturer",
    "/blog/eu-dpp-manufacturer/",
  ]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.match(
      html,
      /Why AuthiChain is built for the next generation of product trust/
    );
    assert.match(
      html,
      /action="https:\/\/authichain\.com\/checkout\/dpp_readiness"/
    );
    assert.doesNotMatch(html, /href="(?:https:\/\/[^"]*)?\/api\/checkout\//);
    assert.match(html, /Start DPP checkout/);
    assert.doesNotMatch(html, /AuthiChain Inc/i);
    assert.match(html, /ZACHARY KIETZMAN/);
  }
});

test("IndexNow key file is served as short-cache plain text", async () => {
  const res = await get("/authichain2026indexnow.txt");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "public, max-age=3600");
  assert.equal(await res.text(), "authichain2026indexnow");
  assert.equal((await get("/authichain2026indexnow.txt/")).status, 404);
});

test("robots and sitemap still answer after the IndexNow route", async () => {
  const robots = await get("/robots.txt");
  assert.equal(robots.status, 200);
  const robotsText = await robots.text();
  assert.match(robotsText, /Sitemap: https:\/\/authichain\.com\/sitemap.xml/);
  assert.ok(robotsText.includes("https://authichain.com/llms.txt"));
  assert.ok(robotsText.includes("https://authichain.com/agents.md"));
  assert.ok(robotsText.includes("https://authichain.com/openapi.json"));
  assert.ok(robotsText.includes("https://authichain.com/.well-known/x402"));
  const sitemap = await get("/sitemap.xml");
  assert.equal(sitemap.status, 200);
  assert.match(await sitemap.text(), /<urlset/);
});

test("every URL the sitemap claims actually resolves", async () => {
  const xml = await (await get("/sitemap.xml")).text();
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  assert.ok(locs.length > 0, "sitemap should not be empty");
  for (const loc of locs) {
    const path = new URL(loc).pathname;
    const res = await get(path);
    assert.ok(
      res.status >= 200 && res.status < 400,
      `sitemap lists ${path} but it answered ${res.status}`
    );
  }
});

test("api-v1 endpoints use API_WORKER while unrelated /api paths keep APP_WORKER", async () => {
  const seen: string[] = [];
  const api = {
    fetch: async (r: Request) => {
      seen.push("api:" + new URL(r.url).pathname);
      return new Response("api", { status: 200 });
    },
  };
  const app = {
    fetch: async (r: Request) => {
      seen.push("app:" + new URL(r.url).pathname);
      return new Response("app", { status: 200 });
    },
  };
  const env = { API_WORKER: api, APP_WORKER: app } as unknown as Env;

  const jwks = await worker.fetch(
    new Request("https://authichain.com/api/v1/.well-known/jwks.json"),
    env
  );
  assert.equal(jwks.status, 200);
  assert.equal(await jwks.text(), "api");

  const leads = await worker.fetch(
    new Request("https://authichain.com/api/leads/capture", {
      method: "POST",
      body: "{}",
    }),
    env
  );
  assert.equal(leads.status, 200);
  assert.equal(await leads.text(), "app");

  assert.deepEqual(seen, [
    "api:/api/v1/.well-known/jwks.json",
    "app:/api/leads/capture",
  ]);
});

test("/protocol links the anchored demonstration record and the MCP tool", async () => {
  const html = await (await get("/protocol")).text();
  // Parse links and compare exactly (CodeQL flags URL-shaped regexes).
  const links = [...html.matchAll(/href="([^"]+)"/g)].map(
    m => new URL(m[1], "https://authichain.com")
  );
  // PM-374: wallet ownership of the anchor is not proven, so /protocol must
  // not link the anchor transaction on polygonscan.
  assert.ok(!links.some(u => u.hostname === "polygonscan.com"));
  assert.ok(
    links.some(
      u =>
        u.hostname === "authichain.com" &&
        u.pathname === "/api/verify" &&
        u.searchParams.get("id") === "polygon-anchor-1"
    )
  );
  assert.ok(
    links.some(
      u => u.pathname === "/protocol/examples/polygon-anchor-1.record.json"
    )
  );
  assert.ok(
    links.some(
      u => u.pathname === "/protocol/examples/polygon-anchor-1.anchor.json"
    )
  );
  assert.match(html, /verify_record/);
});

test("JWKS and issuer.json are served here, not the stale edge-router proxy", async () => {
  const jwks = await get("/protocol/jwks.json");
  assert.equal(jwks.status, 200);
  const jwksBody = (await jwks.json()) as { keys: Array<{ kid: string }> };
  const kids = jwksBody.keys.map(k => k.kid);
  assert.ok(kids.includes("jWTo5QsZfTVi2oQqsfq9E-aSB2XZ0vrXmfE3h0amEDM"));
  assert.ok(kids.includes("T3AL7c4wZVoXk1IXvpaaHGUmoZHZ3k1mTommJu9wToQ"));
  assert.ok(kids.includes("1nFo24ne7oUuuK50fGyd2avdwtTFu8VosLpZ7-2aoDI"));
  assert.equal(
    kids.includes("lue84wJNZjRSQ2IcOamnl9JNlOtuaD0Go4amAL6ccIE"),
    false
  );

  const wellKnown = await get("/.well-known/jwks.json");
  assert.equal(wellKnown.status, 200);
  assert.deepEqual(await wellKnown.json(), jwksBody);

  const issuer = await get("/protocol/issuer.json");
  assert.equal(issuer.status, 200);
  const issuerBody = (await issuer.json()) as {
    kid: string;
    signing: boolean;
  };
  assert.equal(issuerBody.kid, "jWTo5QsZfTVi2oQqsfq9E-aSB2XZ0vrXmfE3h0amEDM");
  assert.equal(issuerBody.signing, true);

  const launch = await get("/protocol/launch-proof");
  assert.equal(launch.status, 200);
  assert.equal(await launch.text(), "app");
});

test("GET and HEAD /.well-known/ucp serve the draft UCP profile with public keys only", async () => {
  const res = await get("/.well-known/ucp");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const raw = await res.text();
  assert.equal(raw.includes('"d":'), false);
  const body = JSON.parse(raw) as {
    ucp: { version: string };
    keys: Array<{ kid: string; alg: string }>;
    signing_keys?: unknown;
  };
  assert.equal(body.ucp.version, "2026-08-25");
  assert.equal(body.signing_keys, undefined);
  assert.equal(body.keys.length, 4);
  assert.equal(
    body.keys[3]?.kid,
    "QiAV9ZqRck5xB0bGPKeAl72P2e8wIVnArzJDVR9-eJ8"
  );
  assert.equal(body.keys[3]?.alg, "ES256");

  const head = await worker.fetch(
    new Request("https://authichain.com/.well-known/ucp", { method: "HEAD" }),
    ENV
  );
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

test("polygon-anchor-1 files are served before the /protocol app proxy", async () => {
  const record = await get("/protocol/examples/polygon-anchor-1");
  assert.equal(record.status, 200);
  assert.match(record.headers.get("content-type") ?? "", /application\/json/);
  const body = (await record.json()) as { credentialSubject?: { id?: string } };
  assert.equal(
    body.credentialSubject?.id,
    "https://authichain.com/protocol/examples/polygon-anchor-1"
  );

  const anchor = await get("/protocol/examples/polygon-anchor-1.anchor.json");
  assert.equal(anchor.status, 200);
  const anchorBody = (await anchor.json()) as { recordHash?: string };
  assert.equal(
    anchorBody.recordHash,
    "sha256:5ee3e5e7e8b2c32c8f096b77cc41baece9dd2555d5af24d73f8880484ed6b1e1"
  );

  const other = await get("/protocol/examples/not-published");
  assert.equal(other.status, 200);
  assert.equal(await other.text(), "app");
});

test("/manifest.webmanifest is a record lookup, not an offline verify cache", async () => {
  const res = await get("/manifest.webmanifest");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /manifest\+json/);
  const manifest = (await res.json()) as {
    start_url: string;
    display: string;
    description: string;
  };
  assert.equal(manifest.start_url, "/verify");
  assert.equal(manifest.display, "browser");
  assert.match(
    manifest.description,
    /A product certificate is not an on-chain check/
  );
  assert.match(manifest.description, /\/api\/verify\?id=polygon-anchor-1/);
  assert.equal(manifest.description.includes("polygonscan.com"), false);
  assert.doesNotMatch(JSON.stringify(manifest), /authenticity/i);
  const sw = await get("/sw.js");
  assert.notEqual(sw.status, 200);
});

// CFA-147 / PM-349 / PM-393: no "certificate contract live/deployed on Polygon"
// claim and no 0x4da4 contract link until wallet ownership is proven.
test("home, /anchor, /dpp and the OG image make no Polygon contract claim (CFA-147)", async () => {
  for (const path of [
    "/",
    "/anchor",
    "/dpp",
    "/digital-product-passport",
    "/og-image.svg",
  ]) {
    const res = await get(path);
    assert.equal(res.status, 200, `${path} should be 200`);
    const body = await res.text();
    for (const banned of [
      /live on Polygon/i,
      /deployed on Polygon/i,
      /0x4da4/i,
    ]) {
      assert.doesNotMatch(body, banned, `${path} must not contain ${banned}`);
    }
  }
});

test("vs pages and the scantrust page carry no unbacked 'Tamper-Proof by Design' claim", async () => {
  const { readFileSync } = await import("node:fs");
  const { renderVsPage, renderVsIndex } = await import("./vs-pages.ts");
  const banned = /Tamper-Proof by Design/i;
  assert.doesNotMatch(renderVsIndex(), banned);
  for (const def of VS_PAGES) {
    assert.doesNotMatch(renderVsPage(def), banned, `/vs/${def.slug}`);
    assert.doesNotMatch(JSON.stringify(def), banned, `/vs/${def.slug} data`);
  }
  const scantrust = readFileSync(
    new URL("../../../src/app/vs/scantrust/page.tsx", import.meta.url),
    "utf8"
  );
  assert.doesNotMatch(scantrust, banned, "src/app/vs/scantrust/page.tsx");
});

// CFA-629: the dpp-check sub-routes must be reachable through the Worker's fetch.
test("GET /dpp-check/product returns 200 through the Worker fetch", async () => {
  const res = await worker.fetch(
    new Request("https://authichain.com/dpp-check/product"),
    ENV
  );
  assert.equal(res.status, 200);
});

test("GET /dpp/scan returns 301 to /dpp-check through the Worker fetch", async () => {
  const res = await worker.fetch(
    new Request("https://authichain.com/dpp/scan"),
    ENV
  );
  assert.equal(res.status, 301);
  assert.match(res.headers.get("Location") ?? "", /\/dpp-check$/);
});

// CFA-772: the sample HTML path must not shadow POST (405) or JSON artifacts.
test("POST /battery-passport/sample returns 405 through the Worker fetch", async () => {
  const res = await worker.fetch(
    new Request("https://authichain.com/battery-passport/sample", {
      method: "POST",
    }),
    ENV
  );
  assert.equal(res.status, 405);
  assert.match(await res.text(), /method_not_allowed/);
});

test("GET /battery-passport/sample.json returns 200 through the Worker fetch", async () => {
  const res = await worker.fetch(
    new Request("https://authichain.com/battery-passport/sample.json"),
    ENV
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
});

test("GET /coffee is the Proof-of-Support page with security headers", async () => {
  const res = await get("/coffee");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Frame-Options"), "DENY");
  assert.match(
    res.headers.get("Content-Security-Policy") ?? "",
    /frame-ancestors 'none'/
  );
  const html = await res.text();
  assert.match(html, /id="coffee-heading">Buy AuthiChain a coffee/);
  assert.match(html, /data-coffee-state="buy"/);
  assert.match(html, /FREE-PREVIEW-V1/);
  assert.match(html, /id="lead-capture"/);
  assert.doesNotMatch(html, /AuthiChain, Inc\./);
  assert.equal(html.includes("Proof-of-Coffee receipt"), false);
});

test("GET /coffee?thanks=1 alone does not flip to Thanks for the coffee", async () => {
  const res = await get("/coffee?thanks=1");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /id="coffee-heading">Buy AuthiChain a coffee/);
  assert.match(html, /data-coffee-state="buy"/);
  assert.equal(html.includes("Proof-of-Coffee receipt"), false);
});

test("GET /coffee Accept:application/json is HTTP 402 x402", async () => {
  const res = await worker.fetch(
    new Request("https://authichain.com/coffee", {
      headers: { accept: "application/json" },
    }),
    ENV
  );
  assert.equal(res.status, 402);
  assert.ok(res.headers.get("PAYMENT-REQUIRED"));
  const body = (await res.json()) as {
    accepts: Array<{ payTo: string }>;
  };
  assert.equal(body.accepts[0].payTo, X402_PUBLISHED_PAY_TO);
});

test("GET /coffee/jwks.json and sample-receipt.json answer 200", async () => {
  const jwks = await get("/coffee/jwks.json");
  assert.equal(jwks.status, 200);
  const sample = await get("/coffee/sample-receipt.json");
  assert.equal(sample.status, 200);
});

test("founders paths forward to authichain-app (VERIFY_APP) on the apex only, unchanged", async () => {
  const seen: string[] = [];
  const env = {
    APP_WORKER: {
      fetch: async () => new Response("edge-router", { status: 200 }),
    },
    VERIFY_APP: {
      fetch: async (req: Request) => {
        seen.push(
          `${req.method} ${new URL(req.url).pathname}${new URL(req.url).search}`
        );
        return new Response("next-app", { status: 200 });
      },
    },
  } as unknown as Env;
  const apex = (path: string, init?: RequestInit) =>
    worker.fetch(new Request(`https://authichain.com${path}`, init), env);

  for (const path of [
    "/founders",
    "/founders/",
    "/founders/board",
    "/api/founders",
    "/api/founders/dashboard",
    "/api/founders/cycle",
    "/api/founders/digest",
    "/api/founders/leads",
    "/api/founders/agentz",
    "/_next/static/chunks/app.js",
    "/login",
    "/login/",
    "/auth/callback",
    "/auth/callback/",
  ]) {
    const res = await apex(path);
    assert.equal(res.status, 200, path);
    assert.equal(
      await res.text(),
      "next-app",
      `${path} should reach authichain-app`
    );
  }
  const post = await apex("/api/founders/leads?x=1", {
    method: "POST",
    body: "{}",
  });
  assert.equal(await post.text(), "next-app");
  assert.ok(
    seen.includes("POST /api/founders/leads?x=1"),
    "method and query pass through"
  );

  // Lookalike paths and other hosts are untouched.
  for (const path of [
    "/foundersx",
    "/api/foundersx",
    "/founder",
    "/api/founders-x",
    "/_nextx",
    "/loginx",
    "/login-something-unrelated",
    "/login/extra",
    "/login.html",
    "/auth",
    "/auth/",
    "/auth/callbackx",
    "/auth/callback/extra",
    "/auth/other",
    "/logout",
    "/signup",
    "/authenticate",
  ]) {
    const res = await apex(path);
    assert.notEqual(await res.text(), "next-app", `${path} must not forward`);
  }
  const loginQuery = await apex("/login?next=%2Ffounders");
  assert.equal(
    await loginQuery.text(),
    "next-app",
    "login with query forwards"
  );
  assert.ok(
    seen.includes("GET /login?next=%2Ffounders"),
    "query preserved on /login"
  );
  const cb = await apex("/auth/callback?code=abc&next=%2Ffounders");
  assert.equal(await cb.text(), "next-app");
  assert.ok(
    seen.includes("GET /auth/callback?code=abc&next=%2Ffounders"),
    "query preserved on callback"
  );
  // Unchanged old path: the rest of the previously forwarded app paths still use the edge router.
  for (const path of [
    "/auth/other",
    "/auth/callbackx",
    "/login/extra",
    "/logout",
    "/signup",
    "/authenticate",
  ]) {
    const res = await apex(path);
    assert.equal(
      await res.text(),
      "edge-router",
      `${path} still goes to the edge router`
    );
  }
  // Not an app prefix today, so these stay the landing Worker's own 404.
  for (const path of ["/loginx", "/login-something-unrelated", "/login.html"]) {
    const res = await apex(path);
    assert.equal(res.status, 404, `${path} stays a landing 404`);
  }
  const other = await worker.fetch(
    new Request("https://authichain.govchain.us/founders"),
    env
  );
  assert.equal(other.status, 404);
  const wwwHost = await worker.fetch(
    new Request("https://www.authichain.com/founders"),
    env
  );
  assert.equal(wwwHost.status, 301);

  // Existing app prefixes still use the edge router; landing still serves.
  assert.equal(await (await apex("/onboard")).text(), "edge-router");
  assert.equal(await (await apex("/api/other")).text(), "edge-router");
  const home = await apex("/");
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<html/i);
  const dpp = await apex("/dpp");
  assert.equal(dpp.status, 200);

  // No binding: loud 502, never the marketing 404 or a fallthrough to the edge router.
  const noBinding = await worker.fetch(
    new Request("https://authichain.com/founders"),
    {
      APP_WORKER: (env as unknown as { APP_WORKER: unknown }).APP_WORKER,
    } as unknown as Env
  );
  assert.equal(noBinding.status, 502);
});

test("contact page routes buyer intent without submitting email automatically", () => {
  const html = renderContactPage();
  assert.match(html, /What are you trying to get done/);
  assert.match(html, /View self-serve plans &amp; prices/);
  assert.match(html, /Discuss a scoped pilot/);
  assert.match(
    html,
    /subject=AuthiChain%20%E2%80%94%20scoped%20pilot%20inquiry/
  );
  assert.match(html, /technical support/);
  assert.match(html, /Discuss a government opportunity/);
  assert.match(html, /subject=AuthiChain%20%E2%80%94%20government%20inquiry/);
  assert.match(html, /mailto:hello@authichain.com/);
  assert.match(html, /mailto:support@authichain.com/);
  assert.match(html, /mailto:proposals@authichain.com/);
  assert.match(html, /nothing is submitted automatically/);
  assert.match(html, /do not email passwords, API secrets, or private keys/);
  assert.match(html, /public demo verifier/);
});

test("AI Catalog, ARD and MCP Server Card publish on the canonical AuthiChain host", async () => {
  const catalog = await worker.fetch(
    new Request("https://authichain.com/.well-known/ai-catalog.json"),
    ENV
  );
  assert.equal(catalog.status, 200);
  assert.match(
    catalog.headers.get("content-type") ?? "",
    /application\/ai-catalog\+json/
  );
  const catalogBody = (await catalog.json()) as {
    specVersion: string;
    host: { identifier: string };
    entries: Array<{ type: string; url: string }>;
  };
  assert.equal(catalogBody.specVersion, "1.0");
  assert.equal(catalogBody.host.identifier, "did:web:authichain.com");
  assert.equal(catalogBody.entries.length, 2);
  assert.equal(
    catalogBody.entries[0].url,
    "https://authichain.com/.well-known/agent-card.json"
  );
  assert.equal(
    catalogBody.entries[1].url,
    "https://authichain.com/mcp/server-card"
  );

  const ard = await worker.fetch(
    new Request("https://authichain.com/.well-known/ard.json"),
    ENV
  );
  assert.equal(ard.status, 200);
  const ardBody = (await ard.json()) as {
    entries: Array<{ representativeQueries: string[] }>;
  };
  assert.equal(ardBody.entries.length, 2);
  for (const entry of ardBody.entries) {
    assert.ok(entry.representativeQueries.length >= 2);
    assert.ok(entry.representativeQueries.length <= 5);
  }

  const serverCard = await worker.fetch(
    new Request("https://authichain.com/mcp/server-card"),
    ENV
  );
  assert.equal(serverCard.status, 200);
  assert.match(
    serverCard.headers.get("content-type") ?? "",
    /application\/mcp-server-card\+json/
  );
  const card = (await serverCard.json()) as {
    name: string;
    remotes: Array<{ url: string }>;
  };
  assert.equal(card.name, "com.authichain/authichain");
  assert.equal(card.remotes[0].url, "https://authichain.com/mcp");
});

test("publisher manifests are not advertised under a different hostname", async () => {
  const res = await get("/.well-known/ard.json");
  assert.notEqual(res.status, 200);
});
