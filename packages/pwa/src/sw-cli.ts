/// <reference types="node" />
// F021.14 — `pwa-sw`: write public/pwa-sw.global.js with a build stamp. Logic here so tests can call it.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { resolveBuildId, stampWorker } from "./sw-stamp.js";

const USAGE = "usage: pwa-sw [--out public/pwa-sw.global.js] [--build-id <id>]";

export interface SwCliDeps {
  env: Record<string, string | undefined>;
  /** The unstamped worker (dist/pwa-sw.global.js). */
  readWorker: () => string;
  git?: () => string | null;
  now?: () => Date;
  log?: (line: string) => void;
}

const gitSha = (): string | null => {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { stdio: ["ignore", "pipe", "ignore"] }).toString();
  } catch {
    return null; // not a git checkout (e.g. a Docker build context) — the next source is tried
  }
};

export function main(argv: string[], deps: SwCliDeps): number {
  const arg = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--help")) {
    (deps.log ?? console.log)(USAGE);
    return 0;
  }
  const out = arg("out") ?? "public/pwa-sw.global.js";
  const build = resolveBuildId({ flag: arg("build-id"), env: deps.env, git: deps.git ?? gitSha, now: deps.now ?? (() => new Date()) });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, stampWorker(deps.readWorker(), build.id));
  (deps.log ?? console.log)(`pwa-sw: wrote ${out} with build ${build.id} (from ${build.from})`);
  return 0;
}

export const readBundledWorker = (): string => readFileSync(new URL("./pwa-sw.global.js", import.meta.url), "utf8");
