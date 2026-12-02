import { describe, expect, it } from "vitest";
import { isPublicAddress } from "./ip-policy.js";

describe("isPublicAddress: allowed", () => {
  it.each([
    "93.184.216.34", // example.com (IPv4)
    "8.8.8.8",
    "1.1.1.1",
    "151.101.1.69",
    "172.15.255.255", // just below 172.16/12
    "172.32.0.1", // just above 172.16/12
    "100.63.255.255", // just below CGNAT 100.64/10
    "100.128.0.1", // just above CGNAT
    "169.253.255.255", // just below link-local
    "169.255.0.1", // just above link-local
    "11.0.0.1",
    "192.169.0.1",
    "2606:2800:21f:cb07:6820:80da:af6b:8b2c", // example.com (IPv6)
    "2001:4860:4860::8888", // Google DNS
    "2a00:1450:4001:81b::200e",
    "::ffff:8.8.8.8", // IPv4-mapped public address stays public
  ])("allows %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });
});

describe("isPublicAddress: blocked IPv4", () => {
  it.each([
    ["0.0.0.0", "unspecified"],
    ["0.1.2.3", "this-network 0/8"],
    ["10.0.0.1", "private 10/8"],
    ["10.255.255.255", "private 10/8 top"],
    ["100.64.0.1", "CGNAT"],
    ["100.127.255.255", "CGNAT top"],
    ["127.0.0.1", "loopback"],
    ["127.255.255.254", "loopback top"],
    ["169.254.169.254", "cloud metadata"],
    ["169.254.0.1", "link-local"],
    ["172.16.0.1", "private 172.16/12"],
    ["172.31.255.255", "private 172.16/12 top"],
    ["192.0.0.1", "IETF protocol assignments"],
    ["192.0.0.170", "NAT64 discovery"],
    ["192.0.2.1", "TEST-NET-1"],
    ["192.88.99.1", "6to4 relay anycast"],
    ["192.168.0.1", "private 192.168/16"],
    ["192.168.255.255", "private 192.168/16 top"],
    ["198.18.0.1", "benchmarking"],
    ["198.19.255.255", "benchmarking top"],
    ["198.51.100.1", "TEST-NET-2"],
    ["203.0.113.1", "TEST-NET-3"],
    ["224.0.0.1", "multicast"],
    ["239.255.255.255", "multicast top"],
    ["240.0.0.1", "reserved 240/4"],
    ["255.255.255.255", "broadcast"],
  ])("blocks %s (%s)", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
});

describe("isPublicAddress: blocked IPv6", () => {
  it.each([
    ["::", "unspecified"],
    ["::1", "loopback"],
    ["0:0:0:0:0:0:0:1", "loopback long form"],
    ["fe80::1", "link-local"],
    ["febf::1", "link-local top"],
    ["fc00::1", "unique-local"],
    ["fd12:3456:789a::1", "unique-local fd"],
    ["fec0::1", "deprecated site-local"],
    ["ff02::1", "multicast"],
    ["ff00::", "multicast"],
    ["2001:db8::1", "documentation"],
    ["2001::1", "Teredo / IETF range"],
    ["2001:10::1", "ORCHID"],
    ["2002:7f00:1::", "6to4 embedding 127.0.0.1"],
    ["2002:0a00:0001::", "6to4 embedding 10.0.0.1"],
    ["64:ff9b::7f00:1", "NAT64 embedding 127.0.0.1"],
    ["64:ff9b::a00:1", "NAT64 embedding 10.0.0.1"],
    ["64:ff9b:1::1", "local-use NAT64"],
    ["100::1", "discard-only"],
    ["::7f00:1", "IPv4-compatible loopback"],
    ["::a00:1", "IPv4-compatible 10.0.0.1"],
    ["::ffff:0:7f00:1", "IPv4-translated loopback"],
    ["3fff::1", "documentation"],
  ])("blocks %s (%s)", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
});

describe("isPublicAddress: IPv4-mapped IPv6 forms of blocked addresses", () => {
  it.each([
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::FFFF:7F00:0001",
    "0:0:0:0:0:ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "::ffff:a00:1",
    "::ffff:192.168.1.1",
    "::ffff:169.254.169.254",
    "::ffff:a9fe:a9fe",
    "::ffff:172.16.0.1",
    "::ffff:100.64.0.1",
    "::ffff:0.0.0.0",
    "::ffff:255.255.255.255",
  ])("blocks %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
});

describe("isPublicAddress: anything that is not a clean IP literal", () => {
  it.each([
    "",
    " ",
    "localhost",
    "example.com",
    "127.1", // shorthand that some resolvers expand
    "2130706433", // decimal form of 127.0.0.1
    "0x7f.0.0.1",
    "0177.0.0.1", // octal
    "127.0.0.1 ",
    " 127.0.0.1",
    "127.0.0.1\n",
    "8.8.8.8/32",
    "8.8.8.8:80",
    "[::1]",
    "fe80::1%eth0", // zone id
    "fe80::1%25eth0",
    "1.2.3",
    "1.2.3.4.5",
    "256.1.1.1",
    "::g",
    "not an ip",
  ])("rejects %j", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it("rejects non-strings", () => {
    expect(isPublicAddress(undefined as unknown as string)).toBe(false);
    expect(isPublicAddress(null as unknown as string)).toBe(false);
    expect(isPublicAddress(1 as unknown as string)).toBe(false);
  });
});
