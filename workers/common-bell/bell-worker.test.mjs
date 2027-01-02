import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  handleBellRequest,
  createMemoryKV,
  canonicalJson,
  verifyLogChain,
  computeEntryHash,
  isDisallowedHost,
  BELL_CONSTANTS,
} from "./bell-worker.js";

function toBase64Url(bytes) {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function generateEs256KeyPair(kid = "test-es256-1") {
  const kp = await webcrypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );
  const pubJwk = await webcrypto.subtle.exportKey("jwk", kp.publicKey);
  pubJwk.kid = kid;
  pubJwk.alg = "ES256";
  pubJwk.use = "sig";
  return { privateKey: kp.privateKey, publicJwk: pubJwk };
}

async function signEs256Challenge(privateKey, { seq, hash, handle, reach }) {
  const payload = canonicalJson({ hash, handle, reach, seq });
  const sig = await webcrypto.subtle.sign(
    { name: "ECDSA", hash: { name: "SHA-256" } },
    privateKey,
    new TextEncoder().encode(payload)
  );
  return toBase64Url(new Uint8Array(sig));
}

function makeReq(path, options = {}) {
  const { method = "GET", headers = {}, body, ip = "198.51.100.1" } = options;
  const h = new Headers({
    "CF-Connecting-IP": ip,
    ...headers,
  });
  let initBody = undefined;
  if (body !== undefined) {
    if (typeof body === "string") {
      initBody = body;
    } else {
      initBody = JSON.stringify(body);
      if (!h.has("Content-Type")) h.set("Content-Type", "application/json");
    }
  }
  return new Request(`https://authichain.com${path}`, {
    method,
    headers: h,
    body: initBody,
  });
}

function makeEnv() {
  return { BELL_KV: createMemoryKV() };
}

test("discovery cards: /.well-known/bell.json and /.well-known/bellbook.json", async () => {
  const env = makeEnv();

  const bellRes = await handleBellRequest(makeReq("/.well-known/bell.json"), env);
  assert.equal(bellRes.status, 200);
  const bellCard = await bellRes.json();
  assert.equal(bellCard.endpoints.bell, "/bell");
  assert.equal(bellCard.endpoints.log, "/bell/log");
  assert.equal(bellCard.ascii_bel.char, "\u0007");
  assert.equal(bellCard.rate_limit.window_seconds, 10);
  assert.equal(bellCard.endpoints.bellbook_discovery, "/.well-known/bellbook.json");
  assert.equal(bellCard.latest_seq, 0);
  assert.equal(bellCard.latest_hash, BELL_CONSTANTS.GENESIS_HASH);
  assert.ok(bellCard.auth.tiers.heard);
  assert.ok(bellCard.auth.tiers.verified);
  assert.deepEqual(bellCard.auth.algorithms, ["ES256", "Ed25519"]);

  const bookRes = await handleBellRequest(makeReq("/.well-known/bellbook.json"), env);
  assert.equal(bookRes.status, 200);
  const bookCard = await bookRes.json();
  assert.equal(bookCard.ttl_days, 30);
  assert.ok(bookCard.query_params.kind);
  assert.ok(bookCard.query_params.status);
  assert.ok(bookCard.query_params.tag);
  assert.ok(bookCard.query_params.q);
});

test("GET /bell content negotiation: HTML, JSON, and text/plain with \\x07", async () => {
  const env = makeEnv();

  const htmlRes = await handleBellRequest(
    makeReq("/bell", { headers: { Accept: "text/html,application/xhtml+xml" } }),
    env
  );
  assert.equal(htmlRes.status, 200);
  assert.match(htmlRes.headers.get("Content-Type"), /text\/html/);
  assert.equal(htmlRes.headers.get("X-Bell"), "0x07");
  const html = await htmlRes.text();
  assert.match(html, /Ring the Bell/);
  assert.match(html, /AudioContext/);
  assert.match(html, /\/phonebook/);

  const jsonRes = await handleBellRequest(
    makeReq("/bell", { headers: { Accept: "application/json" } }),
    env
  );
  assert.equal(jsonRes.status, 200);
  assert.equal(jsonRes.headers.get("X-Bell"), "0x07");
  const json = await jsonRes.json();
  assert.equal(json.chimes, 0);
  assert.equal(json.latest_seq, 0);
  assert.equal(json.latest_hash, BELL_CONSTANTS.GENESIS_HASH);
  assert.equal(json.sound, "\u0007");
  assert.equal(json.bel, "0x07");
  assert.ok(json.note);

  const textRes = await handleBellRequest(
    makeReq("/bell", { headers: { Accept: "text/plain" } }),
    env
  );
  assert.equal(textRes.status, 200);
  assert.equal(textRes.headers.get("X-Bell"), "0x07");
  const text = await textRes.text();
  assert.equal(text.charCodeAt(0), 0x07);
  assert.match(text, /chimes=0/);
});

