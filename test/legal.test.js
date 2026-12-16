// Legal pages: answers -> texts, pages on and off, automatic deletion as promised.
import fs from "node:fs";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { resetDatabase, newAgent, loginAs, teardown, adminWallet, query } from "./helpers/setup.js";
import { legalGaps, renderLegal } from "../src/routes/public_pages.js";
import { allowed, COOKIES, COOKIES_VERSION } from "../src/site/cookies.js";
import { DEFINITIONS, GROUPS } from "../src/config/settings.js";
import { purgeOldData } from "../src/services/retention.js";

let admin;
const URL_ = "https://tools.example.com";
const text = (name, s = {}) => renderLegal(name, { "app.name": "X", ...s }, URL_).html;
const save = (fields, status = 303) => admin.post("/admin/settings/legal").type("form").send({ _csrf: admin.csrf, "legal.min_age": "18", "legal.eu_uk": "1", "legal.support_months": "12", "legal.log_days": "90", "legal.risk_page": "1", ...fields }).expect(status);

before(async () => { await resetDatabase(); admin = await newAgent(); await loginAs(admin, adminWallet.classicAddress); });
after(teardown);

test("no page keeps a placeholder or a condition, whatever is filled in", () => {
  const full = { "legal.operator": "Example Tools LLC", "legal.address": "Main St 1", "legal.governing_law": "the laws of the State of Texas, USA", "legal.courts": "the courts in Travis County, Texas", "legal.representative": "Rep GmbH", "legal.hosting": "Host Inc., USA", "legal.terms_extra": "One\n\nTwo", "legal.privacy_extra": "P", "legal.imprint_extra": "VAT 1" };
  for (const s of [{}, full, { ...full, "legal.eu_uk": false, "legal.risk_page": false }]) {
    for (const p of ["terms", "privacy", "risk", "imprint"]) assert.doesNotMatch(text(p, s), /\{\{|\}\}|undefined|<p><\/p>/, p);
  }
});

test("the answers change the texts", () => {
  const t = text("terms", { "legal.governing_law": "the laws of the State of Texas, USA", "legal.courts": "the courts in Travis County, Texas", "legal.min_age": 21 });
  assert.match(t, /governed by the laws of the State of Texas, USA, without/);
  assert.match(t, /Governing law and courts/);
  assert.match(t, /Disputes are decided by the courts in Travis County, Texas/);
  assert.match(t, /21 years old/);
  const short = text("terms", { "legal.governing_law": "Texas, USA", "legal.courts": "Houston TX" });
  assert.match(short, /governed by the laws of Texas, USA, without/);
  assert.match(short, /decided by the courts in Houston TX, to/);
  assert.doesNotMatch(text("terms"), /Disputes are decided|and courts/);
  assert.match(text("privacy"), /Art\. 21/);
  assert.doesNotMatch(text("privacy", { "legal.eu_uk": false, "legal.representative": "Rep" }), /GDPR|Rep/);
  assert.match(text("privacy", { "legal.support_months": 1, "legal.log_days": 30 }), /one month[\s\S]*after 30 days/);
  assert.match(text("privacy", { "legal.support_months": 0, "legal.log_days": 0 }), /no longer needed to answer[\s\S]*needed for security/);
  assert.match(text("privacy", { "hub.checkin": true }), /<strong>The module hub<\/strong>[\s\S]*no data about visitors/);
  assert.doesNotMatch(text("privacy", { "hub.checkin": false }), /module hub/);
  assert.match(text("terms", { "legal.terms_extra": "<script>x</script>\n\n[a](javascript:1)" }), /<p>&lt;script&gt;x&lt;\/script&gt;<\/p>\n<p>\[a\]\(javascript:1\)<\/p>/);
});

test("pages can be switched on and off; several lines are kept; the form says what is missing", async () => {
  await admin.get("/risk").expect(200);
  await admin.get("/imprint").expect(404);
  assert.match((await admin.get("/admin/settings/legal")).text, /Still missing: Operator/);
  await save({ "legal.operator": "Example Tools LLC", "legal.address": "Main St 1", "legal.contact_email": "legal@example.com", "legal.governing_law": "the laws of the State of Texas, USA", "legal.imprint_page": "1", "legal.imprint_extra": "Register 1\r\nVAT 2" });
  const imprint = (await admin.get("/imprint").expect(200)).text;
  assert.match(imprint, /Example Tools LLC[\s\S]*Main St 1[\s\S]*legal@example\.com[\s\S]*Register 1<br>VAT 2/);
  assert.match(imprint, /href="\/imprint">Imprint/);
  await admin.get("/impressum").expect(302);
  assert.doesNotMatch((await admin.get("/admin/settings/legal")).text, /Still missing:/);
  await save({ "legal.risk_page": "" });
  await admin.get("/risk").expect(404);
  assert.doesNotMatch((await admin.get("/terms")).text, /href="\/risk"/);
  await save({ "legal.min_age": "5" }, 422);
  assert.equal(legalGaps({ "legal.operator": "a", "legal.governing_law": "b", "legal.address": "c" }).length, 0);
});

