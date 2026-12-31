// AMM universe on the home page: the app passes known, checked requests to a fake hub (never a real one).
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { getApp, newAgent, resetDatabase, teardown } from "./helpers/setup.js";
import { hubPath, resetAmmCache, universeCsp, UNIVERSE_STYLE_HASHES, writeTo, LIVE_MAX_BUFFER } from "../src/routes/amm.js";
import { resetSettingsCache } from "../src/services/settings.js";

const ADDR = "rJJX14WQevaYXYpwTeLPm6aCokH5UxDT1g";
let hub, asked = [];

before(async () => {
  hub = http.createServer((req, res) => {
    asked.push(req.url);
    if (req.url === "/api/v1/amm/live") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("retry: 5000\n\nevent: hello\ndata: {\"recent\":[]}\n\n");
      setTimeout(() => res.write("event: trades\ndata: [{\"p\":\"" + ADDR + "\",\"x\":1}]\n\n"), 50);
      return;
    }
    if (req.url.startsWith("/api/v1/amm/icons/")) { res.writeHead(200, { "Content-Type": "image/webp" }); return res.end(Buffer.from("RIFF")); }
    if (req.url.startsWith("/api/v1/amm/pools")) return res.end(JSON.stringify({ ok: true, url: req.url }));
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((r) => hub.listen(0, "127.0.0.1", r));
  process.env.AMM_HUB_URL = `http://127.0.0.1:${hub.address().port}`;
  process.env.APP_HOME = "universe";
  resetSettingsCache();
  await resetDatabase();
});
beforeEach(() => { asked = []; resetAmmCache(); });
after(async () => { delete process.env.AMM_HUB_URL; process.env.APP_HOME = "classic"; hub.close(); await teardown(); });

test("only known AMM routes with checked parameters are passed on", () => {
  assert.equal(hubPath("/pools", {}).path, "/pools?min_xrp=250");
  assert.equal(hubPath("/pools", { min_xrp: "7" }), null);
  assert.equal(hubPath("/activity", { window: "1h", whales: "1" }).path, "/activity?window=1h&whales=1");
  assert.equal(hubPath("/activity", { window: "2d" }), null);
  assert.equal(hubPath(`/pools/${ADDR}/clusters`, {}).kind, "clusters");
  assert.equal(hubPath(`/accounts/${ADDR}`, {}).path, `/accounts/${ADDR}`);
  assert.equal(hubPath("/history", { step: "5" }), null);
  assert.equal(hubPath("/history", { min_xrp: "100", step: "60", pools: `${ADDR},${ADDR}` }).path, `/history?min_xrp=100&step=60&pools=${ADDR}`, "My XRPL: the user's pools, each once");
  assert.equal(hubPath("/history", { min_xrp: "100", pools: `${ADDR},x&admin=1` }), null);
  for (const bad of ["/pools/../admin", "/pools/x", "/registry/modules", "/live", "/accounts/rX"]) assert.equal(hubPath(bad, {}), null, bad);
});

test("the home page is the universe, with the library's style hashes in its CSP only", async () => {
  const visitor = await newAgent();
  const home = await visitor.get("/");
  assert.equal(home.status, 200);
  assert.match(home.text, /class="uni"/);
  assert.match(home.text, /id="copy-link"[^>]*hidden/); // shown by the page script in a pool or account view
  assert.equal((await visitor.get(`/?pool=${ADDR}&view=pool&tab=swap`)).status, 200);
  assert.match(home.text, /Created with/); // the core credit stays on the page
  assert.ok(!home.text.includes('id="only-mine"') && !home.text.includes('id="wp-my"'), "My XRPL only with a wallet");
  for (const hash of UNIVERSE_STYLE_HASHES) assert.ok(home.headers["content-security-policy"].includes(hash));
  const help = await visitor.get("/help");
  assert.ok(!help.headers["content-security-policy"].includes(UNIVERSE_STYLE_HASHES[1]));
  assert.equal(universeCsp("default-src 'self';style-src 'self';img-src 'self'"), `default-src 'self';style-src 'self' ${UNIVERSE_STYLE_HASHES.join(" ")};img-src 'self'`);
});

test("pool lists are cached: many visitors, one request to the hub", async () => {
  const a = await newAgent(), b = await newAgent();
  const all = await Promise.all([a.get("/api/amm/pools?min_xrp=500"), b.get("/api/amm/pools?min_xrp=500"), a.get("/api/amm/pools?min_xrp=500")]);
  for (const r of all) assert.deepEqual([r.status, r.body.url], [200, "/api/v1/amm/pools?min_xrp=500"]);
  assert.equal(all[0].headers["cache-control"], "public, max-age=60", "the market list may stay in the browser for a minute");
  assert.deepEqual(asked, ["/api/v1/amm/pools?min_xrp=500"]);
  assert.equal((await a.get("/api/amm/registry")).status, 404);
  assert.equal((await a.get("/api/amm/pools?min_xrp=3")).status, 404);
  assert.deepEqual(asked, ["/api/v1/amm/pools?min_xrp=500"]);
  assert.equal((await a.get(`/api/amm/accounts/${ADDR}`)).headers["cache-control"], "no-store", "account data never");
});

test("icons pass with their image type, other names are refused", async () => {
  const a = await newAgent();
  const ok = await a.get("/api/amm/icons/ARMY.rGG3wQ.webp");
  assert.deepEqual([ok.status, ok.headers["content-type"]], [200, "image/webp"]);
  assert.equal((await a.get("/api/amm/icons/x.html")).status, 404);
});

test("the live feed is one shared connection, and a page that joins later gets the hello", async () => {
  const server = http.createServer(getApp());
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const read = (ms) => new Promise((resolve) => {
    let text = "";
    const req = http.get(`http://127.0.0.1:${port}/api/amm/live`, (res) => { res.setEncoding("utf8"); res.on("data", (d) => { text += d; }); });
    setTimeout(() => { req.destroy(); resolve(text); }, ms);
  });
  const first = read(400);
  await new Promise((r) => setTimeout(r, 150));
  const second = await read(200);
  const one = await first;
  server.close();
  assert.match(one, /event: hello/);
  assert.match(one, /event: trades/);
  assert.match(second, /event: hello/);
  assert.equal(asked.filter((u) => u === "/api/v1/amm/live").length, 1);
});

test("connected: the wallet has its own panel, the menu is navigation only", async () => {
  const { adminWallet, loginAs } = await import("./helpers/setup.js");
  const a = await newAgent();
  await loginAs(a, adminWallet.classicAddress);
  const home = await a.get("/");
  const addr = adminWallet.classicAddress;
  const menu = home.text.slice(home.text.indexOf('id="mobile-menu"'));
  assert.match(home.text, /id="wallet-panel"/);
  assert.match(home.text, new RegExp(`data-copy="${addr}"`));
  assert.ok(home.text.includes(`${addr.slice(0, 8)}…${addr.slice(-6)}`));
  assert.ok(!menu.includes("mm-session"), "no session block in the universe menu");
  assert.ok(!menu.includes('data-action="logout"'), "Disconnect only in the wallet panel");
  assert.match(menu, /href="\/account"/);
  // My XRPL: the planet knows the wallet and the network; the panel and the filters lead to it.
  assert.match(home.text, new RegExp(`id="uni" data-wallet="${addr}" data-network="`));
  assert.match(home.text, /id="wp-my"/);
  assert.match(home.text, /id="only-mine"/);
  // Other pages: the phone menu keeps the session, now short with a copy button.
  const help = await a.get("/help");
  assert.match(help.text, /class="mm-session"/);
  assert.ok(!help.text.includes(`<span class="mono mm-addr" title="${addr}">${addr}</span>`));
  assert.match(help.text, new RegExp(`data-copy="${addr}"`));
});

test("live feed: a page that stops reading is closed instead of filling the app's memory", () => {
  const page = (waiting) => ({ writableLength: waiting, out: [], destroyed: false, write(t) { this.out.push(t); }, destroy() { this.destroyed = true; } });
  const ok = page(10), slow = page(LIVE_MAX_BUFFER + 1), set = new Set([ok, slow]);
  assert.equal(writeTo(ok, "event", set), true);
  assert.equal(writeTo(slow, "event", set), false);
  assert.deepEqual([ok.out, slow.out, slow.destroyed, [...set]], [["event"], [], true, [ok]]);
});
