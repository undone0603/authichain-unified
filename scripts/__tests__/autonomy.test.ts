import { describe, expect, it } from "vitest";
import {
  flatten,
  listWorkflowFiles,
  loadManifest,
  operatorHold,
  planReconcile,
  validateManifest,
} from "../autonomy/reconcile.mjs";
import {
  evaluate,
  outreachSenders,
} from "../autonomy/deliverability-breaker.mjs";
import {
  MAX_WINDOW_DAYS,
  launchMode,
  validateLaunchMode,
} from "../autonomy/launch-mode.mjs";
import {
  blindReason,
  decideIssueAction,
  evaluateWorkflows,
  isCallOnly,
  isQueuedCancellation,
  pickLatestCompletedRun,
  runProbes,
  monitorFulfilment,
  renderReport,
  signature,
} from "../autonomy/ops-pulse.mjs";

const mini = () => ({
  workflow_governance: {
    defaults: {
      ship: {
        owner: "Engineering",
        evidence: "required checks",
        permitted_action: "deploy",
        approval_boundary: "protected changes",
        failure_behavior: "fail closed",
        rollback: "revert",
        cost_cap: "zero",
        success_metric: "green checks",
      },
      growth: {
        owner: "Growth",
        evidence: "campaign telemetry",
        permitted_action: "prepare content",
        approval_boundary: "external sends",
        failure_behavior: "fail closed",
        rollback: "disable workflow",
        cost_cap: "zero",
        success_metric: "qualified traffic",
      },
      manual: {
        owner: "Owner",
        evidence: "manual run request",
        permitted_action: "manual tool",
        approval_boundary: "owner runs it",
        failure_behavior: "stop",
        rollback: "manual remediation",
        cost_cap: "owner approved",
        success_metric: "completed request",
      },
    },
    overrides: {},
  },
  lanes: {
    ship: { managed: true, workflows: { "ci.yml": "on" } },
    growth: { managed: true, workflows: { "a.yml": "on", "b.yml": "off" } },
    manual: { managed: false, workflows: { "m.yml": "manual" } },
  },
  cold_outreach: {
    enabled: false,
    max_new_prospects_per_day: 10,
    segments: ["qron"],
    breaker: {
      window_days: 7,
      max_bounce_rate: 0.05,
      max_complaints: 0,
      min_sample: 10,
    },
  },
});

describe("autonomy manifest", () => {
  it("the real manifest classifies every workflow file exactly once", () => {
    expect(validateManifest(loadManifest(), listWorkflowFiles())).toEqual([]);
  });

  it("has cold outreach off again (2026-11-09), a cap, and a strict breaker", () => {
    const co = loadManifest().cold_outreach;
    expect(co.enabled).toBe(false);
    expect(co.max_new_prospects_per_day).toBeLessThanOrEqual(10);
    expect(co.breaker.max_bounce_rate).toBeLessThanOrEqual(0.03);
    expect(co.breaker.max_complaints).toBe(0);
  });

  it("flags unclassified, duplicate, stale and invalid entries", () => {
    const m = mini();
    (m.lanes.growth.workflows as Record<string, string>)["ci.yml"] = "on";
    (m.lanes.manual.workflows as Record<string, string>)["x.yml"] = "on";
    const errs = validateManifest(m, [
      "ci.yml",
      "a.yml",
      "b.yml",
      "m.yml",
      "new.yml",
    ]);
    expect(errs.join("\n")).toMatch(/ci.yml is listed in both/);
    expect(errs.join("\n")).toMatch(/new.yml exists .* not classified/);
    expect(errs.join("\n")).toMatch(/x.yml is in .* no such workflow file/);
    expect(errs.join("\n")).toMatch(/x.yml: lane "manual" is unmanaged/);
  });

  it("rejects an outreach cap above 50", () => {
    const m = mini();
    m.cold_outreach.max_new_prospects_per_day = 500;
    expect(
      validateManifest(m, ["ci.yml", "a.yml", "b.yml", "m.yml"]).join()
    ).toMatch(/0-50/);
  });

  it("requires complete governance defaults and overrides", () => {
    const m = mini();
    delete (m.workflow_governance.defaults as Record<string, unknown>).growth;
    m.workflow_governance.overrides["missing.yml"] = {};
    m.workflow_governance.overrides["a.yml"] = {};
    const errors = validateManifest(m, [
      "ci.yml",
      "a.yml",
      "b.yml",
      "m.yml",
    ]).join("\n");
    expect(errors).toMatch(/defaults\.growth is required/);
    expect(errors).toMatch(/overrides\.missing\.yml has no matching workflow/);
    expect(errors).toMatch(
      /overrides\.a\.yml\.owner must be a non-empty string/
    );
  });
});

describe("launch mode", () => {
  const NOW = new Date("2026-09-27T12:00:00Z");
  const withLaunch = (launch_mode: Record<string, unknown>) => ({
    ...mini(),
    launch_mode,
  });

  it("is active until the end of its expiry day, with its own cap", () => {
    const m = withLaunch({
      enabled: true,
      expires: "2026-10-31",
      cold_outreach_cap: 25,
    });
    expect(launchMode(m, NOW)).toEqual({
      active: true,
      expires: "2026-10-31",
      daysLeft: 35,
      coldOutreachCap: 25,
    });
    expect(launchMode(m, new Date("2026-10-31T23:00:00Z")).active).toBe(true);
  });

  it("tightens back on its own after expiry", () => {
    const m = withLaunch({
      enabled: true,
      expires: "2026-10-31",
      cold_outreach_cap: 25,
    });
    const after = launchMode(m, new Date("2026-11-01T00:00:01Z"));
    expect(after.active).toBe(false);
    expect(after.coldOutreachCap).toBe(10);
  });

  it("is inactive when absent, disabled or malformed", () => {
    expect(launchMode(mini(), NOW).active).toBe(false);
    expect(
      launchMode(withLaunch({ enabled: false, expires: "2026-10-31" }), NOW)
        .active
    ).toBe(false);
    expect(
      launchMode(withLaunch({ enabled: true, expires: "soon" }), NOW).active
    ).toBe(false);
    expect(
      launchMode(withLaunch({ enabled: "yes", expires: "2026-10-31" }), NOW)
        .active
    ).toBe(false);
  });

  it("falls back to the normal cap when no launch cap is set", () => {
    expect(
      launchMode(withLaunch({ enabled: true, expires: "2026-10-31" }), NOW)
        .coldOutreachCap
    ).toBe(10);
  });

  it(`rejects a window over ${MAX_WINDOW_DAYS} days, a bad date and a cap over 50`, () => {
    expect(
      validateLaunchMode(
        withLaunch({ enabled: true, expires: "2027-06-01" }),
        NOW
      ).join()
    ).toMatch(/within 90 days/);
    expect(
      validateLaunchMode(
        withLaunch({ enabled: true, expires: "31/10/2026" }),
        NOW
      ).join()
    ).toMatch(/YYYY-MM-DD/);
    expect(
      validateLaunchMode(
        withLaunch({
          enabled: true,
          expires: "2026-10-31",
          cold_outreach_cap: 500,
        }),
        NOW
      ).join()
    ).toMatch(/0-50/);
    expect(
      validateLaunchMode(
        withLaunch({ enabled: false, expires: "2027-06-01" }),
        NOW
      )
    ).toEqual([]);
    expect(validateLaunchMode(mini(), NOW)).toEqual([]);
  });

  it("the real manifest's launch window is within bounds", () => {
    expect(loadManifest().launch_mode.enabled).toBe(false);
    expect(validateLaunchMode(loadManifest())).toEqual([]);
  });

  it("holds the 2026-10-08 manual disables and still classifies every file", () => {
    const manifest = loadManifest();
    // The 2026-10-08 disables must stay held. The 2026-11-18 staged restart
    // holds more on top of them; releasing those is a manifest edit.
    expect([...(manifest.operator_hold?.workflows ?? [])].sort()).toEqual(expect.arrayContaining([
      "b2b-outreach.yml",
      "content-publish.yml",
      "deploy-authichain-edge-router.yml",
      "deploy-qron-space.yml",
      "gov-mint.yml",
      "marketing-autonomous.yml",
      "pipeline-tick.yml",
    ]));
    expect(validateManifest(manifest, listWorkflowFiles())).toEqual([]);
  });

  it("keeps held workflows off while the audited autonomy reconciler is on", () => {
    const desired = new Map(
      flatten(loadManifest()).map(r => [r.file, r.desired])
    );
    expect(desired.get("autonomy-reconcile.yml")).toBe("on");
    for (const f of [
      "content-routine-pr.yml",
      "b2b-outreach.yml",
      "content-publish.yml",
      "gov-mint.yml",
      "marketing-autonomous.yml",
      "pipeline-tick.yml",
    ]) {
      expect([f, desired.get(f)]).toEqual([f, "off"]);
    }
  });
});

