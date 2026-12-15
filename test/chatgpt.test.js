// Codex with a ChatGPT plan: connect in the settings, keep the login safe and fresh, choose the agent, run a task.
import { test, before, after, beforeEach, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resetDatabase, newAgent, loginAs, teardown, adminWallet, query } from "./helpers/setup.js";
import { sandboxAvailable } from "../src/agent/sandbox.js";
import { startDaemon } from "../src/agent/daemon.js";
import { accessToken, finishLogin, loginStatus, startLogin, stopListener } from "../src/agent/chatgpt.js";
import { decryptSecret } from "../src/lib/crypto.js";
import { resetModuleCache } from "../src/modules/builtin.js";
import { getSetting } from "../src/services/settings.js";
import { startFakeChatgpt } from "./helpers/fake-chatgpt.js";
import { startFakeOpenai } from "./helpers/fake-openai.js";

const avail = sandboxAvailable();
const actor = adminWallet.classicAddress;
let dir, daemon, admin, auth, api;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "xt-gpt-"));
  await resetDatabase();
  auth = await startFakeChatgpt();
  api = await startFakeOpenai({ accessToken: "x", script: [[{ text: "ok" }]], valid: (t) => t === auth.access });
  Object.assign(process.env, { CUSTOM_DIR: path.join(dir, "custom"), UPDATES_DIR: path.join(dir, "updates"), CHATGPT_AUTH_UPSTREAM: auth.url, AGENT_OPENAI_UPSTREAM: api.url });
  fs.mkdirSync(path.join(dir, "tools", "bin"), { recursive: true });
  // In place of Codex: one call to the provider, then a page.
  fs.writeFileSync(
    path.join(dir, "tools", "bin", "codex"),
    `#!/opt/node/bin/node
const fs=require("fs"); const say=(o)=>console.log(JSON.stringify(o));
const model=fs.readFileSync(process.env.CODEX_HOME+"/config.toml","utf8").match(/^model = "(.+)"/)[1];
let t=""; process.stdin.on("data",d=>t+=d).on("end",async()=>{
const r=await fetch("http://127.0.0.1:18081/v1/responses",{method:"POST",headers:{authorization:"Bearer "+process.env.AGENT_RUN_TOKEN,"content-type":"application/json"},body:JSON.stringify({model,input:[]})});
fs.writeFileSync("/workspace/codex.html","<title>By Codex</title><p>"+model+" "+r.status+"</p>");
say({type:"item.completed",item:{type:"agent_message",text:"Wrote codex.html"}}); say({type:"turn.completed",usage:{input_tokens:10,output_tokens:5}}); });`,
    { mode: 0o755 }
  );
  daemon = await startDaemon({ AGENT_DIR: path.join(dir, "agent"), AGENT_TOOLS_DIR: path.join(dir, "tools"), AGENT_OPENAI_UPSTREAM: api.url, AGENT_QUIET: "1" });
  process.env.AGENT_SOCKET = daemon.paths.control;
  await query("INSERT INTO module_state (module_id, enabled) VALUES ('coding-agent', 1)");
  resetModuleCache();
  admin = await newAgent();
  await loginAs(admin, actor);
});
after(async () => {
  stopListener();
  daemon?.stop();
  auth?.stop();
  api?.stop();
  for (const k of ["CUSTOM_DIR", "UPDATES_DIR", "AGENT_SOCKET", "CHATGPT_AUTH_UPSTREAM", "AGENT_OPENAI_UPSTREAM"]) delete process.env[k];
  await teardown();
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  auth.as = {};
  auth.refreshError = null;
});

const C = "/admin/chatgpt";
const post = async (p, body = {}, status = 200) => (await admin.postJson(`${C}${p}`, body).expect(status)).body;
const params = (url) => Object.fromEntries(new URL(url).searchParams);
const stored = async () => JSON.parse(decryptSecret((await query("SELECT data FROM agent_login"))[0].data));
const expireSoon = async () => {
  const { encryptSecret } = await import("../src/lib/crypto.js");
  await query("UPDATE agent_login SET data = ?", [encryptSecret(JSON.stringify({ ...(await stored()), expires_at: Date.now() + 1000 }))]);
};

