import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

// A stand-in hub: checks nothing, keeps what it gets.
const got = [];
let answer = { status: 200, body: { ok: true } };
const hub = http.createServer((req, res) => {
  let b = "";
  req.on("data", (d) => (b += d));
  req.on("end", () => { got.push({ url: req.url, body: b ? JSON.parse(b) : null }); res.writeHead(answer.status, { "Content-Type": "application/json" }).end(JSON.stringify(answer.body)); });
});
await new Promise((r) => hub.listen(0, "127.0.0.1", r));
const HUB = `http://127.0.0.1:${hub.address().port}`;
process.env.TEST_ENV_OVERRIDES = JSON.stringify({ REGISTRY_URL: `${HUB}/api/v1/registry/modules` });
const { resetDatabase, newAgent, loginAs, teardown, adminWallet, query } = await import("./helpers/setup.js");
const { identity, checkinMessage, sendCheckin, checkinTick, checkinDue, installationId, CHECK_PATH } = await import("../src/registry/checkin.js");
const { saveGroup } = await import("../src/services/settings.js");
const { verifyDocument } = await import("../src/registry/sign.js");
const { setModuleEnabled } = await import("../src/modules/builtin.js");
const setting = (on) => saveGroup("modules", { "hub.checkin": on ? "1" : "" }, { actor: "test" });

test.before(resetDatabase);
test.beforeEach(() => { got.length = 0; answer = { status: 200, body: { ok: true } }; });
test.after(async () => { hub.close(); await teardown(); });

test("the key is made once and stored encrypted; the id comes from the public key", async () => {
  const [a, b] = await Promise.all([identity(), identity()]);
  assert.equal(a.public_key, b.public_key);
  assert.equal(a.installation, installationId(a.public_key));
  const [row] = await query("SELECT private_key FROM hub_checkin");
  assert.ok(row.private_key.startsWith("v1.") && !row.private_key.includes(a.key));
});

test("a server that already had an admin waits seven days", async () => {
  const me = await identity();
  const days = (new Date(me.not_before) - Date.now()) / 86400000;
  assert.ok(days > 6.9 && days < 7.1);
  assert.equal(await checkinTick(), false);
  assert.equal(got.length, 0);
});

test("the message holds exactly the announced fields and a valid signature", async () => {
  await setModuleEnabled("website-builder", true, "test");
  assert.deepEqual(await sendCheckin(), { ok: true });
  const { url, body } = got[0];
  assert.equal(url, "/api/v1/installations/checkin");
  assert.deepEqual(Object.keys(body).sort(), ["document", "public_key", "signature"]);
  assert.ok(verifyDocument(body.document, body.signature, body.public_key));
  const doc = JSON.parse(body.document);
  assert.deepEqual(Object.keys(doc), ["format", "hub", "installation", "sent_at", "url", "version", "os", "node", "modules"]);
  assert.equal(doc.hub, HUB);
  assert.deepEqual(doc.modules, [{ id: "coding-agent", version: "", active: false }, { id: "website-builder", version: "", active: true }]);
  assert.ok(!body.document.includes(adminWallet.classicAddress));
});

test("once a day, after a failure again three hours later", () => {
  const now = Date.now(), ago = (h) => new Date(now - h * 3600_000);
  assert.equal(checkinDue({ last_ok_at: null, last_try_at: null, not_before: null }, now), true);
  assert.equal(checkinDue({ last_ok_at: ago(23), last_try_at: ago(23) }, now), false);
  assert.equal(checkinDue({ last_ok_at: ago(25), last_try_at: ago(25) }, now), true);
  assert.equal(checkinDue({ last_ok_at: ago(25), last_try_at: ago(1) }, now), false);
  assert.equal(checkinDue({ last_ok_at: null, not_before: new Date(now + 1000) }, now), false);
});

test("switched off: nothing is sent, not by the timer, not by the button, and the public file is gone", async () => {
  const agent = await newAgent();
  assert.equal((await agent.get(CHECK_PATH)).body.installation, (await identity()).installation);
  await loginAs(agent, adminWallet.classicAddress);
  const off = await agent.post("/admin/settings/modules").type("form").send({ _csrf: agent.csrf, "registry.url": `${HUB}/api/v1/registry/modules` });
  assert.equal(off.headers.location, "/admin/settings/modules?saved=1", "unticked: off");
  await query("UPDATE hub_checkin SET not_before = NULL, last_ok_at = NULL, last_try_at = NULL");
  assert.equal(await checkinTick(), false);
  assert.equal((await sendCheckin()).ok, false);
  assert.equal(got.length, 0);
  assert.equal((await agent.get(CHECK_PATH)).status, 404);
  assert.match((await agent.get("/admin/settings/modules")).text, /This would be sent\. The check-in is off/);
  await setting(true);
  assert.equal(await checkinTick(), true);
  assert.equal(got.length, 1);
});

test("a hub that refuses, is old or is gone changes nothing for the site", async () => {
  answer = { status: 403, body: { ok: false, code: "BLOCKED" } };
  assert.match((await sendCheckin()).error, /blocked/);
  answer = { status: 404, body: {} };
  assert.match((await sendCheckin()).error, /does not take check-ins yet/);
  await saveGroup("modules", { "hub.checkin": "1", "registry.url": "http://127.0.0.1:9/api/v1/registry/modules" }, { actor: "test" });
  assert.match((await sendCheckin()).error, /can't be reached/);
  await saveGroup("modules", { "hub.checkin": "1", "registry.url": "http://hub.example.com/x" }, { actor: "test" });
  assert.equal((await sendCheckin()).ok, false);
  const agent = await newAgent();
  await loginAs(agent, adminWallet.classicAddress);
  assert.equal((await agent.get("/admin/settings/modules")).status, 200);
  assert.equal((await agent.get("/")).status, 200);
  await saveGroup("modules", { "hub.checkin": "1", "reset__registry.url": "1" }, { actor: "test" });
});

test("no notice on the overview; the old page leads to the settings, for admins only", async () => {
  await query("UPDATE hub_checkin SET last_ok_at = NULL, not_before = NOW() + INTERVAL 7 DAY");
  const agent = await newAgent();
  assert.equal((await agent.get("/admin/checkin")).status, 303);
  await loginAs(agent, adminWallet.classicAddress);
  assert.equal((await agent.get("/admin/checkin")).headers.location, "/admin/settings/modules#checkin", "the old page leads to the settings");
  const page = (await agent.get("/admin/settings/modules")).text;
  assert.ok(page.indexOf("<strong>Attention:</strong>") < page.indexOf("Daily check-in"), "the notice is above the check-in");
  assert.match(page, /<summary>What is sent\?<\/summary>[\s\S]*&#34;format&#34;: &#34;xrpl-tools-checkin\/1&#34;/);
  assert.match(page, /type="submit">Save<\/button>\s*<button class="btn" type="submit" name="_defaults"/, "set back to default next to save");
  assert.ok(!(await agent.get("/admin")).text.includes('href="/admin/checkin"'));
  assert.ok(!(await agent.get("/admin")).text.includes("once a day, this installation will tell"));
  await sendCheckin();
  assert.equal((await checkinMessage("x")).installation, "x");
});
