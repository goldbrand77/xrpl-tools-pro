// A-203 ... A-206: settings, draft, review, publishing, isolated pages.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown, adminWallet, query, getApp } from "./helpers/setup.js";
import { sandboxAvailable } from "../src/agent/sandbox.js";
import { startDaemon } from "../src/agent/daemon.js";
import { listSite, pathProblem, safeFile } from "../src/agent/files.js";
import { lineDiff, reviewSite } from "../src/agent/review.js";
import { resetModuleCache } from "../src/modules/builtin.js";
import { resetSettingsCache } from "../src/services/settings.js";
import { startFakeAnthropic } from "./helpers/fake-anthropic.js";

const KEY = "sk-ant-test-" + crypto.randomBytes(8).toString("hex");
const avail = sandboxAvailable();
let dir, daemon, admin, api;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "xt-bld-"));
  process.env.CUSTOM_DIR = path.join(dir, "custom");
  process.env.UPDATES_DIR = path.join(dir, "updates");
  await resetDatabase();
  api = await startFakeAnthropic({ apiKey: KEY, script: [[{ type: "text", text: "ok" }]] });
  fs.mkdirSync(path.join(dir, "tools", "bin"), { recursive: true });
  // In place of Claude Code: writes the page it is asked for.
  fs.writeFileSync(
    path.join(dir, "tools", "bin", "claude"),
    `#!/opt/node/bin/node
let t=""; process.stdin.on("data",d=>t+=d).on("end",()=>{ require("fs").writeFileSync("/workspace/agent.html","<title>By the agent</title><p>"+(t.includes("Earlier requests")?"second":"first")+"</p>");
console.log(JSON.stringify({type:"result",subtype:"success",is_error:false,result:"Wrote agent.html",num_turns:1,total_cost_usd:0.02})) });`,
    { mode: 0o755 }
  );
  daemon = await startDaemon({ AGENT_DIR: path.join(dir, "agent"), AGENT_TOOLS_DIR: path.join(dir, "tools"), AGENT_API_UPSTREAM: api.url, AGENT_QUIET: "1" });
  process.env.AGENT_SOCKET = daemon.paths.control;
  process.env.AGENT_API_UPSTREAM = api.url;
  admin = await newAgent();
  await loginAs(admin, adminWallet.classicAddress);
});
after(async () => {
  daemon?.stop();
  api?.stop();
  for (const k of ["CUSTOM_DIR", "UPDATES_DIR", "AGENT_SOCKET", "AGENT_API_UPSTREAM"]) delete process.env[k];
  await teardown();
  fs.rmSync(dir, { recursive: true, force: true });
});

const B = "/admin/builder";
const state = async () => (await admin.get(`${B}/state`).expect(200)).body;
const upload = (p, text, status = 200) =>
  admin.post(`${B}/upload?path=${encodeURIComponent(p)}`).set("X-CSRF-Token", admin.csrf).set("Content-Type", "application/octet-stream").send(Buffer.from(text)).expect(status);
const publish = async (status = 200) => (await admin.postJson(`${B}/publish`, { digest: (await state()).digest, note: "n" }).expect(status)).body;
async function activate(on) {
  await query("INSERT INTO module_state (module_id, enabled) VALUES ('coding-agent', ?) ON DUPLICATE KEY UPDATE enabled = VALUES(enabled)", [on ? 1 : 0]);
  resetModuleCache();
}

