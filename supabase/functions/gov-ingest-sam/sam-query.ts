// gov-ingest-sam: pure SAM.gov Opportunities v2 query helpers (no Deno / npm: imports,
// so vitest can import this file; see scripts/lib/gov-ingest-sam.test.ts).
//
// Docs: https://open.gsa.gov/api/get-opportunities-public-api/
// v2 has NO free-text `q` parameter (it is silently ignored, so a `q=` query
// returned an unfiltered/empty set). The documented filters used here are:
//   api_key, postedFrom + postedTo (MM/dd/yyyy, both required, max 1-year span),
//   ptype, title, ncode, limit (max 1000), offset.
// The old single `q` phrase is mapped onto one `title` search per keyword, results
// are merged and de-duplicated by noticeId.

export const SAM_SEARCH_URL = "https://api.sam.gov/opportunities/v2/search";
export const SAM_PAGE_LIMIT = 100;
export const SAM_MAX_RANGE_DAYS = 364; // docs: postedFrom..postedTo must be within 1 year
export const SAM_KEY_ENV_NAMES = ["SAM_API_KEY", "SAM_GOV_API_KEY"] as const;

// Same words as the original q="blockchain authentication provenance verification
// supply chain CMMC FedRAMP cybersecurity compliance counterfeit".
export const SAM_TITLE_KEYWORDS: readonly string[] = [
  "blockchain",
  "authentication",
  "provenance",
  "verification",
  "supply chain",
  "CMMC",
  "FedRAMP",
  "cybersecurity",
  "compliance",
  "counterfeit",
];

export const SAM_MAX_REQUESTS_PER_RUN = 30;

/**
 * Parse optional body.max_requests: integer clamped to [1, 30]. Omitted, blank, or
 * non-finite values fall back to the default of 30.
 */
export function parseMaxRequests(value: unknown): number {
  if (value === undefined || value === null) return SAM_MAX_REQUESTS_PER_RUN;
  if (typeof value === "string" && value.trim() === "")
    return SAM_MAX_REQUESTS_PER_RUN;
  const n = Number(value);
  if (!Number.isFinite(n)) return SAM_MAX_REQUESTS_PER_RUN;
  return Math.min(Math.max(Math.trunc(n), 1), SAM_MAX_REQUESTS_PER_RUN);
}

export const MISSING_SAM_KEY_MESSAGE =
  "SAM_API_KEY edge-function secret is not set (checked SAM_API_KEY and SAM_GOV_API_KEY); no SAM.gov request was made";

/** First non-empty trimmed key among SAM_API_KEY, SAM_GOV_API_KEY; null if none. Never logs the value. */
export function resolveSamKey(
  getEnv: (name: string) => string | undefined
): string | null {
  for (const name of SAM_KEY_ENV_NAMES) {
    const v = (getEnv(name) ?? "").trim();
    if (v) return v;
  }
  return null;
}

