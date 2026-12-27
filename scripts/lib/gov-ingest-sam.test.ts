import { describe, expect, it, vi } from "vitest";
import {
  MISSING_SAM_KEY_MESSAGE,
  SAM_PAGE_LIMIT,
  SAM_SEARCH_URL,
  SAM_TITLE_KEYWORDS,
  buildSamSearchUrl,
  fetchSamOpportunities,
  parseMaxRequests,
  resolveSamKey,
  samDate,
} from "../../supabase/functions/gov-ingest-sam/sam-query.ts";

// Fake value only; never a real key.
const KEY = "test-key-not-real";
const TO = new Date(Date.UTC(2026, 11, 14));
const FROM = new Date(Date.UTC(2026, 11, 7));

function opp(id: string) {
  return { noticeId: id, title: `T ${id}` };
}
function okResponse(opps: unknown[], totalRecords: number) {
  return new Response(
    JSON.stringify({ totalRecords, opportunitiesData: opps }),
    { status: 200 }
  );
}

describe("samDate", () => {
  it("formats MM/dd/yyyy in UTC", () => {
    expect(samDate(new Date(Date.UTC(2026, 0, 5)))).toBe("01/05/2026");
    expect(samDate(TO)).toBe("12/14/2026");
  });
});

describe("buildSamSearchUrl", () => {
  const url = new URL(
    buildSamSearchUrl({
      apiKey: KEY,
      postedFrom: FROM,
      postedTo: TO,
      title: "supply chain",
      offset: 200,
    })
  );

  it("targets the v2 endpoint and never sends the ignored q param", () => {
    expect(`${url.origin}${url.pathname}`).toBe(SAM_SEARCH_URL);
    expect(url.searchParams.has("q")).toBe(false);
    expect(url.search).not.toMatch(/[?&]q=/);
  });

  it("sends the documented v2 params", () => {
    expect(url.searchParams.get("api_key")).toBe(KEY);
    expect(url.searchParams.get("postedFrom")).toBe("12/07/2026");
    expect(url.searchParams.get("postedTo")).toBe("12/14/2026");
    expect(url.searchParams.get("limit")).toBe(String(SAM_PAGE_LIMIT));
    expect(url.searchParams.get("offset")).toBe("200");
    expect(url.searchParams.get("ptype")).toBe("o");
    expect(url.searchParams.get("title")).toBe("supply chain");
  });

  it("supports ncode and omits title when not given", () => {
    const u = new URL(
      buildSamSearchUrl({
        apiKey: KEY,
        postedFrom: FROM,
        postedTo: TO,
        ncode: "541512",
      })
    );
    expect(u.searchParams.get("ncode")).toBe("541512");
    expect(u.searchParams.has("title")).toBe(false);
    expect(u.searchParams.get("offset")).toBe("0");
  });

  it("rejects ranges over one year, inverted ranges, bad limit/offset/ncode", () => {
    const base = { apiKey: KEY, postedFrom: FROM, postedTo: TO };
    expect(() =>
      buildSamSearchUrl({ ...base, postedFrom: new Date(Date.UTC(2025, 0, 1)) })
    ).toThrow(/1 year/);
    expect(() =>
      buildSamSearchUrl({ ...base, postedFrom: TO, postedTo: FROM })
    ).toThrow(/after/);
    expect(() => buildSamSearchUrl({ ...base, limit: 1001 })).toThrow(/limit/);
    expect(() => buildSamSearchUrl({ ...base, offset: -1 })).toThrow(/offset/);
    expect(() => buildSamSearchUrl({ ...base, ncode: "12ab" })).toThrow(
      /ncode/
    );
  });

  it("missing key path: throws the loud message without any value", () => {
    expect(() =>
      buildSamSearchUrl({ apiKey: "  ", postedFrom: FROM, postedTo: TO })
    ).toThrow(MISSING_SAM_KEY_MESSAGE);
  });
});

describe("resolveSamKey (missing-key path)", () => {
  it("returns null when neither secret is set or both are blank", () => {
    expect(resolveSamKey(() => undefined)).toBeNull();
    expect(resolveSamKey(() => "   ")).toBeNull();
  });
  it("prefers SAM_API_KEY, falls back to SAM_GOV_API_KEY, trims", () => {
    expect(
      resolveSamKey(n => ({ SAM_API_KEY: " a ", SAM_GOV_API_KEY: "b" })[n])
    ).toBe("a");
    expect(resolveSamKey(n => ({ SAM_GOV_API_KEY: "b" })[n])).toBe("b");
  });
  it("loud message names the secrets and carries no key value", () => {
    expect(MISSING_SAM_KEY_MESSAGE).toContain("SAM_API_KEY");
    expect(MISSING_SAM_KEY_MESSAGE).not.toContain(KEY);
  });
});

