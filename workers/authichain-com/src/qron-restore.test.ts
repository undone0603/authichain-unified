import { describe, expect, it } from "vitest";
import { tryHandleQronRestoreRedirect } from "./qron-restore";

describe("Qron restoration sales redirect", () => {
  it("redirects the AuthiChain /qron entry point to the live pricing funnel", async () => {
    const response = tryHandleQronRestoreRedirect(
      new Request("https://authichain.com/qron?src=qron_space")
    );
    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe(
      "https://authichain.com/pricing?utm_source=qron_space&utm_medium=domain_redirect&utm_campaign=qron_restore"
    );
    expect(response?.headers.get("cache-control")).toBe("private, no-store");
  });

  it("sends legacy Qron subpaths to the same lowest-friction destination", () => {
    const response = tryHandleQronRestoreRedirect(
      new Request("https://authichain.com/qron/generate?campaign=old")
    );
    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toContain(
      "https://authichain.com/pricing?"
    );
    expect(response?.headers.get("location")).not.toContain("campaign=old");
  });

  it("supports HEAD without a response body", async () => {
    const response = tryHandleQronRestoreRedirect(
      new Request("https://authichain.com/qron", { method: "HEAD" })
    );
    expect(response?.status).toBe(302);
    expect(await response?.text()).toBe("");
  });

  it("refuses methods other than GET and HEAD", () => {
    const response = tryHandleQronRestoreRedirect(
      new Request("https://authichain.com/qron", {
        method: "POST",
        body: "{}",
      })
    );
    expect(response?.status).toBe(405);
    expect(response?.headers.get("allow")).toBe("GET, HEAD");
  });

  it("does not claim unrelated hosts or paths", () => {
    expect(
      tryHandleQronRestoreRedirect(
        new Request("https://qron.space/qron")
      )
    ).toBeNull();
    expect(
      tryHandleQronRestoreRedirect(
        new Request("https://www.authichain.com/qron")
      )
    ).toBeNull();
    expect(
      tryHandleQronRestoreRedirect(
        new Request("https://authichain.com/qron-other")
      )
    ).toBeNull();
    expect(
      tryHandleQronRestoreRedirect(
        new Request("https://authichain.com/pricing")
      )
    ).toBeNull();
  });
});
