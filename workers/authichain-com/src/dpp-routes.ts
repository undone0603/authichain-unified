/**
 * DPP thanks/activate HTML served by authichain-com.
 *
 * /dpp marketing HTML stays in index.ts. Checkout, funnel, webhook, and
 * activate POST are not handled here — they fall through to APP_PREFIXES.
 */

import { PLANS, PLAN_CREDITS } from "../../../src/lib/plans";

const HTML_HEADERS: Record<string, string> = {
  "Cache-Control": "private, no-store, no-cache, must-revalidate",
  "CDN-Cache-Control": "no-store",
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https:; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
};

function pageShell(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>${title}</title>
  <style>
    body{margin:0;background:#050507;color:#f8fafc;font-family:Outfit,system-ui,sans-serif}
    .wrap{max-width:36rem;margin:0 auto;padding:4rem 1.5rem}
    .kicker{font-size:.75rem;letter-spacing:.2em;text-transform:uppercase;color:#67e8f9}
    h1{font-size:1.875rem;margin:.75rem 0}
    p{color:#a1a1aa;line-height:1.6}
    a.btn,button.btn{display:inline-flex;margin-top:2rem;border-radius:.5rem;background:#67e8f9;color:#000;font-weight:600;padding:.75rem 1.25rem;text-decoration:none;border:0;cursor:pointer}
    label{display:block;text-align:left;font-size:.875rem;color:#d4d4d8;margin-top:1.25rem}
    textarea{margin-top:.5rem;width:100%;border-radius:.5rem;border:1px solid #3f3f46;background:#18181b;color:#fff;padding:.5rem .75rem;box-sizing:border-box}
  </style>
</head>
<body><div class="wrap">${body}</div></body>
</html>`;
}

function esc(value: unknown): string {
  return String(value ?? "").replace(
    /[&<>"']/g,
    c =>
      (
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        }) as Record<string, string>
      )[c] as string
  );
}

/**
 * A Stripe redirect is not a signed receipt. URL query parameters are fully
 * user-controlled; they can select informational copy, NEVER payment status,
 * a generation grant, or verified access. Do not imply delivery here.
 *
 * A missing `plan` is expected for the live Starter Payment Link return.
 * Treat that route as a generic unverified checkout return; do not infer DPP.
 * The explicit /dpp/thanks route can offer activation navigation, but its
 * server-side payment and durable-fulfillment checks remain authoritative.
 */
function thanksHtml(
  sessionId: string,
  visitId: string,
  planId: string
): string {
  if (!sessionId) {
    return pageShell(
      "Checkout status unavailable | AuthiChain",
      `<p class="kicker">Checkout status unavailable</p>
       <h1>No checkout reference provided</h1>
       <p>This page cannot verify a payment or grant access. Open the link from
       your Stripe checkout confirmation or contact support with your receipt.</p>
       <a class="btn" href="/pricing">View plans</a>`
    );
  }

  const qs = new URLSearchParams({ session_id: sessionId });
  if (visitId) qs.set("visit_id", visitId);

  // The live Starter Payment Link redirects to /success?session_id=... with
  // NO plan parameter. Do not infer DPP merely because plan is absent.
  if (!planId) {
    return pageShell(
      "Checkout return | AuthiChain",
      `<p class="kicker">Checkout return</p>
       <h1>Checkout status needs verification</h1>
       <p>This redirect does not identify which product was purchased or verify
       that Stripe collected payment. Customer access is provided only after
       a signed webhook and a persisted entitlement or operator-reviewed order.</p>
       <a class="btn" href="/generate">Check generation balance</a>
       <p>If you purchased another product, use your receipt or contact support
       for the correct next steps.</p>`
    );
  }

  if (planId !== "dpp_readiness") {
    const plan = PLANS.find(p => p.id === planId);
    const credits = plan ? PLAN_CREDITS[plan.id] : 0;

    if (plan && credits > 0) {
      return pageShell(
        "Checkout return | AuthiChain",
        `<p class="kicker">Checkout return</p>
         <h1>${esc(plan.name)} checkout returned</h1>
         <p>A return link cannot prove payment or delivery.
         Your generation balance is available only after the signed Stripe webhook
         confirms payment and the credit grant has been persisted.</p>
         <p>If you paid, sign in to check your balance. If it has not updated,
         contact support with your Stripe receipt.</p>
         <a class="btn" href="/generate">Check generation balance</a>`
      );
    }

    return pageShell(
      "Checkout return | AuthiChain",
      `<p class="kicker">Checkout return</p>
       <h1>Checkout status is not verified</h1>
       <p>${plan ? `For ${esc(plan.name)}: ` : ""}This return link
       does not verify payment, delivery, or operator approval.
       Check your Stripe receipt and contact support about next steps.</p>
       <a class="btn" href="/pricing">View plans</a>`
    );
  }

  return pageShell(
    "Checkout return | AuthiChain",
    `<p class="kicker">Checkout return</p>
     <h1>Verify before workspace activation</h1>
     <p>Returning from checkout does not confirm payment or an open workspace.
     Access requires a verified Stripe payment and persisted fulfillment.
     Activating the workspace is a separate step; its server checks still apply.</p>
     <a class="btn" href="/dpp/activate?${qs.toString()}">Continue to activation</a>
     <p style="margin-top:1.5rem;font-size:.875rem">If you did not complete
     payment, return to the checkout or contact support.</p>`
  );
}

/** JSON for an inline <script>: escape characters that can end or confuse the script block. */
function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function activateHtml(sessionId: string, visitId: string): string {
  if (!sessionId) {
    return pageShell(
      "Missing checkout session | AuthiChain",
      `<h1>Missing checkout session</h1>
       <p>Open this page from your purchase confirmation email or the thank-you page.</p>
       <a class="btn" href="/dpp">Back to DPP offer</a>`
    );
  }
  return pageShell(
    "Activate workspace | AuthiChain",
    `<p class="kicker">Self-serve activation</p>
     <h1>Activate your workspace</h1>
     <p>Complete this once. This records merchant activation for this workspace. It does not include a written assessment or a scheduled call. After it saves, you can download a field file of what you typed and what is still missing. That file is not a battery passport, not a certificate, and not EU registry filing.</p>
     <form id="f">
       <label>Product categories / SKU families in scope
         <textarea name="categories" rows="3" required></textarea></label>
       <label>EU markets you sell into (or plan to)
         <textarea name="markets" rows="2" required></textarea></label>
       <label>Current labeling / QR / NFC setup (or "none")
         <textarea name="labeling" rows="2" required></textarea></label>
       <p style="margin:1rem 0 0.5rem;color:#94a3b8;font-size:0.9rem">Optional pack figures (same as the free /battery-passport gap map). Leave blank if unknown.</p>
       <label>Pack model <input name="pack_model" type="text" /></label>
       <label>Stated energy (Wh) <input name="stated_wh" type="number" step="any" min="0" /></label>
       <label>Rated capacity (Ah) <input name="ah" type="number" step="any" min="0" /></label>
       <label>Nominal voltage (V) <input name="nominal_v" type="number" step="any" min="0" /></label>
       <button class="btn" type="submit">Activate workspace</button>
       <p id="msg" style="margin-top:1rem"></p>
     </form>
     <script>
       document.getElementById('f').addEventListener('submit', async function (e) {
         e.preventDefault();
         var fd = new FormData(e.target);
         var msg = document.getElementById('msg');
         msg.textContent = 'Saving…';
         try {
           var res = await fetch('/api/dpp/activate', {
             method: 'POST',
             headers: { 'Content-Type': 'application/json' },
             body: JSON.stringify({
               session_id: ${jsonForScript(sessionId)},
               visit_id: ${jsonForScript(visitId)},
               categories: fd.get('categories'),
               markets: fd.get('markets'),
               labeling: fd.get('labeling'),
               pack_model: fd.get('pack_model') || undefined,
               stated_wh: fd.get('stated_wh') || undefined,
               ah: fd.get('ah') || undefined,
               nominal_v: fd.get('nominal_v') || undefined
             })
           });
           var data = await res.json().catch(function () { return {}; });
           if (!res.ok) throw new Error(data.error || data.detail || ('HTTP ' + res.status));
           msg.textContent = 'Activated.';
           if (data.importer_file) {
             var blob = new Blob([JSON.stringify(data.importer_file, null, 2)], { type: 'application/json' });
             var url = URL.createObjectURL(blob);
             var a = document.createElement('a');
             a.href = url;
             a.download = 'authichain-dpp-importer-file.json';
             a.textContent = 'Download field file (JSON)';
             msg.appendChild(document.createElement('br'));
             msg.appendChild(a);
           }
         } catch (err) {
           msg.textContent = err.message || 'Activation failed';
         }
       });
     </script>`
  );
}

function html(body: string): Response {
  return new Response(body, { headers: HTML_HEADERS });
}

/**
 * Checkout-return pages carry the buyer's session_id in links, so they are
 * never cached or indexed and never leak it through the Referer header.
 */
function returnHtml(request: Request, body: string): Response {
  return new Response(request.method === "HEAD" ? null : body, {
    headers: {
      ...HTML_HEADERS,
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    },
  });
}

/** Thanks/activate HTML, or null so the worker's existing dispatcher continues. */
export function tryHandleDppRoute(request: Request): Response | null {
  const url = new URL(request.url);
  const p = url.pathname;

  if (
    p === "/dpp/thanks" ||
    p.startsWith("/dpp/thanks/") ||
    p === "/thanks" ||
    p.startsWith("/thanks/") ||
    p === "/success" ||
    p.startsWith("/success/")
  ) {
    return returnHtml(
      request,
      thanksHtml(
        url.searchParams.get("session_id") || "",
        url.searchParams.get("visit_id") || "",
        url.searchParams.get("plan") ||
          (p === "/dpp/thanks" || p.startsWith("/dpp/thanks/")
            ? "dpp_readiness"
            : "")
      )
    );
  }
  if (p === "/dpp/activate" || p.startsWith("/dpp/activate/")) {
    return html(
      activateHtml(
        url.searchParams.get("session_id") || "",
        url.searchParams.get("visit_id") || ""
      )
    );
  }
  return null;
}
