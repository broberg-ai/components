// F042.6 — HEIC decoded by heif-convert in a process of its own (firstcoat #101233).
// Failure, time limit and order are tested with a stand-in program; the pictures with the real one.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HeicDecoderError, ImageRefusedError, transformImage } from "../src/index";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const PATH = process.env.PATH!, TMP = process.env.TMPDIR;
const OWN = { heicDecoder: "heif-convert", keepOriginal: true } as const;
const codeOf = (p: Promise<unknown>) => p.then(() => "no error", (e) => (e instanceof HeicDecoderError ? e.code : `other: ${e}`));

describe("with a stand-in for heif-convert", () => {
  let dir: string, tmp: string;
  /** `body` runs with `out` (the file to write), `jpeg` (an upright picture), `log(line)` and `fs`. */
  const standIn = (body: string) => {
    const file = join(dir, "heif-convert");
    writeFileSync(file, `#!${process.execPath}\nconst fs = require("node:fs");\nconst out = process.argv.at(-1), jpeg = ${JSON.stringify(join(dir, "in.jpg"))};\nconst log = (l) => fs.appendFileSync(${JSON.stringify(join(dir, "log"))}, l + "\\n");\n${body}\n`);
    chmodSync(file, 0o755);
  };
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "heif-standin-")); tmp = mkdtempSync(join(tmpdir(), "heif-tmp-"));
    process.env.PATH = `${dir}${delimiter}${PATH}`; process.env.TMPDIR = tmp;
    // The pixels are upright (200×400), and the tag still says «turn me»: what a decoder that forgets the tag gives.
    writeFileSync(join(dir, "in.jpg"), await sharp({ create: { width: 200, height: 400, channels: 3, background: "#c83c1e" } }).withMetadata({ orientation: 6 }).jpeg().toBuffer());
  });
  afterEach(() => {
    process.env.PATH = PATH;
    if (TMP === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = TMP;
    rmSync(dir, { recursive: true, force: true }); rmSync(tmp, { recursive: true, force: true });
  });
  const leftovers = () => readdirSync(tmp);

  it("a picture whose tag was left behind is turned once, not twice, and nothing is left on disk", async () => {
    standIn("fs.copyFileSync(jpeg, out);");
    const r = await transformImage(fixture("gps-orient6.heic"), OWN);
    expect([r.variants[0]!.width, r.variants[0]!.height]).toEqual([200, 400]);
    expect((await sharp(r.variants[0]!.bytes).metadata()).exif).toBeUndefined();
    expect(leftovers()).toEqual([]);
  });

  it("a file with several pictures gives the first", async () => {
    standIn('fs.copyFileSync(jpeg, out.replace(/\\.jpg$/, "-1.jpg")); fs.writeFileSync(out.replace(/\\.jpg$/, "-2.jpg"), "x");');
    expect((await transformImage(fixture("sample.heic"), OWN)).variants[0]!.width).toBe(200);
  });

  it("one photo at a time, and the server answers meanwhile", async () => {
    // The first program is held until we let it go, so nothing here depends on how fast a program starts. Each photo
    // gets its folder before its program does: a second folder while the first program runs is a second photo under way.
    standIn(`log("start"); const go = () => { if (!fs.existsSync(${JSON.stringify(join(dir, "go"))})) return setTimeout(go, 10); fs.copyFileSync(jpeg, out); log("end"); }; go();`);
    const log = () => { try { return readFileSync(join(dir, "log"), "utf8").trim().split("\n"); } catch { return []; } };
    const all = Promise.all([1, 2, 3].map(() => transformImage(fixture("sample.heic"), OWN)));
    await vi.waitFor(() => expect(log()).toContain("start"), { timeout: 20_000 }); // we get to look while it runs: the thread is free
    const under = leftovers().length;
    writeFileSync(join(dir, "go"), "");
    await all;
    expect([under, log()]).toEqual([1, ["start", "end", "start", "end", "start", "end"]]);
  }, 30_000);

  it("fails: says why, and does not fall back to the built-in decoder", async () => {
    standIn('console.error("Could not read HEIF file"); process.exit(1);');
    const p = transformImage(fixture("sample.heic"), OWN);
    expect(await codeOf(p)).toBe("failed");
    await expect(p).rejects.toThrow("Could not read HEIF file");
    standIn("process.exit(0);"); // says it went well and wrote nothing
    expect(await codeOf(transformImage(fixture("sample.heic"), OWN))).toBe("failed");
    expect(leftovers()).toEqual([]);
  });

  it("a photo over the limit is refused without starting the program", async () => {
    standIn('log("start"); fs.copyFileSync(jpeg, out);');
    const code = (maxPixels: number) => transformImage(fixture("sample.heic"), { ...OWN, maxPixels }).then(() => "read", (e) => e.code);
    expect([await code(1200 * 800 - 1), readdirSync(dir).includes("log")]).toEqual(["too_large", false]);
    expect([await code(1200 * 800), readdirSync(dir).includes("log")]).toEqual(["read", true]);
  });

  it("a photo that unpacks to more than its header said is refused before it is worked on", async () => {
    writeFileSync(join(dir, "in.jpg"), await sharp({ create: { width: 1300, height: 800, channels: 3, background: "#888" } }).jpeg().toBuffer());
    standIn("fs.copyFileSync(jpeg, out);"); // the header says 1200 × 800
    const e = await transformImage(fixture("sample.heic"), { ...OWN, maxPixels: 1_000_000 }).catch((x) => x);
    expect([e instanceof ImageRefusedError, e.code]).toEqual([true, "too_large"]);
  });

  it("the photo after a failed one is read", async () => {
    standIn("process.exit(1);");
    expect(await codeOf(transformImage(fixture("sample.heic"), OWN))).toBe("failed");
    standIn("fs.copyFileSync(jpeg, out);");
    expect((await transformImage(fixture("sample.heic"), OWN)).variants).toHaveLength(1);
  });

  it("over the time limit: stopped", async () => {
    standIn("setTimeout(() => {}, 60_000);");
    expect(await codeOf(transformImage(fixture("sample.heic"), { ...OWN, heicTimeoutMs: 400 }))).toBe("timeout");
    expect(leftovers()).toEqual([]);
  });

  it("not installed: says so", async () => {
    process.env.PATH = dir;
    expect(await codeOf(transformImage(fixture("sample.heic"), OWN))).toBe("not-installed");
  });

  it("is not started for other pictures, nor without the option", async () => {
    standIn('log("start"); process.exit(1);');
    await transformImage(readFileSync(join(dir, "in.jpg")), OWN);
    await transformImage(fixture("sample.heic"), { keepOriginal: true });
    expect(readdirSync(dir)).not.toContain("log");
  });
});