describe("planReconcile", () => {
  const remote = [
    { id: 1, path: ".github/workflows/ci.yml", state: "active" },
    { id: 2, path: ".github/workflows/a.yml", state: "disabled_manually" },
    { id: 3, path: ".github/workflows/b.yml", state: "active" },
    { id: 4, path: ".github/workflows/m.yml", state: "disabled_manually" },
    { id: 5, path: ".github/workflows/ghost.yml", state: "active" },
  ];

  it("enables desired-on, disables desired-off, never touches manual", () => {
    const { changes, unknownRemote } = planReconcile(mini(), remote);
    expect(changes).toEqual([
      {
        file: "a.yml",
        id: 2,
        lane: "growth",
        from: "disabled_manually",
        to: "enable",
      },
      { file: "b.yml", id: 3, lane: "growth", from: "active", to: "disable" },
    ]);
    expect(unknownRemote).toEqual(["ghost.yml"]);
  });

  it("does not re-enable a workflow on the operator hold", () => {
    const manifest = { ...mini(), operator_hold: { workflows: ["a.yml"] } };
    const held = remote.map(w =>
      w.id === 3 ? { ...w, state: "disabled_manually" } : w
    );
    expect(planReconcile(manifest, held).changes).toEqual([]);
  });

  it("is a no-op when GitHub already matches", () => {
    const synced = remote.map(w =>
      w.id === 2
        ? { ...w, state: "active" }
        : w.id === 3
          ? { ...w, state: "disabled_manually" }
          : w
    );
    expect(planReconcile(mini(), synced).changes).toEqual([]);
  });
});

describe("deliverability breaker", () => {
  const cfg = mini().cold_outreach.breaker;
  const now = Date.parse("2026-09-23T12:00:00Z");
  const mk = (
    n: number,
    ev: string,
    daysAgo = 1,
    from = "hello@authichain.com"
  ) =>
    Array.from({ length: n }, () => ({
      created_at: new Date(now - daysAgo * 86_400_000).toISOString(),
      last_event: ev,
      from,
    }));

  it("stays clear under the bounce limit", () => {
    const v = evaluate([...mk(19, "delivered"), ...mk(1, "bounced")], cfg, {
      now,
    });
    expect(v.tripped).toBe(false);
    expect(v.stats.bounce_rate).toBe(0.05);
  });

  it("trips above the bounce limit", () => {
    expect(
      evaluate([...mk(18, "delivered"), ...mk(2, "bounced")], cfg, { now })
        .tripped
    ).toBe(true);
  });

  it("trips on any spam complaint regardless of sample size", () => {
    const v = evaluate([...mk(2, "delivered"), ...mk(1, "complained")], cfg, {
      now,
    });
    expect(v.tripped).toBe(true);
    expect(v.reason).toMatch(/complaint/);
  });

  it("does not trip on a tiny sample below min_sample", () => {
    expect(
      evaluate([...mk(3, "delivered"), ...mk(2, "bounced")], cfg, { now })
        .tripped
    ).toBe(false);
  });

  it("ignores sends outside the window and from other senders", () => {
    const v = evaluate(
      [
        ...mk(20, "bounced", 30),
        ...mk(20, "bounced", 1, "receipts@stripe.com"),
        ...mk(12, "delivered"),
      ],
      cfg,
      {
        now,
        senders: ["authichain.com"],
      }
    );
    expect(v.stats.sent).toBe(12);
    expect(v.tripped).toBe(false);
  });

  it("counts each Resend email id once when both keys return it", () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      id: `em_${i}`,
      created_at: new Date(now - 86_400_000).toISOString(),
      last_event: i === 0 ? "bounced" : "delivered",
      from: "hello@authichain.com",
    }));
    const v = evaluate([...rows, ...rows], cfg, { now });
    expect(v.stats.sent).toBe(10);
    expect(v.stats.bounces).toBe(1);
  });

  it("uses OUTREACH_SENDERS, else the per-segment outreach from-addresses", () => {
    expect(
      outreachSenders({
        OUTREACH_SENDERS: " a@x.test , ",
        OUTREACH_FROM_QRON: "q@x.test",
      })
    ).toEqual(["a@x.test"]);
    expect(
      outreachSenders({
        OUTREACH_FROM_GOVCHAIN: "g@x.test",
        OUTREACH_FROM_STRAINCHAIN: "",
        OUTREACH_FROM_QRON: "q@x.test",
      })
    ).toEqual(["g@x.test", "q@x.test"]);
    expect(outreachSenders({})).toEqual([]);
  });
});

