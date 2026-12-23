import { BlockList, isIP } from "node:net";

export const DEFAULT_WEB_HOST = "127.0.0.1";

// BlockList also recognizes IPv4-mapped IPv6 addresses.
const wildcard = new BlockList();
wildcard.addAddress("0.0.0.0");
wildcard.addAddress("::", "ipv6");
const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8);
loopback.addAddress("::1", "ipv6");

export function parseWebHost(host) {
  if (host === "localhost") return host;
  const version = isIP(host);
  if (!version || host.includes("%")) {
    throw new Error("Invalid --host value. Use an IPv4 or IPv6 address or localhost, without a scheme, port or zone ID.");
  }
  if (wildcard.check(host, version === 6 ? "ipv6" : "ipv4")) {
    throw new Error("Invalid --host value. Specify a single local IP address instead of a wildcard address.");
  }
  return host;
}

export function isLoopback(address) {
  return loopback.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}
