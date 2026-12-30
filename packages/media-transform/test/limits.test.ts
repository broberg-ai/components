// F042.7 — type and size are settled from the file's header, before anything is unpacked (bid #102458).
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { ImageRefusedError, transformImage, type TransformOptions } from "../src/index";

const OUT: TransformOptions = { variants: [{ name: "v", maxEdge: 100 }] };
const heic = readFileSync(new URL("./fixtures/sample.heic", import.meta.url)); // 12 bytes in: a real HEIC
const picture = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#c83c1e" } });
/** The header of a Photoshop file that says how big it is, and nothing more: whoever unpacks it fails in another way. */
const psd = (width: number, height: number) => {
  const h = Buffer.alloc(38); h.write("8BPS", 0, "latin1"); h.writeUInt16BE(1, 4); h.writeUInt16BE(3, 12); h.writeUInt32BE(height, 14); h.writeUInt32BE(width, 18); h.writeUInt16BE(8, 22); h.writeUInt16BE(3, 24);
  return h;
};
const refused = (p: Promise<unknown>) => p.then(() => "read", (e) => (e instanceof ImageRefusedError ? `${e.code}: ${e.message}` : `other: ${e}`));

describe("maxPixels", () => {
  it("over the default: refused from the header, with the measures", async () => {
    const png = await picture(7100, 7100).png().toBuffer();
    expect(png.byteLength).toBeLessThan(1_000_000);
    expect(await refused(transformImage(png, OUT))).toMatch(/^too_large: .*7100 × 7100/);
    expect(await refused(transformImage(psd(13_000, 13_000), { ...OUT, formats: ["psd"] }))).toMatch(/^too_large: .*13000 × 13000/);
  });

  it("a 48 MP phone photo is under it", async () => {
    const r = await transformImage(await picture(8064, 6048).jpeg().toBuffer(), OUT);
    expect([r.variants[0]!.width, r.variants[0]!.height]).toEqual([100, 75]);
  });

  it("the app's own limit holds for every format, to the pixel; a HEIC is not decoded first", async () => {
    for (const bytes of [await picture(100, 50).jpeg().toBuffer(), await picture(100, 50).webp().toBuffer(), await picture(100, 50).png().toBuffer()]) {
      expect(await refused(transformImage(bytes, { ...OUT, maxPixels: 4999 }))).toMatch(/^too_large/);
      expect(await refused(transformImage(bytes, { ...OUT, maxPixels: 5000 }))).toBe("read");
    }
    const { width, height } = await sharp(heic).metadata();
    // Only the container is left, so a decoder would say «failed».
    const start = heic.subarray(0, heic.byteLength - 200);
    expect(await refused(transformImage(start, { ...OUT, maxPixels: width * height - 1, heicDecoder: "heif-convert" }))).toMatch(/^too_large/);
  });

  it("a limit that is not a number above 0 is the app's mistake, not «no limit»", async () => {
    const jpeg = await picture(10, 10).jpeg().toBuffer();
    for (const maxPixels of [Number.NaN, 0, -1]) await expect(transformImage(jpeg, { ...OUT, maxPixels })).rejects.toThrow(/maxPixels/);
    expect(await refused(transformImage(jpeg, { ...OUT, maxPixels: Infinity }))).toBe("read");
  });
});

describe("formats", () => {
  const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>');

  it("Photoshop and SVG are refused unless the app asks for them", async () => {
    expect(await refused(transformImage(psd(10, 10), OUT))).toMatch(/^type: .*psd/);
    expect(await refused(transformImage(svg, OUT))).toMatch(/^type: .*svg/);
    expect((await transformImage(svg, { ...OUT, formats: ["svg"] })).variants[0]!.width).toBe(20);
  });

  it("the ones people upload are on, and a list lets in only what is on it", async () => {
    const p = picture(30, 20), all = { jpeg: await p.jpeg().toBuffer(), png: await p.png().toBuffer(), webp: await p.webp().toBuffer(), gif: await p.gif().toBuffer(), tiff: await p.tiff().toBuffer(), avif: await p.avif().toBuffer(), heic };
    for (const [name, bytes] of Object.entries(all)) {
      expect([name, await refused(transformImage(bytes, OUT))]).toEqual([name, "read"]);
      expect([name, (await refused(transformImage(bytes, { ...OUT, formats: ["jpeg"] }))).split(":")[0]]).toEqual([name, name === "jpeg" ? "read" : "type"]);
    }
  });

  it("bytes that are no picture at all: type", async () => {
    for (const b of [Buffer.from("hej"), Buffer.alloc(0), Buffer.from("%PDF-1.7 not a picture")]) expect(await refused(transformImage(b, OUT))).toMatch(/^type/);
  });
});

describe("oneAtATime", () => {
  it("the next starts when the one before is done, also when that one failed", async () => {
    const order: string[] = [];
    const run = async (name: string, bytes: Buffer, o: TransformOptions = {}) => { const how = await transformImage(bytes, { ...OUT, ...o }).then(() => "read", () => "failed"); order.push(`${name} ${how}`); };
    const big = await picture(5000, 5000).png().toBuffer(), small = await picture(10, 10).png().toBuffer();
    await Promise.all([run("big", big, { oneAtATime: true }), run("bad", Buffer.from("hej"), { oneAtATime: true }), run("small", small, { oneAtATime: true })]);
    expect(order).toEqual(["big read", "bad failed", "small read"]);
    order.length = 0;
    await Promise.all([run("big", big), run("small", small)]);
    expect(order).toEqual(["small read", "big read"]);
  });
});