describe("ops pulse", () => {
  const rows = flatten(mini());
  const remote = [
    { id: 2, path: ".github/workflows/a.yml", state: "active" },
    { id: 3, path: ".github/workflows/b.yml", state: "disabled_manually" },
  ];

  it("reports failing and wrongly-disabled loops, ignores ship lane and off loops", () => {
    const runs = new Map([
      ["a.yml", { conclusion: "failure", html_url: "u", created_at: "" }],
      ["ci.yml", { conclusion: "failure", html_url: "u", created_at: "" }],
    ]);
    expect(
      evaluateWorkflows(rows, remote, runs).map(p => `${p.file}:${p.kind}`)
    ).toEqual(["a.yml:failing"]);
    const disabled = [
      { id: 2, path: ".github/workflows/a.yml", state: "disabled_manually" },
    ];
    expect(
      evaluateWorkflows(rows, disabled, new Map()).map(p => p.kind)
    ).toEqual(["disabled"]);
    expect(
      evaluateWorkflows(
        rows,
        disabled,
        new Map(),
        new Set(),
        new Set(["a.yml"])
      )
    ).toEqual([]);
    expect(operatorHold({ operator_hold: { workflows: ["a.yml"] } })).toEqual(
      new Set(["a.yml"])
    );
  });

  it("keeps the newest completed run on main when the branch query is stale", () => {
    const picked = pickLatestCompletedRun([
      {
        head_branch: "feat",
        conclusion: "failure",
        created_at: "2026-10-05T00:00:00Z",
        html_url: "pr",
      },
      {
        head_branch: "main",
        conclusion: "success",
        created_at: "2026-10-04T15:59:22Z",
        html_url: "new",
      },
      {
        head_branch: "main",
        conclusion: "failure",
        created_at: "2026-09-01T13:20:33Z",
        html_url: "old",
      },
    ]);
    expect(picked.html_url).toBe("new");
    expect(picked.conclusion).toBe("success");
    expect(pickLatestCompletedRun([])).toBeNull();
  });

  it("does not page when the only jobs were cancelled before they started", () => {
    const runs = new Map([
      [
        "a.yml",
        {
          conclusion: "failure",
          html_url: "u",
          created_at: "",
          queued_cancellation: true,
        },
      ],
    ]);
    expect(evaluateWorkflows(rows, remote, runs)).toEqual([]);
    expect(
      isQueuedCancellation([
        { conclusion: "cancelled", steps: [] },
        { conclusion: "cancelled" },
      ])
    ).toBe(true);
    expect(
      isQueuedCancellation([{ conclusion: "failure", steps: [{ name: "x" }] }])
    ).toBe(false);
    expect(isQueuedCancellation([])).toBe(false);
  });

  it("skips a queued cancellation and keeps the older real run", () => {
    const picked = pickLatestCompletedRun(
      [
        {
          id: 2,
          head_branch: "main",
          conclusion: "failure",
          created_at: "2026-10-06T00:00:00Z",
          html_url: "cancelled",
        },
        {
          id: 1,
          head_branch: "main",
          conclusion: "success",
          created_at: "2026-10-05T00:00:00Z",
          html_url: "ok",
        },
      ],
      "main",
      run => run.id === 2
    );
    expect(picked?.html_url).toBe("ok");
  });

  it("alerts when an enabled scheduled workflow has no run or an overdue run", () => {
    const scheduledRows = [
      { file: "daily.yml", lane: "health", managed: true, desired: "on" },
      { file: "weekly.yml", lane: "health", managed: true, desired: "on" },
      {
        file: "manual-masked.yml",
        lane: "health",
        managed: true,
        desired: "on",
      },
      {
        file: "unregistered.yml",
        lane: "health",
        managed: true,
        desired: "on",
      },
    ];
    const scheduledRemote = [
      { id: 1, path: ".github/workflows/daily.yml", state: "active" },
      { id: 2, path: ".github/workflows/weekly.yml", state: "active" },
      { id: 3, path: ".github/workflows/manual-masked.yml", state: "active" },
    ];
    const schedules = new Map([
      ["daily.yml", ["0 6 * * *"]],
      ["weekly.yml", ["0 9 * * 5"]],
      ["manual-masked.yml", ["0 8 * * *"]],
      ["unregistered.yml", ["0 8 * * *"]],
    ]);
    const now = Date.parse("2026-10-03T12:00:00Z");
    const runs = new Map([
      [
        "weekly.yml",
        {
          conclusion: "success",
          created_at: "2026-09-01T09:00:00Z",
          html_url: "weekly-run",
        },
      ],
      [
        "manual-masked.yml",
        {
          latest: {
            conclusion: "success",
            created_at: "2026-10-03T11:00:00Z",
            html_url: "manual-run",
          },
          scheduled: {
            conclusion: "success",
            created_at: "2026-09-01T08:00:00Z",
            html_url: "old-cron-run",
          },
        },
      ],
    ]);

    expect(
      evaluateWorkflows(
        scheduledRows,
        scheduledRemote,
        runs,
        new Set(),
        schedules,
        now
      ).map(problem => `${problem.file}:${problem.kind}`)
    ).toEqual([
      "daily.yml:no_scheduled_run",
      "weekly.yml:stale",
      "manual-masked.yml:stale",
      "unregistered.yml:unregistered",
    ]);
  });

  it("uses the shortest configured schedule and parses quoted cron entries", () => {
    expect(
      scheduledCrons(
        "on:\n  schedule:\n    - cron: \"0 */6 * * *\"\n    - cron: '0 9 * * 1'\n"
      )
    ).toEqual(["0 */6 * * *", "0 9 * * 1"]);
    expect(staleAfterMs("0 */6 * * *")).toBe(14 * 60 * 60_000);
    expect(staleAfterMs("invalid")).toBeNull();
  });

  it("reports scheduled-run failures and scheduled history lookup errors", () => {
    const scheduledRows = [
      { file: "failed.yml", lane: "health", managed: true, desired: "on" },
      { file: "unavailable.yml", lane: "health", managed: true, desired: "on" },
    ];
    const scheduledRemote = scheduledRows.map(row => ({
      id: row.file,
      path: `.github/workflows/${row.file}`,
      state: "active",
    }));
    const schedules = new Map(
      scheduledRows.map(row => [row.file, ["0 6 * * *"]])
    );
    const runs = new Map([
      [
        "failed.yml",
        {
          latest: {
            conclusion: "success",
            created_at: "2026-10-03T11:00:00Z",
          },
          scheduled: {
            conclusion: "failure",
            created_at: "2026-10-03T06:00:00Z",
            html_url: "failed-schedule",
          },
        },
      ],
      ["unavailable.yml", { scheduledError: "GitHub API unavailable" }],
    ]);

    expect(
      evaluateWorkflows(
        scheduledRows,
        scheduledRemote,
        runs,
        new Set(),
        schedules,
        Date.parse("2026-10-03T12:00:00Z")
      ).map(problem => `${problem.file}:${problem.kind}`)
    ).toEqual([
      "failed.yml:scheduled_failing",
      "unavailable.yml:run_lookup_failed",
    ]);
  });

  it("queries scheduled workflow history separately from manual runs", async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        requests.push(url);
        const scheduled = url.includes("event=schedule");
        return {
          ok: true,
          status: 200,
          json: async () => ({
            workflow_runs: [
              {
                conclusion: "success",
                created_at: scheduled
                  ? "2026-09-01T08:00:00Z"
                  : "2026-10-03T11:00:00Z",
                html_url: scheduled ? "cron-run" : "manual-run",
              },
            ],
          }),
        };
      })
    );

    try {
      const runs = await latestRunsFor(
        "owner/repo",
        "token",
        ["workflow.yml"],
        new Set(["workflow.yml"])
      );
      const record = runs.get("workflow.yml");

      expect(requests).toHaveLength(2);
      expect(requests.some(url => url.includes("event=schedule"))).toBe(true);
      expect(record.latest.html_url).toBe("manual-run");
      expect(record.scheduled.html_url).toBe("cron-run");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("skips the stale run history of reusable (workflow_call-only) loops", () => {
    const runs = new Map([
      ["a.yml", { conclusion: "failure", html_url: "u", created_at: "" }],
    ]);
    expect(evaluateWorkflows(rows, remote, runs, new Set(["a.yml"]))).toEqual(
      []
    );
    expect(
      isCallOnly(
        "name: x\non:\n  workflow_call:\n    inputs:\n      a:\n        type: string\njobs:\n  j: {}\n"
      )
    ).toBe(true);
    expect(
      isCallOnly("on:\n  workflow_dispatch:\n  workflow_call:\njobs: {}\n")
    ).toBe(false);
    expect(isCallOnly('on:\n  schedule:\n    - cron: "0 6 * * *"\n')).toBe(
      false
    );
  });

  it("alerts when fulfilment read credentials are absent instead of silently skipping", async () => {
    const f = await monitorFulfilment({
      stripeKey: "",
      supabaseUrl: "https://example.test",
      supabaseKey: "read-only-key",
    });
    expect(f).toEqual({
      checked: 0,
      entitlementGranted: 0,
      pending: 0,
      problems: [],
      monitoring: [{ name: "fulfilment", kind: "credentials_missing" }],
    });
    const report = { at: "t", probes: [], workflows: [], ...f };
    expect(signature(report)).toBe("monitor:fulfilment:credentials_missing");
    expect(decideIssueAction(null, report).action).toBe("create");
    expect(renderReport(report)).toContain(
      "required read credentials are missing"
    );
  });

  it("redacts monitoring read failures and only clears alert after a successful read", async () => {
    const config = {
      stripeKey: "stripe-read-key",
      supabaseUrl: "https://example.test",
      supabaseKey: "supabase-read-key",
    };
    const failed = await monitorFulfilment({
      ...config,
      check: async () => {
        throw new Error("secret-token customer@example.test");
      },
    });
    const redReport = { at: "t", probes: [], workflows: [], ...failed };
    expect(signature(redReport)).toBe("monitor:fulfilment:read_failed");
    expect(renderReport(redReport)).toContain("Stripe/Supabase read failed");
    expect(renderReport(redReport)).not.toContain("secret-token");
    expect(renderReport(redReport)).not.toContain("customer@example.test");
    const ok = await monitorFulfilment({
      ...config,
      check: async () => ({ checked: 0, problems: [] }),
    });
    expect(ok.monitoring).toEqual([]);
    const greenReport = { at: "t", probes: [], workflows: [], ...ok };
    expect(signature(greenReport)).toBe("");
    expect(
      decideIssueAction(
        { number: 1, body: renderReport(redReport) },
        greenReport
      ).action
    ).toBe("close");
  });

  it("pages a silent bot fleet through the same ops-alert issue", () => {
    const report = {
      at: "t",
      probes: [],
      workflows: [],
      fleet: [
        {
          bot: "ai-adapt-research",
          kind: "silent",
          detail: "no ops_bot_log run in the last 36h",
        },
      ],
    };
    expect(signature(report)).toBe("fleet:ai-adapt-research:silent");
    expect(decideIssueAction(null, report).action).toBe("create");
    expect(renderReport(report)).toContain("#### Bot fleet");
    expect(renderReport(report)).toContain("`ai-adapt-research` (silent)");
    expect(signature({ ...report, fleet: [] })).toBe("");
  });

  const red = {
    at: "t",
    probes: [{ name: "site", url: "u", expect: [200], ok: false, status: 502 }],
    workflows: [],
  };
  const green = {
    at: "t",
    probes: [{ name: "site", url: "u", expect: [200], ok: true, status: 200 }],
    workflows: [],
  };

  it("creates one issue when red, stays quiet when unchanged, updates when changed, closes when green", () => {
    const created = decideIssueAction(null, red);
    expect(created.action).toBe("create");
    expect(
      decideIssueAction({ number: 1, body: created.body }, red).action
    ).toBe("none");
    const redder = {
      ...red,
      workflows: [
        { file: "a.yml", lane: "growth", kind: "failing", detail: "x" },
      ],
    };
    expect(
      decideIssueAction({ number: 1, body: created.body }, redder).action
    ).toBe("update");
    expect(
      decideIssueAction({ number: 1, body: created.body }, green).action
    ).toBe("close");
    expect(decideIssueAction(null, green).action).toBe("none");
    expect(signature(green)).toBe("");
  });

  it("retries a failed probe once before calling it red", async () => {
    let calls = 0;
    const flaky = async () =>
      ({ status: ++calls === 1 ? 503 : 200 }) as Response;
    const [r] = await runProbes(
      [{ name: "x", url: "https://x", expect: [200] }],
      { fetchImpl: flaky, retryDelayMs: 1 }
    );
    expect(r.ok).toBe(true);
    expect(calls).toBe(2);
  });
});

