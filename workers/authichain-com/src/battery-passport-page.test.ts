import { describe, expect, it } from "vitest";
import {
  BATTERY_PASSPORT_PATH,
  daysUntilDeadline,
  isBatteryPassportPath,
  renderBatteryPassportPage,
  tryHandleBatteryPassport,
} from "./battery-passport-page.ts";
import { planById } from "../../../src/lib/plans";
import { ICP_SEO_SITEMAP_PATHS } from "./icp-seo-sitemap.ts";
import { GAP_MAP_DISCLAIMER } from "./battery-gap-map.ts";

const req = (path: string, method = "GET") =>
  new Request(`https://authichain.govchain.us${path}`, { method });

describe("battery passport offer page", () => {
  const html = renderBatteryPassportPage(new Date("2026-09-23T12:00:00Z"));
  const plan = planById("dpp_readiness")!;

  it("matches only its own path", () => {
    expect(isBatteryPassportPath("/battery-passport")).toBe(true);
    expect(isBatteryPassportPath("/battery-passport/")).toBe(true);
    expect(isBatteryPassportPath("/dpp")).toBe(false);
  });

  it("counts down to 18 Feb 2027 and never goes negative", () => {
    expect(daysUntilDeadline(new Date("2026-09-23T12:00:00Z"))).toBe(148);
    expect(daysUntilDeadline(new Date("2027-03-01T00:00:00Z"))).toBe(0);
    expect(html).toContain("<strong>148</strong>");
  });

  it("sells the existing $299 plan through the email-gated checkout, tagged by campaign", () => {
    expect(html).toContain(`$${plan.price}`);
    expect(html).toContain(
      'action="https://authichain.com/checkout/dpp_readiness"'
    );
    expect(html).toContain('name="utm_campaign" value="battery-passport"');
    expect(html).not.toContain('href="/api/checkout');
    expect(html).toContain('type="email" required');
  });

  it("lists the workspace grant and leaves the unbuilt report and credit off the page", () => {
    for (const line of ["AuthiChain workspace", "Self-serve activation"])
      expect(html).toContain(line);
    expect(html).not.toContain("Written EU DPP readiness assessment");
    expect(html).not.toContain("written readiness assessment");
    expect(html).not.toContain("$299 credited toward AuthiChain Basic");
    expect(html).not.toContain("who in your supply chain holds it");
    expect(html).not.toMatch(/we reply|we'll reply|will reply/i);
    expect(html).toContain(
      "No. The $299 checkout is self-serve. The scoping form on this page is optional. We may email you at the work address in that form to set up a scoping call."
    );
    expect(html).not.toMatch(
      /testimonial|trusted by|customers love|guarantee/i
    );
    expect(html).toContain("Not legal advice");
  });

  it("publishes valid JSON-LD with the live price", () => {
    const m = html.match(
      /<script type="application\/ld\+json">(.*?)<\/script>/s
    );
    const ld = JSON.parse(m![1]);
    expect(ld["@graph"][0].offers.price).toBe(String(plan.price));
    expect(ld["@graph"][1]["@type"]).toBe("FAQPage");
  });

  it("is served by the handler and listed in the sitemap", async () => {
    const res = tryHandleBatteryPassport(req(BATTERY_PASSPORT_PATH))!;
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expect(tryHandleBatteryPassport(req("/pricing"))).toBeNull();
    expect(ICP_SEO_SITEMAP_PATHS).toContain("/battery-passport");
  });

  it("adds a no-network gap map before #what-you-get with the exact disclaimer", () => {
    expect(html).toContain('id="gap-map"');
    expect(html).toContain("Not issued as a battery passport");
    expect(html).toContain(GAP_MAP_DISCLAIMER);
    const gap = html.indexOf('id="gap-map"');
    const what = html.indexOf('id="what-you-get"');
    expect(gap).toBeGreaterThan(-1);
    expect(what).toBeGreaterThan(gap);
    const section = html.slice(gap, what);
    for (const n of [
      "model",
      "statedWh",
      "ah",
      "nominalV",
      "cyclesLow",
      "cyclesHigh",
      "placing",
    ])
      expect(section).toContain(`name="${n}"`);
    for (const v of ["self", "cell_maker", "unknown"])
      expect(section).toContain(`<option value="${v}"`);
    expect(section).toContain("preventDefault");
    const optin = section.indexOf('id="gap-map-optin-form"');
    expect(optin).toBeGreaterThan(0);
    expect(section.slice(0, optin)).not.toMatch(
      /fetch\(|XMLHttpRequest|sendBeacon|innerHTML|action=/
    );
    expect(section).not.toMatch(/XMLHttpRequest|sendBeacon|innerHTML|action=/);
    expect(section).toContain('fetch("/api/leads/capture"');
    expect(section).toContain("textContent");
  });

  it("keeps the $299 checkout ahead of the optional scoping form", () => {
    const hero = html.indexOf('id="hero-checkout"');
    const form = html.indexOf('id="lead-form"');
    const bottom = html.indexOf('id="cta-checkout"');
    expect(hero).toBeGreaterThan(-1);
    expect(form).toBeGreaterThan(hero);
    expect(bottom).toBeGreaterThan(form);
    expect(html).toContain("Get passport-ready");
    expect(html).toContain("The scoping form on this page is optional");
    expect(html).not.toMatch(/No sales call/i);
    expect(html).not.toMatch(/No call booking/i);
  });

  it("keeps the $299 dpp_readiness checkout tagged battery-passport", () => {
    expect(plan.id).toBe("dpp_readiness");
    expect(html).toContain(`$${plan.price}`);
    expect(html).toMatch(
      /<form class="checkout-email-form" action="https:\/\/authichain\.com\/checkout\/dpp_readiness" method="post"/
    );
    expect(html).toContain('name="utm_campaign" value="battery-passport"');
  });

  it("answers the legal FAQ without claiming to issue a passport", () => {
    // Wording sweep 2026-10-16: the $299 is a self-serve tool; the $950 report is the readiness assessment.
    expect(html).toContain("self-serve tool, not an assessment:");
    expect(html).toContain(
      "You do the work. Not an assessment, not legal advice, not a certification."
    );
    expect(html).toContain("not a conformity assessment");
    expect(html).toContain(
      "The economic operator placing the battery on the EU market issues the passport."
    );
    // RESEARCH-GATE fix 13 (PM-331): the $299 is a workspace, not an assessment.
    expect(html).not.toContain("It is a readiness assessment");
    expect(html).not.toContain(
      '"serviceType":"EU Digital Battery Passport readiness assessment"'
    );
    expect(html).toContain(
      '"serviceType":"Workspace for EU Digital Battery Passport figures"'
    );
    expect(html).not.toContain("working passport you control");
    expect(html).not.toContain("signed and publicly verifiable");
    expect(html).toContain(
      "A published workspace record is a signed proof only when its Ed25519 signature and a mainnet anchor both check out."
    );
    // PM-378: the demonstration-record line (and its Polygon anchor tx) is cut.
    expect(html).not.toContain("polygon-anchor-1");
    expect(html).not.toContain("only published demonstration record");
    // PM-374: no polygonscan link to the anchor tx (wallet ownership not proven).
    expect(html).not.toContain("polygonscan.com");
    expect(html).not.toMatch(
      /gets your first passport published|publish your first passport/i
    );
    expect(html).toContain("Map the public-tier gaps in your browser");
  });
});

describe("wording sweep 2026-10-16: tiers and gap report CTAs", () => {
  const page = renderBatteryPassportPage();
  it("shows all four tiers", () => {
    expect(page).toContain("Free self-check");
    expect(page).toContain("$299 workspace");
    expect(page).toContain("$950 written gap report");
    expect(page).toContain("$350 per extra model");
  });
  it("links the gated checkout routes, never a raw Payment Link", () => {
    expect(page).toContain(
      'href="https://authichain.com/checkout/battery_gap_report" rel="nofollow"'
    );
    expect(page).toContain(
      'href="https://authichain.com/checkout/battery_gap_report_extra" rel="nofollow"'
    );
    expect(page).not.toContain("buy.stripe.com");
  });
  it("never presents the report as an issued passport or legal advice", () => {
    expect(page).toContain(
      "Readiness only: not a conformity assessment, not legal advice, not an issued passport."
    );
    expect(page).not.toMatch(
      /issued passport included|we issue your passport|guaranteed compliance/i
    );
  });
  it("drops the 10-business-day SLA and keeps the $950/$350 KEEP lines", () => {
    expect(page).not.toContain("10 business days");
    expect(page).not.toContain("50 workspace generations");
    expect(page).toContain(
      "A readiness assessment of one battery model against Annex XIII, written by us from a US-based provider. It arrives by email as a written document. No call."
    );
    expect(page).toContain("Each extra model on the gap report is $350.");
    expect(page).toContain("$950 written gap report");
    expect(page).toContain("Order the gap report — $950");
    expect(page).toContain("Add a model — $350");
  });
});

describe("battery gap-map result opt-in", () => {
  const page = renderBatteryPassportPage();
  const start = page.indexOf('id="gap-map"');
  const end = page.indexOf('id="what-you-get"');
  const section = page.slice(start, end);

  it("keeps result delivery hidden until the browser has rendered a result", () => {
    expect(section).toContain('id="gap-map-optin-form" hidden');
    expect(section).toContain("Email me this gap summary and one practical next step");
  });

  it("requires an unticked, purpose-specific one-follow-up consent", () => {
    expect(section).toContain('name="consent" type="checkbox" required');
    expect(section).toContain("This authorizes one email only");
    expect(section).toContain("BP-GAP-FOLLOWUP-v2");
    expect(section).not.toMatch(/name="consent"[^>]*checked/);
  });

  it("sends only email and versioned minimal summary after form submission", () => {
    expect(section).toContain('consent: optinForm.elements.namedItem("consent").checked ? "yes" : "no"');
    expect(section).toContain('consent_version: "BP-GAP-FOLLOWUP-v2"');
    expect(section).toContain('source: "battery-passport-gap-map"');
    expect(section).toContain('product_interest: "battery_passport_gap_followup_v2"');
    expect(section).toContain("consentVersion: \"BP-GAP-FOLLOWUP-v2\"");
    expect(section).toContain("gapIds: gapIds.slice(0, 20)");
    const fetchAt = section.indexOf('fetch("/api/leads/capture"');
    const payload = section.slice(fetchAt, section.indexOf("}).then", fetchAt));
    expect(payload.startsWith('fetch("/api/leads/capture"')).toBe(true);
    expect(payload).not.toContain("statedWh");
    expect(payload).not.toContain("model");
  });
});
