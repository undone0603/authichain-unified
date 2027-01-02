// gov-ingest-sam — SAM.gov -> public.gov_opportunities (Supabase-native ingest).
// Replaces the GitHub gov-engine ingest stage, which depends on the self-hosted
// authichain-ops runner. Insert-only: existing rows (status, scores) are never touched.
// Auth: x-ingest-token header checked against vault secret gov_ingest_token.
// Body (optional): {"days": 7, "max_pages": 3, "max_requests": 30, "dry_run": false}
//   days      1..364 (SAM v2 allows at most a 1-year postedFrom..postedTo range)
//   max_pages pages of 100 per keyword, 1..10
//   max_requests hard cap on SAM.gov requests per run, 1..30 (default 30)
// SAM.gov query: see ./sam-query.ts (v2 has no `q`; one `title` search per keyword).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import {
  MISSING_SAM_KEY_MESSAGE,
  SAM_SEARCH_URL,
  fetchSamOpportunities,
  parseMaxRequests,
  resolveSamKey,
} from "./sam-query.ts";

const GOVCHAIN_URL = Deno.env.get("GOVCHAIN_URL") ?? "https://govchain.us";

const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), {
    status: s,
    headers: { "Content-Type": "application/json" },
  });

Deno.serve(async req => {
  const sb = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );
  const token = req.headers.get("x-ingest-token") ?? "";
  const { data: ok } = await sb.rpc("gov_ingest_token_ok", { t: token });
  if (ok !== true) return json({ error: "unauthorized" }, 401);

  const body = await req.json().catch(() => ({}));
  const days = Math.min(Math.max(Number(body.days) || 7, 1), 364);
  const maxPages = Math.min(Math.max(Number(body.max_pages) || 3, 1), 10);
  const maxRequests = parseMaxRequests(body.max_requests);
  const dryRun = body.dry_run === true;

  const log = async (
    status: string,
    summary: string,
    metrics: Record<string, unknown>,
    decisions: string[] = []
  ) => {
    await sb.from("ops_bot_log").insert({
      bot: "gov-ingest-sam",
      status,
      summary,
      metrics,
      decisions_needed: decisions,
    });
  };

  // Fail loudly if the key is missing: console + ops_bot_log + HTTP 500. Only the
  // secret NAMES are mentioned, never a value.
  const key = resolveSamKey(n => Deno.env.get(n));
  if (!key) {
    console.error(`[gov-ingest-sam] ${MISSING_SAM_KEY_MESSAGE}`);
    await log("fail", MISSING_SAM_KEY_MESSAGE, { days }, [
      "Set SAM_API_KEY secret on gov-ingest-sam (Supabase dashboard > Edge Functions > Secrets)",
    ]);
    return json({ error: MISSING_SAM_KEY_MESSAGE }, 500);
  }

  const now = new Date();
  const from = new Date(now.getTime() - days * 86400000);
  const {
    opps,
    requests,
    keywordTotals,
    keywordPages,
    keywordReturned,
    error: samError,
    truncated,
    requestCapHit,
    pageCapHit,
  } = await fetchSamOpportunities({
    apiKey: key,
    from,
    to: now,
    maxPages,
    maxRequests,
  });
  if (samError) {
    console.error(`[gov-ingest-sam] ${samError.message}`);
    if (opps.length === 0) {
      await log(
        "fail",
        samError.message,
        { days, requests, endpoint: SAM_SEARCH_URL },
        [samError.decision]
      );
      return json({ error: samError.message }, 502);
    }
    // otherwise keep what we already fetched
  }

  const rows = opps
    .filter(o => o?.noticeId && o?.title)
    .map(o => {
      const poc = o.pointOfContact?.[0];
      return {
        notice_id: o.noticeId,
        title: o.title,
        agency: o.fullParentPathName ?? null,
        deadline: o.responseDeadLine ?? null,
        naics_code: o.naicsCode ?? null,
        // SAM v2 'description' is a URL to the description endpoint, not text; keep it for traceability.
        description:
          typeof o.description === "string"
            ? o.description.slice(0, 5000)
            : null,
        contact_email: poc?.email || poc?.emailAddress || null,
        estimated_value: o.award?.amount
          ? Number(o.award.amount) || null
          : null,
        raw: o,
        sam_url: `https://sam.gov/opp/${o.noticeId}/view`,
        govchain_url: `${GOVCHAIN_URL}/opportunities/${o.noticeId}`,
        status: "new",
      };
    });

  let inserted = 0;
  if (!dryRun && rows.length) {
    const { data, error } = await sb
      .from("gov_opportunities")
      .upsert(rows, { onConflict: "notice_id", ignoreDuplicates: true })
      .select("notice_id");
    if (error) {
      const msg = `gov_opportunities upsert failed: ${error.message}`;
      await log("fail", msg, { days, fetched: rows.length });
      return json({ error: msg }, 500);
    }
    inserted = data?.length ?? 0;
  }

  const metrics = {
    days,
    max_requests: maxRequests,
    fetched: rows.length,
    sam_requests: requests,
    sam_total_by_keyword: keywordTotals,
    sam_pages_by_keyword: keywordPages,
    sam_returned_by_keyword: keywordReturned,
    request_cap_hit: requestCapHit,
    page_cap_hit: pageCapHit,
    truncated,
    partial_error: samError ? samError.message : null,
    inserted_new: inserted,
    dry_run: dryRun,
  };
  await log(
    "ok",
    `Fetched ${rows.length} SAM.gov opportunities (last ${days}d), inserted ${inserted} new${dryRun ? " (dry run)" : ""}.`,
    metrics,
    samError ? [samError.decision] : []
  );
  return json(metrics);
});