describe("fulfilment watchdog", async () => {
  const { findUnfulfilled, checkFulfilment } =
    await import("../autonomy/revenue-watch.mjs");
  const { classifyPaidCheckout } =
    await import("../autonomy/revenue-watch.mjs");
  const now = Date.parse("2026-09-23T12:00:00Z");
  const s = (
    id: string,
    minsAgo: number,
    extra: Record<string, unknown> = {}
  ) => ({
    id,
    status: "complete",
    payment_status: "paid",
    amount_total: 29900,
    livemode: true,
    created: Math.floor((now - minsAgo * 60_000) / 1000),
    customer_details: { email: `${id}@buyer.com` },
    ...extra,
  });

  it("flags paid sessions with no successful webhook record, never fresh or founder ones", () => {
    const sessions = [
      s("cs_ok", 60),
      s("cs_missing", 60),
      s("cs_error", 60),
      s("cs_fresh", 5),
      s("cs_founder", 60, { customer_details: { email: "Me@Founder.com" } }),
      s("cs_unpaid", 60, { payment_status: "unpaid" }),
      s("cs_zero", 60, { amount_total: 0 }),
      s("cs_no_payment_required", 60, {
        payment_status: "no_payment_required",
      }),
      s("cs_demo", 60, { metadata: { is_demo: "true" } }),
      s("cs_smoke", 60, {
        customer_details: { email: "smoke+dpp@authichain.com" },
      }),
    ];
    const events = [
      {
        session_id: "cs_ok",
        event_type: "checkout.session.completed",
        status: "received",
      },
      {
        session_id: "cs_ok",
        event_type: "checkout.session.completed",
        status: "success",
      },
      {
        session_id: "cs_error",
        event_type: "checkout.session.completed",
        status: "error",
      },
    ];
    const out = findUnfulfilled(sessions, events, {
      now,
      founderEmails: ["me@founder.com", "@authichain.com"],
    });
    expect(
      out.map(
        (p: { session: string; reason: string }) => `${p.session}:${p.reason}`
      )
    ).toEqual([
      "cs_missing:no webhook record",
      "cs_error:webhook ran but did not succeed",
    ]);
  });

  it("never treats an expired-checkout receipt as paid-checkout delivery", () => {
    const sessions = [s("cs_expired_receipt", 60), s("cs_async_paid", 60)];
    const events = [
      {
        session_id: "cs_expired_receipt",
        event_type: "checkout.session.expired",
        status: "success",
      },
      {
        session_id: "cs_async_paid",
        event_type: "checkout.session.async_payment_succeeded",
        status: "success",
      },
    ];
    const out = findUnfulfilled(sessions, events, { now });
    expect(out).toEqual([
      {
        session: "cs_expired_receipt",
        reason: "no webhook record",
        paid_at: new Date(sessions[0].created * 1000).toISOString(),
        livemode: true,
      },
    ]);
  });

  it("does not accept a duplicate-only checkout receipt as successful delivery", () => {
    const sessions = [s("cs_duplicate_only", 60), s("cs_verified", 60)];
    const events = [
      {
        session_id: "cs_duplicate_only",
        event_type: "checkout.session.completed",
        status: "duplicate",
      },
      {
        session_id: "cs_verified",
        event_type: "checkout.session.completed",
        status: "success",
      },
    ];
    const out = findUnfulfilled(sessions, events, { now });
    expect(
      out.map(
        (p: { session: string; reason: string }) => `${p.session}:${p.reason}`
      )
    ).toEqual(["cs_duplicate_only:webhook ran but did not succeed"]);
  });

  it("requires a matching successful webhook receipt and durable grant marker", () => {
    const session = s("cs_verified", 60);
    const events = [
      {
        event_id: "evt_verified",
        event_type: "checkout.session.completed",
        session_id: session.id,
        livemode: true,
      },
    ];
    const successfulReceipt = [{ event_id: "evt_verified", status: "success" }];
    const grant = [{ last_grant_session_id: session.id }];
    expect(classifyPaidCheckout(session, [], [], [])).toMatchObject({
      status: "RECONCILIATION_REQUIRED",
      evidence: {
        payment: "PAYMENT_CONFIRMED",
        paymentReconciliation: "UNVERIFIED",
        settlement: "UNVERIFIED",
        entitlement: "UNVERIFIED",
        productAccess: "UNVERIFIED",
        fulfillment: "UNVERIFIED",
      },
    });
    expect(
      classifyPaidCheckout(session, events, successfulReceipt, grant)
    ).toMatchObject({
      status: "ENTITLEMENT_GRANTED",
      evidence: {
        payment: "PAYMENT_CONFIRMED",
        paymentReconciliation: "PAYMENT_RECONCILED",
        settlement: "UNVERIFIED",
        entitlement: "ENTITLEMENT_GRANTED",
        productAccess: "UNVERIFIED",
        fulfillment: "UNVERIFIED",
      },
    });
    expect(
      classifyPaidCheckout(session, events, successfulReceipt, [])
    ).toMatchObject({
      status: "RECONCILIATION_REQUIRED",
      evidence: {
        paymentReconciliation: "PAYMENT_RECONCILED",
        entitlement: "UNVERIFIED",
        productAccess: "UNVERIFIED",
        fulfillment: "UNVERIFIED",
      },
    });
    expect(classifyPaidCheckout(session, events, [], grant)).toMatchObject({
      status: "RECONCILIATION_REQUIRED",
    });
    expect(
      classifyPaidCheckout(
        session,
        [{ ...events[0], livemode: false }],
        successfulReceipt,
        grant
      )
    ).toMatchObject({
      status: "RECONCILIATION_REQUIRED",
      evidence: {
        paymentReconciliation: "UNVERIFIED",
        settlement: "UNVERIFIED",
        productAccess: "UNVERIFIED",
        fulfillment: "UNVERIFIED",
      },
    });
  });

  it("holds pending and unverifiable payment state instead of claiming fulfillment", () => {
    const pending = s("cs_pending", 60, { payment_status: "unpaid" });
    expect(classifyPaidCheckout(pending, [], [], [])).toMatchObject({
      status: "PAYMENT_PENDING",
    });
    expect(
      classifyPaidCheckout(
        { ...s("cs_unknown_livemode", 60), livemode: undefined },
        [],
        [],
        []
      )
    ).toMatchObject({ status: "RECONCILIATION_REQUIRED" });
  });

  it("holds processing and duplicate-only deliveries for reconciliation", () => {
    const session = s("cs_held", 60);
    const events = [
      {
        event_id: "evt_held",
        event_type: "checkout.session.completed",
        session_id: session.id,
        livemode: true,
      },
    ];
    for (const status of [
      "processing",
      "received",
      "duplicate",
      "reconciliation_required",
    ]) {
      expect(
        classifyPaidCheckout(
          session,
          events,
          [{ event_id: "evt_held", status }],
          []
        )
      ).toMatchObject({ status: "RECONCILIATION_REQUIRED" });
    }
  });

  it("verifies the paid event and entitlement by stable Stripe identifiers", async () => {
    const session = s("cs_confirmed", 60);
    const urls: string[] = [];
    const result = await checkFulfilment({
      stripeKey: "test-only",
      supabaseUrl: "https://example.test",
      supabaseKey: "test-only",
      fetchImpl: async (url: string) => {
        urls.push(url);
        if (url.includes("/v1/checkout/sessions?")) {
          return {
            ok: true,
            json: async () => ({ data: [session], has_more: false }),
          };
        }
        if (url.includes("/v1/events?")) {
          const type = new URL(url).searchParams.get("types[]");
          return {
            ok: true,
            json: async () => ({
              data:
                type === "checkout.session.completed"
                  ? [
                      {
                        id: "evt_confirmed",
                        type,
                        livemode: true,
                        data: { object: { id: session.id } },
                      },
                    ]
                  : [],
              has_more: false,
            }),
          };
        }
        if (url.includes("/rest/v1/stripe_events?")) {
          expect(new URL(url).searchParams.get("event_id")).toBe(
            "in.(evt_confirmed)"
          );
          return {
            ok: true,
            json: async () => [
              { event_id: "evt_confirmed", status: "success" },
            ],
          };
        }
        if (url.includes("/rest/v1/profiles?")) {
          expect(new URL(url).searchParams.get("last_grant_session_id")).toBe(
            `in.(${session.id})`
          );
          return {
            ok: true,
            json: async () => [{ last_grant_session_id: session.id }],
          };
        }
        throw new Error("unexpected URL");
      },
    });
    expect(result).toMatchObject({
      checked: 1,
      entitlementGranted: 1,
      problems: [],
      orders: [
        {
          status: "ENTITLEMENT_GRANTED",
          session: session.id,
          evidence: {
            settlement: "UNVERIFIED",
            productAccess: "UNVERIFIED",
            fulfillment: "UNVERIFIED",
          },
        },
      ],
    });
    expect(urls.filter(url => url.includes("/v1/events?"))).toHaveLength(2);
  });

  it("does not mistake test-mode paid checkouts for live webhook failures", async () => {
    const sessions = [
      s("cs_test_mode", 60, { livemode: false }),
      s("cs_live_mode", 60, { livemode: true }),
    ];
    expect(
      findUnfulfilled(sessions, [], { now }).map(
        (p: { session: string }) => p.session
      )
    ).toEqual(["cs_live_mode"]);

    const result = await checkFulfilment({
      stripeKey: "test-only",
      supabaseUrl: "https://example.test",
      supabaseKey: "test-only",
      fetchImpl: async (url: string) => {
        if (url.includes("/v1/checkout/sessions?"))
          return {
            ok: true,
            json: async () => ({ data: sessions, has_more: false }),
          };
        if (url.includes("/v1/events?"))
          return {
            ok: true,
            json: async () => ({ data: [], has_more: false }),
          };
        if (
          url.includes("/rest/v1/stripe_events?") ||
          url.includes("/rest/v1/profiles?")
        )
          return { ok: true, json: async () => [] };
        throw new Error("unexpected URL");
      },
    });
    expect(result.checked).toBe(1);
    expect(result.problems.map((p: { session: string }) => p.session)).toEqual([
      "cs_live_mode",
    ]);
  });

  it("does not treat an allowlisted owner self-test as an unfulfilled sale", () => {
    const out = findUnfulfilled(
      [
        s("cs_owner_test", 60, {
          amount_total: 1000,
          payment_intent: "pi_3UHcQfGqTruSqV8T18dYFwd3",
          customer_details: { email: "buyer@example.com" },
        }),
        s("cs_flagged", 60, {
          amount_total: 2900,
          metadata: { test_payment: "owner" },
          customer_details: { email: "buyer@example.com" },
        }),
        s("cs_real", 60, { amount_total: 2900 }),
      ],
      [],
      { now }
    );
    expect(out.map((p: { session: string }) => p.session)).toEqual(["cs_real"]);
  });

  it("excludes free completed checkouts without hiding unknown-amount payments", () => {
    const out = findUnfulfilled(
      [
        s("cs_chargeable", 60, { amount_total: 2900 }),
        s("cs_free", 60, { amount_total: 0 }),
        s("cs_no_payment", 60, { payment_status: "no_payment_required" }),
        s("cs_unknown", 60, { amount_total: null }),
      ],
      [],
      { now }
    );
    expect(out.map((p: { session: string }) => p.session)).toEqual([
      "cs_chargeable",
      "cs_unknown",
    ]);
  });

  it("paginates completed sessions before claiming healthy webhook delivery", async () => {
    const first = Array.from({ length: 100 }, (_, i) =>
      s(`cs_free_${i}`, 60, { amount_total: 0 })
    );
    const pages = [
      { data: first, has_more: true },
      { data: [s("cs_paid_second_page", 60)], has_more: false },
    ];
    const checkoutUrls: string[] = [];
    const result = await checkFulfilment({
      stripeKey: "test-only",
      supabaseUrl: "https://example.test",
      supabaseKey: "test-only",
      fetchImpl: async (url: string) => {
        if (url.includes("/v1/checkout/sessions?")) {
          checkoutUrls.push(url);
          return { ok: true, json: async () => pages.shift() };
        }
        if (url.includes("/v1/events?"))
          return {
            ok: true,
            json: async () => ({ data: [], has_more: false }),
          };
        if (
          url.includes("/rest/v1/stripe_events?") ||
          url.includes("/rest/v1/profiles?")
        )
          return { ok: true, json: async () => [] };
        throw new Error("unexpected URL");
      },
    });
    expect(checkoutUrls).toHaveLength(2);
    expect(checkoutUrls[1]).toContain("starting_after=cs_free_99");
    expect(result.checked).toBe(1);
    expect(result.problems.map((p: { session: string }) => p.session)).toEqual([
      "cs_paid_second_page",
    ]);
  });

  it("fails closed when Stripe reports more results without a cursor", async () => {
    await expect(
      checkFulfilment({
        stripeKey: "test-only",
        supabaseUrl: "https://example.test",
        supabaseKey: "test-only",
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ data: [], has_more: true }),
        }),
      })
    ).rejects.toThrow("missing page cursor");
  });

  it("fails closed when Stripe omits or corrupts the pagination flag", async () => {
    for (const page of [{ data: [] }, { data: [], has_more: "false" }]) {
      await expect(
        checkFulfilment({
          stripeKey: "test-only",
          supabaseUrl: "https://example.test",
          supabaseKey: "test-only",
          fetchImpl: async () => ({ ok: true, json: async () => page }),
        })
      ).rejects.toThrow("invalid pagination flag");
    }
  });

  it("redacts checkout references and blocks replay as an automatic action", () => {
    const report = {
      at: "t",
      probes: [],
      workflows: [],
      revenue: [
        {
          session: "cs_x",
          status: "PAID_NOT_FULFILLED",
          reason: "r",
          paid_at: "p",
        },
      ],
    };
    const body = decideIssueAction(null, report).body;
    expect(signature(report)).toMatch(/^pay:[a-f0-9]{12}$/);
    expect(signature(report)).not.toContain("cs_x");
    expect(body).toContain("Paid checkout exceptions");
    expect(body).not.toContain("cs_x");
    expect(body).toContain("Do not replay");
  });

  it("a watchdog that could not look is red, not green", () => {
    const report = {
      at: "t",
      probes: [],
      workflows: [],
      revenue: [],
      fulfilmentBlind: blindReason(
        new Error("Stripe checkout sessions -> 401")
      ),
    };
    expect(report.fulfilmentBlind).toBe(
      "Stripe checkout sessions answered HTTP 401"
    );
    expect(signature(report)).toBe("watchdog:fulfilment");
    const action = decideIssueAction(null, report);
    expect(action.action).toBe("create");
    expect(action.body).toContain("Fulfilment watchdog cannot see");
  });

  it("never copies an upstream error body into the public alert", () => {
    expect(
      blindReason(new Error('Supabase stripe_events -> 500 {"hint":"secret"}'))
    ).toBe("Supabase stripe_events answered HTTP 500");
    expect(blindReason(new Error("Supabase profiles -> 401"))).toBe(
      "Supabase profiles answered HTTP 401"
    );
    expect(
      blindReason(new Error("fetch failed: getaddrinfo api.stripe.com"))
    ).toBe("the check failed before it could read Stripe and Supabase");
  });
});