describe("files and review", () => {
  test("file names", () => {
    for (const p of ["index.html", "img/logo-2.png", "a/b/c.css", "data.json"]) assert.equal(pathProblem(p), null, p);
    for (const p of ["", "../x.html", "/etc/x.html", ".env", ".claude/settings.json", "a/.git/x.js", "x.php", "x.sh", "x", "a//b.html", "a b.html", "x.html/..", "a\\b.html", "x.html\0.png", "a/b/c/d/e/f/g.html", 7, null]) assert.ok(pathProblem(p), String(p));
  });

  test("links are never followed", () => {
    const d = path.join(dir, "links");
    fs.mkdirSync(path.join(d, "real"), { recursive: true });
    fs.writeFileSync(path.join(dir, "outside.txt"), "secret");
    fs.symlinkSync(path.join(dir, "outside.txt"), path.join(d, "a.txt"));
    fs.symlinkSync(dir, path.join(d, "up"));
    assert.equal(safeFile(d, "a.txt"), null);
    assert.equal(safeFile(d, "up/outside.txt"), null);
    const l = listSite(d);
    assert.equal(l.files.length, 0);
    assert.equal(l.skipped.length, 2);
  });

  test("pages that ask for seeds or passwords are refused", () => {
    const r = (html) => reviewSite(new Map([["index.html", Buffer.from(html)]]));
    assert.deepEqual(r("<h1>Hi</h1>"), { errors: [], warnings: [] });
    assert.equal(r('<input type="password">').errors.length, 1);
    assert.equal(r('<textarea placeholder="Your recovery phrase"></textarea>').errors.length, 1);
    assert.equal(r('<input name="secret_key">').errors.length, 1);
    assert.equal(r("<p>Enter your seed to continue</p>").warnings.length, 1);
    assert.equal(r('<script src="https://cdn.test/x.js"></script>').warnings.length, 1);
    assert.equal(reviewSite(new Map()).errors.length, 1);
  });

  test("line diff", () => {
    const d = lineDiff("a\nb\nc", "a\nx\nc");
    assert.deepEqual(d.map((r) => r.t + r.s), [" a", "-b", "+x", " c"]);
    assert.deepEqual(lineDiff("", "a\nb").map((r) => r.t), ["+", "+"]);
    assert.equal(lineDiff("same", "same").filter((r) => r.t !== "…").length, 0);
    const long = Array.from({ length: 50 }, (_, i) => `l${i}`);
    const changed = [...long];
    changed[25] = "new";
    assert.equal(lineDiff(long.join("\n"), changed.join("\n")).length, 1 + 3 + 2 + 3 + 1);
  });
});

describe("module off", () => {
  test("no builder, no settings, no pages", async () => {
    await activate(false);
    await admin.get(B).expect(404);
    await admin.get(`${B}/state`).expect(404);
    await admin.get("/p/").expect(404);
    await admin.get("/p-content/index.html").expect(404);
    const s = await admin.get("/admin/settings").expect(200);
    assert.doesNotMatch(s.text, /settings\/agent/);
    await admin.get("/admin/settings/agent").expect(404);
    await admin.post("/admin/settings/agent").type("form").send({ _csrf: admin.csrf, "agent.api_key": KEY }).expect(404);
  });
});

