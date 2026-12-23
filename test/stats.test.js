// SEO-109: our own apps count public page views and send them to the hub (a fake one here), without cookies.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

let hub, got = [];
hub = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    if (req.url === "/api/v1/stats/hits") { got.push({ key: req.headers["x-hub-app-key"], body: JSON.parse(body) }); return res.end('{"ok":true}'); }
    res.statusCode = 404; res.end("{}");
  });
});
await new Promise((r) => hub.listen(0, "127.0.0.1", r));
process.env.TEST_ENV_OVERRIDES = JSON.stringify({ AMM_HUB_URL: `http://127.0.0.1:${hub.address().port}`, AMM_HUB_KEY: "k".repeat(40), STATS_TO_HUB: "true" }); // the helper clears AMM_* first

const { newAgent, resetDatabase, teardown } = await import("./helpers/setup.js");
const { flush, pendingForTest, resetStatsForTest, stopStats, countable } = await import("../src/services/stats.js");
const { resetSettingsCache } = await import("../src/services/settings.js");

before(async () => { resetSettingsCache(); await resetDatabase(); resetStatsForTest(); });
after(async () => { stopStats(); for (const k of ["AMM_HUB_URL", "AMM_HUB_KEY", "STATS_TO_HUB", "TEST_ENV_OVERRIDES"]) delete process.env[k]; hub.close(); await teardown(); });

test("only public HTML pages count: no API, admin, files, errors or prefetch", () => {
  const req = (path, extra = {}) => ({ method: "GET", path, get: (h) => extra[h] || "" });
  const res = (status = 200, type = "text/html; charset=utf-8") => ({ statusCode: status, getHeader: () => type });
  assert.ok(countable(req("/tokens"), res()));
  assert.ok(!countable(req("/admin/settings"), res()));
  assert.ok(!countable(req("/api/amm/pools"), res(200, "application/json")));
  assert.ok(!countable(req("/nope"), res(404)));
  assert.ok(!countable(req("/tokens", { "sec-purpose": "prefetch" }), res()));
  assert.ok(!countable({ ...req("/tokens"), method: "POST" }, res()));
});

test("page views go to the hub in a batch with our key; no IP address leaves the app", async () => {
  const visitor = await newAgent();
  await visitor.get("/help").set("Referer", "https://www.google.com/").set("User-Agent", "Mozilla/5.0 (iPhone) Mobile");
  await visitor.get("/help/swap?utm_source=telegram").set("User-Agent", "Mozilla/5.0 (iPhone) Mobile");
  await visitor.get("/does-not-exist");
  await visitor.get("/api/amm/pools");
  await new Promise((r) => setImmediate(r));
  const hits = pendingForTest();
  assert.deepEqual(hits.map((h) => h.path), ["/help", "/help/swap"]);
  assert.equal(hits[0].referer, "https://www.google.com/");
  assert.equal(hits[1].query, "utm_source=telegram");
  assert.match(hits[0].visitor, /^[0-9a-f]{20}$/);
  assert.equal(hits[0].visitor, hits[1].visitor, "the same visitor within a day");
  assert.equal(await flush(), 2);
  assert.equal(got.length, 1);
  assert.equal(got[0].key, "k".repeat(40));
  const sent = got[0].body.hits.map(({ host, ...rest }) => rest); // host is the site's own name (127.0.0.1 in this test)
  assert.ok(!/127\.0\.0\.1|::1|::ffff/.test(JSON.stringify(sent)), "no visitor IP address is sent");
  assert.deepEqual(Object.keys(got[0].body.hits[0]).sort(), ["host", "path", "query", "referer", "ua", "visitor"]);
  assert.equal(pendingForTest().length, 0);
});

test("the privacy page describes the statistics when they are on", async () => {
  const visitor = await newAgent();
  const p = await visitor.get("/privacy");
  assert.equal(p.status, 200);
  assert.match(p.text, /Visitor statistics/);
  assert.match(p.text, /without cookies and without any script/);
});