describe("approval queue", async () => {
  const { decide, latchHeld, latchSearchQuery } =
    await import("../autonomy/approvals.mjs");
  const issue = (labels: string[]) => ({
    labels: labels.map(name => ({ name })),
  });
  const ev = (login: string, name: string) => ({
    event: "labeled",
    actor: { login },
    label: { name },
  });

  it("counts only the owner's label, and only while it is still on the issue", () => {
    expect(
      decide(issue(["approved"]), [ev("someone", "approved")], "undone0603")
    ).toBe("pending");
    expect(
      decide(issue(["approved"]), [ev("Undone0603", "approved")], "undone0603")
    ).toBe("approved");
    expect(
      decide(issue([]), [ev("undone0603", "approved")], "undone0603")
    ).toBe("pending");
    expect(
      decide(
        issue(["approved", "denied"]),
        [ev("undone0603", "approved"), ev("undone0603", "denied")],
        "undone0603"
      )
    ).toBe("denied");
    expect(decide(null, [], "undone0603")).toBe("absent");
  });

  it("a latch holds while any request is pending or denied", () => {
    expect(latchHeld([])).toBe(false);
    expect(latchHeld(["approved"])).toBe(false);
    expect(latchHeld(["approved", "pending"])).toBe(true);
    expect(latchHeld(["denied"])).toBe(true);
  });

  it("still finds a decided latch after approval-needed is removed", () => {
    const q = latchSearchQuery(
      "undone0603/authichain-unified",
      "cold-outreach-resume"
    );
    expect(q).toContain("is:issue");
    expect(q).toContain("is:open");
    expect(q).toContain('in:body "approval-key:cold-outreach-resume"');
    expect(q).not.toContain("label:approval-needed");
  });
});

