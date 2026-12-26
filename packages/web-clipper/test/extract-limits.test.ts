// @vitest-environment jsdom
// F099.29 — a small page of nested tags must not freeze the extractor (jam #102010: 5 KB took 10.8 s, 15 KB
// overflowed the stack). On a server that is everybody's problem, not one tab's.
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { articleExtractor, createArticleExtractor, extractArticle, NothingToClipError, htmlToMarkdown, PageTooComplexError } from "../src/extract";

const url = new URL("https://example.com/post");
const doc = (body: string) => new JSDOM(`<html><head><title>t</title></head><body>${body}</body></html>`, { url: url.href }).window.document;
const P = "<p>Ord og flere ord, som udgør en almindelig sætning i en artikel.</p>";
const deep = (n: number, inner = P) => "<div>".repeat(n) + inner + "</div>".repeat(n);
/** ms spent, and the error if there was one. */
const timed = async (f: () => unknown) => {
  const t0 = performance.now();
  const error = await Promise.resolve().then(f).then(() => null, (e: unknown) => e);
  return { ms: performance.now() - t0, error };
};

describe("F099.29 — the article extractor's limit", () => {
  it("nested pages are refused at once: jam's 1,000 divs, 3,000 that overflowed the stack, and many deep branches", async () => {
    for (const body of [deep(1000), deep(3000), deep(400).repeat(4)]) {
      const d = doc(body);
      const r = await timed(() => extractArticle(d));
      expect(r.error).toBeInstanceOf(PageTooComplexError);
      expect(r.ms).toBeLessThan(1000);
    }
  });

  it("the reason is told, and code that handles NothingToClipError still catches it", async () => {
    const d = doc(deep(1000));
    for (const x of [articleExtractor, createArticleExtractor({ images: true })]) {
      const { error } = await timed(() => x.extract(d, url));
      expect(error).toBeInstanceOf(PageTooComplexError);
      expect(error).toBeInstanceOf(NothingToClipError);
      expect((error as Error).name).toBe("PageTooComplexError");
      expect((error as Error).message).toMatch(/https:\/\/example\.com\/post.*nested too deeply/);
    }
  });

  it("the caller sets the limit, for text and with images", async () => {
    const d = doc(deep(60));
    expect(extractArticle(d)?.markdown).toContain("almindelig sætning");
    expect(() => extractArticle(d, { maxWork: 1000 })).toThrow(PageTooComplexError);
    expect((await timed(() => createArticleExtractor({ maxWork: 1000 }).extract(d, url))).error).toBeInstanceOf(PageTooComplexError);
    expect((await timed(() => createArticleExtractor({ maxWork: 1000, images: true }).extract(d, url))).error).toBeInstanceOf(PageTooComplexError);
    expect((await createArticleExtractor({ maxWork: Infinity }).extract(d, url)).units).toHaveLength(1);
  });

  it("a very long page still clips whole: 5,000 paragraphs, first and last", () => {
    const body = Array.from({ length: 5000 }, (_, i) => `<p>Afsnit nummer ${i + 1} i en meget lang artikel.</p>`).join("");
    const md = extractArticle(doc(`<article>${body}</article>`))!.markdown;
    expect([md.includes("Afsnit nummer 1 i"), md.includes("Afsnit nummer 5000 i"), md.split("\n\n").length]).toEqual([true, true, 5000]);
  });

  it("a wide page is linear: 20,000 paragraphs to markdown in moments (turndown 7.2.4 was quadratic)", async () => {
    const r = await timed(() => expect(htmlToMarkdown(P.repeat(20_000)).length).toBeGreaterThan(1_000_000));
    expect(r.error).toBeNull();
    expect(r.ms).toBeLessThan(8000);
  });
});
