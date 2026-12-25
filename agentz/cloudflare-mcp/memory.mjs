// Bounded read-only AgentZ memory. No deployments, payments, or arbitrary HTTP targets.
// D1 lease fencing and event/learning writes are atomic; no replay of side effects.
const safe = (s, n = 400) => String(s ?? "").slice(0, n);
const utcSql = (ms = Date.now()) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
const RETRY_LIMIT = 3;
const LEASE_MS = 30000;
const RETRY_MS = 5 * 60000;
const MAX_EXPIRY_MINUTES = 7 * 24 * 60;

const BROKER_OPERATION = "github.read_public_probe";
const BROKER_TARGET = "github:undone0603/authichain-unified";
const BROKER_MODE = "read";
const PLAN_DIGEST = "sha256:c0b6595ddba1c6d6c2044749078e3917f1961e5d413e5389e98d3f428c5891e2";
const b64urlDecode = (value) => {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(normalized + "=".repeat((4 - normalized.length % 4) % 4)), c => c.charCodeAt(0));
};
const decodeJwsPayload = (token) => {
  if (typeof token !== "string" || token.length > 20000) throw Error("signed authorization required");
  const parts = token.split(".");
  if (parts.length !== 3) throw Error("compact JWS required");
  return JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
};
const canonical = (value) => {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
};
const digest = async (value) => {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(value)));
  return "sha256:" + [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");
};
const b64url = (bytes) => {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
};
const b64 = (value) => Uint8Array.from(atob(value), c => c.charCodeAt(0));
async function signAgentRequest(env, payload) {
  if (!env.AGENTZ_AGENT_PRIVATE_KEY_ED25519_PKCS8_B64) throw Error("AgentZ signing key not configured");
  const header = b64url(new TextEncoder().encode(canonical({ alg: "EdDSA", typ: "JWT" })));
  const body = b64url(new TextEncoder().encode(canonical(payload)));
  const input = header + "." + body;
  const key = await crypto.subtle.importKey("pkcs8", b64(env.AGENTZ_AGENT_PRIVATE_KEY_ED25519_PKCS8_B64),
    { name: "Ed25519" }, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode(input));
  return input + "." + b64url(new Uint8Array(signature));
}
async function verifyBrokerJws(token, publicKeyB64) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3 || !publicKeyB64) throw Error("broker JWS unavailable");
  const header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
  if (header.alg !== "EdDSA" || header.typ !== "JWT") throw Error("unexpected broker JWS header");
  const key = await crypto.subtle.importKey("raw", b64(publicKeyB64), { name: "Ed25519" }, false, ["verify"]);
  const valid = await crypto.subtle.verify({ name: "Ed25519" }, key, b64urlDecode(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
  if (!valid) throw Error("broker JWS signature invalid");
  return JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
}
function brokerEndpoint(env, route) {
  let base;
  try { base = new URL(env.SI_BROKER_URL); } catch { throw Error("SI broker URL is invalid"); }
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash || base.pathname !== "/") {
    throw Error("SI broker URL must be a clean HTTPS origin");
  }
  return base.origin + route;
}
async function brokerAuthorize(env, row, httpFetch = fetch) {
  if (!env.SI_BROKER_URL || !env.SI_BROKER_SERVICE_TOKEN ||
      !env.SI_BROKER_PUBLIC_KEY_ED25519_B64 || !env.AGENTZ_AGENT_SUBJECT ||
      !env.AGENTZ_AGENT_AUDIENCE) throw Error("authenticated broker execution not configured");
  const payload = { url: row.target };
  const requestDigest = await digest(payload);
  const actionDigest = await digest({ task_id: row.id, operation: BROKER_OPERATION,
    target: BROKER_TARGET, mode: BROKER_MODE, request_digest: requestDigest });
  const now = Math.floor(Date.now() / 1000);
  const requestJti = crypto.randomUUID();
  const requestJws = await signAgentRequest(env, {
    sub: env.AGENTZ_AGENT_SUBJECT, aud: env.AGENTZ_AGENT_AUDIENCE, task_id: row.id,
    grant_jti: row.task_grant_jti, grant_nonce: row.task_grant_nonce,
    delegation_jti: row.delegation_jti, operation: BROKER_OPERATION, target: BROKER_TARGET,
    mode: BROKER_MODE, request_digest: requestDigest, action_digest: actionDigest,
    plan_digest: PLAN_DIGEST, dependency_step_ids: [], iat: now, exp: now + 300,
    jti: requestJti,
  });
  const response = await httpFetch(brokerEndpoint(env, "/v1/authorize"), {
    method: "POST", redirect: "error", headers: { authorization: "Bearer " + env.SI_BROKER_SERVICE_TOKEN,
      "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ owner_envelope_jws: row.owner_envelope_jws,
      delegation_jws: row.delegation_jws, agent_attestation_jws: row.agent_attestation_jws,
      agent_request_jws: requestJws, operation: BROKER_OPERATION, target: BROKER_TARGET,
      mode: BROKER_MODE, request_payload: payload, estimated_cost_usd: 0,
      risk_level: "low", evidence: [] }),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  if (!response.ok || result.allowed !== true || result.gate_status !== "AUTHORIZED_FOR_SINGLE_DISPATCH") {
    throw Error("broker denied or unavailable: " + String(result.code || response.status));
  }
  const grant = await verifyBrokerJws(result.grant_jws, env.SI_BROKER_PUBLIC_KEY_ED25519_B64);
  if (grant.typ !== "si-execution-grant" || grant.task_id !== row.id ||
      grant.action_digest !== actionDigest || grant.request_digest !== requestDigest ||
      grant.operation !== BROKER_OPERATION || grant.target !== BROKER_TARGET ||
      grant.mode !== BROKER_MODE || grant.authorization_jti !== requestJti ||
      grant.plan_digest !== PLAN_DIGEST || typeof grant.receipt_id !== "string" ||
      typeof grant.expires_at !== "string" || Date.parse(grant.expires_at) <= Date.now()) {
    throw Error("broker grant does not bind exact probe or is expired");
  }
  return { grantJws: result.grant_jws, grant, requestDigest, actionDigest, payload };
}
async function brokerComplete(env, authorization, status, resultDigest, httpFetch = fetch) {
  const response = await httpFetch(brokerEndpoint(env, "/v1/complete"), {
    method: "POST", redirect: "error", headers: { authorization: "Bearer " + env.SI_BROKER_SERVICE_TOKEN,
      "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ grant_jws: authorization.grantJws, status,
      result_digest: resultDigest, evidence: [] }), signal: AbortSignal.timeout(10000),
  });
  const body = await response.json();
  if (!response.ok || body.completed !== true) throw Error("broker completion receipt unavailable");
  const receipt = await verifyBrokerJws(body.receipt_jws, env.SI_BROKER_PUBLIC_KEY_ED25519_B64);
  if (receipt.typ !== "si-execution-receipt" || receipt.receipt_id !== authorization.grant.receipt_id ||
      receipt.authorization_jti !== authorization.grant.authorization_jti ||
      receipt.task_id !== authorization.grant.task_id || receipt.action_digest !== authorization.actionDigest ||
      receipt.request_digest !== authorization.requestDigest || receipt.operation !== BROKER_OPERATION ||
      receipt.target !== BROKER_TARGET || receipt.mode !== BROKER_MODE ||
      receipt.result_digest !== resultDigest || receipt.status !== status ||
      receipt.result_semantics !== "agent_reported_not_independently_verified") {
    throw Error("broker completion receipt mismatch");
  }
  return body.receipt_jws;
}

