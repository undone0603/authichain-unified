import { isIPv4 } from "node:net";

export type PublicHttpsTarget = {
  url: URL;
  canonicalUrl: string;
  hostname: string;
};

const blockedV4: ReadonlyArray<readonly [number, number]> = [
  [0x00000000, 8], // this network
  [0x0a000000, 8], // private
  [0x64400000, 10], // carrier-grade NAT
  [0x7f000000, 8], // loopback
  [0xa9fe0000, 16], // link-local / metadata
  [0xac100000, 12], // private
  [0xc0000000, 24], // protocol assignments
  [0xc0000200, 24], // documentation
  [0xc0586300, 24], // deprecated 6to4 relay
  [0xc0a80000, 16], // private
  [0xc6120000, 15], // benchmarking
  [0xc6336400, 24], // documentation
  [0xcb007100, 24], // documentation
  [0xe0000000, 4], // multicast
  [0xf0000000, 4], // reserved / limited broadcast
];

function ipv4ToUint32(address: string): number | null {
  if (!isIPv4(address)) return null;
  const octets = address.split(".").map(Number);
  if (
    octets.length !== 4 ||
    octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)
  )
    return null;
  return (
    (((octets[0] << 24) >>> 0) +
      (octets[1] << 16) +
      (octets[2] << 8) +
      octets[3]) >>>
    0
  );
}

export function isPublicIPv4(address: string): boolean {
  const value = ipv4ToUint32(address);
  if (value === null) return false;
  return !blockedV4.some(([network, prefix]) => {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (value & mask) >>> 0 === (network & mask) >>> 0;
  });
}

export function parsePublicHttpsTarget(value: string): PublicHttpsTarget {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("target_url_invalid");
  }
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== "https:" ||
    (url.port !== "" && url.port !== "443") ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    host.endsWith(".") ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".lan") ||
    host.endsWith(".test") ||
    host.endsWith(".example") ||
    host.endsWith(".invalid") ||
    host.endsWith(".onion") ||
    host.endsWith(".arpa")
  ) {
    throw new Error("target_url_outside_public_https_policy");
  }
  if (isIPv4(host)) {
    if (!isPublicIPv4(host)) throw new Error("target_ip_not_public");
  } else {
    if (host.includes(":") || !host.includes(".") || host.length > 253) {
      throw new Error("target_hostname_not_public_fqdn");
    }
    const labels = host.split(".");
    if (
      labels.some(
        label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)
      )
    ) {
      throw new Error("target_hostname_invalid");
    }
  }
  return { url, canonicalUrl: url.toString(), hostname: host };
}

export function selectPinnedPublicIPv4(
  hostname: string,
  resolved: readonly string[]
): string {
  if (isIPv4(hostname)) {
    if (!isPublicIPv4(hostname)) throw new Error("target_ip_not_public");
    if (resolved.length > 0 && !resolved.includes(hostname))
      throw new Error("dns_pin_mismatch");
    return hostname;
  }
  if (resolved.length === 0) throw new Error("dns_no_a_records");
  if (resolved.some(address => !isPublicIPv4(address)))
    throw new Error("dns_answer_contains_non_public_address");
  // Stable selection; the transport must connect to this exact address, not resolve again.
  return [...resolved].sort((left, right) => {
    const a = ipv4ToUint32(left) ?? 0;
    const b = ipv4ToUint32(right) ?? 0;
    return a - b;
  })[0];
}