describe("owner digest", async () => {
  const { buildDigest, summarize } =
    await import("../autonomy/owner-digest.mjs");
  const base = {
    money: null,
    leads7: 2,
    approvals: [],
    alerts: [],
    prs: [],
    setup: [],
  };

  it("stays quiet mid-week with nothing waiting, sends on Mondays", () => {
    expect(
      buildDigest({ ...base, date: "2026-09-23T12:30:00Z" }).shouldSend
    ).toBe(false);
    expect(
      buildDigest({ ...base, date: "2026-09-28T12:30:00Z" }).shouldSend
    ).toBe(true);
  });

  it("sends any day an approval or alert is waiting, and leads with it", () => {
    const d = buildDigest({
      ...base,
      date: "2026-09-23T12:30:00Z",
      approvals: [{ title: "Approval needed: resume outreach", url: "u" }],
    });
    expect(d.shouldSend).toBe(true);
    expect(d.subject).toBe("AuthiChain: 1 thing needs you");
    expect(d.text.split("\n")[0]).toBe("WAITING ON YOU");
  });

  it("excludes allowlisted $10 self-test charges from revenue even with a buyer email", () => {
    const m = summarize(
      {
        charges: [
          {
            id: "ch_3UHcQfGqTruSqV8T1j4hdD7l",
            status: "succeeded",
            paid: true,
            amount: 1000,
            currency: "usd",
            billing_details: { email: "buyer@farm.com" },
          },
          {
            status: "succeeded",
            paid: true,
            amount: 4900,
            currency: "usd",
            billing_details: { email: "buyer@farm.com" },
          },
        ],
      },
      new Set()
    );
    expect(m).toMatchObject({ revenue: 4900, payments: 1 });
  });

  it("excludes founder charges from revenue", () => {
    const m = summarize(
      {
        charges: [
          {
            status: "succeeded",
            paid: true,
            amount: 1000,
            currency: "usd",
            billing_details: { email: "me@x.com" },
          },
          {
            status: "succeeded",
            paid: true,
            amount: 4900,
            currency: "usd",
            billing_details: { email: "buyer@farm.com" },
          },
        ],
      },
      new Set(["me@x.com"])
    );
    expect(m).toMatchObject({ revenue: 4900, payments: 1 });
  });

  it("holds successful charges without buyer identity out of customer revenue", () => {
    const m = summarize(
      {
        charges: [
          {
            status: "succeeded",
            paid: true,
            amount: 1000,
            currency: "usd",
            billing_details: { email: "" },
            receipt_email: "me@x.com",
          },
          {
            status: "succeeded",
            paid: true,
            amount: 2900,
            currency: "usd",
            billing_details: { email: "  " },
          },
          {
            status: "succeeded",
            paid: true,
            amount: 1000,
            currency: "usd",
            billing_details: { email: "  " },
            receipt_email: "me@x.com",
          },
          {
            status: "succeeded",
            paid: true,
            amount: 4900,
            currency: "usd",
            receipt_email: "buyer@farm.com",
          },
        ],
      },
      new Set(["me@x.com"])
    );
    expect(m).toMatchObject({
      revenue: 4900,
      payments: 1,
      unattributedPayments: 1,
    });
    const digest = buildDigest(
      { ...base, date: "2026-10-26T12:00:00Z", money: m },
      { force: true }
    );
    expect(digest.text).toContain(
      "Paid charges missing buyer identity: 1 (excluded from customer revenue; reconcile)"
    );
  });
});