const validTarget = (s) => {
  if (typeof s !== 'string' || s.length > 1024) throw Error('invalid target');
  const u = new URL(s);
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash ||
      u.hostname !== 'github.com' || !/^\/undone0603\/authichain-unified(?:\/|$)/.test(u.pathname)) {
    throw Error('target not allowlisted');
  }
  return u.toString();
};

export async function enqueue(env, args) {
  if (!env.AGENTZ_DB) throw Error("D1 not configured");
  if (!env.SI_BROKER_SERVICE_TOKEN || !env.SI_BROKER_PUBLIC_KEY_ED25519_B64 ||
      !env.AGENTZ_AGENT_PRIVATE_KEY_ED25519_PKCS8_B64 || !env.AGENTZ_AGENT_SUBJECT || !env.AGENTZ_AGENT_AUDIENCE) {
    throw Error("authenticated SI broker scheduling is not configured");
  }
  brokerEndpoint(env, "/v1/authorize");
  const target = validTarget(args?.target);
  const ownerJws = args?.owner_envelope_jws;
  const delegationJws = args?.delegation_jws;
  const attestationJws = args?.agent_attestation_jws;
  if (![ownerJws, delegationJws, attestationJws].every(x => typeof x === "string" && x.length > 20)) {
    throw Error("owner task grant, standing delegation, and AgentZ attestation JWS are required");
  }
  const envelope = decodeJwsPayload(ownerJws);
  const delegation = decodeJwsPayload(delegationJws);
  const taskId = envelope.task_id;
  const taskGuard = envelope.replay_guard || {};
  if (envelope.schema_version !== "2.0.0" || typeof taskId !== "string" ||
      !/^[A-Za-z0-9:_-]{8,128}$/.test(taskId) || taskGuard.single_use !== true ||
      typeof taskGuard.jti !== "string" || !taskGuard.jti ||
      typeof (taskGuard.nonce || taskGuard.idempotency_key) !== "string" || !(taskGuard.nonce || taskGuard.idempotency_key) ||
      typeof envelope.delegation_jti !== "string" || envelope.delegation_jti !== delegation.jti ||
      envelope.executing_agent?.subject !== env.AGENTZ_AGENT_SUBJECT ||
      envelope.executing_agent?.audience !== env.AGENTZ_AGENT_AUDIENCE ||
      !Array.isArray(envelope.permitted_actions) ||
      !envelope.permitted_actions.some(a => a?.operation === BROKER_OPERATION && a?.target === BROKER_TARGET && a?.mode === BROKER_MODE) ||
      !Array.isArray(delegation.scope) ||
      !delegation.scope.includes(BROKER_OPERATION + "|" + BROKER_TARGET + "|" + BROKER_MODE) ||
      delegation.delegate?.subject !== envelope.executing_agent.subject) {
    throw Error("signed task grant does not describe the bounded public probe");
  }
  const requestPayload = { url: target };
  const expectedUrl = "https://github.com/undone0603/authichain-unified";
  if (!target.startsWith(expectedUrl)) throw Error("target outside bounded repository");
  const priority = Number.isInteger(args?.priority) ? args.priority : 50;
  if (priority < 0 || priority > 100) throw Error("priority out of range");
  const key = args?.idempotency_key ?? taskId;
  if (typeof key !== "string" || !/^[A-Za-z0-9:_-]{8,128}$/.test(key)) throw Error("invalid idempotency key");
  const maxAttempts = args?.max_attempts === undefined ? RETRY_LIMIT : args.max_attempts;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) throw Error("max_attempts out of range");
  const expiresIn = args?.expires_in_minutes;
  if (expiresIn !== undefined && (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > MAX_EXPIRY_MINUTES)) {
    throw Error("expires_in_minutes out of range");
  }
  const expiresAt = expiresIn === undefined ? null : utcSql((args?.now ?? Date.now()) + expiresIn * 60000);
  const inserted = await env.AGENTZ_DB.prepare(
    "INSERT OR IGNORE INTO agentz_tasks(id,kind,target,priority,idempotency_key,max_attempts,expires_at,owner_envelope_jws,delegation_jws,agent_attestation_jws,task_grant_jti,task_grant_nonce,delegation_jti,request_payload_json) VALUES (?,'public_probe',?,?,?,?,?,?,?,?,?,?,?,?)"
  ).bind(taskId, target, priority, key, maxAttempts, expiresAt, ownerJws, delegationJws,
    attestationJws, taskGuard.jti, taskGuard.nonce || taskGuard.idempotency_key,
    delegation.jti, JSON.stringify(requestPayload)).run();
  const existing = await env.AGENTZ_DB.prepare(
    "SELECT id,target,priority,status,task_grant_jti,delegation_jti FROM agentz_tasks WHERE id=?"
  ).bind(taskId).first();
  if (!existing || existing.target !== target || existing.priority !== priority ||
      existing.task_grant_jti !== taskGuard.jti || existing.delegation_jti !== delegation.jti) {
    throw Error("task ID reused for different authorization or priority");
  }
  return { id: existing.id, target, priority: existing.priority, status: existing.status, authenticated: true,
    deduplicated: inserted.meta?.changes !== 1 };
}