describe("connect", () => {
  test("only admins, only with the security token", async () => {
    await (await newAgent()).postJson(`${C}/start`).expect((r) => assert.ok([401, 403].includes(r.status)));
    await admin.post(`${C}/start`).send({}).expect(403);
  });

  test("the first sign-in registers this installation; answers that do not fit are refused", async () => {
    const q = params((await post("/start")).url);
    assert.equal(q.client_id, "dynamic_agent_client");
    assert.equal(q.agent_name_hint, "XRPL TOOLS");
    assert.match(q.ext_agent_host_id, /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4/);
    assert.match(q.redirect_uri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    assert.equal(q.code_challenge_method, "S256");
    assert.ok(q.scope.split(" ").includes("chatgpt.tokens.use.direct"));
    assert.equal(params((await post("/start")).url).ext_agent_host_id, q.ext_agent_host_id, "the host keeps its ID");

    assert.match((await post("/finish", { address: "hello" }, 400)).error, /not the address/);
    assert.match((await post("/finish", { address: `http://127.0.0.1:1455/auth/callback?code=x&state=${"a".repeat(40)}` }, 400)).error, /expired/);
    // Somebody else's sign-in
    const foreign = await startLogin({ actor: "rSomebodyElse" });
    assert.match((await post("/finish", { address: auth.signIn(foreign.url) }, 400)).error, /expired/);
    for (const as of [{ error: "access_denied" }, { forged: true }, { claims: { nonce: "other" } }, { claims: { aud: "other" } }, { claims: { iss: "https://evil.test" } }, { claims: { exp: 1 } }]) {
      auth.as = as;
      await post("/finish", { address: auth.signIn((await post("/start")).url) }, 400);
      assert.equal((await loginStatus()).connected, false, JSON.stringify(as));
    }
    assert.equal((await stored()).access_token, undefined, "nothing of a refused sign-in is kept");
  });

  test("a sign-in without the plan is not enough; the next one asks for it again", async () => {
    auth.as = { scope: "openid profile email offline_access" };
    assert.match((await post("/finish", { address: auth.signIn((await post("/start")).url) }, 400)).error, /not allowed/);
    const s = await loginStatus();
    assert.equal(s.connected, false);
    assert.equal(s.refused, true);
    await assert.rejects(accessToken(), /Connect your ChatGPT plan/);
    const q = params((await post("/start")).url);
    assert.equal(q.prompt, "consent");
    assert.match(q.client_id, /^oaiapp_/);
    assert.equal(q.agent_name_hint, undefined);
  });

  test("connected: encrypted in the database, never on a page, works once; Codex becomes the agent", async () => {
    assert.equal(await getSetting("agent.provider"), "claude");
    const address = auth.signIn((await post("/start")).url);
    await post("/finish", { address });
    await post("/finish", { address }, 400);
    const raw = (await query("SELECT data FROM agent_login"))[0].data;
    const l = await stored();
    for (const t of [l.access_token, l.refresh_token, l.id_token]) assert.ok(t && !raw.includes(t));
    assert.equal(await getSetting("agent.provider"), "codex", "no API key is set, so Codex is the only choice");
    const page = await admin.get("/admin/settings/agent").expect(200);
    assert.match(page.text, /Using ChatGPT plan/);
    assert.match(page.text, /admin@example\.test/);
    assert.match(page.text, /<option value="gpt-test"/);
    assert.doesNotMatch(page.text, /gpt-hidden/);
    for (const t of [l.access_token, l.refresh_token, l.id_token]) assert.ok(!page.text.includes(t));
    assert.equal((await post("/test")).models, 1);
  });

  test("another account only on purpose", async () => {
    auth.as = { sub: "user-2", email: "second@example.test" };
    const again = (await post("/start")).url;
    assert.equal(params(again).login_hint, "admin@example.test");
    assert.ok(params(again).id_token_hint);
    assert.match((await post("/finish", { address: auth.signIn(again) }, 400)).error, /another ChatGPT account/);
    assert.equal((await loginStatus()).email, "admin@example.test", "the login stays as it was");
    auth.access = (await stored()).access_token;
    auth.refresh = (await stored()).refresh_token;
    const other = (await post("/start", { other: true })).url;
    assert.equal(params(other).client_id, "dynamic_agent_client");
    assert.equal(params(other).login_hint, undefined);
    await post("/finish", { address: auth.signIn(other) });
    assert.equal((await loginStatus()).email, "second@example.test");
  });

  test("on localhost the sign-in comes back by itself", async () => {
    const s = await post("/start");
    assert.equal(s.auto, true);
    const back = auth.signIn(s.url);
    auth.as = { sub: "user-2" };
    const wrong = await fetch(back.replace(/state=[^&]+/, `state=${"b".repeat(40)}`), { redirect: "manual" });
    assert.match(wrong.headers.get("location"), /connect_error=/);
    assert.equal((await fetch(new URL("/", back), { redirect: "manual" })).status, 404);
    const res = await fetch(auth.signIn((await post("/start")).url), { redirect: "manual" });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "http://localhost:5890/admin/settings/agent?connected=1");
    await assert.rejects(fetch(back), undefined, "the listener is gone");
  });
});

