import { describe, expect, it } from "vitest";
import { MAX_URL_LENGTH, parseTarget } from "./url-validate.js";

function code(input: string) {
  const result = parseTarget(input);
  return result.ok ? "ok" : result.code;
}

describe("parseTarget: accepted", () => {
  it.each([
    ["https://example.com", "https://example.com/"],
    ["http://example.com", "http://example.com/"],
    ["  https://example.com/path?q=1  ", "https://example.com/path?q=1"],
    ["HTTPS://EXAMPLE.COM/Path", "https://example.com/Path"],
    ["https://sub.example.co.uk/a/b", "https://sub.example.co.uk/a/b"],
    ["https://example.com:443/", "https://example.com/"],
    ["http://example.com:80/", "http://example.com/"],
    ["https://example.com/#frag", "https://example.com/"],
    ["https://example.com/a?b=c#frag", "https://example.com/a?b=c"],
    ["https://93.184.216.34/", "https://93.184.216.34/"],
    ["https://[2606:2800:21f:cb07:6820:80da:af6b:8b2c]/", null],
    ["https://xn--bcher-kva.example/", "https://xn--bcher-kva.example/"],
    ["https://bücher.example/", "https://xn--bcher-kva.example/"],
  ])("accepts %j", (input, expected) => {
    const result = parseTarget(input);
    expect(result.ok).toBe(true);
    if (result.ok && expected) expect(result.url.href).toBe(expected);
  });

  it("trims whitespace and newlines around a pasted URL, but not inside it", () => {
    expect(code("\n  https://example.com/\n")).toBe("ok");
    expect(code("https://example.com/a b")).toBe("invalid_url");
  });

  it("strips the fragment from the returned URL", () => {
    const result = parseTarget("https://example.com/page#section");
    expect(result.ok && result.url.hash).toBe("");
  });
});

describe("parseTarget: schemes", () => {
  it.each([
    "file:///etc/passwd",
    "ftp://example.com/",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "chrome://version",
    "about:blank",
    "ws://example.com/",
    "wss://example.com/",
    "gopher://example.com/",
    "blob:https://example.com/uuid",
    "view-source:https://example.com",
    "//example.com/",
    "example.com",
    "example.com/path",
    "mailto:a@example.com",
    "HTTP:example.com",
    "http:/example.com",
  ])("rejects %j as invalid_url", (input) => {
    expect(code(input)).toBe("invalid_url");
  });
});

describe("parseTarget: credentials", () => {
  it.each([
    "https://user:pw@example.com/",
    "https://user@example.com/",
    "https://@example.com/",
    "https://:pw@example.com/",
    "https://example.com@evil.test/",
    "https://example.com%40evil.test@evil.test/",
    "http://user:pw@93.184.216.34/",
  ])("rejects %j", (input) => {
    expect(code(input)).toBe("invalid_url");
  });

  it("does not mistake an @ in the path or query for credentials", () => {
    expect(code("https://example.com/users/@me")).toBe("ok");
    expect(code("https://example.com/?email=a@b.c")).toBe("ok");
  });
});

describe("parseTarget: ports", () => {
  it.each([
    "https://example.com:8443/",
    "http://example.com:8080/",
    "http://example.com:3000/",
    "https://example.com:80/",
    "http://example.com:443/",
    "https://example.com:22/",
    "https://example.com:0/",
    "https://example.com:65535/",
    "http://example.com:81/",
  ])("rejects %j", (input) => {
    expect(code(input)).toBe("invalid_url");
  });

  it("lets the test harness widen the port list explicitly", () => {
    const result = parseTarget("http://example.com:8080/", { allowedPorts: [8080] });
    expect(result.ok).toBe(true);
  });
});

