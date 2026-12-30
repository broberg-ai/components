// F115.2 — CodeQL js/polynomial-redos: caller-supplied strings must not take quadratic time.
import { checkMailIntegrity } from "../src/integrity.js";
import { describe, it, expect } from 'vitest';
import { senderDomain } from '../src/verify';

const fast = (fn: () => unknown) => { const t = Date.now(); try { fn(); } catch { /* a refusal is fine; slowness is not */ } return Date.now() - t; };

describe('F115.2 — senderDomain on hostile input', () => {
  it('a 200k run of "<" is handled in linear time', () => {
    expect(fast(() => senderDomain('<'.repeat(200_000)))).toBeLessThan(500);
  });
  it('still reads "Name <a@b.dk>" and a bare domain', () => {
    expect(senderDomain('Navn <hej@Eksempel.dk>')).toBe('eksempel.dk');
    expect(senderDomain('eksempel.dk')).toBe('eksempel.dk');
  });
});

// F005.32 — beacon #102462: a document of unclosed tags took time that grows with the square of its length, on every send.
describe("checkMailIntegrity on tags that never close", () => {
  const check = (html: string) => checkMailIntegrity({ subject: "s", html });

  it.each(["<img ", "<img", "<style ", "<script>", "<style></script>", "<img src", "<a href=", "<img x='", "undefined ", "> ", "{{", "${a", "cid:"])("«%s» again and again, 400,000 characters: done in a moment", (piece) => {
    const html = piece.repeat(Math.ceil(400_000 / piece.length));
    const t0 = performance.now();
    check(html);
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it("finds what the patterns it replaced found, on 20,000 made-up documents", () => {
    // The two patterns as they stood in 0.27.1.
    const IMG = /<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi, STYLE = /<(style|script)\b[\s\S]*?<\/\1>/gi;
    const parts = ["<img", "<IMG", "<imgx", " ", "\n", "src", " src=", " SRC = ", "=", '"', "'", ">", "/>", "a.png", "https://x.dk/a.png", "cid:logo", "<style", "<Style>", "</style>", "</STYLE>", "<script", "</script>", "<styles>", "<p>", "undefined", "{navn}", "[object Object]", "ø"];
    let seed = 1; const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    let images = 0, styles = 0;
    for (let i = 0; i < 20_000; i++) {
      const html = "<p>" + Array.from({ length: 1 + next(24) }, () => parts[next(parts.length)]).join("");
      const found = check(html).findings;
      const oldImages = [...html.matchAll(IMG)].map((m) => (m[1] ?? m[2] ?? m[3] ?? "").trim()).filter((v) => !/^(?:https?:|cid:|data:|\/\/)/i.test(v)).map((v) => v || "(empty src)");
      expect([html, found.filter((f) => f.check === "images").map((f) => f.value)]).toEqual([html, oldImages]);
      let kept = "", at = 0;
      for (const m of html.matchAll(STYLE)) { kept += html.slice(at, m.index); at = m.index + m[0].length; }
      kept += html.slice(at);
      expect([html, found.filter((f) => f.check === "single-brace").length, found.filter((f) => f.check === "object-value").length]).toEqual([html, kept.split("{navn}").length - 1 - (kept.match(/[{$]\{navn\}|\{navn\}\}/g)?.length ?? 0), kept.split("[object Object]").length - 1]);
      images += oldImages.length; styles += Number(kept !== html);
    }
    expect([images > 500, styles > 500]).toEqual([true, true]); // the documents did contain both
  });
});
