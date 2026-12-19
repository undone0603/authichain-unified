import React from "react";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const signInWithOtp = vi.fn();
const signInWithOAuth = vi.fn();
vi.mock("@/utils/supabase/client", () => ({
  createClient: () => ({ auth: { signInWithOtp, signInWithOAuth } }),
}));

let params = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (key: string) => params.get(key),
  }),
}));

import LoginPage from "./page";

const ORIGIN = "http://localhost:3000";

describe("src/app/login/page.tsx Google sign-in", () => {
  beforeEach(() => {
    params = new URLSearchParams();
    signInWithOtp.mockReset();
    signInWithOAuth.mockReset();
    signInWithOtp.mockResolvedValue({ error: null });
    signInWithOAuth.mockResolvedValue({ error: null });
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { origin: ORIGIN },
    });
  });

  afterEach(() => {
    cleanup();
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  });

  it("keeps the magic-link form and shows Sign in with Google", () => {
    render(<LoginPage />);
    expect(
      screen.getByRole("button", { name: "Sign in with Google" })
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Access My QRONs" })
    ).toBeTruthy();
    expect(screen.getByPlaceholderText("your@email.com")).toBeTruthy();
    expect(screen.getByText("Sign in with Google").textContent).toBe(
      "Sign in with Google"
    );
  });

  it("starts Google OAuth with a validated next on the callback URL", async () => {
    params.set("next", "/founders");
    render(<LoginPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in with Google" })
    );
    await waitFor(() => {
      expect(signInWithOAuth).toHaveBeenCalledTimes(1);
    });
    expect(signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: {
        redirectTo: `${ORIGIN}/auth/callback?next=${encodeURIComponent("/founders")}`,
      },
    });
  });

  it.each([
    [null, "/"],
    ["https://evil.example", "/"],
    ["//evil.example", "/"],
    ["/\\evil.example", "/"],
    ["javascript:alert(1)", "/"],
    ["founders", "/"],
  ])("uses a same-origin relative next when next=%j", async (raw, expected) => {
    if (raw !== null) params.set("next", raw);
    render(<LoginPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in with Google" })
    );
    await waitFor(() => {
      expect(signInWithOAuth).toHaveBeenCalledTimes(1);
    });
    expect(signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: {
        redirectTo: `${ORIGIN}/auth/callback?next=${encodeURIComponent(expected)}`,
      },
    });
  });

  it("shows a plain error when Google OAuth fails to start", async () => {
    signInWithOAuth.mockResolvedValue({
      error: { message: "provider not enabled" },
    });
    render(<LoginPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in with Google" })
    );
    expect(await screen.findByText("provider not enabled")).toBeTruthy();
  });

  it("shows a plain error when Google OAuth throws", async () => {
    signInWithOAuth.mockRejectedValue(new Error("network"));
    render(<LoginPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in with Google" })
    );
    expect(await screen.findByText("Google sign-in failed.")).toBeTruthy();
  });

  it("keeps magic-link sign-in and puts a validated next on the email redirect", async () => {
    params.set("next", "https://evil.example");
    render(<LoginPage />);
    fireEvent.change(screen.getByPlaceholderText("your@email.com"), {
      target: { value: "user@example.com" },
    });
    fireEvent.submit(
      screen.getByRole("button", { name: "Access My QRONs" }).closest("form")!
    );
    await waitFor(() => {
      expect(signInWithOtp).toHaveBeenCalledTimes(1);
    });
    const arg = signInWithOtp.mock.calls[0][0];
    expect(arg.email).toBe("user@example.com");
    const redirect = new URL(arg.options.emailRedirectTo);
    expect(redirect.origin).toBe(ORIGIN);
    expect(redirect.pathname).toBe("/auth/callback");
    expect(redirect.searchParams.get("next")).toBe("/");
  });
});