describe("owner digest scoreboard", async () => {
  const {
    buildDigest,
    isRealCheckout,
    hasBuyerEmail,
    campaignCheckouts,
    countReplies,
    failingWorkflows,
    sumVisitors,
  } = await import("../autonomy/owner-digest.mjs");
  const founders = new Set(["me@x.com", "@authichain.com"]);

  it("counts only checkouts a stranger started", () => {
    const real = { livemode: true, customer_details: { email: "b@farm.com" } };
    expect(isRealCheckout(real, founders)).toBe(true);
    expect(isRealCheckout({ ...real, livemode: false }, founders)).toBe(false);
    expect(
      isRealCheckout({ ...real, metadata: { is_demo: "true" } }, founders)
    ).toBe(false);
    expect(
      isRealCheckout(
        { ...real, client_reference_id: "dpp_smoke_1789918869" },
        founders
      )
    ).toBe(false);
    expect(
      isRealCheckout(
        { ...real, metadata: { purpose: "paid_smoke_10" } },
        founders
      )
    ).toBe(false);
    expect(
      isRealCheckout(
        { livemode: true, customer_email: "smoke+dpp@authichain.com" },
        founders
      )
    ).toBe(false);
    expect(
      isRealCheckout({ ...real, metadata: { utm_source: "contest" } }, founders)
    ).toBe(true);
  });

  it("counts a checkout as started only with a real buyer email", () => {
    const live = { livemode: true };
    // no email at all: link previews, scanners, prefetch
    expect(hasBuyerEmail(live)).toBe(false);
    expect(isRealCheckout(live, founders)).toBe(false);
    expect(
      isRealCheckout({ ...live, customer_details: { email: null } }, founders)
    ).toBe(false);
    expect(isRealCheckout({ ...live, customer_email: "   " }, founders)).toBe(
      false
    );
    // walkthrough / fixture emails
    expect(
      isRealCheckout(
        { ...live, customer_details: { email: "walkthrough+1@example.com" } },
        founders
      )
    ).toBe(false);
    expect(
      isRealCheckout({ ...live, customer_email: "QA@Example.COM" }, founders)
    ).toBe(false);
    // our own domain, even when not in the founders list
    expect(
      isRealCheckout(
        { ...live, customer_email: "ops@authichain.com" },
        new Set()
      )
    ).toBe(false);
    expect(hasBuyerEmail({ customer_email: "x@mail.authichain.com" })).toBe(
      false
    );
    // real buyers, from either field
    expect(
      isRealCheckout(
        { ...live, customer_details: { email: "buyer@farm.com" } },
        founders
      )
    ).toBe(true);
    expect(
      isRealCheckout(
        {
          ...live,
          customer_details: { email: null },
          customer_email: "buyer@ebike.eu",
        },
        founders
      )
    ).toBe(true);
    // lookalike domains are still buyers
    expect(hasBuyerEmail({ customer_email: "a@notexample.com" })).toBe(true);
    expect(hasBuyerEmail({ customer_email: "a@authichain.com.au" })).toBe(true);
    // count over a batch like the Sep 20-25 sample
    const batch = [
      live,
      live,
      { ...live, customer_email: "t@example.com" },
      { ...live, customer_email: "z@authichain.com" },
      { ...live, customer_details: { email: "real@brand.co" } },
    ];
    expect(batch.filter(s => isRealCheckout(s, new Set())).length).toBe(1);
  });

  it("counts outside Re: emails inside the window", () => {
    const since = Date.parse("2026-09-16T00:00:00Z");
    const mail = [
      {
        subject: "Re: pilot",
        from: "Kalee <k@trulieve.com>",
        created_at: "2026-09-20T00:00:00Z",
      },
      {
        subject: "Re: pilot",
        from: "me@x.com",
        created_at: "2026-09-20T00:00:00Z",
      },
      {
        subject: "Invoice",
        from: "billing@v.com",
        created_at: "2026-09-20T00:00:00Z",
      },
      {
        subject: "RE: old",
        from: "a@b.com",
        created_at: "2026-09-01T00:00:00Z",
      },
    ];
    expect(countReplies(mail, founders, since)).toBe(1);
  });

  it("lists only enabled workflows whose latest run failed", () => {
    const manifest = {
      lanes: {
        ship: { workflows: { "ci.yml": "on", "old.yml": "off" } },
        growth: { workflows: { "agentz.yml": "on" } },
      },
    };
    const runs = [
      {
        path: ".github/workflows/agentz.yml",
        name: "AgentZ",
        conclusion: "failure",
        html_url: "u1",
      },
      {
        path: ".github/workflows/agentz.yml",
        name: "AgentZ",
        conclusion: "success",
      },
      { path: ".github/workflows/ci.yml", name: "CI", conclusion: "success" },
      { path: ".github/workflows/old.yml", name: "Old", conclusion: "failure" },
    ];
    expect(failingWorkflows(runs, manifest)).toEqual([
      { title: "AgentZ", url: "u1" },
    ]);
  });

  it("counts real checkouts per tracked campaign, zero when quiet", () => {
    const s = (campaign, extra = {}) => ({
      livemode: true,
      customer_details: { email: "buyer@ebike.eu" },
      metadata: { utm_campaign: campaign },
      ...extra,
    });
    expect(
      campaignCheckouts(
        [
          s("battery-passport"),
          s("battery-passport", { payment_status: "paid" }),
          s("battery-passport", { livemode: false }),
          s("battery-passport", {
            customer_details: { email: "me@x.com" },
          }),
          s("other-page", { payment_status: "paid" }),
          { livemode: true, metadata: {} },
        ],
        founders
      )
    ).toEqual({ "battery-passport": { started: 2, paid: 1 } });
    expect(campaignCheckouts([], founders)).toEqual({
      "battery-passport": { started: 0, paid: 0 },
    });
  });

  it("renders all five numbers, and 'not connected' instead of zero", () => {
    expect(
      sumVisitors([{ uniq: { uniques: 3 } }, { uniq: { uniques: 4 } }])
    ).toBe(7);
    const base = {
      date: "2026-09-28T12:30:00Z",
      money: { revenue: 4900, payments: 1, mrr: 0, subs: 0, abandoned: 0 },
      leads7: 0,
      approvals: [],
      alerts: [],
      prs: [],
      setup: [],
    };
    const full = buildDigest({
      ...base,
      board: {
        visitors: 120,
        checkouts: 2,
        campaigns: { "battery-passport": { started: 1, paid: 0 } },
        starterFunnel: {
          views: 25,
          unauthenticated: 4,
          sessions: 2,
          abandoned: 1,
          purchases: 1,
        },
        checkoutWebhookFailures: 0,
        replies: 1,
        failing: [{ title: "AgentZ", url: "u" }],
      },
    }).text;
    expect(full).toContain("SCOREBOARD, LAST 7 DAYS");
    expect(full).toContain("Unique visitors: 120");
    expect(full).toContain("Checkouts started by real visitors: 2");
    expect(full).toContain(
      "battery-passport page: 1 checkouts started, 0 paid"
    );
    expect(full).toContain(
      "QRON Starter funnel, last 7 days: 25 views, 4 unauthenticated attempts, 2 checkout sessions, 1 abandoned, 1 non-founder fulfilled purchase"
    );
    expect(full).toContain("Checkout webhook failures, last 7 days: 0");
    expect(full).toContain("Paid by customers: $49.00");
    expect(full).toContain("Replies received: 1");
    expect(full).toContain("Systems failing: 1");
    const empty = buildDigest({ ...base, money: null }).text;
    expect(empty).toContain("Unique visitors: not connected");
    expect(empty).toContain("Paid by customers: not connected");
    expect(empty).toContain("battery-passport page: not connected");
    expect(empty).toContain("QRON Starter funnel events: not connected");
    expect(empty).toContain("Checkout webhook failures: not connected");
    expect(empty).toContain("Systems failing: not connected");
  });
});