describe("fetchSamOpportunities", () => {
  it("runs one title search per original keyword, with no q and api_key from the argument", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (u: string) => {
      urls.push(u);
      return okResponse([], 0);
    });
    const r = await fetchSamOpportunities({
      apiKey: KEY,
      from: FROM,
      to: TO,
      fetchImpl,
    });
    expect(r.requests).toBe(SAM_TITLE_KEYWORDS.length);
    expect(urls.map(u => new URL(u).searchParams.get("title"))).toEqual([
      ...SAM_TITLE_KEYWORDS,
    ]);
    for (const u of urls) {
      const p = new URL(u).searchParams;
      expect(p.has("q")).toBe(false);
      expect(p.get("api_key")).toBe(KEY);
      expect(p.get("postedFrom")).toBe("12/07/2026");
      expect(p.get("postedTo")).toBe("12/14/2026");
      expect(p.get("limit")).toBe("100");
      expect(p.get("offset")).toBe("0");
    }
  });

  it("paginates with offset and de-duplicates by noticeId across keywords", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => opp(`n${i}`));
    const page2 = [opp("n0"), opp("x1")];
    const calls: string[] = [];
    const fetchImpl = async (u: string) => {
      const p = new URL(u).searchParams;
      calls.push(`${p.get("title")}@${p.get("offset")}`);
      if (p.get("title") === "blockchain")
        return okResponse(p.get("offset") === "0" ? page1 : page2, 102);
      return okResponse([opp("n1"), opp("y1")], 2);
    };
    const r = await fetchSamOpportunities({
      apiKey: KEY,
      from: FROM,
      to: TO,
      keywords: ["blockchain", "CMMC"],
      fetchImpl,
    });
    expect(calls).toEqual(["blockchain@0", "blockchain@1", "CMMC@0"]);
    expect(r.opps.map(o => o.noticeId).sort()).toEqual(
      [...page1.map(o => o.noticeId), "x1", "y1"].sort()
    );
    expect(r.keywordTotals).toEqual({ blockchain: 102, CMMC: 2 });
    expect(r.error).toBeNull();
  });

  it("stops on 403 keeping nothing new, reports the error without leaking the key", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(`bad key ${KEY}`, { status: 403 })
    );
    const r = await fetchSamOpportunities({
      apiKey: KEY,
      from: FROM,
      to: TO,
      fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(r.error?.status).toBe(403);
    expect(r.error?.decision).toMatch(/rotate/);
    expect(JSON.stringify(r)).not.toContain(KEY);
  });

  it("keeps fetched rows when a later request is rate limited (429)", async () => {
    let n = 0;
    const fetchImpl = async () =>
      ++n === 1
        ? okResponse([opp("a")], 1)
        : new Response("quota", { status: 429 });
    const r = await fetchSamOpportunities({
      apiKey: KEY,
      from: FROM,
      to: TO,
      keywords: ["a", "b", "c"],
      fetchImpl,
    });
    expect(r.opps).toHaveLength(1);
    expect(r.error?.status).toBe(429);
    expect(n).toBe(2);
  });

  it("skips to the next keyword on a non-auth HTTP error", async () => {
    let n = 0;
    const fetchImpl = async () =>
      ++n === 1
        ? new Response("boom", { status: 500 })
        : okResponse([opp("a")], 1);
    const r = await fetchSamOpportunities({
      apiKey: KEY,
      from: FROM,
      to: TO,
      keywords: ["a", "b"],
      fetchImpl,
    });
    expect(r.opps).toHaveLength(1);
    expect(r.error?.status).toBe(500);
  });

  it("honors the maxRequests cap", async () => {
    const fetchImpl = vi.fn(async () => okResponse([], 0));
    const r = await fetchSamOpportunities({
      apiKey: KEY,
      from: FROM,
      to: TO,
      maxRequests: 3,
      fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(r.truncated).toBe(true);
    expect(r.requestCapHit).toBe(true);
    expect(r.pageCapHit).toBe(false);
  });

  it("sets pageCapHit and truncated when maxPages=1 stops before totalRecords", async () => {
    const page1 = Array.from({ length: SAM_PAGE_LIMIT }, (_, i) =>
      opp(`p1-${i}`)
    );
    const fetchImpl = vi.fn(async () => okResponse(page1, 250));
    const r = await fetchSamOpportunities({
      apiKey: KEY,
      from: FROM,
      to: TO,
      keywords: ["blockchain"],
      maxPages: 1,
      maxRequests: 10,
      fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(r.opps).toHaveLength(100);
    expect(r.keywordTotals).toEqual({ blockchain: 250 });
    expect(r.keywordPages).toEqual({ blockchain: 1 });
    expect(r.keywordReturned).toEqual({ blockchain: 100 });
    expect(r.requestCapHit).toBe(false);
    expect(r.pageCapHit).toBe(true);
    expect(r.truncated).toBe(true);
  });

  it("sets pageCapHit when maxPages is exhausted after a later page", async () => {
    const mkPage = (prefix: string) =>
      Array.from({ length: SAM_PAGE_LIMIT }, (_, i) => opp(`${prefix}-${i}`));
    const fetchImpl = vi.fn(async (u: string) => {
      const offset = new URL(u).searchParams.get("offset");
      return okResponse(offset === "0" ? mkPage("p0") : mkPage("p1"), 250);
    });
    const r = await fetchSamOpportunities({
      apiKey: KEY,
      from: FROM,
      to: TO,
      keywords: ["CMMC"],
      maxPages: 2,
      maxRequests: 10,
      fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(r.opps).toHaveLength(200);
    expect(r.keywordTotals).toEqual({ CMMC: 250 });
    expect(r.keywordPages).toEqual({ CMMC: 2 });
    expect(r.keywordReturned).toEqual({ CMMC: 200 });
    expect(r.requestCapHit).toBe(false);
    expect(r.pageCapHit).toBe(true);
    expect(r.truncated).toBe(true);
  });
});

describe("parseMaxRequests (body.max_requests)", () => {
  it("defaults to 30 when omitted, null, blank, or non-finite", () => {
    expect(parseMaxRequests(undefined)).toBe(30);
    expect(parseMaxRequests(null)).toBe(30);
    expect(parseMaxRequests("")).toBe(30);
    expect(parseMaxRequests("abc")).toBe(30);
    expect(parseMaxRequests(NaN)).toBe(30);
    expect(parseMaxRequests(Infinity)).toBe(30);
    expect(parseMaxRequests({})).toBe(30);
  });

  it("keeps values inside 1..30 and accepts numeric strings", () => {
    expect(parseMaxRequests(2)).toBe(2);
    expect(parseMaxRequests("2")).toBe(2);
    expect(parseMaxRequests(1)).toBe(1);
    expect(parseMaxRequests(30)).toBe(30);
    expect(parseMaxRequests(2.9)).toBe(2);
  });

  it("clamps above 30 down to 30 and zero/negative values up to 1", () => {
    expect(parseMaxRequests(31)).toBe(30);
    expect(parseMaxRequests(1000)).toBe(30);
    expect(parseMaxRequests(0)).toBe(1);
    expect(parseMaxRequests(-5)).toBe(1);
  });
});

describe("max_requests dry-run cap", () => {
  it("max_requests: 2 stops after 2 SAM requests across all 10 keywords", async () => {
    const body = { days: 3, max_pages: 1, max_requests: 2, dry_run: true };
    const fetchImpl = vi.fn(async () => okResponse([opp("a")], 500));
    const r = await fetchSamOpportunities({
      apiKey: KEY,
      from: FROM,
      to: TO,
      maxPages: body.max_pages,
      maxRequests: parseMaxRequests(body.max_requests),
      fetchImpl,
    });
    expect(SAM_TITLE_KEYWORDS).toHaveLength(10);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(r.requests).toBe(2);
    expect(r.truncated).toBe(true);
  });

  it("omitted max_requests keeps the default cap of 30 (all 10 keywords run)", async () => {
    const fetchImpl = vi.fn(async () => okResponse([], 0));
    const r = await fetchSamOpportunities({
      apiKey: KEY,
      from: FROM,
      to: TO,
      maxPages: 1,
      maxRequests: parseMaxRequests(undefined),
      fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(10);
    expect(r.truncated).toBe(false);
  });
});
