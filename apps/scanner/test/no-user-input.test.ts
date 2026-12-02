/**
 * Task 1 safety gate (requirement 2.9, safety rule 0).
 *
 * Until the safety layer exists, the deployed scanner must not read a URL, or anything else,
 * from a request. This test scans the source and fails the build if that changes.
 * Task 3 deletes this file and replaces it with a test that only POST /api/scans reads a URL.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}

const files = sourceFiles(SRC).map((path) => ({ path, text: readFileSync(path, "utf8") }));

describe("task 1 safety gate: no route reads user input", () => {
  it("finds the source files to scan", () => {
    expect(files.map((f) => f.path.split("/").pop()).sort()).toEqual(
      expect.arrayContaining(["server.ts", "proof.ts", "main.ts", "config.ts"]),
    );
  });

  it("never touches request data", () => {
    const requestAccess =
      /\b(req|request|_req)\.(query|body|params|headers|header|get|url|originalUrl|path|hostname|host|ip|cookies)\b/;
    for (const file of files) {
      expect(file.text, `${file.path} reads request data`).not.toMatch(requestAccess);
    }
  });

  it("registers no body parser", () => {
    for (const file of files) {
      expect(file.text, `${file.path} adds a body parser`).not.toMatch(
        /express\.(json|urlencoded|text|raw)|body-parser|bodyParser/,
      );
    }
  });

  it("declares only the two allowed routes", () => {
    const server = files.find((f) => f.path.endsWith("server.ts"))!;
    const routes = [
      ...server.text.matchAll(/app\.(get|post|put|patch|delete|all|options)\(\s*"([^"]+)"/g),
    ].map((m) => `${m[1]!.toUpperCase()} ${m[2]}`);
    expect(routes.sort()).toEqual(["GET /healthz", "GET /proof.jpg"]);
  });

  it("names the request parameter _req in every handler, so unused input is visible", () => {
    const server = files.find((f) => f.path.endsWith("server.ts"))!;
    expect(server.text).not.toMatch(/\(\s*req\s*[,)]/);
  });

  it("keeps the proof URL a plain string constant, not read from the environment", () => {
    const proof = files.find((f) => f.path.endsWith("proof.ts"))!;
    expect(proof.text).toMatch(/export const PROOF_URL = "https:\/\/example\.com";/);
    expect(proof.text).not.toMatch(/process\.env/);
  });
});