describe("stripe webhook reconcile", async () => {
  const { planEndpoint } = await import("../autonomy/stripe-webhooks.mjs");
  const declared = {
    id: "we_1",
    url: "https://authichain.com/api/stripe/webhook",
    ensure_events: ["checkout.session.expired"],
  };
  const live = {
    id: "we_1",
    url: declared.url,
    status: "enabled",
    enabled_events: ["checkout.session.completed"],
  };

  it("adds only missing declared events", () => {
    expect(planEndpoint(declared, live)).toEqual({
      missing: ["checkout.session.expired"],
    });
    expect(
      planEndpoint(declared, {
        ...live,
        enabled_events: ["checkout.session.expired"],
      })
    ).toEqual({ missing: [] });
    expect(planEndpoint(declared, { ...live, enabled_events: ["*"] })).toEqual({
      missing: [],
    });
  });

  it("refuses a URL mismatch, a disabled endpoint, or a missing one", () => {
    expect(
      planEndpoint(declared, { ...live, url: "https://evil.example/hook" })
        .error
    ).toMatch(/points at/);
    expect(
      planEndpoint(declared, { ...live, status: "disabled" }).error
    ).toMatch(/disabled/);
    expect(planEndpoint(declared, null).error).toMatch(/not found/);
  });

  it("the manifest declares the authichain.com endpoint", () => {
    const hooks = loadManifest().stripe_webhooks;
    expect(hooks[0]).toMatchObject({
      url: "https://authichain.com/api/stripe/webhook",
      ensure_events: [
        "checkout.session.completed",
        "checkout.session.async_payment_succeeded",
        "checkout.session.expired",
        "invoice.paid",
        "invoice.payment_failed",
        "invoice.voided",
        "charge.refunded",
        "customer.subscription.deleted",
        "customer.subscription.updated",
        "customer.subscription.trial_will_end",
      ],
    });
  });
});
