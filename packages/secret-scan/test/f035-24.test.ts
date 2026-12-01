// F035.24 — an env READ is not a secret (cardmem #58524, 1/12 2026).
// F090.15 — a storage PATH behind key= is not a secret (found fixing F090.14).
//
// Both blocked real commits at the fleet pre-commit (layer 3 runs this package):
// buddy-F432.19 on `secretAccessKey = env.X?.trim()`, and any code that builds an
// object-storage URL with `?key=meetings/<id>/video/3.webm`. CI's gitleaks layer
// already lets the path through (secret-gate-v2.2), so the two layers disagreed.
import { describe, expect, it } from "vitest";
import { redactSecrets } from "../src/index";

const labels = (text: string) => redactSecrets(text).findings.map((f) => f.label);

// AWS's published documentation specimen, split so this file is not itself
// credential-shaped (same reason as f035-13.test.ts). The token= controls below
// are split the same way — the fleet gate's own gitleaks run reads this file.
const SECRET = "wJalrXUtnFEMI/K7MDENG/" + "bPxRfiCYEXAMPLEKEY";

describe("F035.24 — aws-secret-access-key does not fire on an env lookup", () => {
  it("the exact line from the report produces no finding", () => {
    expect(labels("const secretAccessKey = env.TALK_CORPUS_R2_SECRET_ACCESS_KEY?.trim();")).toEqual([]);
  });

  it.each([
    ["env.NAME", "secretAccessKey = env.R2_SECRET_ACCESS_KEY_FOR_TALK;"],
    ["process.env.NAME", "const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY_PROD;"],
    ["Bun.env.NAME", "secretAccessKey: Bun.env.R2_SECRET_ACCESS_KEY_PROD,"],
    ["import.meta.env.NAME", "secretAccessKey: import.meta.env.VITE_R2_SECRET_ACCESS_KEY,"],
    ["optional chaining on env", "secretAccessKey = process.env?.R2_SECRET_ACCESS_KEY_PROD;"],
    ["a call after the read", "secretAccessKey = process.env.R2_SECRET_ACCESS_KEY_PROD.trim();"],
    ["a non-null assertion", "secretAccessKey: process.env.R2_SECRET_ACCESS_KEY_PROD!,"],
    ["a ?? fallback", "secretAccessKey: process.env.R2_SECRET_ACCESS_KEY_PROD ?? '',"],
    ["a call with ?. and ?? fallback", "secretAccessKey = env.R2_SECRET_ACCESS_KEY_PROD?.trim() ?? \"\";"],
    ["inside a call's arguments", "createClient({ secretAccessKey: env.R2_SECRET_ACCESS_KEY_PROD?.trim() })"],
  ])("%s → no finding", (_name, line) => {
    expect(labels(line)).not.toContain("aws-secret-access-key");
  });

  it.each([
    ["quoted after =", `secretAccessKey = "${SECRET}";`],
    ["unquoted env file", `aws_secret_access_key=${SECRET}`],
    ["object field", `{ secretAccessKey: '${SECRET}' }`],
  ])("control — a real key %s is still caught", (_name, line) => {
    const r = redactSecrets(line);
    expect(r.findings.map((f) => f.label)).toContain("aws-secret-access-key");
    expect(r.redacted).not.toContain(SECRET);
  });
});

describe("F090.15 — labeled-token-param does not fire on a storage path", () => {
  // The same three shapes secret-gate/selftest.sh plants for gitleaks (F090.14).
  it.each([
    ["key=…/video/N.webm", 'const url = "/api/files?key=meetings/01hq3x9k2m4n5p6q7r8s9t0vwx/video/123.webm"'],
    ["key=…/avatar-N.png", "fetch('https://cdn.example/get?key=uploads/2026/11/Ab3dE5fG7hJ9kL1mN3pQ/avatar-4821.png')"],
    ["token=…/report-….csv", "token=exports/a1b2c3d4e5f6/report-Q9wErTy7UiOp3AsD.csv"],
  ])("%s → no finding", (_name, line) => {
    expect(labels(line)).not.toContain("labeled-token-param");
  });

  it("control — a real-shaped token= value still fires", () => {
    expect(labels("url = https://x.example/hook?tok" + "en=Z9aB3dE5fG7hJ9kL1mN3pQ5rS7tV9wX1")).toContain("labeled-token-param");
  });

  it("control — a token that contains / but no file extension still fires", () => {
    expect(labels("tok" + "en=Ab3dE5fG7hJ9kL1mN3pQ5rS/7tV9wX1yZ")).toContain("labeled-token-param");
  });
});