export async function recent(env, args) {
  if (!env.AGENTZ_DB) throw Error('D1 not configured');
  const limit = Math.min(30, Math.max(1, Number.isInteger(args?.limit) ? args.limit : 10));
  const tasks = await env.AGENTZ_DB.prepare(
    'SELECT id,kind,target,priority,status,attempts,max_attempts,expires_at,completed_at,created_at,updated_at,last_error FROM agentz_tasks ORDER BY created_at DESC LIMIT ?'
  ).bind(limit).all();
  const events = await env.AGENTZ_DB.prepare(
    'SELECT task_id,event_type,outcome,evidence_url,detail,created_at FROM agentz_task_events ORDER BY id DESC LIMIT ?'
  ).bind(limit).all();
  const learnings = await env.AGENTZ_DB.prepare(
    'SELECT task_kind,fingerprint,outcome,strategy,observation,source_event_id,created_at FROM agentz_learnings ORDER BY id DESC LIMIT ?'
  ).bind(limit).all();
  return { tasks: tasks.results, events: events.results, learnings: learnings.results };
}

// Recovery is bounded. An expired lease is *unknown*, not a verified failure or
// success. The claim happens before broker authorization and no durable state
// records whether the one-use task grant was already consumed, so a recovered
// task is never requeued with that grant: it is closed as HOLD/unknown and a new
// attempt needs a new owner-signed task grant. The claim_id fence keeps a late
// old worker from finalizing the recovered row.
export async function recoverLeases(env, max = 3, clock = Date.now) {
  if (!env.AGENTZ_DB) return { recovered: 0, reason: 'D1 not configured' };
  let recovered = 0;
  for (let i = 0; i < Math.min(3, Math.max(0, max)); i++) {
    const now = clock(), time = utcSql(now);
    const stale = await env.AGENTZ_DB.prepare(
      "SELECT id,attempts,max_attempts,claim_id FROM agentz_tasks WHERE status='running' AND lease_expires_at<=? ORDER BY lease_expires_at ASC LIMIT 1"
    ).bind(time).first();
    if (!stale) break;
    // Single-use rule: never return a possibly-authorized grant to 'pending'.
    const next = 'failed';
    const id = crypto.randomUUID();
    const detail = 'lease expired; task grant may already be consumed; outcome HOLD/unknown; not retried';
    const batch = await env.AGENTZ_DB.batch([
      env.AGENTZ_DB.prepare(
        "UPDATE agentz_tasks SET status=?,claim_id=NULL,lease_expires_at=NULL,updated_at=?,next_run_at=?,last_error=?,audit_marker=?,completed_at=? WHERE id=? AND status='running' AND claim_id=? AND lease_expires_at<=?"
      ).bind(next, time, utcSql(now + RETRY_MS), detail, id, next === 'failed' ? time : null, stale.id, stale.claim_id, time),
      env.AGENTZ_DB.prepare(
        "INSERT INTO agentz_task_events(task_id,event_type,outcome,evidence_url,detail,event_key) SELECT id,'lease_recovered','unknown',NULL,?,? FROM agentz_tasks WHERE id=? AND claim_id IS NULL AND audit_marker=?"
      ).bind(detail, id, stale.id, id),
    ]);
    if (batch[0]?.meta?.changes) recovered++;
  }
  return { recovered };
}

