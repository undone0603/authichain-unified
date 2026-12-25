import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type QueryCall = {
  table: string;
  equals: Array<[string, unknown]>;
  in: Array<[string, unknown[]]>;
};

type QueryResult = {
  data: unknown[];
  count: number;
  error: null;
};

const queryLog = vi.hoisted(() => {
  class FakeQuery implements PromiseLike<QueryResult> {
    constructor(private readonly call: QueryCall) {}

    select(): this {
      return this;
    }

    eq(column: string, value: unknown): this {
      this.call.equals.push([column, value]);
      return this;
    }

    gte(): this {
      return this;
    }

    in(column: string, values: unknown[]): this {
      this.call.in.push([column, values]);
      return this;
    }

    order(): this {
      return this;
    }

    range(): this {
      return this;
    }

    limit(): this {
      return this;
    }

    maybeSingle(): this {
      return this;
    }

    then<TResult1 = QueryResult, TResult2 = never>(
      onfulfilled?: ((value: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): PromiseLike<TResult1 | TResult2> {
      return Promise.resolve({
        data: [],
        count: 0,
        error: null,
      }).then(onfulfilled, onrejected);
    }
  }

  return {
    calls: [] as QueryCall[],
    FakeQuery,
  };
});

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) => {
      const call: QueryCall = { table, equals: [], in: [] };
      queryLog.calls.push(call);
      return new queryLog.FakeQuery(call);
    },
  }),
}));

import { GET as getQronEvents } from "./qron/events/route";
import { GET as getStrainchainEvents } from "./strainchain/events/route";
import { GET as getQronStats } from "./qron/stats/route";
import { GET as getStrainchainStats } from "./strainchain/stats/route";

function resetCalls(): void {
  queryLog.calls.length = 0;
}

function productEventCalls(): QueryCall[] {
  return queryLog.calls.filter(call => call.table === "product_events");
}

function expectPublishedVerified(call: QueryCall): void {
  expect(call.equals).toContainEqual(["publication_status", "published"]);
  expect(call.equals).toContainEqual(["verified", true]);
  expect(call.equals).not.toContainEqual(["verified", false]);
}

describe("public provenance publication boundary", () => {
  afterEach(() => {
    resetCalls();
    vi.unstubAllEnvs();
  });

  it("Qron events ignores a request to include unverified records", async () => {
    const response = await getQronEvents(
      new NextRequest("https://authichain.com/api/qron/events?verified=false"),
    );

    expect(response.status).toBe(200);
    const calls = productEventCalls();
    expect(calls).toHaveLength(1);
    expectPublishedVerified(calls[0]);
  });

  it("StrainChain events exposes only published verified event types", async () => {
    const response = await getStrainchainEvents(
      new NextRequest("https://authichain.com/api/strainchain/events?verified=false"),
    );

    expect(response.status).toBe(200);
    const calls = productEventCalls();
    expect(calls).toHaveLength(1);
    expectPublishedVerified(calls[0]);
    expect(calls[0].in).toContainEqual([
      "event_type",
      expect.arrayContaining(["cultivated", "harvested", "lab_tested"]),
    ]);
  });

  it("Qron aggregate statistics count only published verified events", async () => {
    const response = await getQronStats();

    expect(response.status).toBe(200);
    const calls = productEventCalls();
    expect(calls).toHaveLength(1);
    expectPublishedVerified(calls[0]);
  });

  it("StrainChain aggregate statistics count only published verified events", async () => {
    const response = await getStrainchainStats();

    expect(response.status).toBe(200);
    const calls = productEventCalls();
    expect(calls.length).toBeGreaterThan(1);
    for (const call of calls) expectPublishedVerified(call);
  });
});
