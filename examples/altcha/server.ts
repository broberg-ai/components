/**
 * F024.11 — a runnable form protected by ALTCHA on our own server. What Lens drives.
 *
 *   ALTCHA_HMAC_KEY=$(openssl rand -hex 32) bun run server.ts   → http://localhost:5197
 *
 * Every byte the page loads comes from this server: the widget script is served out of
 * node_modules (self-hosted, no CDN), the challenge from /api/altcha, the check on POST.
 */
import { Hono } from "hono";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { altchaChallengeRoute, honoTurnstileMiddleware } from "@broberg/forms-turnstile/hono";

const PORT = Number(process.env.PORT ?? 5197);
const hmacKey = process.env.ALTCHA_HMAC_KEY;
if (!hmacKey) throw new Error("Set ALTCHA_HMAC_KEY (openssl rand -hex 32)");

const widgetDir = join(dirname(createRequire(import.meta.url).resolve("altcha")), "..");
const asset = (rel: string) => readFileSync(join(widgetDir, rel), "utf8");
const js = { "content-type": "text/javascript; charset=utf-8" };

const app = new Hono<{ Variables: { spamCheckedBody: Record<string, unknown> } }>();

app.get("/altcha.js", (c) => c.body(asset("main/altcha.js"), 200, js));
app.get("/altcha-da.js", (c) => c.body(asset("i18n/da.js"), 200, js));
app.get("/api/altcha", altchaChallengeRoute({ hmacKey }));
app.post(
  "/api/contact",
  honoTurnstileMiddleware({
    formName: "contact",
    maxPerHour: 30,
    altcha: { hmacKey },
    onBlocked: (c, reason) => c.json({ ok: false, reason }, 400),
  }),
  (c) => c.json({ ok: true, name: c.get("spamCheckedBody").name }),
);
app.get("/", (c) => c.html(readFileSync(join(import.meta.dir, "index.html"), "utf8")));

export default { port: PORT, fetch: app.fetch };
console.log(`altcha example on http://localhost:${PORT}`);
