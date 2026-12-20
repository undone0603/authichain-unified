import { afterEach, describe, expect, it, vi } from "vitest";
import { recordGrowthEvent } from "./growth-record";

const SUPABASE_URL = "https://example.supabase.co";
const INPUT = {
  event: "generate_view" as const,
  sku: "starter" as const,
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mockSuccessfulFetch() {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    status: 204,
    text: async () => "",
  } as Response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("recordGrowthEvent", () => {
  it("uses the server-side secret key and never sends it as a Bearer JWT", async () => {
    const fetchMock = mockSuccessfulFetch();
    const serviceKey = "sb_secret_test_only";

    await recordGrowthEvent(
      {
        SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: serviceKey,
      },
      INPUT,
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${SUPABASE_URL}/rest/v1/rpc/growth_record_event`);
    expect((init.headers as Record<string, string>).apikey).toBe(serviceKey);
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("fails closed instead of falling back to anon or publishable keys", async () => {
    const fetchMock = mockSuccessfulFetch();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const publicOnlyEnv = {
      SUPABASE_URL,
      SUPABASE_ANON_KEY: "sb_publishable_test_only",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_test_only",
    } as Parameters<typeof recordGrowthEvent>[0];

    await recordGrowthEvent(publicOnlyEnv, INPUT);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("server-side Supabase URL or service-role key is not bound"),
    );
  });

  it("retains Authorization compatibility for legacy service_role JWTs", async () => {
    const fetchMock = mockSuccessfulFetch();
    const legacyServiceRoleJwt = "eyJhbGciOiJIUzI1NiJ9.legacy-service-role";

    await recordGrowthEvent(
      {
        SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: legacyServiceRoleJwt,
      },
      INPUT,
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).apikey).toBe(legacyServiceRoleJwt);
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${legacyServiceRoleJwt}`,
    );
  });
});
