// Public pages for search engines: token and pool pages, lists, robots.txt and sitemaps, from a fake hub (never a real one).
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { newAgent, resetDatabase, teardown } from "./helpers/setup.js";
import { resetAmmCache } from "../src/routes/amm.js";
import { resetSettingsCache } from "../src/services/settings.js";
import { resetEnvCache } from "../src/config/env.js";
import { parseTokenSlug, tokenPath, indexable, tokenStory, robotsTxt } from "../src/seo/pages.js";
import { sparkline } from "../src/routes/seo.js";

const ISS = "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De", ARMY = "rGG3wQ4kHzd7Jdq7GBnnybsJHbyh2DrDpn";
const POOL = { id: "rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3", cur: "524C555344000000000000000000000000000000", code: "RLUSD", issuer: ISS, xrp: 5_000_000, token: 10_000_000, fee: 0.05, rk: 0, rg: ["no_freeze"], holders: 1200 };
const SMALL = { id: "rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY", cur: "534D414C4C000000000000000000000000000000", code: "SMALL", issuer: ARMY, xrp: 300, token: 900, fee: 1, rk: 0 };
const RISKY = { id: "rLHzPsX6oXkzU2qL12kHCH8G8cnZv1rBJh", cur: "BAD", code: "BAD", issuer: ARMY, xrp: 50_000, token: 1000, fee: 1, rk: 2, rf: ["clawback"] };
const IOU = { id: "rDsbeomae4FXwgQTJp9Rs64Qg9vDiTCdBv", iou: true, cur: "BAD", code: "BAD", issuer: ARMY, cur2: POOL.cur, code2: "RLUSD", issuer2: ISS, xrp: 4000, fee: 0.3, rk: 0 };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
let hub, asked = [], keys = [], down = false;

