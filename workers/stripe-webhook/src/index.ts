import Stripe from "stripe";
import { checkoutSessionEmail } from "../../../src/lib/checkout-recovery";
import {
  CATALOG_GRANT_RPC,
  grantForCheckout,
  grantForPrice,
  grantStacksOnRepeat,
  isFounderEmail,
  isNonFounderFirstSale,
  loopForPlan,
} from "./grant-map";

export interface Env {
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  NTFY_TOPIC?: string;
}

function supabaseAuthHeaders(env: Env): Record<string, string> {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured");
  return {
    apikey: key,
    // sb_secret_* keys are not JWTs; legacy service_role keys remain JWTs.
    ...(key.startsWith("sb_secret_") ? {} : { Authorization: `Bearer ${key}` }),
  };
}

async function supabaseUpsert(
  env: Env,
  table: string,
  data: Record<string, unknown>,
  onConflict?: string
): Promise<boolean> {
  const url = `${env.SUPABASE_URL}/rest/v1/${table}${
    onConflict ? `?on_conflict=${onConflict}` : ""
  }`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...supabaseAuthHeaders(env),
        Prefer: "resolution=merge-duplicates",
      },
      body: JSON.stringify(data),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function supabaseSelectOne(
  env: Env,
  table: string,
  match: Record<string, string>,
  columns: string
): Promise<{ ok: true; row: Record<string, unknown> | null } | { ok: false }> {
  const params = Object.entries(match)
    .map(([k, v]) => `${k}=eq.${encodeURIComponent(v)}`)
    .join("&");
  const url = `${env.SUPABASE_URL}/rest/v1/${table}?${params}&select=${encodeURIComponent(columns)}&limit=2`;
  try {
    const res = await fetch(url, {
      headers: {
        ...supabaseAuthHeaders(env),
      },
    });
    if (!res.ok) return { ok: false };
    const rows = (await res.json()) as unknown;
    if (!Array.isArray(rows)) return { ok: false };
    if (rows.length === 0 || typeof rows[0] !== "object" || rows[0] === null) {
      return { ok: true, row: null };
    }
    if (rows.length !== 1) return { ok: false };
    return { ok: true, row: rows[0] as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

function grantRetry(error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status: 500,
    headers: { "Content-Type": "application/json" },
  });
}

async function supabaseUpdate(
  env: Env,
  table: string,
  match: Record<string, string>,
  data: Record<string, unknown>
): Promise<boolean> {
  const params = Object.entries(match)
    .map(([k, v]) => `${k}=eq.${encodeURIComponent(v)}`)
    .join("&");
  const url = `${env.SUPABASE_URL}/rest/v1/${table}?${params}`;
  try {
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...supabaseAuthHeaders(env),
        Prefer: "return=representation",
      },
      body: JSON.stringify(data),
    });
    if (!res.ok) return false;
    const rows = (await res.json()) as unknown;
    return (
      Array.isArray(rows) &&
      rows.length === 1 &&
      typeof rows[0] === "object" &&
      rows[0] !== null
    );
  } catch {
    return false;
  }
}

async function supabaseRpc(
  env: Env,
  fn: string,
  args: Record<string, unknown>
): Promise<
  | { ok: true; status: "granted" | "already_granted" }
  | { ok: false; error: string }
> {
  const url = `${env.SUPABASE_URL}/rest/v1/rpc/${fn}`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...supabaseAuthHeaders(env),
      },
      body: JSON.stringify(args),
    });
    const text = await res.text();
    if (!res.ok) {
      if (
        res.status === 404 ||
        /PGRST202|does not exist|could not find the function/i.test(text)
      ) {
        return { ok: false, error: "catalog grant RPC unavailable" };
      }
      if (/catalog_grant_receipt_conflict/i.test(text)) {
        return { ok: false, error: "catalog_grant_receipt_conflict" };
      }
      return { ok: false, error: "grant write failed" };
    }
    let data: { status?: unknown; profile_id?: unknown };
    try {
      data = JSON.parse(text) as {
        status?: unknown;
        profile_id?: unknown;
      };
    } catch {
      return { ok: false, error: "grant write failed" };
    }
    if (data?.status === "granted" || data?.status === "already_granted") {
      // Do not acknowledge an existing session receipt for another buyer,
      // including unmapped (null) historical receipts.
      if (
        data.profile_id == null ||
        String(data.profile_id) !== String(args.p_profile_id)
      ) {
        return { ok: false, error: "catalog_grant_receipt_conflict" };
      }
      return { ok: true, status: data.status };
    }
    return { ok: false, error: "grant write failed" };
  } catch {
    return { ok: false, error: "grant write failed" };
  }
}