describe("parseTarget: length and characters", () => {
  it("accepts a URL at the length limit and rejects one over it", () => {
    const base = "https://example.com/";
    const atLimit = base + "a".repeat(MAX_URL_LENGTH - base.length);
    expect(atLimit.length).toBe(MAX_URL_LENGTH);
    expect(code(atLimit)).toBe("ok");
    expect(code(atLimit + "a")).toBe("invalid_url");
  });

  it.each([
    "",
    "   ",
    "https://exa mple.com/",
    "https://example.com/a\nb",
    "https://exam\tple.com/",
    "https://example.com/\r\nHost: evil.test",
    "https://example.com/\u0000",
    "https://example.com\\@evil.test/",
    "https://example.com\\evil.test/",
    "https://example.com/\u0085",
    "https://",
    "https:///",
    "https://.",
    "https://..",
  ])("rejects %j", (input) => {
    expect(code(input)).toBe("invalid_url");
  });

  it("rejects non-string input", () => {
    expect(code(undefined as unknown as string)).toBe("invalid_url");
    expect(code(null as unknown as string)).toBe("invalid_url");
    expect(code(42 as unknown as string)).toBe("invalid_url");
    expect(code({} as unknown as string)).toBe("invalid_url");
  });
});

describe("parseTarget: internal host names", () => {
  it.each([
    "http://localhost/",
    "http://LOCALHOST/",
    "http://localhost./",
    "http://localhost../",
    "https://foo.localhost/",
    "https://a.b.localhost/",
    "https://printer.local/",
    "https://db.internal/",
    "https://service.corp.internal/",
    "https://router.lan/",
    "https://nas.home.arpa/",
    "https://host.localdomain/",
    "https://wiki.intranet/",
    "https://thing.corp/",
    "https://thing.private/",
    "https://intranet/",
    "https://metadata/",
    "https://%6c%6f%63%61%6c%68%6f%73%74/", // percent-encoded "localhost"
  ])("rejects %j as blocked_target", (input) => {
    expect(code(input)).toBe("blocked_target");
  });

  it("does not block names that merely contain a blocked word", () => {
    expect(code("https://localhost-app.example.com/")).toBe("ok");
    expect(code("https://notlocal.example.com/")).toBe("ok");
    expect(code("https://internal-tools.example.com/")).toBe("ok");
    expect(code("https://example.com/localhost")).toBe("ok");
  });

  it("rejects a trailing dot on a public name with a clear message", () => {
    expect(code("https://example.com./")).toBe("invalid_url");
  });
});

describe("parseTarget: IP literals in every encoding", () => {
  it.each([
    "http://127.0.0.1/",
    "http://127.0.0.2/",
    "http://127.1/",
    "http://127.0.1/",
    "http://0x7f.0.0.1/",
    "http://0x7f.1/",
    "http://0x7f000001/",
    "http://2130706433/", // decimal
    "http://017700000001/", // octal
    "http://0177.0.0.1/", // octal dotted
    "http://0/",
    "http://0.0.0.0/",
    "http://10.0.0.1/",
    "http://10.1.2.3/",
    "http://172.16.0.1/",
    "http://172.31.255.255/",
    "http://192.168.1.1/",
    "http://0xc0a80101/", // 192.168.1.1 in hex
    "http://3232235777/", // 192.168.1.1 in decimal
    "http://169.254.169.254/",
    "http://169.254.169.254/latest/meta-data/",
    "http://0xa9fea9fe/", // 169.254.169.254 in hex
    "http://2852039166/", // 169.254.169.254 in decimal
    "http://100.64.0.1/",
    "http://224.0.0.1/",
    "http://255.255.255.255/",
    "http://[::1]/",
    "http://[0:0:0:0:0:0:0:1]/",
    "http://[::]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:7f00:1]/",
    "http://[::ffff:10.0.0.1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://[fe80::1]/",
    "http://[fc00::1]/",
    "http://[fd00::1]/",
    "http://[2002:7f00:1::]/",
    "http://[64:ff9b::7f00:1]/",
    "http://127。0。0。1/", // ideographic full stops normalised by the URL parser
    "http://１２７.０.０.１/", // full-width digits
  ])("rejects %j as blocked_target", (input) => {
    expect(code(input)).toBe("blocked_target");
  });

  it("accepts public IP literals", () => {
    expect(code("http://8.8.8.8/")).toBe("ok");
    expect(code("https://[2001:4860:4860::8888]/")).toBe("ok");
  });
});