test("POST /bell, opt-in registration, refresh, search/filter, and single card lookup", async () => {
  const env = makeEnv();
  let t = Date.parse("2026-12-29T12:00:00Z");
  const opts = { now: () => t };

  const ring1 = await handleBellRequest(
    makeReq("/bell", { method: "POST", body: {}, ip: "198.51.100.10" }),
    env,
    opts
  );
  assert.equal(ring1.status, 200);
  const r1 = await ring1.json();
  assert.equal(r1.seq, 1);
  assert.equal(r1.chimes, 1);
  assert.equal(r1.status, "heard");
  assert.equal(r1.sound, "\u0007");
  assert.equal(r1.remove_token, undefined);
  assert.ok(r1.proof.entry_hash);

  t += 11_000;
  const listAgent = await handleBellRequest(
    makeReq("/bell", {
      method: "POST",
      ip: "198.51.100.11",
      body: {
        list: true,
        handle: "alpha-agent",
        kind: "agent",
        label: "Alpha Agent",
        reach: "https://example.com/agent",
        tags: ["a2a", "trust"],
        message: "Hello from Alpha!",
      },
    }),
    env,
    opts
  );
  assert.equal(listAgent.status, 200);
  const agentReceipt = await listAgent.json();
  assert.equal(agentReceipt.seq, 2);
  assert.equal(agentReceipt.status, "heard");
  assert.equal(agentReceipt.listed, true);
  assert.ok(agentReceipt.remove_token);

  t += 11_000;
  const listHuman = await handleBellRequest(
    makeReq("/bell", {
      method: "POST",
      ip: "198.51.100.12",
      body: {
        list: true,
        handle: "beta-human",
        kind: "human",
        label: "Beta Builder",
        reach: "https://example.org/beta",
        tags: ["builder", "a2a"],
      },
    }),
    env,
    opts
  );
  assert.equal(listHuman.status, 200);
  const humanReceipt = await listHuman.json();
  assert.equal(humanReceipt.seq, 3);

  t += 11_000;
  const unauthRefresh = await handleBellRequest(
    makeReq("/bell", {
      method: "POST",
      ip: "198.51.100.13",
      body: {
        list: true,
        handle: "alpha-agent",
        kind: "agent",
        label: "Hijack Attempt",
        reach: "https://evil.example.org/agent",
      },
    }),
    env,
    opts
  );
  assert.equal(unauthRefresh.status, 403);

  t += 11_000;
  const refresh = await handleBellRequest(
    makeReq("/bell", {
      method: "POST",
      ip: "198.51.100.11",
      body: {
        list: true,
        handle: "alpha-agent",
        kind: "agent",
        label: "Alpha Agent v2",
        reach: "https://example.com/agent",
        tags: ["a2a", "v2"],
        message: "Refreshed bell!",
        remove_token: agentReceipt.remove_token,
      },
    }),
    env,
    opts
  );
  assert.equal(refresh.status, 200);

  const agentsOnly = await (
    await handleBellRequest(makeReq("/phonebook.json?kind=agent"), env, opts)
  ).json();
  assert.equal(agentsOnly.count, 1);
  assert.equal(agentsOnly.cards[0].handle, "alpha-agent");
  assert.equal(agentsOnly.cards[0].label, "Alpha Agent v2");

  const a2aCards = await (
    await handleBellRequest(makeReq("/phonebook.json?tag=a2a"), env, opts)
  ).json();
  assert.equal(a2aCards.count, 2);

  const qCards = await (
    await handleBellRequest(makeReq("/phonebook.json?q=refreshed"), env, opts)
  ).json();
  assert.equal(qCards.count, 1);
  assert.equal(qCards.cards[0].handle, "alpha-agent");

  const cardRes = await handleBellRequest(makeReq("/phonebook/alpha-agent"), env, opts);
  assert.equal(cardRes.status, 200);
  const cardBody = await cardRes.json();
  assert.equal(cardBody.card.handle, "alpha-agent");
  assert.equal(cardBody.card.status, "heard");
  assert.equal(cardBody.card.remove_token_hash, undefined);
  assert.equal(cardBody.card.remove_token, undefined);

  const missing = await handleBellRequest(makeReq("/phonebook/no-such-handle"), env, opts);
  assert.equal(missing.status, 404);

  const pbHtml = await (await handleBellRequest(makeReq("/phonebook"), env, opts)).text();
  assert.match(pbHtml, /Alpha Agent v2/);
  assert.match(pbHtml, /Beta Builder/);
  assert.match(pbHtml, /\/bell\/log/);
});

test("hash-chain integrity, canonical JSON, DELETE unlisting, and tamper detection", async () => {
  const env = makeEnv();
  let t = Date.parse("2026-12-29T12:00:00Z");
  const opts = { now: () => t };

  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');

  await handleBellRequest(makeReq("/bell", { method: "POST", body: {}, ip: "198.51.100.20" }), env, opts);
  t += 11_000;
  const listed = await (
    await handleBellRequest(
      makeReq("/bell", {
        method: "POST",
        ip: "198.51.100.20",
        body: {
          list: true,
          handle: "temp-node",
          kind: "agent",
          label: "Temp Node",
          reach: "https://example.com/temp",
        },
      }),
      env,
      opts
    )
  ).json();

  const badDel = await handleBellRequest(
    makeReq("/bell", {
      method: "DELETE",
      body: { handle: "temp-node", remove_token: "wrong-token" },
    }),
    env,
    opts
  );
  assert.equal(badDel.status, 403);

  const goodDel = await handleBellRequest(
    makeReq("/bell", {
      method: "DELETE",
      body: { handle: "temp-node", remove_token: listed.remove_token },
    }),
    env,
    opts
  );
  assert.equal(goodDel.status, 200);
  const delBody = await goodDel.json();
  assert.equal(delBody.removed, true);

  const gone = await handleBellRequest(makeReq("/phonebook/temp-node"), env, opts);
  assert.equal(gone.status, 404);

  const logRes = await (await handleBellRequest(makeReq("/bell/log"), env, opts)).json();
  assert.equal(logRes.integrity, "ok");
  assert.equal(logRes.count, 3);
  assert.deepEqual(
    logRes.entries.map((e) => e.op),
    ["ring", "list", "unlist"]
  );
  const logStr = JSON.stringify(logRes);
  assert.ok(!logStr.includes(listed.remove_token));
  assert.ok(!logStr.includes("198.51.100.20"));

  const verified = await verifyLogChain(logRes.entries);
  assert.equal(verified.valid, true);

  const tampered = logRes.entries.map((e) => ({ ...e }));
  tampered[1].kind = "human";
  const tamperedCheck = await verifyLogChain(tampered);
  assert.equal(tamperedCheck.valid, false);
  assert.equal(tamperedCheck.reason, "entry_hash mismatch");

  const { prev_hash, entry_hash, ...core } = logRes.entries[0];
  assert.equal(await computeEntryHash(prev_hash, core), entry_hash);
});

