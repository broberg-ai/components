/// <reference types="node" />
// F021.14 — build stamp for the classic service worker.
//
// A browser installs a new service worker only when the bytes of sw.js, or of a script it
// importScripts(), change. An app that copies pwa-sw.global.js into public/ and keeps a static
// sw.js ships the SAME bytes on every deploy, so «Ny version klar» never appears (vn-leker, 25/11).
// `pwa-sw` writes the worker with one stamped first line: a new build id = new bytes = a new worker.
// The same id gives the same bytes, so rebuilding one commit never announces a version that is not new.

/** Where a build id may come from, in the order they are tried. */
export const BUILD_ID_ENV = ["BUILD_ID", "GIT_SHA", "SOURCE_VERSION", "FLY_IMAGE_REF"] as const;

export interface BuildIdSource {
  id: string;
  /** "--build-id", an env name, "git" or "time" — printed by the CLI so nobody has to guess. */
  from: string;
}

export function resolveBuildId(opts: {
  flag?: string;
  env: Record<string, string | undefined>;
  git: () => string | null;
  now: () => Date;
}): BuildIdSource {
  if (opts.flag?.trim()) return { id: opts.flag.trim(), from: "--build-id" };
  for (const name of BUILD_ID_ENV) {
    const v = opts.env[name]?.trim();
    if (v) return { id: v, from: name };
  }
  const sha = opts.git()?.trim();
  if (sha) return { id: sha, from: "git" };
  return { id: opts.now().toISOString(), from: "time" };
}

/** The classic worker with the build id on its first line. JSON.stringify keeps any id a safe string literal. */
export function stampWorker(source: string, id: string): string {
  return `self.BROBERG_PWA_BUILD = ${JSON.stringify(id)};\n${source}`;
}