describe("use", () => {
  test("the login is renewed once, also when several ask at the same time", async () => {
    const before = await stored();
    assert.equal(await accessToken(), before.access_token);
    await expireSoon();
    auth.refreshes = 0;
    const all = await Promise.all([accessToken(), accessToken(), accessToken()]);
    assert.equal(auth.refreshes, 1);
    assert.equal(new Set(all).size, 1);
    const now = await stored();
    assert.notEqual(now.access_token, before.access_token);
    assert.notEqual(now.refresh_token, before.refresh_token);
    assert.equal((await loginStatus()).connected, true);
  });

  test("a task with Codex: the model of the account, the login only at the gateway", { skip: avail.ok ? false : avail.reason }, async () => {
    const page = await admin.get("/admin/builder").expect(200);
    assert.match(page.text, /Using ChatGPT plan/);
    const { id } = (await admin.postJson("/admin/builder/run", { prompt: "x" }).expect(200)).body;
    let run;
    for (let i = 0; i < 100 && run?.state !== "success"; i++) {
      await new Promise((r) => setTimeout(r, 100));
      run = (await admin.get("/admin/builder/state")).body.runs.find((r) => r.id === id);
      assert.ok(["running", "success"].includes(run?.state || "running"), JSON.stringify(run));
    }
    assert.equal(run.agent, "codex");
    assert.equal(run.cost_usd, null);
    const { readDraft } = await import("../src/agent/client.js");
    assert.match((await readDraft("codex.html")).toString(), /gpt-test 200/);
    assert.equal(api.requests.at(-1).headers.authorization, `Bearer ${auth.access}`);
  });

  test("with both agents ready the admin chooses, also for a single task", async () => {
    const save = (o) => admin.post("/admin/settings/agent").type("form").send({ _csrf: admin.csrf, ...o });
    await save({ "agent.api_key": "sk-ant-test-12345678", "agent.provider": "claude", "agent.codex_model": "gpt-test" }).expect(303);
    await save({ "agent.provider": "other" }).expect(422);
    await save({ "agent.codex_model": "--bad model" }).expect(422);
    const page = (await admin.get("/admin/builder").expect(200)).text;
    assert.match(page, /<option value="claude" selected>Claude Code<\/option><option value="codex">Codex<\/option>/);
    assert.match(page, /Anthropic bills the usage to you/);
    assert.match((await admin.postJson("/admin/builder/run", { prompt: "x", agent: "nonsense" }).expect(400)).body.error, /./);
  });

  test("the modules page says what runs and who bills it", async () => {
    const page = (await admin.get("/admin/modules").expect(200)).text;
    assert.match(page, /Runs Claude Code or Codex/);
    assert.match(page, /Anthropic bills the usage to you/);
    assert.match(page, /uses your ChatGPT plan/);
  });

  test("a short problem keeps the login; an ended one asks to connect again", async () => {
    await expireSoon();
    auth.refreshError = "temporarily_unavailable";
    await assert.rejects(accessToken(), /refused the login/);
    assert.equal((await loginStatus()).connected, true);
    auth.refreshError = "invalid_grant";
    await assert.rejects(accessToken(), /has ended/);
    const s = await loginStatus();
    assert.equal(s.connected, false);
    assert.equal(s.ended, true);
    assert.match((await admin.get("/admin/settings/agent")).text, /The login has ended/);
    assert.equal((await stored()).refresh_token, undefined);
  });

  test("disconnect ends the login at OpenAI too and forgets the tokens", async () => {
    auth.refreshError = null;
    auth.as = { sub: "user-2" };
    await finishLogin(auth.signIn((await startLogin({ actor })).url), actor);
    const { refresh_token: last, client_id: client } = await stored();
    assert.equal((await post("/disconnect")).confirmed, true);
    assert.equal(auth.revoked.at(-1), last);
    const l = await stored();
    assert.deepEqual([l.access_token, l.refresh_token, l.id_token], [undefined, undefined, undefined]);
    assert.equal(l.client_id, client, "the registration stays for the next time");
    await assert.rejects(accessToken(), /Connect your ChatGPT plan/);
    const log = await query("SELECT action FROM admin_audit_log WHERE action LIKE 'CHATGPT%'");
    assert.ok(log.some((r) => r.action === "CHATGPT_DISCONNECT") && log.some((r) => r.action === "CHATGPT_CONNECT"));
  });
});