before(async () => {
  hub = http.createServer((req, res) => {
    asked.push(req.url);
    keys.push(req.headers["x-hub-app-key"] || null);
    if (down) { res.statusCode = 502; return res.end("{}"); }
    if (req.url === "/api/v1/amm/pools?min_xrp=100") return res.end(JSON.stringify({ ok: true, at: "2026-12-23T12:00:00.000Z", pools: [POOL, SMALL, RISKY], iou: [IOU] }));
    if (req.url === `/api/v1/amm/pools/${POOL.id}`) return res.end(JSON.stringify({ ok: true, pool: POOL, detail: { volume: { "1d": { xrp: 250000 } }, changes: { "1d": { price_pct: -2 } }, candles: { "1d": [[1, 0.5, 1], [2, 0.52, 1], [3, 0.49, 1]] } } }));
    if (req.url === `/api/v1/amm/cards/${POOL.id}.png`) { res.setHeader("Content-Type", "image/png"); return res.end(PNG); }
    if (req.url.startsWith("/api/v1/amm/cards/")) { res.statusCode = 404; return res.end("{}"); }
    if (req.url.startsWith("/api/v1/amm/pools/")) { res.statusCode = 404; return res.end("{}"); }
    if (req.url === "/api/v1/amm/radar") return res.end(JSON.stringify({ ok: true, pools: [{ id: SMALL.id, at: "2026-12-23T11:00:00.000Z", code: "SMALL", issuer: ARMY, xrp0: 100, xrp: 300, depositors: 2, trades: 5 }] }));
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((r) => hub.listen(0, "127.0.0.1", r));
  process.env.AMM_HUB_URL = `http://127.0.0.1:${hub.address().port}`;
  process.env.SEO_PUBLIC_PAGES = "true";
  resetSettingsCache();
  await resetDatabase();
});
beforeEach(() => { asked = []; keys = []; down = false; resetAmmCache(); });
after(async () => { delete process.env.AMM_HUB_URL; delete process.env.SEO_PUBLIC_PAGES; resetSettingsCache(); hub.close(); await teardown(); });

test("token addresses: one form per token, codes that need encoding, bad input refused", () => {
  assert.equal(tokenPath(POOL), `/token/RLUSD-${ISS}`);
  assert.deepEqual(parseTokenSlug(`RLUSD-${ISS}`), { code: "RLUSD", issuer: ISS });
  assert.deepEqual(parseTokenSlug(`%E2%82%BF-${ISS}`), { code: "₿", issuer: ISS });
  for (const bad of ["RLUSD", `-${ISS}`, `%E0%A4%A-${ISS}`, "x-r123"]) assert.equal(parseTokenSlug(bad), null, bad);
  assert.ok(indexable(POOL, 1000));
  assert.ok(!indexable(SMALL, 1000), "too small");
  assert.ok(!indexable(RISKY, 1000), "high risk");
  assert.ok(indexable(IOU, 1000), "token/token pools count both sides");
  assert.ok(!tokenStory(POOL).includes("undefined"));
  assert.match(sparkline([[1, 1], [2, 2]]), /class="spark up"/);
  assert.equal(sparkline([[1, 1]]), "");
});

test("robots.txt keeps crawlers out of private areas and names the sitemap only when the pages are on", () => {
  const on = robotsTxt("https://x.test", true), off = robotsTxt("https://x.test", false);
  for (const p of ["/admin", "/api/", "/account", "/wallet"]) assert.match(on, new RegExp(`Disallow: ${p}`));
  assert.match(on, /Sitemap: https:\/\/x\.test\/sitemap\.xml/);
  assert.doesNotMatch(off, /Sitemap:/);
});

test("token page: our own text, canonical, structured data, index rules", async () => {
  const visitor = await newAgent();
  const r = await visitor.get(`/token/RLUSD-${ISS}`);
  assert.equal(r.status, 200);
  assert.match(r.text, /<h1>[^<]*RLUSD[^<]*<\/h1>/);
  assert.match(r.text, /<link rel="canonical" href="[^"]*\/token\/RLUSD-rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De">/);
  assert.match(r.text, /<meta name="robots" content="index, follow/);
  assert.match(r.text, /application\/ld\+json/);
  assert.match(r.text, /class="spark /);
  assert.match(r.text, new RegExp(`href="/\\?pool=${POOL.id}"`));
  assert.ok(!/<script(?![^>]*(ld\+json|src=))/.test(r.text), "no inline script besides structured data");
  const small = await visitor.get(`/token/SMALL-${ARMY}`);
  assert.equal(small.status, 200);
  assert.match(small.text, /<meta name="robots" content="noindex, follow">/);
  assert.match((await visitor.get(`/token/BAD-${ARMY}`)).text, /noindex, follow/, "high risk is never indexed");
  const other = await visitor.get(`/token/%52LUSD-${ISS}`);
  assert.equal(other.status, 301);
  assert.equal(other.headers.location, `/token/RLUSD-${ISS}`);
  assert.equal((await visitor.get(`/token/NOPE-${ISS}`)).status, 404);
});

test("pool pages: XRP pools move to their token page, token/token pools have their own", async () => {
  const visitor = await newAgent();
  const x = await visitor.get(`/pool/${POOL.id}`);
  assert.equal(x.status, 301);
  assert.equal(x.headers.location, `/token/RLUSD-${ISS}`);
  const t = await visitor.get(`/pool/${IOU.id}`);
  assert.equal(t.status, 200);
  assert.match(t.text, /<h1>BAD\/RLUSD AMM pool<\/h1>/);
  assert.equal((await visitor.get("/pool/nope")).status, 404);
});

test("lists, sitemaps and the rest of the public pages", async () => {
  const visitor = await newAgent();
  for (const p of ["/tokens", "/pools", "/pools/new", "/markets/xrp-rlusd", "/swap"]) {
    const r = await visitor.get(p);
    assert.equal(r.status, 200, p);
    assert.match(r.text, /<link rel="canonical"/, p);
  }
  assert.equal((await visitor.get("/tokens/page/1")).status, 301);
  assert.equal((await visitor.get("/tokens/page/2")).status, 404);
  const tokens = await visitor.get("/sitemap-tokens.xml");
  assert.match(tokens.text, /\/token\/RLUSD-/);
  assert.doesNotMatch(tokens.text, /SMALL|BAD/, "only indexable pages in the sitemap");
  assert.match((await visitor.get("/sitemap-pools.xml")).text, new RegExp(`/pool/${IOU.id}`));
  assert.match((await visitor.get("/sitemap.xml")).text, /sitemap-pages\.xml/);
});

test("private areas say noindex, the hub being down gives 503, and the pages switch off", async () => {
  const visitor = await newAgent();
  assert.equal((await visitor.get("/account")).headers["x-robots-tag"], "noindex, nofollow");
  down = true;
  const r = await visitor.get("/tokens");
  assert.equal(r.status, 503);
  assert.equal(r.headers["retry-after"], "120");
  process.env.SEO_PUBLIC_PAGES = "false";
  resetSettingsCache();
  try {
    assert.equal((await visitor.get("/tokens")).status, 404);
    assert.equal((await visitor.get("/sitemap.xml")).status, 404);
    assert.equal((await visitor.get("/robots.txt")).status, 200);
  } finally { process.env.SEO_PUBLIC_PAGES = "true"; resetSettingsCache(); }
});

test("SEO-112: the app sends its hub key (AMM_HUB_KEY) with every hub call, and nothing without one", async () => {
  const visitor = await newAgent();
  await visitor.get("/tokens");
  assert.ok(keys.length && keys.every((k) => k === null), "no key configured: no header");
  process.env.AMM_HUB_KEY = "k".repeat(40);
  resetEnvCache(); resetAmmCache(); keys = [];
  try {
    await visitor.get(`/token/RLUSD-${ISS}`);
    assert.ok(keys.length >= 2 && keys.every((k) => k === "k".repeat(40)), "pool list and pool detail both carry the key");
    assert.ok(!(await visitor.get(`/token/RLUSD-${ISS}`)).text.includes("k".repeat(40)), "the key never reaches a page");
  } finally { delete process.env.AMM_HUB_KEY; resetEnvCache(); }
});

test("SEO-107: every token page has its own share picture, drawn by the hub", async () => {
  const visitor = await newAgent();
  const page = await visitor.get(`/token/RLUSD-${ISS}`);
  assert.match(page.text, new RegExp(`<meta property="og:image" content="[^"]*/og/${POOL.id}\\.png">`));
  assert.match(page.text, /<meta property="og:image:alt" content="RLUSD price in XRP/);
  assert.match((await visitor.get("/tokens")).text, /<meta property="og:image" content="[^"]*\/assets\/social\.png">/, "list pages keep the site picture");
  const img = await visitor.get(`/og/${POOL.id}.png`).buffer(true);
  assert.equal(img.status, 200);
  assert.equal(img.headers["content-type"], "image/png");
  assert.equal(img.headers["cache-control"], "public, max-age=86400");
  assert.deepEqual(Buffer.from(img.body), PNG);
  assert.equal((await visitor.get(`/og/${IOU.id}.png`)).status, 404, "token/token pools have no picture");
  assert.equal((await visitor.get("/og/nope.png")).status, 404);
  const fallback = await visitor.get(`/og/${SMALL.id}.png`);
  assert.deepEqual([fallback.status, fallback.headers.location], [302, "/assets/social.png"], "no picture from the hub: the site picture");
});

test("SEO-108: help and legal pages are indexable with their own tags; token pages link to help, neighbours and news", async () => {
  const visitor = await newAgent();
  const help = await visitor.get("/help/amm-universe");
  assert.equal(help.status, 200);
  assert.match(help.text, /<link rel="canonical" href="[^"]*\/help\/amm-universe">/);
  assert.match(help.text, /<meta name="description" content="How the live map of XRP Ledger AMM pools works/);
  assert.match(help.text, /id="risk-shield"/);
  assert.ok(!help.text.includes("{{app}}"), "placeholders filled");
  assert.match((await visitor.get("/help")).text, /<link rel="canonical" href="[^"]*\/help">/);
  const pages = (await visitor.get("/sitemap-pages.xml")).text;
  assert.match(pages, /\/help\/amm-universe<\/loc>/);
  assert.match(pages, /\/help\/swap<\/loc>/);
  assert.doesNotMatch(pages, /\/help\/admin-panel</, "admin help is not listed");
  const token = await visitor.get(`/token/RLUSD-${ISS}`);
  assert.match(token.text, /href="\/help\/amm-universe#risk-shield"/);
  assert.match(token.text, /number <b>1<\/b> of 3 XRP Ledger tokens/);
  assert.match(token.text, new RegExp(`href="/token/BAD-${ARMY}"`), "neighbours in the ranking are linked");
  assert.doesNotMatch(token.text, /XRPL market news/, "no news link without a news site");
  process.env.SEO_NEWS_URL = "https://news.example.com";
  resetSettingsCache();
  try {
    assert.match((await visitor.get(`/token/RLUSD-${ISS}`)).text, /<a href="https:\/\/news\.example\.com">XRPL market news<\/a>/);
  } finally { delete process.env.SEO_NEWS_URL; resetSettingsCache(); }
  process.env.SEO_PUBLIC_PAGES = "false";
  resetSettingsCache();
  try {
    assert.doesNotMatch((await visitor.get("/help/amm-universe")).text, /rel="canonical"/, "off: plain help pages as before");
  } finally { process.env.SEO_PUBLIC_PAGES = "true"; resetSettingsCache(); }
});
