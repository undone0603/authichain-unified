import { describe, expect, it } from "vitest";
import {
  isPublicIPv4,
  parsePublicHttpsTarget,
  selectPinnedPublicIPv4,
} from "../src/network-policy";

describe("M2 public HTTPS egress policy", () => {
  it("accepts only global unicast IPv4 addresses", () => {
    expect(isPublicIPv4("8.8.8.8")).toBe(true);
    expect(isPublicIPv4("1.1.1.1")).toBe(true);
    expect(isPublicIPv4("192.31.196.1")).toBe(true);
    expect(isPublicIPv4("192.52.193.1")).toBe(true);
    expect(isPublicIPv4("192.175.48.1")).toBe(true);
    for (const address of [
      "0.0.0.0",
      "10.1.2.3",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.0.0.1",
      "192.0.2.1",
      "192.88.99.1",
      "192.168.1.1",
      "198.18.0.1",
      "198.51.100.1",
      "203.0.113.1",
      "224.0.0.1",
      "240.0.0.1",
      "255.255.255.255",
      "::1",
      "not-an-ip",
    ])
      expect(isPublicIPv4(address), address).toBe(false);
  });

  it("rejects non-HTTPS, non-default ports, credentials, query, and fragments", () => {
    for (const target of [
      "http://example.com/",
      "https://example.com:444/",
      "https://user:pass@example.com/",
      "https://example.com/?token=secret",
      "https://example.com/#fragment",
    ])
      expect(() => parsePublicHttpsTarget(target)).toThrow();
  });

  it("rejects private, link-local, reserved, IPv6, and internal host targets", () => {
    for (const target of [
      "https://127.0.0.1/",
      "https://169.254.169.254/",
      "https://10.0.0.1/",
      "https://192.0.2.1/",
      "https://224.0.0.1/",
      "https://[2606:4700:4700::1111]/",
      "https://service.local/",
      "https://db.internal/",
      "https://printer.lan/",
      "https://test.example/",
      "https://service.home.arpa/",
    ])
      expect(() => parsePublicHttpsTarget(target)).toThrow();
  });

  it("accepts a public HTTPS FQDN and canonicalizes it", () => {
    const result = parsePublicHttpsTarget("https://Example.COM/mcp");
    expect(result.hostname).toBe("example.com");
    expect(result.canonicalUrl).toBe("https://example.com/mcp");
  });

  it("pins one stable public A record and rejects any unsafe answer in a mixed DNS set", () => {
    expect(
      selectPinnedPublicIPv4("api.example.com", ["8.8.8.8", "1.1.1.1"])
    ).toBe("1.1.1.1");
    expect(() =>
      selectPinnedPublicIPv4("api.example.com", ["8.8.8.8", "10.0.0.1"])
    ).toThrow("dns_answer_contains_non_public_address");
    expect(() => selectPinnedPublicIPv4("api.example.com", [])).toThrow(
      "dns_no_a_records"
    );
    expect(() => selectPinnedPublicIPv4("8.8.8.8", ["1.1.1.1"])).toThrow(
      "dns_pin_mismatch"
    );
  });
});
