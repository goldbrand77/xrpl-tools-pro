// User story of Codex in real Chrome: modules page -> connect the ChatGPT plan in the settings -> a task in the Builder ->
// preview -> usage limit -> paste the address (as on a server) -> choose between both agents -> disconnect.
// The agent is the real, pinned Codex in the sandbox; OpenAI's sign-in and API are stand-ins (no account, no cost).
//   node test/e2e/codex.js     (needs: npm run dev:services, google-chrome, deploy/agent/install-tools.sh .dev/agent-tools)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";

const PORT = Number(process.env.E2E_PORT || 5893);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.E2E_SCREENSHOTS || "";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xt-e2e-"));
process.env.TEST_ENV_OVERRIDES = JSON.stringify({ PUBLIC_URL: BASE, PORT: String(PORT), CUSTOM_DIR: path.join(dir, "custom"), UPDATES_DIR: path.join(dir, "updates") });
const { resetDatabase, newAgent, loginAs, teardown, adminWallet, query, getApp } = await import("../helpers/setup.js");
const { startFakeChatgpt } = await import("../helpers/fake-chatgpt.js");
const { startFakeOpenai } = await import("../helpers/fake-openai.js");
const { startDaemon } = await import("../../src/agent/daemon.js");
const { stopListener } = await import("../../src/agent/chatgpt.js");

