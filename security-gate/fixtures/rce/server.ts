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
app.get("/l", (c) => { spawn("sh", ["-c", c.req.query("s") ?? ""]); return c.text("ok"); }); // RCE
app.post("/m", async (c) => { const b = await c.req.json<{ cmd: string }>(); execSync(b.cmd); return c.text("ok"); }); // RCE
app.post("/n", async (c) => { const f = await c.req.parseBody<{ cmd: string }>(); exec(String(f.cmd)); return c.text("ok"); }); // RCE
app.post("/o", async (c) => { const t = await c.req.text(); cp.execFile("/bin/bash", ["-c", t]); return c.text("ok"); }); // RCE
app.get("/q", (c) => { const n = (c.req.query("n") ?? "").replace(/;/g, ""); exec(`tmux kill-session -t ${n}`); return c.text("ok"); }); // RCE
app.get("/s", (c) => { const n = (c.req.query("n") ?? "").replace(/[^A-z]/g, ""); exec(`x ${n}`); return c.text("ok"); }); // RCE
app.get("/t", (c) => { const n = (c.req.query("n") ?? "").replace(/[^.-_]/g, ""); exec(`x ${n}`); return c.text("ok"); }); // RCE
app.get("/u", (c) => { const n = (c.req.query("n") ?? "").replace(/[^\S]/g, ""); exec(`x ${n}`); return c.text("ok"); }); // RCE
app.get("/v", (c) => { const n = (c.req.query("n") ?? "").replace(/[^a-z]/g, ";"); exec(`x ${n}`); return c.text("ok"); }); // RCE
app.get("/h", (c) => { exec("ls -la"); return c.text("ok"); }); // SAFE
app.get("/w", (c) => { const n = (c.req.query("n") ?? "").replace(/[^\w.-]/g, ""); exec(`x ${n}`); return c.text("ok"); }); // SAFE
app.get("/i", (c) => { const n = Number(c.req.query("n")); return c.json({ v: eval("1 + 1") + n }); }); // SAFE
app.get("/j", (c) => { spawn("git", ["status"]); return c.text(c.req.query("x") ?? ""); }); // SAFE
app.get("/p", (c) => { spawn("git", ["log", "--", c.req.query("path") ?? ""]); return c.text("ok"); }); // SAFE
app.get("/r", (c) => { const n = (c.req.query("n") ?? "").replace(/[^A-Za-z0-9_.-]/g, "-"); exec(`tmux kill-session -t ${n}`); return c.text("ok"); }); // SAFE
app.get("/k", (c) => { const m = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? ""); return c.text(m?.[1] ? "y" : "n"); }); // SAFE

// Next.js route handler / Bun.serve — the fetch-style Request
export async function POST(request: Request) { const { code } = await request.json(); return Response.json({ v: eval(code) }); } // RCE

export default app;
