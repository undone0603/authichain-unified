import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  insert: vi.fn(),
}));

vi.mock("../../../lib/supabase-admin", () => ({
  getSupabaseAdmin: () => ({
    from: () => ({ insert: state.insert }),
  }),
}));

import { POST } from "./route";

function post(body: Record<string, unknown>) {
  return POST(
    new NextRequest("https://authichain.com/api/growth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

const base = {
  sku: "starter",
  loop: "loop_03_qron_starter",
  founder: false,
  occurred_at: "2026-12-19T10:00:00.000Z",
};

describe("/api/growth public telemetry boundary", () => {
  beforeEach(() => {
    state.insert.mockReset();
    state.insert.mockResolvedValue({ error: null });
  });

  it.each([
    ["purchase_starter_succeeded", "starter", "loop_03_qron_starter"],
    ["purchase_dpp_succeeded", "dpp_readiness", "loop_02_dpp_check"],
    ["purchase_passport_succeeded", "strainchain_passport", "loop_01_passport_scan"],
  ])("rejects public purchase event %s", async (event, sku, loop) => {
    const response = await post({ ...base, event, sku, loop });
    expect(response.status).toBe(400);
    expect(state.insert).not.toHaveBeenCalled();
  });

  it("rejects client-supplied founder attribution", async () => {
    const response = await post({ ...base, event: "generate_view", founder: true });
    expect(response.status).toBe(400);
    expect(state.insert).not.toHaveBeenCalled();
  });

  it("records valid non-purchase telemetry with founder=false", async () => {
    const response = await post({ ...base, event: "generate_view" });
    expect(response.status).toBe(201);
    expect(state.insert).toHaveBeenCalledOnce();
    expect(state.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "generate_view",
        loop: "loop_03_qron_starter",
        sku: "starter",
        founder: false,
      }),
    );
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      event: "generate_view",
      founder: false,
    });
  });
});