test("30-day TTL expiration", async () => {
  const env = makeEnv();
  let t = Date.parse("2026-12-01T00:00:00Z");
  const opts = { now: () => t };

  await handleBellRequest(
    makeReq("/bell", {
      method: "POST",
      ip: "198.51.100.30",
      body: {
        list: true,
        handle: "ttl-agent",
        kind: "agent",
        label: "TTL Agent",
        reach: "https://example.com/ttl",
      },
    }),
    env,
    opts
  );

  t += 29 * 24 * 60 * 60 * 1000;
  const day29 = await handleBellRequest(makeReq("/phonebook/ttl-agent"), env, opts);
  assert.equal(day29.status, 200);

  t += 2 * 24 * 60 * 60 * 1000;
  const day31Card = await handleBellRequest(makeReq("/phonebook/ttl-agent"), env, opts);
  assert.equal(day31Card.status, 404);
  const day31List = await (
    await handleBellRequest(makeReq("/phonebook.json"), env, opts)
  ).json();
  assert.equal(day31List.count, 0);
});

test("PII, HTML, non-HTTPS URL, and oversized payload rejection", async () => {
  const env = makeEnv();
  const base = {
    list: true,
    handle: "safe-node",
    kind: "agent",
    label: "Safe Node",
    reach: "https://example.com/safe",
  };

  const emailRes = await handleBellRequest(
    makeReq("/bell", { method: "POST", ip: "198.51.100.40", body: { ...base, message: "hi me@example.com" } }),
    env
  );
  assert.equal(emailRes.status, 400);

  const phoneRes = await handleBellRequest(
    makeReq("/bell", { method: "POST", ip: "198.51.100.41", body: { ...base, message: "call 555-123-4567" } }),
    env
  );
  assert.equal(phoneRes.status, 400);

  const addrRes = await handleBellRequest(
    makeReq("/bell", { method: "POST", ip: "198.51.100.42", body: { ...base, label: "123 Main St" } }),
    env
  );
  assert.equal(addrRes.status, 400);

  const httpRes = await handleBellRequest(
    makeReq("/bell", { method: "POST", ip: "198.51.100.43", body: { ...base, reach: "http://example.com/x" } }),
    env
  );
  assert.equal(httpRes.status, 400);

  const longMsgRes = await handleBellRequest(
    makeReq("/bell", { method: "POST", ip: "198.51.100.44", body: { ...base, message: "a".repeat(61) } }),
    env
  );
  assert.equal(longMsgRes.status, 400);

  const tagsRes = await handleBellRequest(
    makeReq("/bell", { method: "POST", ip: "198.51.100.45", body: { ...base, tags: ["one", "two", "three", "four"] } }),
    env
  );
  assert.equal(tagsRes.status, 400);

  const bigRes = await handleBellRequest(
    makeReq("/bell", {
      method: "POST",
      ip: "198.51.100.46",
      body: JSON.stringify({ ...base, extra: "x".repeat(BELL_CONSTANTS.MAX_BODY_BYTES + 100) }),
    }),
    env
  );
  assert.equal(bigRes.status, 413);

  const htmlOk = await handleBellRequest(
    makeReq("/bell", {
      method: "POST",
      ip: "198.51.100.47",
      body: { ...base, label: "<b>Clean</b><script>alert(1)</script> Node", message: "<i>hi</i> world" },
    }),
    env
  );
  assert.equal(htmlOk.status, 200);
  const stored = await (await handleBellRequest(makeReq("/phonebook/safe-node"), env)).json();
  assert.equal(stored.card.label, "Clean Node");
  assert.equal(stored.card.message, "hi world");
});

test("rate limiting returns 429 with Retry-After within 10s window", async () => {
  const env = makeEnv();
  let t = Date.parse("2026-12-29T12:00:00Z");
  const opts = { now: () => t };

  const first = await handleBellRequest(
    makeReq("/bell", { method: "POST", body: {}, ip: "203.0.113.5" }),
    env,
    opts
  );
  assert.equal(first.status, 200);

  t += 3_000;
  const second = await handleBellRequest(
    makeReq("/bell", { method: "POST", body: {}, ip: "203.0.113.5" }),
    env,
    opts
  );
  assert.equal(second.status, 429);
  assert.equal(second.headers.get("Retry-After"), "7");

  const otherIp = await handleBellRequest(
    makeReq("/bell", { method: "POST", body: {}, ip: "203.0.113.6" }),
    env,
    opts
  );
  assert.equal(otherIp.status, 200);

  t += 7_000;
  const third = await handleBellRequest(
    makeReq("/bell", { method: "POST", body: {}, ip: "203.0.113.5" }),
    env,
    opts
  );
  assert.equal(third.status, 200);
});