test("old data is deleted as stated, newer data and payments stay", async () => {
  const msg = (age) => query(`INSERT INTO support_message (ticket, topic, subject, message, created_at) VALUES (?, 'general', 's', 'm', NOW() - INTERVAL ${age})`, [`T${age.replace(/\W/g, "")}`.slice(0, 9)]);
  const log = (age) => query(`INSERT INTO admin_audit_log (account, action, created_at) VALUES ('rX', 'OLD_TEST', NOW() - INTERVAL ${age})`);
  await msg("13 MONTH"); await msg("11 MONTH"); await log("91 DAY"); await log("89 DAY");
  const count = async (sql) => Number((await query(sql))[0].n);
  const messages = () => count("SELECT COUNT(*) n FROM support_message");
  const logs = () => count("SELECT COUNT(*) n FROM admin_audit_log WHERE action = 'OLD_TEST'");
  await save({ "legal.support_months": "0", "legal.log_days": "0" });
  await purgeOldData();
  assert.deepEqual([await messages(), await logs()], [2, 2], "0 deletes nothing");
  await save({});
  const out = await purgeOldData();
  assert.deepEqual([out.support_message, out.admin_audit_log], [1, 1]);
  assert.deepEqual([await messages(), await logs()], [1, 1]);
});

test("the settings pages speak to admins: no internal names, every help link leads to its place", async () => {
  const anchors = new Set();
  for (const g of GROUPS.filter((x) => !x.module)) {
    const page = (await admin.get(`/admin/settings/${g.id}`).expect(200)).text;
    const visible = page.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ");
    assert.doesNotMatch(visible, /\benv\b|PUBLIC_URL|\.env|\b[A-Z]{3,}_[A-Z_]+\b|->/, g.id);
  }
  for (const d of [...GROUPS.map((g) => g.help), ...DEFINITIONS.filter((x) => x.more).map((x) => x.more[1])]) anchors.add(d);
  for (const url of anchors) {
    const [path, hash] = url.split("#");
    const help = (await admin.get(path).expect(200)).text;
    if (hash) assert.ok(help.includes(`id="${hash}"`), url);
  }
});

test("cookie panel: asks until answered, optional groups start off, never during setup", async () => {
  const guest = await newAgent();
  const panel = async (path = "/") => (await guest.get(path)).text.match(/<section class="cookie-panel"[\s\S]*?<\/section>/)?.[0] || "";
  const answer = (v) => guest.jar.setCookie(`xt_cookies=${v}; Path=/`);
  await save({ "legal.cookie_notice": "1" });
  const first = await panel();
  assert.match(first, /data-ask="1" hidden/);
  for (const label of ["Accept all", "Only necessary", "Save selection", "Adjust settings"]) assert.ok(first.includes(`>${label}</button>`), label);
  assert.equal([...first.matchAll(/<input[^>]* checked/g)].length, 1, "only Necessary is on");
  assert.match(await panel("/help"), /data-ask="1"/);
  answer("old.performance");
  assert.match(await panel(), /data-ask="1"/, "asks again when the list of cookies has changed");
  answer(`${COOKIES_VERSION}.functional`);
  assert.match(await panel(), /data-ask="0"/);
  assert.match(await panel(), /name="functional" checked/);
  assert.doesNotMatch(await panel(), /name="advertising" checked/);
  assert.match((await guest.get("/")).text, /data-open-cookies>Change my choice[\s\S]*data-withdraw-cookies>Withdraw consent/);
  await save({ "legal.cookie_notice": "" });
  assert.equal(await panel(), "");
  assert.doesNotMatch((await guest.get("/")).text, /data-open-cookies/);
  await save({ "legal.cookie_notice": "1" });
  assert.deepEqual(["necessary", "functional", "advertising"].map((g) => allowed(`${COOKIES_VERSION}.functional`, g)), [true, true, false]);
  assert.deepEqual(["necessary", "functional"].map((g) => allowed("old.functional", g)), [true, false]);
});

test("the Privacy Policy lists every cookie the code sets", () => {
  const html = text("privacy", { "session.ttl_days": 30 });
  assert.match(html, /id="cookies"/);
  assert.match(html, /<table>[\s\S]*xt_session[\s\S]*30 days, or until/);
  const src = new URL("../src/", import.meta.url);
  const names = fs.readdirSync(src, { recursive: true }).filter((f) => f.endsWith(".js")).flatMap((f) => [...fs.readFileSync(new URL(f, src), "utf8").matchAll(/_COOKIE = "(\w+)"/g)].map((m) => m[1]));
  assert.deepEqual([...new Set(names)].sort(), COOKIES.map((c) => c.name).sort());
});
