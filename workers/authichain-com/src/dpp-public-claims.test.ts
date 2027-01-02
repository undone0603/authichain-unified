/**
 * #2370 — public Worker DPP claims must be bounded by actual capabilities.
 * Runs against the real render path, not a mocked excerpt.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  listedPlans,
  planById,
  planPaymentLink,
} from "../../../src/lib/plans.ts";
import worker from "./index.ts";

type Env = Parameters<typeof worker.fetch>[1];
const env = {
  APP_WORKER: { fetch: async () => new Response("app", { status: 200 }) },
} as unknown as Env;

test("DPP catalog configuration explicitly lists the accurate $299 workspace offer", () => {
  const plan = planById("dpp_readiness");
  assert.ok(plan);
  assert.equal(plan.listed, true);
  assert.equal(plan.price, 299);
  assert.equal(plan.stripe_price_id, "price_1TwmD8GqTruSqV8TpAF8dfyA");
  assert.equal(
    plan.stripe_payment_link,
    "https://buy.stripe.com/5kQdR9fzP4t85iaePO1ND43"
  );
  assert.equal(
    planPaymentLink("dpp_readiness"),
    "https://authichain.com/checkout/dpp_readiness"
  );
  assert.equal(
    listedPlans().some(p => p.id === "dpp_readiness"),
    true
  );
  assert.match(plan.description, /Not an audit/);
});

test("public DPP page does not advertise universal compliance, NFT equivalence, or unsupported delivery", async () => {
  const response = await worker.fetch(
    new Request("https://authichain.com/digital-product-passport"),
    env
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /EU Digital Product Passport Readiness/);
  assert.ok(
    html.includes('"name":"EU Digital Product Passport Readiness"'),
    "JSON-LD must describe readiness, not certification"
  );
  assert.match(html, /One-time \$299 workspace/);
  assert.match(html, /confirmed payment and entitlement grant/);
  assert.match(html, /not an issued or registered passport/);
  assert.match(
    html,
    /Product-specific obligations depend on adopted delegated acts/
  );
  assert.match(html, /Regulatory exports \(planned\)/);
  assert.ok(
    html.includes(
      "EV, LMT, and industrial batteries over 2 kWh have passport requirements from 18 Feb 2027"
    )
  );
  for (const forbidden of [
    "EU Digital Product Passport Compliance",
    "/checkout/qron_launch",
    "/checkout/strainchain_farm",
    "blockchain-readable product passport for every item",
    "EU DPP REGISTRY LAUNCH — IN FORCE SINCE JUL 19",
    "automatic provisioning",
    "the NFT is the passport",
    "One-click compliance exports",
    "Mandatory 2027",
    "Mandatory 2028–29",
    "Start Your DPP Readiness Audit",
    "DPP-SMOKE-E2E",
    "2.1 seconds",
  ]) {
    assert.equal(
      html.includes(forbidden),
      false,
      `Live DPP copy must not contain: ${forbidden}`
    );
  }
});

test("homepage FAQ schema does not promise issued passports from workspace checkout", async () => {
  const response = await worker.fetch(
    new Request("https://authichain.com/"),
    env
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(
    html.includes("A one-time $299 checkout for a DPP readiness workspace")
  );
  assert.match(
    html,
    /Activation requires confirmed payment and entitlement grant/
  );
  assert.equal(
    html.includes("publish a first Digital Product Passport"),
    false
  );
  assert.ok(
    html.includes(
      "they do not automatically apply to every good sold in Europe"
    )
  );
  assert.ok(
    html.includes(
      "Activation is conditional on confirmed payment and a durable entitlement grant"
    )
  );
  assert.equal(
    html.includes(
      "EU ESPR requires a machine-readable product passport for goods sold in Europe"
    ),
    false
  );
  assert.equal(
    html.includes(
      "checkout opens an AuthiChain workspace with self-serve activation"
    ),
    false
  );
});

test("DPP Stripe return is no-store and does not turn session ID into payment proof", async () => {
  const marker = "cs_test_never_echo_this_marker";
  const request = new Request(
    "https://authichain.com/dpp/thanks?session_id=" + marker
  );
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.match(response.headers.get("X-Robots-Tag") ?? "", /noindex/);
  const html = await response.text();
  assert.match(html, /Returning from checkout does not confirm payment/);
  assert.match(
    html,
    /Access requires a verified Stripe payment and persisted fulfillment/
  );
  // The return page now reaches tryHandleDppRoute and offers the activation
  // link. The session ID may appear ONLY inside that link's query string, never
  // as proof of payment.
  assert.equal(html.includes("Payment successful"), false);
  assert.equal(html.includes("Payment received"), false);
  assert.equal(html.includes("Workspace opened"), false);
  assert.match(html, /Verify before workspace activation/);
  assert.ok(html.includes('href="/dpp/activate?session_id=' + marker + '"'));
  assert.equal(html.split(marker).length - 1, 1);
  assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");

  const denied = await worker.fetch(
    new Request("https://authichain.com/dpp/thanks", { method: "POST" }),
    env
  );
  assert.equal(denied.status, 405);
  assert.equal(denied.headers.get("Allow"), "GET, HEAD");
});

test("GET /dpp/thanks reaches the DPP route: activation link with a session, safe 200 without or with a fake one", async () => {
  const withSession = await worker.fetch(
    new Request(
      "https://authichain.com/dpp/thanks?session_id=cs_live_abc123&visit_id=dpp_v1"
    ),
    env
  );
  assert.equal(withSession.status, 200);
  assert.equal(withSession.headers.get("Cache-Control"), "no-store");
  assert.match(withSession.headers.get("X-Robots-Tag") ?? "", /noindex/);
  const html = await withSession.text();
  assert.match(html, /Continue to activation/);
  assert.ok(
    html.includes(
      'href="/dpp/activate?session_id=cs_live_abc123&visit_id=dpp_v1"'
    )
  );

  const noSession = await worker.fetch(
    new Request("https://authichain.com/dpp/thanks"),
    env
  );
  assert.equal(noSession.status, 200);
  assert.equal(noSession.headers.get("Cache-Control"), "no-store");
  const noSessionHtml = await noSession.text();
  assert.match(noSessionHtml, /No checkout reference provided/);
  assert.equal(noSessionHtml.includes("Continue to activation"), false);

  const fake = await worker.fetch(
    new Request(
      "https://authichain.com/dpp/thanks?session_id=%3Cscript%3Ealert(1)%3C%2Fscript%3E"
    ),
    env
  );
  assert.equal(fake.status, 200);
  const fakeHtml = await fake.text();
  assert.equal(fakeHtml.includes("<script>alert(1)"), false);

  const head = await worker.fetch(
    new Request("https://authichain.com/dpp/thanks?session_id=cs_live_abc123", {
      method: "HEAD",
    }),
    env
  );
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("Cache-Control"), "no-store");
  assert.equal(await head.text(), "");
});
