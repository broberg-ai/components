import { describe, expect, it } from "vitest";
import { securityBehind, SECURITY_NOTE, versionsInUse } from "./security-behind";
import { DATA } from "../../scripts/inventory-data.mjs";

const rows = (DATA as Array<{ items?: unknown[] }>).flatMap((L) => (L.items ?? []) as Array<{ pkg?: string; ver?: string; sec?: { v: string; why: string; since?: string }[] }>);

describe("F039.9 — behind on a security release is its own signal", () => {
  it("the real case: buddy on @broberg/secret-scan 0.5.0 is told it is behind, with the reason and where to move", () => {
    const r = securityBehind([{ pkg: "@broberg/secret-scan", version: "0.5.0" }], rows);
    expect(r).toHaveLength(1);
    expect(r[0]!.pkg).toBe("@broberg/secret-scan");
    expect(r[0]!.have).toBe("0.5.0");
    expect(r[0]!.move_to).toBe(rows.find((x) => x.pkg === "@broberg/secret-scan")!.ver);
    expect(r[0]!.fixes.map((f) => f.v)).toStrictEqual(["0.7.0"]); // 0.12.1's defect only ever existed in 0.12.0
    expect(r[0]!.fixes[0]!.why).toMatch(/quoted/i);
  });

  it("a `since` bound keeps a later-introduced defect off older versions, and on the affected one", () => {
    const at12 = securityBehind([{ pkg: "@broberg/secret-scan", version: "0.12.0" }], rows);
    expect(at12[0]!.fixes.map((f) => f.v)).toStrictEqual(["0.12.1"]);
  });

  it("a CURRENT session gets nothing at all", () => {
    const cur = rows.find((x) => x.pkg === "@broberg/secret-scan")!.ver!;
    expect(securityBehind([{ pkg: "@broberg/secret-scan", version: cur }], rows)).toStrictEqual([]);
  });

  it("NEGATIVE CONTROL: an UNMARKED package yields nothing — and nothing claims it is clean", () => {
    const r = securityBehind([{ pkg: "@broberg/theme", version: "0.1.0" }], rows);
    expect(r).toStrictEqual([]);
    expect(SECURITY_NOTE).not.toMatch(/no (known )?security (issues|problems)|is (safe|secure|clean)/i);
  });

  it("the served wording announces a POSSIBILITY, not a task", () => {
    expect(SECURITY_NOTE).toMatch(/possibility, not a task/i);
    expect(SECURITY_NOTE).toMatch(/Christian's decision/);
    expect(SECURITY_NOTE).not.toMatch(/\b(must|you need to|upgrade now|required)\b/i);
  });

  it("marks are set by the owner in the roster source — every mark has a version and a one-line reason", () => {
    const marked = rows.filter((r) => r.sec?.length);
    expect(marked.length).toBeGreaterThan(0);
    for (const r of marked) for (const m of r.sec!) {
      expect(m.v).toMatch(/^\d+\.\d+\.\d+$/);
      expect(m.why.length).toBeGreaterThan(20);
      expect(m.why).not.toContain("\n");
    }
  });
});

describe("F039.11 — the warning is about what the repo HAS, not what a session once reported", () => {
  const S = "@broberg/secret-scan";
  const judge = (enrolled: { pkg: string; version: string }[], measured: { pkg: string; range: string; at: string; installed?: string; installed_unknown?: string }[]) =>
    securityBehind(versionsInUse(enrolled, measured), rows).map(({ pkg, have, basis, at }) => ({ pkg, have, basis, at }));

  it("trail: upgraded, but the old report still stands → no warning", () => {
    expect(judge([{ pkg: S, version: "0.5.1" }], [{ pkg: S, range: "^0.16.5", installed: "0.16.5", at: "packages/shared/package.json" }])).toStrictEqual([]);
  });

  it("in the repo but never enrolled → warned", () => {
    expect(judge([], [{ pkg: S, range: "0.5.0", installed: "0.5.0", at: "package.json" }])).toStrictEqual([{ pkg: S, have: "0.5.0", basis: "installed", at: ["package.json"] }]);
  });

  it("reported as current while an older one is installed in one of three places → that place is named", () => {
    const at = (path: string, installed: string) => ({ pkg: S, range: "*", installed, at: path });
    expect(judge([{ pkg: S, version: "0.16.5" }], [at("a/package.json", "0.5.0"), at("b/package.json", "0.16.5"), at("c/package.json", "0.5.0")]))
      .toStrictEqual([{ pkg: S, have: "0.5.0", basis: "installed", at: ["a/package.json", "c/package.json"] }]);
  });

  it("no readable lockfile: an exact pin counts, a bare range does not, and then the report is all there is", () => {
    const unknown = (range: string) => [{ pkg: S, range, installed_unknown: "no lockfile committed", at: "package.json" }];
    expect(judge([{ pkg: S, version: "0.16.5" }], unknown("0.5.0"))).toStrictEqual([{ pkg: S, have: "0.5.0", basis: "pinned", at: ["package.json"] }]);
    expect(judge([], unknown("^0.5.0"))).toStrictEqual([]);
    expect(judge([{ pkg: S, version: "0.5.0" }], unknown("^0.5.0"))).toStrictEqual([{ pkg: S, have: "0.5.0", basis: "self_reported", at: undefined }]);
    expect(judge([{ pkg: S, version: "0.5.0" }], [])).toStrictEqual([{ pkg: S, have: "0.5.0", basis: "self_reported", at: undefined }]);
  });
});
