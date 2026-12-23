// F042.6 — HEIC → JPEG with libheif's `heif-convert`, in a process of its own (firstcoat #101233).
// The built-in decoder runs on the server's own thread and takes 218 MB for a 12 MP photo; on a machine
// with one shared CPU and 256 MB that stopped every request for up to 20 seconds.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { constants, setPriority, tmpdir } from "node:os";
import { join } from "node:path";

/**
 * not-installed — `heif-convert` is not on PATH (Debian: `libheif-examples`, and on Debian 13 `libheif-plugin-libde265`)
 * failed        — it could not read the file
 * timeout       — it was stopped at `heicTimeoutMs`
 */
export type HeicDecoderErrorCode = "not-installed" | "failed" | "timeout";

export class HeicDecoderError extends Error {
  override readonly name = "HeicDecoderError";
  constructor(readonly code: HeicDecoderErrorCode, message: string) { super(message); }
}

// One photo at a time: five at once would take the memory five times.
let queue: Promise<unknown> = Promise.resolve();

export function heifConvert(heic: Buffer, timeoutMs: number): Promise<Buffer> {
  const job = queue.then(() => decode(heic, timeoutMs));
  queue = job.catch(() => undefined); // the caller gets the error from `job`; the next photo must still run
  return job;
}

async function decode(heic: Buffer, timeoutMs: number): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "media-transform-"));
  try {
    const input = join(dir, "in.heic");
    await writeFile(input, heic);
    await run(["-q", "92", input, join(dir, "out.jpg")], timeoutMs);
    // A file with several pictures becomes out-1.jpg, out-2.jpg … The first is the one the built-in decoder gives.
    const jpeg = (await readOrNull(join(dir, "out.jpg"))) ?? (await readOrNull(join(dir, "out-1.jpg")));
    if (!jpeg?.length) throw new HeicDecoderError("failed", "heif-convert wrote no picture");
    return withoutExif(jpeg);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function run(args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile("heif-convert", args, { timeout: timeoutMs, killSignal: "SIGKILL" }, (error, _stdout, stderr) => {
      if (!error) return resolve();
      if (error.code === "ENOENT") return reject(new HeicDecoderError("not-installed", "heif-convert is not installed (Debian: libheif-examples, and on Debian 13 libheif-plugin-libde265)"));
      if (error.killed) return reject(new HeicDecoderError("timeout", `heif-convert was stopped after ${timeoutMs} ms`));
      reject(new HeicDecoderError("failed", `heif-convert: ${stderr.trim().slice(0, 300) || (error.signal ? `killed by ${error.signal}` : `exit ${error.code}`)}`));
    });
    if (child.pid) {
      try {
        setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL); // the server's requests come first
      } catch {
        // Already finished, or not allowed here: it only runs at normal priority.
      }
    }
  });
}

const readOrNull = (path: string) => readFile(path).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; });

/**
 * The JPEG without its EXIF. heif-convert has turned the pixels; a version that leaves the Orientation tag
 * behind would have the picture turned a second time. The colour profile stays.
 */
function withoutExif(jpeg: Buffer): Buffer {
  const keep = [jpeg.subarray(0, 2)];
  let at = 2;
  while (at + 4 <= jpeg.length && jpeg[at] === 0xff && jpeg[at + 1] !== 0xda) {
    const next = at + 2 + jpeg.readUInt16BE(at + 2);
    if (jpeg[at + 1] !== 0xe1) keep.push(jpeg.subarray(at, next)); // APP1: EXIF and XMP
    at = next;
  }
  return Buffer.concat([...keep, jpeg.subarray(at)]);
}
