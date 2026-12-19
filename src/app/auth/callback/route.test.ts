import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const exchangeCodeForSession = vi.fn();
vi.mock("@/utils/supabase/server", () => ({
  createClient: async () => ({ auth: { exchangeCodeForSession } }),
}));

import { GET } from "./route";

const ORIGIN = "https://authichain.com";
const call = (qs: string) => GET(new NextRequest(`${ORIGIN}/auth/callback${qs}`));

describe("GET /auth/callback", () => {
  beforeEach(() => {
    exchangeCodeForSession.mockReset();
    exchangeCodeForSession.mockResolvedValue({ error: null });
  });

  it("redirects to /login?error=no_code without a code", async () => {
    const res = await call("?next=https://evil.example");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/login?error=no_code`);
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it("sends a failed code exchange back to /login on the same origin", async () => {
    exchangeCodeForSession.mockResolvedValue({ error: { message: "bad" } });
    const res = await call("?code=abc&next=https://evil.example");
    const loc = new URL(res.headers.get("location")!);
    expect(loc.origin).toBe(ORIGIN);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("error")).toBe("auth_failed");
  });

  it("follows a same-origin relative next", async () => {
    const res = await call("?code=abc&next=%2Ffounders");
    expect(res.headers.get("location")).toBe(`${ORIGIN}/founders`);
    expect(exchangeCodeForSession).toHaveBeenCalledWith("abc");
  });

  it("defaults to / when next is missing", async () => {
    const res = await call("?code=abc");
    expect(res.headers.get("location")).toBe(`${ORIGIN}/`);
  });

  it.each([
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "%2F%2Fevil.example",
    "%2F%5Cevil.example",
    "javascript:alert(1)",
    "%2F%09%2Fevil.example",
  ])("never leaves the origin for next=%s", async (next) => {
    const res = await call(`?code=abc&next=${next}`);
    expect(res.status).toBe(307);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.origin).toBe(ORIGIN);
    expect(loc.pathname).toBe("/");
  });
});