async function sha256HexExact(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256Hex(value: string): Promise<string> {
  return sha256HexExact(value.toLowerCase().trim());
}

/**
 * Record the loop purchase event using the durable Stripe Checkout Session ID
 * as the idempotency identity. A failed write returns false so Stripe retries;
 * a retry after an already-granted catalog receipt writes the same event key
 * and the database's unique index prevents duplicate purchase rows.
 *
 * Only a SHA-256 digest of the email is sent. The raw session ID is hashed
 * before it is sent as the idempotency key.
 */
async function recordPurchaseEvent(
  env: Env,
  plan: string | null | undefined,
  email: string | null | undefined,
  sessionId: string
): Promise<boolean> {
  const identity = loopForPlan(plan);
  if (!identity) return true; // Plans without a growth loop need no analytics row.
  try {
    const body: Record<string, unknown> = {
      p_event: identity.purchaseEvent,
      p_loop: identity.loop,
      p_sku: plan,
      p_founder: isFounderEmail(email),
      p_occurred_at: new Date().toISOString(),
      // Match the canonical edge-router hashEmail contract exactly: lowercase + trim.
      p_idempotency_key: await sha256Hex(sessionId),
    };
    if (email) body.p_email_hash = await sha256Hex(email);

    const res = await fetch(
      `${env.SUPABASE_URL}/rest/v1/rpc/growth_record_event_idempotent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...supabaseAuthHeaders(env),
        },
        body: JSON.stringify(body),
      }
    );
    if (res.ok) return true;

    console.error(
      JSON.stringify({
        evt: "growth_event_failed",
        event: identity.purchaseEvent,
        status: res.status,
        detail: await res.text(),
      })
    );
    return false;
  } catch (err) {
    console.error(
      JSON.stringify({
        evt: "growth_event_error",
        event: identity.purchaseEvent,
        detail: err instanceof Error ? err.message : String(err),
      })
    );
    return false;
  }
}

function priceIdFromSession(session: Stripe.Checkout.Session): string | null {
  const fromMeta = session.metadata?.stripe_price_id?.trim();
  if (fromMeta) return fromMeta;
  const item = session.line_items?.data?.[0];
  const price = item?.price;
  if (price && typeof price === "object" && "id" in price) return price.id;
  if (typeof price === "string") return price;
  return null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    const stripe = new Stripe(env.STRIPE_SECRET_KEY, {
      apiVersion: "2026-08-26.dahlia" as const,
    });

    const signature = request.headers.get("stripe-signature");
    if (!signature) return new Response("Missing signature", { status: 400 });

    let event: Stripe.Event;
    try {
      const body = await request.text();
      event = await stripe.webhooks.constructEventAsync(
        body,
        signature,
        env.STRIPE_WEBHOOK_SECRET
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      return new Response(`Error: ${msg}`, { status: 400 });
    }

    if (
      event.type === "checkout.session.completed" ||
      event.type === "checkout.session.async_payment_succeeded"
    ) {
      const session = event.data.object as Stripe.Checkout.Session;
      // Delayed methods emit completed while payment_status is still unpaid.
      // Granting there would provision Launch before the money arrives.
      // async_payment_succeeded is the paid event for those methods.
      // A missing status still grants: card sessions and the existing tests
      // are paid, and a trial session is no_payment_required, not unpaid.
      if (session.payment_status === "unpaid") {
        console.log(
          JSON.stringify({
            evt: "stripe_grant_held_unpaid",
            session: session.id,
            type: event.type,
          })
        );
      } else {
        const email = checkoutSessionEmail(session)?.toLowerCase() ?? null;
        const name = session.customer_details?.name || "QRON User";
        const customerId =
          typeof session.customer === "string" ? session.customer : null;
        const subscriptionId =
          typeof session.subscription === "string"
            ? session.subscription
            : null;
        const grant = grantForCheckout({
          priceId: priceIdFromSession(session),
          amountTotal: session.amount_total,
        });
        // A one-time paid pack must not grant on missing status, an unpaid
        // session, or a zero-dollar no_payment_required completion. A later
        // checkout.session.async_payment_succeeded can safely retry.
        // Do not affect DPP's separate canonical fulfillment or subscription
        // trials. Never call the catalog RPC on this unsafe evidence.
        if (
          (grant?.plan === "starter" || grant?.plan === "creator") &&
          session.payment_status !== "paid"
        ) {
          return grantRetry("paid pack settlement not confirmed");
        }
        if (grant?.canonicalFulfillment && !email) {
          return grantRetry("canonical DPP buyer identity missing");
        }
        if (loopForPlan(grant?.plan) && !email) {
          console.error(
            JSON.stringify({
              evt: "stripe_purchase_held_identity_missing",
              session: session.id,
              plan: grant?.plan ?? null,
            })
          );
          return grantRetry(
            "purchase buyer identity missing; manual reconciliation required"
          );
        }

        if (email) {
          const profile: Record<string, unknown> = {
            email,
            full_name: name,
            updated_at: new Date().toISOString(),
          };
          if (customerId) profile.stripe_customer_id = customerId;
          if (subscriptionId) profile.stripe_subscription_id = subscriptionId;
          const upserted = await supabaseUpsert(
            env,
            "profiles",
            profile,
            "email"
          );
          if (!upserted) return grantRetry("profile upsert failed");
          // Human-held custom deliverables (passport/MUSA) remain ungranted.
          // DPP Workspace is now delegated to the canonical apex webhook.
          // This secondary handler checks the apex persisted receipt, never
          // writes the 50 credits or marks its own grant as complete.
          // DPP hold released only for the existing self-serve workspace.
          // The canonical apex webhook performs the CAS-protected 50-credit
          // grant and activation. This secondary webhook must NEVER rewrite
          // that profile, stamp the session, or acknowledge success before
          // durable canonical fulfillment is visible. Return 500 to let
          // Stripe retry if the apex delivery has not finished.
          if (grant?.canonicalFulfillment) {
            const canonical = await supabaseSelectOne(
              env,
              "profiles",
              { email },
              "last_grant_session_id,generations_limit"
            );
            const fulfilled =
              canonical.ok &&
              canonical.row?.last_grant_session_id === session.id &&
              Number(canonical.row?.generations_limit) >= grant.generations;
            if (!fulfilled) {
              return grantRetry("canonical DPP entitlement pending");
            }
            console.log(
              JSON.stringify({
                evt: "stripe_grant_delegated_verified",
                plan: grant.plan,
                session: session.id,
              })
            );
          } else if (grant?.humanHold) {
            console.log(
              JSON.stringify({
                evt: "stripe_grant_human_hold",
                plan: grant.plan,
                session: session.id,
              })
            );
          } else if (grant) {
            const existing = await supabaseSelectOne(
              env,
              "profiles",
              { email },
              "id"
            );
            if (!existing.ok) return grantRetry("grant lookup failed");
            const profileId =
              typeof existing.row?.id === "string" ? existing.row.id : null;
            if (!profileId) {
              return grantRetry("grant lookup failed");
            }
            const recorded = await supabaseRpc(env, CATALOG_GRANT_RPC, {
              p_profile_id: profileId,
              p_session_id: session.id,
              p_plan: grant.plan,
              p_brand: grant.brand,
              p_generations: grant.generations,
              p_stack: grantStacksOnRepeat(grant),
              p_stripe_customer_id: customerId,
              p_stripe_subscription_id: subscriptionId,
              p_is_trial: false,
            });
            if (!recorded.ok) return grantRetry(recorded.error);
            if (recorded.status === "already_granted") {
              console.log(
                JSON.stringify({
                  evt: "stripe_grant_skipped_idempotent",
                  session: session.id,
                  plan: grant.plan,
                })
              );
            } else {
              const stackPack = grantStacksOnRepeat(grant);
              console.log(
                JSON.stringify({
                  evt: stackPack ? "stripe_grant_stack" : "stripe_grant_set",
                  plan: grant.plan,
                  refill: grant.refillOnInvoicePaid,
                })
              );
              if (grant.plan === "qron_launch_annual") {
                console.log(
                  JSON.stringify({
                    evt: "checkout_paid_qron_annual",
                    plan_id: "qron_launch_annual",
                    session_id: session.id,
                    amount_usd: 190,
                    generations: grant.generations,
                    brand: grant.brand,
                    ts: Date.now(),
                  })
                );
              }
            }
          }
        }

        // After the grant, so a failed analytics write can never cost credits.
        //
        // Pass grant?.plan, never a starter fallback: an unmapped price must
        // not record purchase_starter_succeeded, the first-dollar kill metric.
        const purchaseRecorded = await recordPurchaseEvent(
          env,
          grant?.plan ?? null,
          email,
          session.id
        );
        if (!purchaseRecorded)
          return grantRetry("purchase analytics write failed");

        // Non-founder first-sale alert (observability only; never blocks grant)
        const paymentIntentId =
          typeof session.payment_intent === "string"
            ? session.payment_intent
            : (session.payment_intent?.id ?? null);
        if (
          isNonFounderFirstSale({
            amountTotal: session.amount_total,
            email,
            paymentIntentId,
            customerId,
            clientReferenceId: session.client_reference_id,
            metadata: session.metadata,
          }) &&
          env.NTFY_TOPIC
        ) {
          console.log(
            JSON.stringify({
              evt: "first_sale_non_founder",
              amount: (session.amount_total ?? 0) / 100,
              plan: grant?.plan ?? null,
            })
          );
          fetch(`https://ntfy.sh/${env.NTFY_TOPIC}`, {
            method: "POST",
            body: `FIRST NON-FOUNDER SALE: $${((session.amount_total ?? 0) / 100).toFixed(2)}`,
          }).catch(() => {});
        }
      }
    }

    if (
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      const sub = event.data.object as Stripe.Subscription;
      const customerId = typeof sub.customer === "string" ? sub.customer : null;
      if (customerId) {
        const updated = await supabaseUpdate(
          env,
          "profiles",
          { stripe_customer_id: customerId },
          {
            stripe_subscription_status: sub.status,
            updated_at: new Date().toISOString(),
          }
        );
        if (!updated) return grantRetry("subscription profile update failed");
      }
    }

    if (event.type === "invoice.paid") {
      const invoice = event.data.object as Stripe.Invoice;
      const customerId =
        typeof invoice.customer === "string" ? invoice.customer : null;
      const line = invoice.lines?.data?.[0] as
        { price?: { id?: string } | string | null } | undefined;
      const price = line?.price;
      const linePrice =
        price && typeof price === "object" ? (price.id ?? null) : null;
      const grant = grantForPrice(linePrice);
      // One-time packs (starter/creator/dpp/passport): refillOnInvoicePaid=false — no-op.
      // Launch/Farm subscriptions: SET the period grant, used=0. Never +=.
      if (customerId && grant?.refillOnInvoicePaid) {
        console.log(
          JSON.stringify({
            evt: "stripe_grant_refill",
            plan: grant.plan,
            generations_limit: grant.generations,
            generations_used: 0,
          })
        );
        const updated = await supabaseUpdate(
          env,
          "profiles",
          { stripe_customer_id: customerId },
          {
            plan: grant.plan,
            generations_limit: grant.generations,
            generations_used: 0,
            updated_at: new Date().toISOString(),
          }
        );
        if (!updated) return grantRetry("subscription period update failed");
      }
    }

    if (event.type === "invoice.payment_failed") {
      const invoice = event.data.object as Stripe.Invoice;
      const customerId =
        typeof invoice.customer === "string" ? invoice.customer : null;
      if (customerId) {
        const updated = await supabaseUpdate(
          env,
          "profiles",
          { stripe_customer_id: customerId },
          {
            stripe_subscription_status: "past_due",
            updated_at: new Date().toISOString(),
          }
        );
        if (!updated) return grantRetry("past_due profile update failed");
      }
    }

    return new Response(JSON.stringify({ received: true }), {
      headers: { "Content-Type": "application/json" },
    });
  },
};
