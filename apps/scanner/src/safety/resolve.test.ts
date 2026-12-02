import { describe, expect, it, vi } from "vitest";
import { isPublicAddress } from "./ip-policy.js";
import { resolvePublic, type AddressPolicy, type ResolvedAddress } from "./resolve.js";

function policyWith(answers: Record<string, ResolvedAddress[] | Error>): AddressPolicy {
  return {
    isPublicAddress,
    lookup: async (hostname) => {
      const answer = answers[hostname];
      if (answer === undefined) throw new Error("ENOTFOUND");
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

const v4 = (address: string): ResolvedAddress => ({ address, family: 4 });
const v6 = (address: string): ResolvedAddress => ({ address, family: 6 });

describe("resolvePublic", () => {
  it("accepts a name that resolves only to public addresses", async () => {
    const policy = policyWith({
      "example.com": [v4("93.184.216.34"), v6("2606:2800:21f:cb07:6820:80da:af6b:8b2c")],
    });
    const result = await resolvePublic("example.com", policy);
    expect(result).toEqual({
      ok: true,
      addresses: [v4("93.184.216.34"), v6("2606:2800:21f:cb07:6820:80da:af6b:8b2c")],
    });
  });

  it("rejects the whole name if ANY address is private", async () => {
    const policy = policyWith({ "mixed.example": [v4("93.184.216.34"), v4("10.0.0.5")] });
    expect(await resolvePublic("mixed.example", policy)).toEqual({
      ok: false,
      reason: "blocked_address",
    });
  });

  it.each(["127.0.0.1", "169.254.169.254", "192.168.1.1", "::1", "fd00::1", "::ffff:10.0.0.1"])(
    "rejects a name that resolves to %s",
    async (address) => {
      const policy = policyWith({
        "evil.example": [{ address, family: address.includes(":") ? 6 : 4 }],
      });
      expect(await resolvePublic("evil.example", policy)).toEqual({
        ok: false,
        reason: "blocked_address",
      });
    },
  );

  it("reports unresolvable names", async () => {
    expect(await resolvePublic("nope.example", policyWith({}))).toEqual({
      ok: false,
      reason: "unresolvable",
    });
  });

  it("treats an empty answer as unresolvable", async () => {
    const policy = policyWith({ "empty.example": [] });
    expect(await resolvePublic("empty.example", policy)).toEqual({
      ok: false,
      reason: "unresolvable",
    });
  });

  it("times out a slow resolver", async () => {
    const policy: AddressPolicy = {
      isPublicAddress,
      lookup: () => new Promise(() => undefined),
    };
    expect(await resolvePublic("slow.example", policy, 20)).toEqual({
      ok: false,
      reason: "unresolvable",
    });
  });

  it("does not call the resolver for IP literals, and still applies the policy", async () => {
    const lookup = vi.fn(async () => [v4("93.184.216.34")]);
    const policy: AddressPolicy = { isPublicAddress, lookup };
    expect(await resolvePublic("8.8.8.8", policy)).toEqual({
      ok: true,
      addresses: [v4("8.8.8.8")],
    });
    expect(await resolvePublic("127.0.0.1", policy)).toEqual({
      ok: false,
      reason: "blocked_address",
    });
    expect(await resolvePublic("[::1]", policy)).toEqual({ ok: false, reason: "blocked_address" });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("rejects a resolver answer that is not a valid IP string", async () => {
    const policy = policyWith({ "weird.example": [{ address: "not-an-ip", family: 4 }] });
    expect(await resolvePublic("weird.example", policy)).toEqual({
      ok: false,
      reason: "blocked_address",
    });
  });

  it("uses an injected policy, so tests can permit loopback without any env switch", async () => {
    const permissive: AddressPolicy = { isPublicAddress: () => true };
    expect(await resolvePublic("127.0.0.1", permissive)).toEqual({
      ok: true,
      addresses: [v4("127.0.0.1")],
    });
  });
});
