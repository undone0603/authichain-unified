// Standalone ChaCha v2 webhook Worker.
// Incoming webhooks are authenticated before any message is processed.
// This Worker does not perform product verification or initiate x402 payments.

export interface Env {
  TWILIO_AUTH_TOKEN?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  ASSETS?: { fetch(request: Request): Promise<Response> };
}

const MAX_TELEGRAM_BODY_BYTES = 64 * 1024;
const MAX_SMS_BODY_BYTES = 16 * 1024;
const encoder = new TextEncoder();

function json(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function constantTimeEqual(actual: string, expected: string): boolean {
  const n = Math.max(actual.length, expected.length);
  let diff = actual.length ^ expected.length;
  for (let i = 0; i < n; i++) {
    diff |= (actual.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function twilioSignatureIsValid(
  requestUrl: string,
  form: FormData,
  authToken: string,
  suppliedSignature: string | null
): Promise<boolean> {
  if (!suppliedSignature || !authToken) return false;

  const entries: Array<[string, string]> = [];
  for (const [key, value] of form.entries()) {
    // Twilio form webhook parameters are text fields; reject unexpected files.
    if (typeof value !== "string") return false;
    entries.push([key, value]);
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  // Twilio signs the exact public webhook URL followed by alphabetically
  // ordered form parameter names and values, without separators.
  const signedPayload =
    requestUrl + entries.map(([key, value]) => key + value).join("");
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(authToken),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"]
  );
  const digest = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(signedPayload))
  );
  return constantTimeEqual(base64(digest), suppliedSignature);
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function twiml(message: string, status = 200): Response {
  const safe = xmlEscape(message.slice(0, 160));
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${safe}</Message></Response>`,
    {
      status,
      headers: {
        "Content-Type": "text/xml; charset=utf-8",
        "Cache-Control": "no-store",
      },
    }
  );
}

function routeMessage(input: string): string {
  const q = input.trim().toLowerCase();
  if (
    !q ||
    q.length < 12 ||
    ["help", "verify", "price", "is this real?"].includes(q)
  ) {
    return "Which AuthiChain path do you need? Reply 1) ITAD batch 2) EU Battery DPP 3) StrainChain COA 4) MCP/API. This channel does not verify products.";
  }
  if (/\b(itad|laptop|refurb|recycle|hardware|asset|serial)\b/.test(q)) {
    return "ITAD: review a bounded hardware batch and its evidence trail. Start with the scope and evidence requirements at authichain.com/mcp.";
  }
  if (/\b(eu battery|battery passport|dpp|ebike|ev battery)\b/.test(q)) {
    return "EU Battery DPP: review serialized product history and evidence readiness. See authichain.com/mcp for the available workflow.";
  }
  if (/\b(strainchain|cannabis|coa|lab report|dispensary)\b/.test(q)) {
    return "StrainChain: COA and provenance evidence workflows are described at authichain.com/mcp.";
  }
  if (/\b(x402|usdc|base|mcp|agent api|api verify)\b/.test(q)) {
    return "MCP/API: inspect public tool discovery at authichain.com/mcp. Paid verification is a separate, explicit x402 request; this bot will not initiate it.";
  }
  return "AuthiChain Desk: request received. This SMS/Telegram service provides routing information only; it does not authenticate products or initiate payments. See authichain.com/mcp.";
}

async function handleSms(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST")
    return json(405, { error: "method_not_allowed" });
  if (!env.TWILIO_AUTH_TOKEN)
    return json(503, { error: "twilio_validation_not_configured" });

  const contentType = request.headers.get("content-type")?.toLowerCase() || "";
  if (
    !contentType.includes("application/x-www-form-urlencoded") &&
    !contentType.includes("multipart/form-data")
  ) {
    return json(415, { error: "unsupported_content_type" });
  }

  const declaredLength = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_SMS_BODY_BYTES) {
    return json(413, { error: "request_too_large" });
  }

  let form: FormData;
  try {
    const rawBody = await request.arrayBuffer();
    if (rawBody.byteLength > MAX_SMS_BODY_BYTES)
      return json(413, { error: "request_too_large" });
    const parsedRequest = new Request(request.url, {
      method: "POST",
      headers: request.headers,
      body: rawBody,
    });
    form = await parsedRequest.formData();
  } catch {
    return json(400, { error: "invalid_form_body" });
  }

  const valid = await twilioSignatureIsValid(
    request.url,
    form,
    env.TWILIO_AUTH_TOKEN,
    request.headers.get("X-Twilio-Signature")
  );
  if (!valid) return json(401, { error: "invalid_twilio_signature" });

  const body = form.get("Body");
  if (typeof body !== "string")
    return twiml("Please send a text question to continue.");
  return twiml(routeMessage(body));
}

async function handleTelegram(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST")
    return json(405, { error: "method_not_allowed" });
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) {
    return json(503, { error: "telegram_webhook_not_configured" });
  }
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(env.TELEGRAM_WEBHOOK_SECRET)) {
    return json(503, { error: "telegram_webhook_secret_invalid" });
  }

  const suppliedSecret =
    request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
  if (!constantTimeEqual(suppliedSecret, env.TELEGRAM_WEBHOOK_SECRET)) {
    return json(401, { error: "invalid_telegram_webhook_secret" });
  }

  const declaredLength = Number(request.headers.get("content-length") || "0");
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > MAX_TELEGRAM_BODY_BYTES
  ) {
    return json(413, { error: "request_too_large" });
  }

  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return json(400, { error: "invalid_request_body" });
  }
  if (encoder.encode(raw).byteLength > MAX_TELEGRAM_BODY_BYTES) {
    return json(413, { error: "request_too_large" });
  }

  let update: any;
  try {
    update = JSON.parse(raw);
  } catch {
    return json(400, { error: "invalid_json" });
  }

  const text =
    typeof update?.message?.text === "string" ? update.message.text.trim() : "";
  const chatId = update?.message?.chat?.id;
  if (!text || !(typeof chatId === "number" || typeof chatId === "string")) {
    // Telegram can send non-text updates; acknowledge without taking action.
    return json(200, { ok: true, ignored: true });
  }

  const response = await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: routeMessage(text) }),
    }
  );

  let result: any = null;
  try {
    result = await response.json();
  } catch {
    // Keep the failure generic; never return or log credentials.
  }
  if (!response.ok || result?.ok !== true) {
    return json(502, { error: "telegram_delivery_failed" });
  }
  return json(200, { ok: true });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      return json(200, {
        ok: true,
        service: "chacha-v2-edge-router",
        verification: "not_performed",
        payments: "not_initiated",
      });
    }

    if (url.pathname === "/sms") return handleSms(request, env);
    if (url.pathname === "/telegram") return handleTelegram(request, env);

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return json(404, { error: "not_found" });
  },
};