let failed = 0;
const step = (s) => console.log(`\n${s}`);
const check = (ok, what, detail = "") => {
  if (!ok) failed++;
  console.log(`  ${ok ? "ok" : "FAILED"}  ${what}${ok ? "" : ` ${detail}`}`);
};
const call = (name, args) => ({ call: name, namespace: "mcp__files", args });
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Our events</title><style>body{font-family:var(--font);color:var(--text)}</style></head><body><h1>Our events</h1><p>Written by Codex.</p></body></html>`;

const auth = await startFakeChatgpt();
const script = [[{ text: "I will look at the draft first." }, call("list_files", {})], [call("write_file", { path: "index.html", content: html })], [{ text: "Done: index.html lists our events." }]];
const api = await startFakeOpenai({ script, valid: (t) => t === auth.access });
Object.assign(process.env, { CHATGPT_AUTH_UPSTREAM: auth.url, AGENT_OPENAI_UPSTREAM: api.url });
await resetDatabase();
const daemon = await startDaemon({ AGENT_DIR: path.join(dir, "agent"), AGENT_TOOLS_DIR: path.resolve(".dev/agent-tools/current"), AGENT_OPENAI_UPSTREAM: api.url, AGENT_QUIET: "1" });
process.env.AGENT_SOCKET = daemon.paths.control;
fs.mkdirSync(path.join(dir, "updates", "status"), { recursive: true });
fs.writeFileSync(path.join(dir, "updates", "status", "agent.json"), JSON.stringify({ state: "active" }));
await query("INSERT INTO module_state (module_id, enabled) VALUES ('coding-agent', 1)");
const agent = await newAgent();
await loginAs(agent, adminWallet.classicAddress);
const server = getApp().listen(PORT, "127.0.0.1");
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"], ignoreDefaultArgs: ["--disable-features"] });

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const problems = [];
  page.on("pageerror", (e) => problems.push(String(e.message || e)));
  page.on("dialog", (d) => d.accept());
  for (const c of agent.jar.getCookies({ domain: "127.0.0.1", path: "/", secure: false, script: false })) await browser.setCookie({ name: c.name, value: c.value, domain: "localhost", path: "/" });
  const shot = async (name) => SHOTS && page.screenshot({ path: path.join(SHOTS, `codex-${name}.png`), fullPage: true });
  const until = (fn, ...a) => page.waitForFunction(fn, { timeout: 30000 }, ...a);
  const text = (sel = "main") => page.$eval(sel, (e) => e.innerText);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

  step("1. The modules page says what runs and who bills it");
  await page.goto(`${BASE}/admin/modules`);
  await page.click('[data-cookies="all"]');
  check(/Runs Claude Code or Codex/.test(await text()) && /Anthropic bills the usage to you/.test(await text()), "agent names and costs are on the card");
  check((await page.$$(".module-icon svg")).length >= 2, "the modules have an icon");
  await shot("1-modules");

  step("2. The admin connects the ChatGPT plan in the settings");
  await page.goto(`${BASE}/admin/builder`);
  check(/Codex needs your ChatGPT plan/.test(await text()), "the Builder says what is missing");
  await page.goto(`${BASE}/admin/settings/agent`);
  await shot("2-settings");
  await page.setViewport({ width: 390, height: 844 });
  check(await fits(), "the settings fit on a phone");
  await shot("2-settings-phone");
  await page.setViewport({ width: 1280, height: 900 });
  await Promise.all([page.waitForNavigation(), page.click("[data-chatgpt=start]")]);
  await until(() => document.querySelector("#chatgpt")?.dataset.connected === "1");
  check(page.url().startsWith(`${BASE}/admin/settings/agent?connected=first`), "signed in and back on the settings", page.url());
  check(/You're using your ChatGPT plan/.test(await text()) && /Got it/.test(await text()), "the first time it explains the plan use");
  check((await page.$eval('[id="f-agent.provider"]', (s) => s.value)) === "codex", "Codex is chosen: nothing else is connected");
  await page.click("[data-chatgpt=test]");
  await until(() => /OK: the login works/.test(document.querySelector("[data-chatgpt-status]").textContent));
  check(true, "the test shows that the login works");
  await shot("3-connected");

  step("3. Codex builds a page");
  await page.goto(`${BASE}/admin/builder`);
  check(/Using ChatGPT plan \(Manage usage\)/.test(await text()), "the Builder shows that the plan is used");
  await page.type("#b-prompt", "A page with our events.");
  await page.click("#b-run");
  await until(() => /Done\.$/.test(document.getElementById("b-log").textContent));
  check(/Writes index\.html/.test(await text("#b-log")) && !/Cost/.test(await text("#b-log")), "the log shows the work and no costs", await text("#b-log"));
  const frame = await (await page.waitForSelector("#b-frame")).contentFrame();
  await frame.waitForFunction(() => document.querySelector("h1")?.textContent === "Our events", { timeout: 10000 });
  check(true, "the preview shows the page");
  check(/Codex/.test(await text("#b-runs")), "the task list names the agent");
  await shot("4-builder");

  step("4. The usage limit of the plan is reached");
  api.fail = { status: 429, error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit" } };
  await page.type("#b-prompt", "One more.");
  await page.click("#b-run");
  await until(() => /usage limit of your ChatGPT plan/.test(document.getElementById("b-log").textContent));
  check(Boolean(await page.$('#b-log a[href="https://chatgpt.com/settings/usage"]')), "the message leads to the ChatGPT settings");
  api.fail = null;
  await shot("5-limit");

  step("5. Disconnect, then connect as on a server: paste the address of the last page");
  await page.goto(`${BASE}/admin/settings/agent`);
  await Promise.all([page.waitForNavigation(), page.click("[data-chatgpt=disconnect]")]);
  await page.waitForSelector("[data-chatgpt=start]");
  check(auth.revoked.length === 1, "the login is ended at OpenAI too");
  const url = await page.evaluate(async () => (await (await fetch("/admin/chatgpt/start", { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": decodeURIComponent(document.cookie.match(/xt_csrf=([^;]+)/)[1]) }, body: "{}" })).json()).url);
  await page.click("[data-chatgpt-paste] summary");
  await page.type("#chatgpt-address", "http://127.0.0.1:1455/");
  await page.keyboard.press("Enter");
  await until(() => /not the address of the last page/.test(document.querySelector("[data-chatgpt-status]").textContent));
  check(true, "a wrong address gets a clear answer");
  await shot("6-paste");
  await page.$eval("#chatgpt-address", (i, v) => (i.value = v), auth.signIn(url));
  await Promise.all([page.waitForNavigation(), page.click("[data-chatgpt=finish]")]);
  await page.waitForSelector("[data-chatgpt=disconnect]");
  check(/ChatGPT is connected/.test(await text()), "connected with the pasted address");

  step("6. With both agents connected the admin chooses for each task");
  await page.type('[id="f-agent.api_key"]', "sk-ant-e2e-0123456789");
  await Promise.all([page.waitForNavigation(), page.click("#agent form > .row button[type=submit]")]);
  await page.goto(`${BASE}/admin/builder`);
  check((await page.$eval("#b-agent", (s) => s.value)) === "codex", "the choice of the settings is preselected");
  await page.select("#b-agent", "claude");
  check(/Anthropic bills the usage to you/.test(await text()) && !/Using ChatGPT plan/.test(await text()), "the note below follows the choice");
  await page.setViewport({ width: 390, height: 844 });
  check(await fits(), "the Builder fits on a phone");
  await shot("7-choice-phone");
  check(problems.length === 0, "no script errors", problems.join("; "));
} catch (err) {
  failed++;
  console.error(err);
} finally {
  await browser.close();
  server.close();
  stopListener();
  daemon.stop();
  auth.stop();
  api.stop();
  await teardown();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} FAILED` : "\nCODEX STORY PASSED");
process.exit(failed ? 1 : 0);