// Pending work past expires_at is closed as failed with an 'expired' event and
// is never run late. Bounded like recoverLeases; audit_marker links the event.
export async function expirePending(env, max = 3, clock = Date.now) {
  if (!env.AGENTZ_DB) return { expired: 0, reason: 'D1 not configured' };
  let expired = 0;
  for (let i = 0; i < Math.min(3, Math.max(0, max)); i++) {
    const time = utcSql(clock());
    const stale = await env.AGENTZ_DB.prepare(
      "SELECT id FROM agentz_tasks WHERE status='pending' AND expires_at IS NOT NULL AND expires_at<=? ORDER BY expires_at ASC LIMIT 1"
    ).bind(time).first();
    if (!stale) break;
    const marker = crypto.randomUUID();
    const detail = 'task expired before it ran';
    const batch = await env.AGENTZ_DB.batch([
      env.AGENTZ_DB.prepare(
        "UPDATE agentz_tasks SET status='failed',updated_at=?,completed_at=?,last_error=?,audit_marker=? WHERE id=? AND status='pending' AND expires_at<=?"
      ).bind(time, time, detail, marker, stale.id, time),
      env.AGENTZ_DB.prepare(
        "INSERT INTO agentz_task_events(task_id,event_type,outcome,evidence_url,detail,event_key) SELECT id,'expired','expired',NULL,?,? FROM agentz_tasks WHERE id=? AND status='failed' AND audit_marker=?"
      ).bind(detail, marker, stale.id, marker),
    ]);
    if (batch[0]?.meta?.changes) expired++;
  }
  return { expired };
}

