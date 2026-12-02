/**
 * Public-server gate (requirement 2.9, safety rule 0).
 *
 * Task 2 builds the safety layer (src/safety) and a minimal runner (src/scan), but NO public route may
 * use them yet. Until task 3 passes its gate, the deployed server opens only the hardcoded proof URL.
 *
 * This test scans the entry-point files, which are the only ones the deployed server runs from a request,
 * and fails the build if they:
 *   - read request data,
 *   - add a body parser or an extra route,
 *   - import the safety or scan modules (which would let a user URL reach a browser),
 *   - read the proof URL from the environment.
 *
 * Task 3 deletes this file and replaces it with a test that only POST /api/scans reads a URL.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");

/** Top-level source files only: server, main, proof, config, constants, logger. */
const entryFiles = readdirSync(SRC, { withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith(".ts") && !e.name.endsWith(".test.ts"))
  .map((e) => ({ name: e.name, text: readFileSync(join(SRC, e.name), "utf8") }));

const byName = (name: string) => entryFiles.find((f) => f.name === name)!;

describe("public-server gate: no route can use a user URL yet", () => {
  it("finds the entry-point files to scan", () => {
    expect(entryFiles.map((f) => f.name).sort()).toEqual(
      expect.arrayContaining(["server.ts", "proof.ts", "main.ts", "config.ts"]),
    );
  });

  it("never touches request data", () => {
    const requestAccess =
      /\b(req|request|_req)\.(query|body|params|headers|header|get|url|originalUrl|path|hostname|host|ip|cookies)\b/;
    for (const file of entryFiles) {
      expect(file.text, `${file.name} reads request data`).not.toMatch(requestAccess);
    }
  });

  it("registers no body parser", () => {
    for (const file of entryFiles) {
      expect(file.text, `${file.name} adds a body parser`).not.toMatch(
        /express\.(json|urlencoded|text|raw)|body-parser|bodyParser/,
      );
    }
  });

  it("declares only the two allowed routes", () => {
    const routes = [
      ...byName("server.ts").text.matchAll(
        /app\.(get|post|put|patch|delete|all|options)\(\s*"([^"]+)"/g,
      ),
    ].map((m) => `${m[1]!.toUpperCase()} ${m[2]}`);
    expect(routes.sort()).toEqual(["GET /healthz", "GET /proof.jpg"]);
  });

  it("names the request parameter _req in every handler, so unused input is visible", () => {
    expect(byName("server.ts").text).not.toMatch(/\(\s*req\s*[,)]/);
  });

  it("does not import the safety or scan modules from any entry point", () => {
    for (const file of entryFiles) {
      expect(file.text, `${file.name} imports a module that can open user URLs`).not.toMatch(
        /from\s+["']\.\/(safety|scan)\//,
      );
    }
  });

  it("keeps the proof URL a plain string constant, not read from the environment", () => {
    const proof = byName("proof.ts");
    expect(proof.text).toMatch(/export const PROOF_URL = "https:\/\/example\.com";/);
    expect(proof.text).not.toMatch(/process\.env/);
  });

  it("does not read the environment outside config.ts", () => {
    for (const file of entryFiles.filter((f) => f.name !== "config.ts")) {
      expect(file.text, `${file.name} reads process.env`).not.toMatch(/process\.env\b/);
    }
  });
});