const installed = (() => { try { execFileSync("which", ["heif-convert"], { stdio: "ignore" }); return true; } catch { return false; } })();
// In CI it must be there: a missing program is red, not skipped.
describe.skipIf(!installed && !process.env.CI)("with the real heif-convert", () => {
  it("both photos: same size and nearly the same colours as the built-in decoder", async () => {
    for (const name of ["sample.heic", "gps-orient6.heic"]) {
      const [own, builtin] = await Promise.all([transformImage(fixture(name), OWN), transformImage(fixture(name), { keepOriginal: true })]);
      const [a, b] = [own.variants[0]!, builtin.variants[0]!];
      expect([name, a.width, a.height, a.contentType]).toEqual([name, b.width, b.height, b.contentType]);
      const small = async (v: Uint8Array) => [...(await sharp(v).resize(4, 4, { fit: "fill" }).removeAlpha().raw().toBuffer())];
      const [x, y] = [await small(a.bytes), await small(b.bytes)];
      expect(Math.max(...x.map((v, i) => Math.abs(v - y[i]!)))).toBeLessThan(16);
    }
  });

  it("the source's EXIF is kept when asked for, upright, and gone otherwise", async () => {
    const kept = await transformImage(fixture("gps-orient6.heic"), { ...OWN, keepMetadata: true });
    const m = await sharp(kept.variants[0]!.bytes).metadata();
    expect([kept.metadataKept, m.width, m.height, m.orientation ?? 1, m.exif?.includes(Buffer.from("TestCam"))]).toEqual([true, 200, 400, 1, true]);
    const gone = await transformImage(fixture("gps-orient6.heic"), OWN);
    expect((await sharp(gone.variants[0]!.bytes).metadata()).exif).toBeUndefined();
  });

  it("a damaged photo: failed", async () => {
    expect(await codeOf(transformImage(fixture("sample.heic").subarray(0, 400), OWN))).toBe("failed");
  });
});