export async function runQueue(env, max = 3, options = {}) {
  if (!env.AGENTZ_DB) return { processed: 0, reason: 'D1 not configured' };
  const clock = options.clock || Date.now;
  const httpFetch = options.fetch || fetch;
  const { recovered } = await recoverLeases(env, 3, clock);
  const { expired } = await expirePending(env, 3, clock);
  let processed = 0;
  for (let i = 0; i < Math.min(3, Math.max(0, max)); i++) {
    const now = clock();
    const claimId = crypto.randomUUID();
    // Atomic queue claim: two cron triggers cannot both select the same row.
    const claim = await env.AGENTZ_DB.prepare(
      "UPDATE agentz_tasks SET status='running',attempts=attempts+1,claim_id=?,lease_expires_at=?,updated_at=? WHERE id=(SELECT id FROM agentz_tasks WHERE status='pending' AND next_run_at<=? AND kind='public_probe' AND authorization_class='read_only_public' AND owner_envelope_jws IS NOT NULL AND delegation_jws IS NOT NULL AND agent_attestation_jws IS NOT NULL AND (expires_at IS NULL OR expires_at>?) ORDER BY priority DESC,created_at ASC LIMIT 1) AND status='pending' RETURNING id,target,attempts,max_attempts,owner_envelope_jws,delegation_jws,agent_attestation_jws,task_grant_jti,task_grant_nonce,delegation_jti"
    ).bind(claimId, utcSql(now + LEASE_MS), utcSql(now), utcSql(now), utcSql(now)).all();
    const row = claim.results?.[0];
    if (!row) break;
    let outcome = 'success', detail = '', evidenceUrl = null;
    let authorization = null;
    let probeSucceeded = false;
    try {
      // No probe network request is made until the remote broker verifies the
      // owner-signed one-use task grant, standing delegation, and AgentZ JWS.
      authorization = await brokerAuthorize(env, row, httpFetch);
      const target = validTarget(row.target);
      const response = await httpFetch(target, {
        method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000),
        headers: { accept: 'text/html' },
      });
      if (response.body) await response.body.cancel();
      if (response.status >= 300 && response.status < 400) throw Error('redirect refused');
      if (!response.ok) throw Error('HTTP ' + response.status);
      probeSucceeded = true;
      const resultDigest = await digest({ url: target, http_status: response.status });
      await brokerComplete(env, authorization, 'executed', resultDigest, httpFetch);
      detail = 'Broker-authorized public GitHub probe; signed receipt verified (agent-reported result, not independent acceptance)';
      evidenceUrl = target;
    } catch (e) {
      outcome = 'failure';
      detail = safe(e?.message);
      if (authorization && probeSucceeded) {
        // The probe ran; only receipt handling failed. Never report it to the
        // broker as 'failed': keep the executed result as HOLD/unknown.
        detail = 'probe executed; completion receipt unavailable (' + detail + '); outcome HOLD/unknown';
      } else if (authorization) {
        // An authorized dispatch is single-use. Do not retry it if execution or
        // receipt handling is uncertain; retain a terminal HOLD instead.
        try {
          await brokerComplete(env, authorization, 'failed', await digest({ error: detail }), httpFetch);
          detail += '; broker-signed failure receipt verified';
        } catch {
          detail += '; completion receipt unavailable; outcome HOLD/unknown';
        }
      }
    }
    const doneAt = clock();
    // Each owner task grant authorizes exactly one dispatch. Never retry the same
    // signed grant after broker authorization, even when the probe fails.
    const status = outcome === 'success' ? 'succeeded' : 'failed';
    const eventKey = crypto.randomUUID();
    // D1 batch is transactional. The claim_id fence prevents any late old
    // attempt from overwriting a recovered task or claiming success.
    const batch = await env.AGENTZ_DB.batch([
      env.AGENTZ_DB.prepare(
        "UPDATE agentz_tasks SET status=?,updated_at=?,next_run_at=?,claim_id=NULL,lease_expires_at=NULL,last_error=?,audit_marker=?,completed_at=? WHERE id=? AND status='running' AND claim_id=?"
      ).bind(status, utcSql(doneAt), utcSql(doneAt + RETRY_MS), outcome === 'failure' ? detail : null, eventKey, status === 'pending' ? null : utcSql(doneAt), row.id, claimId),
      env.AGENTZ_DB.prepare(
        'INSERT INTO agentz_task_events(task_id,event_type,outcome,evidence_url,detail,event_key) SELECT id,\'public_probe\',?,?,?,? FROM agentz_tasks WHERE id=? AND status=? AND claim_id IS NULL AND audit_marker=?'
      ).bind(outcome, evidenceUrl, detail, eventKey, row.id, status, eventKey),
      env.AGENTZ_DB.prepare(
        "INSERT INTO agentz_learnings(task_kind,fingerprint,outcome,strategy,observation,source_event_id) SELECT 'public_probe',?,?, 'fixed-github-read-only',?,id FROM agentz_task_events WHERE event_key=?"
      ).bind(row.target, outcome, detail, eventKey),
    ]);
    if (batch[0]?.meta?.changes) processed++;
  }
  return { processed, recovered, expired };
}
