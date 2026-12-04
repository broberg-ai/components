// F021.14 — the build stamp: every deploy gives the service worker new bytes (so the browser installs a
// new worker and «Ny version klar» appears), and the same commit gives the same bytes (no false update).
import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { BUILD_ID_ENV, resolveBuildId, stampWorker } from "../src/sw-stamp";
import { main } from "../src/sw-cli";

const WORKER = new URL("../dist/pwa-sw.global.js", import.meta.url);
const noGit = () => null;
const fixedNow = () => new Date("2026-12-04T12:00:00.000Z");

describe("resolveBuildId — first source that exists wins, and it says which", () => {
  it("--build-id beats every env var and git", () => {
    expect(resolveBuildId({ flag: "v42", env: { BUILD_ID: "b", GIT_SHA: "g" }, git: () => "abc", now: fixedNow })).toEqual({ id: "v42", from: "--build-id" });
  });
  it("env vars in order: BUILD_ID, GIT_SHA, SOURCE_VERSION, FLY_IMAGE_REF", () => {
    expect(BUILD_ID_ENV).toEqual(["BUILD_ID", "GIT_SHA", "SOURCE_VERSION", "FLY_IMAGE_REF"]);
    expect(resolveBuildId({ env: { GIT_SHA: "g1", FLY_IMAGE_REF: "f" }, git: noGit, now: fixedNow })).toEqual({ id: "g1", from: "GIT_SHA" });
    expect(resolveBuildId({ env: { FLY_IMAGE_REF: "registry.fly.io/app:deployment-01" }, git: noGit, now: fixedNow }).from).toBe("FLY_IMAGE_REF");
  });
  it("blank values are skipped, then git, then the time", () => {
    expect(resolveBuildId({ flag: " ", env: { BUILD_ID: "" }, git: () => "1a2b3c4\n", now: fixedNow })).toEqual({ id: "1a2b3c4", from: "git" });
    expect(resolveBuildId({ env: {}, git: noGit, now: fixedNow })).toEqual({ id: "2026-12-04T12:00:00.000Z", from: "time" });
  });
});

describe("stampWorker", () => {
  it("different ids → different bytes; the same id → identical bytes", () => {
    expect(stampWorker("BODY", "a")).not.toBe(stampWorker("BODY", "b"));
    expect(stampWorker("BODY", "a")).toBe(stampWorker("BODY", "a"));
  });
  it("puts the id on the first line as a safe string literal, then the unchanged body", () => {
    expect(stampWorker("BODY", 'x"; evil()')).toBe('self.BROBERG_PWA_BUILD = "x\\"; evil()";\nBODY');
  });
});

describe("pwa-sw CLI", () => {
  it("writes the stamped worker to --out and reports the source", () => {
    const dir = mkdtempSync(join(tmpdir(), "pwa-sw-"));
    const out = join(dir, "public", "pwa-sw.global.js");
    const logs: string[] = [];
    expect(main(["--out", out], { env: { GIT_SHA: "abc1234" }, readWorker: () => "BODY", git: noGit, log: (l) => logs.push(l) })).toBe(0);
    expect(readFileSync(out, "utf8")).toBe('self.BROBERG_PWA_BUILD = "abc1234";\nBODY');
    expect(logs).toEqual([`pwa-sw: wrote ${out} with build abc1234 (from GIT_SHA)`]);
  });
});

describe("the stamped BUILT worker still works (evaluated as the browser loads it)", () => {
  it("attaches the SKIP_WAITING listener and exposes the build id", () => {
    expect(existsSync(WORKER)).toBe(true); // build first (CI builds before testing)
    const src = stampWorker(readFileSync(WORKER, "utf8"), "deploy-7");
    const listeners: Array<(e: { data: unknown }) => void> = [];
    let skipped = 0;
    const self: Record<string, unknown> = {
      addEventListener: (type: string, fn: (e: { data: unknown }) => void) => type === "message" && listeners.push(fn),
      skipWaiting: async () => void skipped++,
    };
    runInNewContext(src, { self, globalThis: self });
    expect((self.BrobergPwa as { build: string }).build).toBe("deploy-7");
    expect(listeners.length).toBe(1);
    listeners[0]!({ data: { type: "SKIP_WAITING" } });
    expect(skipped).toBe(1);
  });
});