describe("module on", () => {
  before(() => activate(true));

  test("the key is stored encrypted, tested, and never shown", async () => {
    const page = await admin.get(B).expect(200);
    assert.match(page.text, /needs an API key/);
    assert.equal((await admin.postJson("/admin/test/agent")).body.ok, false);
    assert.match((await admin.postJson(`${B}/run`, { prompt: "x" }).expect(400)).body.error, /API key/);
    await admin.post("/admin/settings/agent").type("form").send({ _csrf: admin.csrf, "agent.api_key": KEY, "agent.model": "default", "agent.max_budget_usd": "1", "agent.max_minutes": "2", "agent.nav_label": "Community" }).expect(303);
    const s = await admin.get("/admin/settings/agent").expect(200);
    assert.match(s.text, /Test saved key/);
    assert.ok(!s.text.includes(KEY));
    const rows = await query("SELECT value_json FROM app_setting WHERE setting_key = 'agent.api_key'");
    assert.ok(!rows[0].value_json.includes(KEY), "encrypted in the database");
    resetSettingsCache();
    assert.equal((await admin.postJson("/admin/test/agent")).body.ok, true);
  });

  test("only admins, only with the security token", async () => {
    const user = await newAgent();
    await loginAs(user, xrpl.Wallet.generate().classicAddress);
    await user.get(B).expect(403);
    await user.postJson(`${B}/publish`, {}).expect(403);
    await (await newAgent()).get(`${B}/state`).set("Accept", "application/json").expect(401);
    await admin.post(`${B}/run`).send({ prompt: "x" }).expect(403);
  });

  test("upload, review, publish, page in the core layout", async () => {
    await upload("evil.php", "x", 400);
    await upload("../up.html", "x", 400);
    await upload("index.html", "<!doctype html><title>Our club &amp; friends</title><link rel=stylesheet href=style.css><h1>Hello</h1><a href=about.html>About</a>");
    await upload("style.css", "h1{color:#3fb6ff}");
    await upload("about.html", "<title>About</title><p>v1</p>");
    const s = await state();
    assert.deepEqual(s.files.map((f) => [f.path, f.change]), [["about.html", "added"], ["index.html", "added"], ["style.css", "added"]]);
    assert.equal(s.version, null);
    await admin.get("/p/").expect(404);
    assert.equal((await publish()).version, 1);

    const visitor = await newAgent();
    const home = await visitor.get("/").expect(200);
    assert.match(home.text, /<a href="\/p\/" class="">Community<\/a>/);
    const page = await visitor.get("/p/").expect(200);
    assert.match(page.text, /<title>Our club &amp; friends/);
    assert.match(page.text, /class="credit">Created with/);
    assert.match(page.text, /<iframe[^>]+src="\/p-content\/index\.html"[^>]+sandbox="allow-scripts/);
    assert.doesNotMatch(page.text, /allow-same-origin|allow-top-navigation/);
    await visitor.get("/p/about").expect(200);
    await visitor.get("/p/nope").expect(404);
    await visitor.get("/p/style.css").expect(302).expect("Location", "/p-content/style.css");
  });

  test("content is isolated by headers and sets no cookies", async () => {
    const st = await import("supertest");
    const res = await st.default(getApp()).get("/p-content/index.html").set("Host", "tools.example").expect(200);
    const csp = res.headers["content-security-policy"];
    assert.match(csp, /^sandbox allow-scripts/);
    assert.doesNotMatch(csp, /allow-same-origin|allow-top-navigation/);
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /connect-src http:\/\/tools\.example\/p-content\/;/);
    assert.match(csp, /frame-ancestors 'self'/);
    assert.equal(res.headers["set-cookie"], undefined);
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    await st.default(getApp()).get("/p-content/index.html").set("Host", "a;script-src *").expect(400);
    await st.default(getApp()).get("/p-content/about.html").set("Sec-Fetch-Dest", "document").expect(302).expect("Location", "/p/about");
    for (const p of ["..%2f..%2fcurrent.json", "%2e%2e/current.json", "../meta.json", ".hidden", "x%00.html"]) await st.default(getApp()).get(`/p-content/${p}`).expect((r) => assert.ok([302, 400, 404].includes(r.status), `${p} ${r.status}`));
  });

  test("the preview needs its token", async () => {
    const page = await admin.get(B).expect(200);
    const base = page.text.match(/data-preview="(\/p-draft\/[A-Za-z0-9_-]{32}\/)"/)[1];
    const visitor = await newAgent();
    const ok = await visitor.get(`${base}about.html`).expect(200);
    assert.match(ok.headers["content-security-policy"], /^sandbox /);
    assert.equal(ok.headers["cache-control"], "no-store");
    await visitor.get(`/p-draft/${"a".repeat(32)}/about.html`).expect(404);
  });

  test("what was reviewed is what gets published; bad pages are refused", async () => {
    const old = (await state()).digest;
    await upload("about.html", '<title>About</title><input type="password">');
    assert.match((await admin.postJson(`${B}/publish`, { digest: old }).expect(400)).body.error, /changed since/);
    assert.match((await publish(400)).error, /Password fields/);
    await upload("about.html", "<title>About</title><p>v2</p>");
    const d = (await admin.get(`${B}/diff?path=about.html`).expect(200)).body.rows;
    assert.deepEqual(d.map((r) => r.t), ["-", "+"]);
    assert.equal((await publish()).version, 2);
  });

  test("restore, offline, discard", async () => {
    const content = async () => (await admin.get("/p-content/about.html")).text;
    assert.match(await content(), /v2/);
    await admin.postJson(`${B}/restore`, { version: 1 }).expect(200);
    assert.match(await content(), /v1/);
    await admin.postJson(`${B}/restore`, { version: 99 }).expect(400);
    await admin.postJson(`${B}/offline`).expect(200);
    await admin.get("/p/").expect(404);
    await admin.postJson(`${B}/restore`, { version: 2 }).expect(200);
    await upload("extra.html", "x");
    await admin.postJson(`${B}/remove`, { paths: ["style.css", "nope.html"] }).expect(400);
    for (const paths of [[], "style.css", ["../x.html"], [null]]) await admin.postJson(`${B}/remove`, { paths }).expect(400);
    const all = (await state()).files.map((f) => f.path);
    await admin.postJson(`${B}/remove`, { paths: all }).expect(200);
    assert.ok((await state()).files.every((f) => f.change === "removed"), "an empty draft, the online version stays");
    await admin.get("/p-content/about.html").expect(200);
    await admin.postJson(`${B}/undo`).expect(200);
    assert.deepEqual((await state()).files.map((f) => f.path), all, "one step back brings all files back");
    await upload("lost.css", "b{}");
    assert.ok((await admin.get(`${B}/unused`).expect(200)).body.files.includes("lost.css"));
    await admin.postJson(`${B}/remove`, { paths: ["style.css", "lost.css"] }).expect(200);
    assert.equal((await state()).dirty, true);
    await admin.postJson(`${B}/discard`).expect(200);
    const s = await state();
    assert.equal(s.dirty, false);
    assert.equal(s.files.length, 3);
  });

  test("a task: live events, draft changed, undo, history for the next task", { skip: avail.ok ? false : avail.reason }, async () => {
    const go = async () => {
      const { id } = (await admin.postJson(`${B}/run`, { prompt: "Make agent.html" }).expect(200)).body;
      const stream = await admin.get(`${B}/runs/${id}/stream`).expect(200).expect("Content-Type", /event-stream/);
      assert.match(stream.text, /"type":"started"/);
      assert.match(stream.text, /"type":"done","state":"success"/);
      assert.ok(!stream.text.includes(KEY));
    };
    await go();
    const s = await state();
    assert.equal(s.files.find((f) => f.path === "agent.html").change, "added");
    assert.equal(s.runs[0].prompt, "Make agent.html");
    assert.equal(s.runs[0].cost_usd, 0.02);
    assert.equal(s.undo, true);
    await admin.postJson(`${B}/undo`).expect(200);
    assert.ok(!(await state()).files.some((f) => f.path === "agent.html"));
    await go();
    assert.match((await admin.get(`${B}/diff?path=agent.html`)).text, /second/);
    const audit = (await query("SELECT action FROM admin_audit_log")).map((a) => a.action);
    for (const a of ["AGENT_RUN", "AGENT_PUBLISH", "AGENT_RESTORE", "AGENT_OFFLINE", "AGENT_DISCARD", "AGENT_UPLOAD", "AGENT_UNDO_RUN", "TEST_AGENT"]) assert.ok(audit.includes(a), a);
  });

  test("a stopped service is reported, pages stay online", async () => {
    daemon.stop();
    await new Promise((r) => setTimeout(r, 100));
    assert.match((await admin.get(`${B}/state`).expect(400)).body.error, /not running/);
    await admin.get(B).expect(200);
    await admin.get("/p/").expect(200);
  });
});
