import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createProofService, type ProofService } from "./proof.js";
import { createApp } from "./server.js";

const JPEG: Buffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

type Capture = () => Promise<Buffer>;

function appWith(capture: Capture = vi.fn(async () => JPEG)) {
  const proof = createProofService({ capture });
  return { app: createApp({ proof }), capture };
}

describe("GET /healthz", () => {
  it("returns ok", async () => {
    const { app } = appWith();
    const res = await request(app).get("/healthz");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it("sets security headers and hides Express", async () => {
    const { app } = appWith();
    const res = await request(app).get("/healthz");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
});

describe("GET /proof.jpg", () => {
  it("returns a JPEG", async () => {
    const { app } = appWith();
    const res = await request(app).get("/proof.jpg").responseType("blob");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("image/jpeg");
    expect(Buffer.from(res.body).subarray(0, 3)).toEqual(JPEG.subarray(0, 3));
  });

  it("ignores query strings and headers that try to choose a URL", async () => {
    const { app, capture } = appWith();
    const res = await request(app)
      .get("/proof.jpg?url=http://169.254.169.254&u=http://localhost&target=file:///etc/passwd")
      .set("X-Url", "http://127.0.0.1")
      .set("X-Forwarded-Host", "localhost")
      .set("Referer", "http://localhost/");
    expect(res.status).toBe(200);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith();
  });

  it("answers 503 with Retry-After while a capture is running", async () => {
    let release: (b: Buffer) => void = () => undefined;
    const capture = vi.fn(() => new Promise<Buffer>((resolve) => (release = resolve)));
    const { app } = appWith(capture);

    const first = request(app)
      .get("/proof.jpg")
      .responseType("blob")
      .then((r) => r);
    await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(1));
    const second = await request(app).get("/proof.jpg");
    release(JPEG);
    await first;

    expect(second.status).toBe(503);
    expect(second.body.error.code).toBe("scanner_busy");
    expect(Number(second.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("answers 502 when the browser fails, without leaking the error text", async () => {
    const capture = vi.fn(async () => {
      throw new Error("secret internal detail");
    });
    const { app } = appWith(capture);
    const res = await request(app).get("/proof.jpg");
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe("proof_failed");
    expect(JSON.stringify(res.body)).not.toContain("secret internal detail");
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("serves an injected service result as-is", async () => {
    const proof: ProofService = { get: async () => ({ ok: true, image: JPEG, cached: true }) };
    const res = await request(createApp({ proof })).get("/proof.jpg").responseType("blob");
    expect(res.status).toBe(200);
  });
});

describe("everything else", () => {
  it.each([
    ["POST", "/proof.jpg"],
    ["POST", "/api/scans"],
    ["GET", "/api/scans/abc"],
    ["GET", "/"],
    ["GET", "/proof"],
  ])("%s %s is 404 with a JSON error", async (method, path) => {
    const { app, capture } = appWith();
    const res = await request(app)[method.toLowerCase() as "get" | "post"](path);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("not_found");
    expect(capture).not.toHaveBeenCalled();
  });

  it("does not open any URL for a POST body that contains one", async () => {
    const { app, capture } = appWith();
    const res = await request(app)
      .post("/api/scans")
      .send({ url: "http://169.254.169.254/", consent: true });
    expect(res.status).toBe(404);
    expect(capture).not.toHaveBeenCalled();
  });
});