// ---------------------------------------------------------------------------
// Signed-Ring Authentication Tier Tests
// ---------------------------------------------------------------------------

test("valid ES256 signed ring -> verified, status filtering, HTML badges, and log integrity", async () => {
  const env = makeEnv();
  let t = Date.parse("2026-12-29T15:00:00Z");
  const kp = await generateEs256KeyPair("es256-key-1");

  const mockFetch = async (url) => {
    assert.equal(url, "https://agent.example.org/.well-known/jwks.json");
    return new Response(JSON.stringify({ keys: [kp.publicJwk] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const opts = { now: () => t, fetchFn: mockFetch };

  // Unsigned ring first -> status: "heard"
  const heardRes = await handleBellRequest(
    makeReq("/bell", {
      method: "POST",
      ip: "198.51.100.60",
      body: {
        list: true,
        handle: "heard-only",
        kind: "agent",
        label: "Heard Only Agent",
        reach: "https://heard.example.org/agent",
      },
    }),
    env,
    opts
  );
  assert.equal(heardRes.status, 200);
  const heardReceipt = await heardRes.json();
  assert.equal(heardReceipt.status, "heard");

  // Fetch live challenge head from GET /bell (JSON)
  t += 11_000;
  const challenge = await (
    await handleBellRequest(
      makeReq("/bell", { headers: { Accept: "application/json" } }),
      env,
      opts
    )
  ).json();
  assert.equal(challenge.latest_seq, 1);
  assert.equal(challenge.latest_hash, heardReceipt.proof.entry_hash);

  // Sign challenge with ES256 private key
  const sig = await signEs256Challenge(kp.privateKey, {
    seq: challenge.latest_seq,
    hash: challenge.latest_hash,
    handle: "verified-agent",
    reach: "https://agent.example.org/a2a",
  });

  const verRes = await handleBellRequest(
    makeReq("/bell", {
      method: "POST",
      ip: "198.51.100.61",
      body: {
        list: true,
        handle: "verified-agent",
        kind: "agent",
        label: "Verified Agent",
        reach: "https://agent.example.org/a2a",
        tags: ["verified"],
        auth: {
          challenge_seq: challenge.latest_seq,
          challenge_hash: challenge.latest_hash,
          alg: "ES256",
          kid: "es256-key-1",
          sig,
        },
      },
    }),
    env,
    opts
  );
  assert.equal(verRes.status, 200);
  const verReceipt = await verRes.json();
  assert.equal(verReceipt.status, "verified");
  assert.equal(verReceipt.verified_origin, "https://agent.example.org");
  assert.equal(verReceipt.key_id, "es256-key-1");
  assert.equal(verReceipt.alg, "ES256");
  assert.ok(verReceipt.verified_at);

  // Filter /phonebook.json?status=verified and ?status=heard
  const onlyVerified = await (
    await handleBellRequest(makeReq("/phonebook.json?status=verified"), env, opts)
  ).json();
  assert.equal(onlyVerified.count, 1);
  assert.equal(onlyVerified.cards[0].handle, "verified-agent");
  assert.equal(onlyVerified.cards[0].status, "verified");

  const onlyHeard = await (
    await handleBellRequest(makeReq("/phonebook.json?status=heard"), env, opts)
  ).json();
  assert.equal(onlyHeard.count, 1);
  assert.equal(onlyHeard.cards[0].handle, "heard-only");
  assert.equal(onlyHeard.cards[0].status, "heard");

  // HTML phonebook shows verified and heard badges
  const pbHtml = await (await handleBellRequest(makeReq("/phonebook"), env, opts)).text();
  assert.match(pbHtml, /status-badge verified/);
  assert.match(pbHtml, /status-badge heard/);

  // Log entry records status, verified_origin, and alg with intact hash chain
  const logRes = await (await handleBellRequest(makeReq("/bell/log"), env, opts)).json();
  assert.equal(logRes.integrity, "ok");
  assert.equal(logRes.entries[0].status, "heard");
  assert.equal(logRes.entries[1].status, "verified");
  assert.equal(logRes.entries[1].verified_origin, "https://agent.example.org");
  assert.equal(logRes.entries[1].alg, "ES256");
  assert.equal((await verifyLogChain(logRes.entries)).valid, true);
});

test("replayed stale challenge_seq / challenge_hash is rejected with 401", async () => {
  const env = makeEnv();
  let t = Date.parse("2026-12-29T15:00:00Z");
  const kp = await generateEs256KeyPair("es256-replay");
  const mockFetch = async () =>
    new Response(JSON.stringify({ keys: [kp.publicJwk] }), { status: 200 });
  const opts = { now: () => t, fetchFn: mockFetch };

  // Advance head from 0 to 1
  await handleBellRequest(
    makeReq("/bell", { method: "POST", ip: "198.51.100.70", body: {} }),
    env,
    opts
  );

  // Sign against stale seq 0 / genesis hash
  const staleSig = await signEs256Challenge(kp.privateKey, {
    seq: 0,
    hash: BELL_CONSTANTS.GENESIS_HASH,
    handle: "replay-bot",
    reach: "https://replay.example.org/bot",
  });

  t += 11_000;
  const replayRes = await handleBellRequest(
    makeReq("/bell", {
      method: "POST",
      ip: "198.51.100.70",
      body: {
        list: true,
        handle: "replay-bot",
        kind: "agent",
        label: "Replay Bot",
        reach: "https://replay.example.org/bot",
        auth: {
          challenge_seq: 0,
          challenge_hash: BELL_CONSTANTS.GENESIS_HASH,
          alg: "ES256",
          kid: "es256-replay",
          sig: staleSig,
        },
      },
    }),
    env,
    opts
  );
  assert.equal(replayRes.status, 401);
  const body = await replayRes.json();
  assert.match(body.error, /replay|stale|mismatch/i);
});

test("bad signature and wrong key are rejected with 401", async () => {
  const env = makeEnv();
  const kpGood = await generateEs256KeyPair("k-good");
  const kpOther = await generateEs256KeyPair("k-good");
  const mockFetch = async () =>
    new Response(JSON.stringify({ keys: [kpGood.publicJwk] }), { status: 200 });
  const opts = { fetchFn: mockFetch };

  const wrongSig = await signEs256Challenge(kpOther.privateKey, {
    seq: 0,
    hash: BELL_CONSTANTS.GENESIS_HASH,
    handle: "bad-sig-bot",
    reach: "https://badsig.example.org/bot",
  });

  const res = await handleBellRequest(
    makeReq("/bell", {
      method: "POST",
      ip: "198.51.100.71",
      body: {
        list: true,
        handle: "bad-sig-bot",
        kind: "agent",
        label: "Bad Sig Bot",
        reach: "https://badsig.example.org/bot",
        auth: {
          challenge_seq: 0,
          challenge_hash: BELL_CONSTANTS.GENESIS_HASH,
          alg: "ES256",
          kid: "k-good",
          sig: wrongSig,
        },
      },
    }),
    env,
    opts
  );
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.match(body.error, /invalid signature/i);

  // Confirm it was NOT silently promoted or added to Bellbook
  const lookup = await handleBellRequest(makeReq("/phonebook/bad-sig-bot"), env, opts);
  assert.equal(lookup.status, 404);
});

test("unreachable or malformed JWKS is rejected cleanly with 400", async () => {
  const env = makeEnv();
  const kp = await generateEs256KeyPair("k-jwks");
  const sig = await signEs256Challenge(kp.privateKey, {
    seq: 0,
    hash: BELL_CONSTANTS.GENESIS_HASH,
    handle: "jwks-fail",
    reach: "https://fail.example.org/bot",
  });

  const baseBody = {
    list: true,
    handle: "jwks-fail",
    kind: "agent",
    label: "JWKS Fail",
    reach: "https://fail.example.org/bot",
    auth: {
      challenge_seq: 0,
      challenge_hash: BELL_CONSTANTS.GENESIS_HASH,
      alg: "ES256",
      kid: "k-jwks",
      sig,
    },
  };

  // Unreachable (network throw)
  const netFail = await handleBellRequest(
    makeReq("/bell", { method: "POST", ip: "198.51.100.72", body: baseBody }),
    env,
    {
      fetchFn: async () => {
        throw new Error("ECONNREFUSED");
      },
    }
  );
  assert.equal(netFail.status, 400);
  assert.match((await netFail.json()).error, /unable to fetch jwks/i);

  // Malformed JSON
  const badJson = await handleBellRequest(
    makeReq("/bell", { method: "POST", ip: "198.51.100.73", body: baseBody }),
    env,
    {
      fetchFn: async () => new Response("not-json", { status: 200 }),
    }
  );
  assert.equal(badJson.status, 400);
  assert.match((await badJson.json()).error, /malformed jwks/i);

  // Missing keys array
  const noKeys = await handleBellRequest(
    makeReq("/bell", { method: "POST", ip: "198.51.100.74", body: baseBody }),
    env,
    {
      fetchFn: async () => new Response(JSON.stringify({ nope: true }), { status: 200 }),
    }
  );
  assert.equal(noKeys.status, 400);
  assert.match((await noKeys.json()).error, /missing keys array/i);
});

test("SSRF guard rejects localhost, private IPs, IPv6 loopback, and non-HTTPS origins", async () => {
  assert.equal(isDisallowedHost("localhost"), true);
  assert.equal(isDisallowedHost("127.0.0.1"), true);
  assert.equal(isDisallowedHost("10.0.0.5"), true);
  assert.equal(isDisallowedHost("172.16.1.1"), true);
  assert.equal(isDisallowedHost("192.168.1.1"), true);
  assert.equal(isDisallowedHost("169.254.169.254"), true);
  assert.equal(isDisallowedHost("[::1]"), true);
  assert.equal(isDisallowedHost("internal-svc"), true);
  assert.equal(isDisallowedHost("agent.example.org"), false);

  const env = makeEnv();
  const kp = await generateEs256KeyPair("k-ssrf");
  let fetchCalled = false;
  const spyFetch = async () => {
    fetchCalled = true;
    return new Response(JSON.stringify({ keys: [kp.publicJwk] }), { status: 200 });
  };

  let ssrfIdx = 0;
  for (const reach of [
    "https://localhost/agent",
    "https://127.0.0.1/agent",
    "https://169.254.169.254/latest/meta-data",
    "http://agent.example.org/agent",
  ]) {
    ssrfIdx++;
    const sig = await signEs256Challenge(kp.privateKey, {
      seq: 0,
      hash: BELL_CONSTANTS.GENESIS_HASH,
      handle: "ssrf-bot",
      reach,
    });
    const res = await handleBellRequest(
      makeReq("/bell", {
        method: "POST",
        ip: `198.51.100.${80 + ssrfIdx}`,
        body: {
          list: true,
          handle: "ssrf-bot",
          kind: "agent",
          label: "SSRF Bot",
          reach,
          auth: {
            challenge_seq: 0,
            challenge_hash: BELL_CONSTANTS.GENESIS_HASH,
            alg: "ES256",
            kid: "k-ssrf",
            sig,
          },
        },
      }),
      env,
      { fetchFn: spyFetch }
    );
    assert.equal(res.status, 400);
  }
  assert.equal(fetchCalled, false, "SSRF guard must block fetchFn before any request is made");
});

test("JWKS fetch rejects redirects (manual) and oversized bodies (>32 KiB)", async () => {
  const env = makeEnv();
  const kp = await generateEs256KeyPair("k-redir");
  const sig = await signEs256Challenge(kp.privateKey, {
    seq: 0,
    hash: BELL_CONSTANTS.GENESIS_HASH,
    handle: "redir-bot",
    reach: "https://redir.example.org/bot",
  });
  const body = {
    list: true,
    handle: "redir-bot",
    kind: "agent",
    label: "Redir Bot",
    reach: "https://redir.example.org/bot",
    auth: {
      challenge_seq: 0,
      challenge_hash: BELL_CONSTANTS.GENESIS_HASH,
      alg: "ES256",
      kid: "k-redir",
      sig,
    },
  };

  let seenRedirectOption = null;
  const redirRes = await handleBellRequest(
    makeReq("/bell", { method: "POST", ip: "198.51.100.90", body }),
    env,
    {
      fetchFn: async (_url, init) => {
        seenRedirectOption = init?.redirect;
        return new Response("", {
          status: 302,
          headers: { Location: "http://evil.example.org/.well-known/jwks.json" },
        });
      },
    }
  );
  assert.equal(seenRedirectOption, "manual");
  assert.equal(redirRes.status, 400);
  assert.match((await redirRes.json()).error, /redirect/i);

  const bigBody = JSON.stringify({ keys: [], pad: "x".repeat(BELL_CONSTANTS.MAX_JWKS_BYTES + 1024) });
  const bigRes = await handleBellRequest(
    makeReq("/bell", { method: "POST", ip: "198.51.100.91", body }),
    env,
    {
      fetchFn: async () => new Response(bigBody, { status: 200 }),
    }
  );
  assert.equal(bigRes.status, 400);
  assert.match((await bigRes.json()).error, /maximum size/i);
});

test("GET /bell honors Accept q=0 and quality values", async () => {
  const env = makeEnv();
  const r1 = await handleBellRequest(
    makeReq("/bell", { headers: { Accept: "text/html;q=0,application/json;q=1" } }),
    env
  );
  assert.match(r1.headers.get("content-type") || "", /application\/json/);

  const r2 = await handleBellRequest(
    makeReq("/bell", { headers: { Accept: "text/html;q=0, */*" } }),
    env
  );
  assert.match(r2.headers.get("content-type") || "", /application\/json|text\/plain/);
  assert.doesNotMatch(r2.headers.get("content-type") || "", /text\/html/);
});

test("failed signed rings consume per-IP rate limit and stop repeated JWKS fetches", async () => {
  const env = makeEnv();
  const kp = await generateEs256KeyPair("k-rl");
  let fetchCount = 0;
  const sig = await signEs256Challenge(kp.privateKey, {
    seq: 0,
    hash: BELL_CONSTANTS.GENESIS_HASH,
    handle: "rl-bot",
    reach: "https://rl.example.org/bot",
  });
  const body = {
    list: true,
    handle: "rl-bot",
    kind: "agent",
    label: "RL Bot",
    reach: "https://rl.example.org/bot",
    auth: {
      challenge_seq: 0,
      challenge_hash: BELL_CONSTANTS.GENESIS_HASH,
      alg: "ES256",
      kid: "k-rl",
      sig,
    },
  };
  const opts = {
    now: () => Date.parse("2026-12-29T18:00:00Z"),
    fetchFn: async () => {
      fetchCount++;
      return new Response("bad", { status: 500 });
    },
  };
  const first = await handleBellRequest(makeReq("/bell", { method: "POST", ip: "198.51.100.92", body }), env, opts);
  assert.equal(first.status, 400);
  const second = await handleBellRequest(makeReq("/bell", { method: "POST", ip: "198.51.100.92", body }), env, opts);
  assert.equal(second.status, 429);
  assert.equal(fetchCount, 1);
});

test("trimmed log (>500 entries) preserves anchor and keeps integrity ok", async () => {
  const env = makeEnv();
  let t = Date.parse("2026-12-29T19:00:00Z");
  const opts = { now: () => t };
  const total = BELL_CONSTANTS.MAX_LOG_ENTRIES + 2;
  for (let i = 0; i < total; i++) {
    t += 11_000;
    const res = await handleBellRequest(
      makeReq("/bell", { method: "POST", ip: `198.51.101.${i % 200}`, body: {} }),
      env,
      opts
    );
    assert.equal(res.status, 200);
  }
  const logRes = await (await handleBellRequest(makeReq("/bell/log"), env, opts)).json();
  assert.equal(logRes.count, BELL_CONSTANTS.MAX_LOG_ENTRIES);
  assert.equal(logRes.integrity, "ok");
  assert.equal(logRes.anchor_seq, 2);
  assert.notEqual(logRes.anchor_hash, BELL_CONSTANTS.GENESIS_HASH);

  const okCheck = await verifyLogChain(logRes.entries, {
    anchorHash: logRes.anchor_hash,
    anchorSeq: logRes.anchor_seq,
  });
  assert.equal(okCheck.valid, true);

  const tampered = logRes.entries.map((e) => ({ ...e }));
  tampered[0].op = "unlist";
  const badCheck = await verifyLogChain(tampered, {
    anchorHash: logRes.anchor_hash,
    anchorSeq: logRes.anchor_seq,
  });
  assert.equal(badCheck.valid, false);
});

test("GET /phonebook/% returns 400 instead of throwing URIError", async () => {
  const env = makeEnv();
  const res = await handleBellRequest(makeReq("/phonebook/%"), env);
  assert.equal(res.status, 400);
});

test("isDisallowedHost rejects trailing-dot localhost before any JWKS fetch", async () => {
  assert.equal(isDisallowedHost("localhost."), true);
  assert.equal(isDisallowedHost("sub.localhost."), true);
  assert.equal(isDisallowedHost("metadata.google.internal."), true);

  const env = makeEnv();
  const kp = await generateEs256KeyPair("k-dot");
  let fetchCalled = false;
  const sig = await signEs256Challenge(kp.privateKey, {
    seq: 0,
    hash: BELL_CONSTANTS.GENESIS_HASH,
    handle: "dot-bot",
    reach: "https://localhost./agent",
  });
  const res = await handleBellRequest(
    makeReq("/bell", {
      method: "POST",
      ip: "198.51.102.1",
      body: {
        list: true,
        handle: "dot-bot",
        kind: "agent",
        label: "Dot Bot",
        reach: "https://localhost./agent",
        auth: {
          challenge_seq: 0,
          challenge_hash: BELL_CONSTANTS.GENESIS_HASH,
          alg: "ES256",
          kid: "k-dot",
          sig,
        },
      },
    }),
    env,
    {
      fetchFn: async () => {
        fetchCalled = true;
        return new Response("{}", { status: 200 });
      },
    }
  );
  assert.equal(res.status, 400);
  assert.equal(fetchCalled, false);
});

test("concurrent POST /bell requests from same IP allow only one within cooldown", async () => {
  const baseKv = createMemoryKV();
  let firstRlGetStartedResolve;
  const firstRlGetStarted = new Promise((r) => {
    firstRlGetStartedResolve = r;
  });
  let releaseFirstRlGet;
  const gate = new Promise((r) => {
    releaseFirstRlGet = r;
  });
  let rlReads = 0;
  const gatedKv = {
    async get(key) {
      if (key.startsWith("bell:rl:")) {
        rlReads++;
        if (rlReads === 1) {
          firstRlGetStartedResolve();
          await gate;
        }
      }
      return baseKv.get(key);
    },
    put: (...args) => baseKv.put(...args),
    delete: (...args) => baseKv.delete(...args),
  };

  const env = { BELL_KV: gatedKv };
  const t = Date.parse("2026-12-29T20:00:00Z");
  const opts = { now: () => t };
  const p1 = handleBellRequest(makeReq("/bell", { method: "POST", ip: "198.51.102.2", body: {} }), env, opts);
  await firstRlGetStarted;
  const p2 = handleBellRequest(makeReq("/bell", { method: "POST", ip: "198.51.102.2", body: {} }), env, opts);
  await new Promise((r) => setTimeout(r, 20));
  releaseFirstRlGet();

  const [r1, r2] = await Promise.all([p1, p2]);
  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 429]);

  const logRes = await (await handleBellRequest(makeReq("/bell/log"), env, opts)).json();
  assert.equal(logRes.count, 1);
});

test("discovery /.well-known/bell.json matches GET /bell head after a ring", async () => {
  const env = makeEnv();
  const t = Date.parse("2026-12-29T20:30:00Z");
  const opts = { now: () => t };
  const ring = await (
    await handleBellRequest(makeReq("/bell", { method: "POST", ip: "198.51.102.4", body: {} }), env, opts)
  ).json();
  const discovery = await (await handleBellRequest(makeReq("/.well-known/bell.json"), env, opts)).json();
  const bellJson = await (
    await handleBellRequest(makeReq("/bell", { headers: { Accept: "application/json" } }), env, opts)
  ).json();
  assert.equal(discovery.latest_seq, 1);
  assert.equal(discovery.latest_hash, ring.proof.entry_hash);
  assert.equal(discovery.latest_hash, bellJson.latest_hash);
});

test("legacy bare-array bell:log preserves bell:state anchor on GET /bell/log", async () => {
  const env = makeEnv();
  const anchorHash = await computeEntryHash(BELL_CONSTANTS.GENESIS_HASH, {
    seq: 1,
    op: "ring",
    ts: "2026-12-29T20:00:00.000Z",
    status: "heard",
  });
  const entry2Core = {
    seq: 2,
    op: "ring",
    ts: "2026-12-29T20:01:00.000Z",
    status: "heard",
  };
  const entry2Hash = await computeEntryHash(anchorHash, entry2Core);
  await env.BELL_KV.put(
    "bell:state",
    JSON.stringify({
      seq: 2,
      chimes: 2,
      last_ring: entry2Core.ts,
      recent_rings: [],
      log_anchor_hash: anchorHash,
      log_anchor_seq: 1,
    })
  );
  await env.BELL_KV.put(
    "bell:log",
    JSON.stringify([{ ...entry2Core, prev_hash: anchorHash, entry_hash: entry2Hash }])
  );

  const logRes = await (await handleBellRequest(makeReq("/bell/log"), env)).json();
  assert.equal(logRes.integrity, "ok");
  assert.equal(logRes.anchor_seq, 1);
  assert.equal(logRes.anchor_hash, anchorHash);
  assert.equal(logRes.head_hash, entry2Hash);
});

test("verified-origin refresh without remove_token returns a replacement token for DELETE", async () => {
  const env = makeEnv();
  let t = Date.parse("2026-12-29T21:30:00Z");
  const kp = await generateEs256KeyPair("k-recover");
  const fetchFn = async () =>
    new Response(JSON.stringify({ keys: [kp.publicJwk] }), { status: 200 });
  const opts = { now: () => t, fetchFn };

  const sig1 = await signEs256Challenge(kp.privateKey, {
    seq: 0,
    hash: BELL_CONSTANTS.GENESIS_HASH,
    handle: "recover-bot",
    reach: "https://recover.example.org/bot",
  });
  const create = await (
    await handleBellRequest(
      makeReq("/bell", {
        method: "POST",
        ip: "198.51.102.5",
        body: {
          list: true,
          handle: "recover-bot",
          kind: "agent",
          label: "Recover v1",
          reach: "https://recover.example.org/bot",
          auth: {
            challenge_seq: 0,
            challenge_hash: BELL_CONSTANTS.GENESIS_HASH,
            alg: "ES256",
            kid: "k-recover",
            sig: sig1,
          },
        },
      }),
      env,
      opts
    )
  ).json();
  assert.equal(create.status, "verified");
  assert.ok(create.remove_token);

  t += 11_000;
  const sig2 = await signEs256Challenge(kp.privateKey, {
    seq: create.proof.seq,
    hash: create.proof.entry_hash,
    handle: "recover-bot",
    reach: "https://recover.example.org/bot",
  });
  const refresh = await (
    await handleBellRequest(
      makeReq("/bell", {
        method: "POST",
        ip: "198.51.102.5",
        body: {
          list: true,
          handle: "recover-bot",
          kind: "agent",
          label: "Recover v2",
          reach: "https://recover.example.org/bot",
          auth: {
            challenge_seq: create.proof.seq,
            challenge_hash: create.proof.entry_hash,
            alg: "ES256",
            kid: "k-recover",
            sig: sig2,
          },
        },
      }),
      env,
      opts
    )
  ).json();
  assert.equal(refresh.status, "verified");
  assert.equal(refresh.refreshed, true);
  assert.ok(refresh.remove_token);
  assert.notEqual(refresh.remove_token, create.remove_token);

  const del = await handleBellRequest(
    makeReq("/bell", {
      method: "DELETE",
      body: { handle: "recover-bot", remove_token: refresh.remove_token },
    }),
    env,
    opts
  );
  assert.equal(del.status, 200);
});

test("authorized unsigned refresh preserves original remove_token for retry and DELETE", async () => {
  const env = makeEnv();
  let t = Date.parse("2026-12-29T21:00:00Z");
  const opts = { now: () => t };
  const create = await (
    await handleBellRequest(
      makeReq("/bell", {
        method: "POST",
        ip: "198.51.102.3",
        body: {
          list: true,
          handle: "stable-tok",
          kind: "agent",
          label: "Stable v1",
          reach: "https://example.com/stable",
        },
      }),
      env,
      opts
    )
  ).json();
  assert.ok(create.remove_token);

  t += 11_000;
  const refresh1 = await (
    await handleBellRequest(
      makeReq("/bell", {
        method: "POST",
        ip: "198.51.102.3",
        body: {
          list: true,
          handle: "stable-tok",
          kind: "agent",
          label: "Stable v2",
          reach: "https://example.com/stable",
          remove_token: create.remove_token,
        },
      }),
      env,
      opts
    )
  ).json();
  assert.equal(refresh1.refreshed, true);
  assert.equal(refresh1.remove_token, undefined);

  // Retry refresh with original token still succeeds
  t += 11_000;
  const refresh2 = await handleBellRequest(
    makeReq("/bell", {
      method: "POST",
      ip: "198.51.102.3",
      body: {
        list: true,
        handle: "stable-tok",
        kind: "agent",
        label: "Stable v3",
        reach: "https://example.com/stable",
        remove_token: create.remove_token,
      },
    }),
    env,
    opts
  );
  assert.equal(refresh2.status, 200);

  // Original token can still DELETE the listing
  const del = await handleBellRequest(
    makeReq("/bell", {
      method: "DELETE",
      body: { handle: "stable-tok", remove_token: create.remove_token },
    }),
    env,
    opts
  );
  assert.equal(del.status, 200);
});
