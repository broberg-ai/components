// F485.7 fixture — every line ending in «RCE» must go RED; every line ending in «SAFE» must stay green.
// The public Semgrep packs found NOTHING in this file on 9 Dec 2026; the fleet rule (security-gate/rules) does.
import { Hono } from "hono";
import { exec, execSync, spawn } from "node:child_process";
import * as cp from "node:child_process";
import vm from "node:vm";

const app = new Hono();
app.get("/a", (c) => { exec(c.req.query("cmd") ?? ""); return c.text("ok"); }); // RCE
app.get("/b", (c) => c.text(execSync("ls " + c.req.query("dir")).toString())); // RCE
app.post("/c", async (c) => { const { expr } = await c.req.json(); return c.json({ v: eval(expr) }); }); // RCE
app.post("/d", async (c) => { const body = await c.req.json(); return c.json({ v: new Function(body.code)() }); }); // RCE
app.post("/e", async (c) => { const { cmd } = await c.req.json(); Bun.spawn(["sh", "-c", cmd]); return c.text("ok"); }); // RCE
app.get("/f", (c) => { cp.spawn(c.req.param("bin"), [], { shell: true }); return c.text("ok"); }); // RCE
app.post("/g", async (c) => { const code = await c.req.text(); return c.json({ v: vm.runInNewContext(code) }); }); // RCE
app.get("/h", (c) => { exec("ls -la"); return c.text("ok"); }); // SAFE
app.get("/i", (c) => { const n = Number(c.req.query("n")); return c.json({ v: eval("1 + 1") + n }); }); // SAFE
app.get("/j", (c) => { spawn("git", ["status"]); return c.text(c.req.query("x") ?? ""); }); // SAFE
app.get("/k", (c) => { const m = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? ""); return c.text(m?.[1] ? "y" : "n"); }); // SAFE

// Next.js route handler / Bun.serve — the fetch-style Request
export async function POST(request: Request) { const { code } = await request.json(); return Response.json({ v: eval(code) }); } // RCE

export default app;