/** SAM.gov wants MM/dd/yyyy. */
export function samDate(d: Date): string {
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${mm}/${dd}/${d.getUTCFullYear()}`;
}

export interface SamQuery {
  apiKey: string;
  postedFrom: Date;
  postedTo: Date;
  /** procurement type; "o" = Solicitation (the original query's value) */
  ptype?: string;
  title?: string;
  /** NAICS code, max 6 digits */
  ncode?: string;
  limit?: number;
  offset?: number;
}

export function buildSamSearchUrl(q: SamQuery): string {
  if (!q.apiKey || !q.apiKey.trim()) throw new Error(MISSING_SAM_KEY_MESSAGE);
  const days = (q.postedTo.getTime() - q.postedFrom.getTime()) / 86400000;
  if (!(days >= 0)) throw new Error("postedFrom must not be after postedTo");
  if (days > SAM_MAX_RANGE_DAYS)
    throw new Error(
      `postedFrom..postedTo spans ${Math.ceil(days)} days; SAM.gov allows at most 1 year`
    );
  const limit = q.limit ?? SAM_PAGE_LIMIT;
  const offset = q.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new Error("limit must be an integer 1..1000");
  if (!Number.isInteger(offset) || offset < 0)
    throw new Error("offset must be a non-negative integer");
  if (q.ncode !== undefined && !/^\d{1,6}$/.test(q.ncode))
    throw new Error("ncode must be 1-6 digits");

  const params = new URLSearchParams({
    api_key: q.apiKey.trim(),
    postedFrom: samDate(q.postedFrom),
    postedTo: samDate(q.postedTo),
    ptype: q.ptype ?? "o",
    limit: String(limit),
    offset: String(offset),
  });
  if (q.title) params.set("title", q.title);
  if (q.ncode) params.set("ncode", q.ncode);
  return `${SAM_SEARCH_URL}?${params}`;
}

export interface SamFetchError {
  status: number; // 0 = network error
  message: string;
  decision: string;
}

export interface SamFetchResult {
  opps: any[];
  requests: number;
  keywordTotals: Record<string, number>;
  keywordPages: Record<string, number>;
  keywordReturned: Record<string, number>;
  error: SamFetchError | null;
  truncated: boolean;
  requestCapHit: boolean;
  pageCapHit: boolean;
}

function scrub(text: string, apiKey: string): string {
  return apiKey ? text.split(apiKey).join("[redacted]") : text;
}

function decisionFor(status: number): string {
  if (status === 401 || status === 403)
    return "SAM.gov API key rejected — rotate at sam.gov profile and update SAM_API_KEY secret";
  if (status === 429)
    return "SAM.gov daily quota exhausted — retry tomorrow or request a higher-tier key";
  return "Investigate SAM.gov API error";
}

export interface SamFetchOptions {
  apiKey: string;
  from: Date;
  to: Date;
  keywords?: readonly string[];
  /** pages per keyword (limit 100 each) */
  maxPages?: number;
  /** hard cap on SAM requests per run (free keys have a small daily quota) */
  maxRequests?: number;
  fetchImpl?: (url: string) => Promise<Response>;
}

/**
 * One `title` search per keyword, paginated with offset (zero-based page index),
 * merged and de-duplicated by noticeId. 401/403/429 stop the run (keeping what was
 * already fetched); other HTTP errors skip to the next keyword.
 */
export async function fetchSamOpportunities(
  o: SamFetchOptions
): Promise<SamFetchResult> {
  const keywords = o.keywords ?? SAM_TITLE_KEYWORDS;
  const maxPages = Math.max(1, o.maxPages ?? 3);
  const maxRequests = Math.max(1, o.maxRequests ?? 30);
  const doFetch = o.fetchImpl ?? ((u: string) => fetch(u));
  const seen = new Map<string, any>();
  const keywordTotals: Record<string, number> = {};
  const keywordPages: Record<string, number> = {};
  const keywordReturned: Record<string, number> = {};
  let requests = 0;
  let error: SamFetchError | null = null;
  let requestCapHit = false;
  let pageCapHit = false;

  outer: for (const title of keywords) {
    let pagesFetched = 0;
    let returned = 0;
    for (let page = 0; page < maxPages; page++) {
      if (requests >= maxRequests) {
        requestCapHit = true;
        break outer;
      }
      const offset = page;
      const url = buildSamSearchUrl({
        apiKey: o.apiKey,
        postedFrom: o.from,
        postedTo: o.to,
        title,
        limit: SAM_PAGE_LIMIT,
        offset,
      });
      requests++;
      let res: Response;
      try {
        res = await doFetch(url);
      } catch (e) {
        const msg = scrub(String((e as Error)?.message ?? e), o.apiKey).slice(
          0,
          300
        );
        error ??= {
          status: 0,
          message: `SAM.gov request failed (title="${title}", page ${page}): ${msg}`,
          decision: decisionFor(0),
        };
        break;
      }
      if (!res.ok) {
        const txt = scrub(await res.text().catch(() => ""), o.apiKey).slice(
          0,
          300
        );
        error ??= {
          status: res.status,
          message: `SAM.gov HTTP ${res.status} (title="${title}", page ${page}): ${txt}`,
          decision: decisionFor(res.status),
        };
        if (res.status === 401 || res.status === 403 || res.status === 429)
          break outer;
        break;
      }
      const data = await res.json();
      const batch: any[] = data.opportunitiesData ?? [];
      const total = Number(data.totalRecords ?? 0);
      pagesFetched++;
      returned += batch.length;
      keywordTotals[title] = total;
      keywordPages[title] = pagesFetched;
      keywordReturned[title] = returned;
      for (const opp of batch) {
        if (opp?.noticeId && !seen.has(opp.noticeId))
          seen.set(opp.noticeId, opp);
      }
      if (batch.length < SAM_PAGE_LIMIT || (page + 1) * SAM_PAGE_LIMIT >= total)
        break;
      if (page + 1 >= maxPages) {
        pageCapHit = true;
      }
    }
  }
  const truncated = requestCapHit || pageCapHit;
  return {
    opps: [...seen.values()],
    requests,
    keywordTotals,
    keywordPages,
    keywordReturned,
    error,
    truncated,
    requestCapHit,
    pageCapHit,
  };
}
