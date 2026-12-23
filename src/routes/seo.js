// Public pages for search engines (Settings → Search engines): token pages, pool pages, lists, robots.txt and
// sitemaps. Data from the module hub through the same cache as the AMM universe (src/routes/amm.js hubData).
import { Router } from "express";
import { getEnv } from "../config/env.js";
import { getSetting } from "../services/settings.js";
import { logger } from "../lib/logger.js";
import { hubData, hubFile } from "./amm.js";
import { visiblePages } from "../help/wiki.js";
import {
  tokenPath, poolPath, parseTokenSlug, isAddress, indexable, tokenMeta, tokenStory, tokenLd, siteLd, breadcrumbLd, riskReasons,
  robotsTxt, sitemapXml, sitemapIndex, amount, compact, pct, price, label, RISK_WORDS
} from "../seo/pages.js";

const PER_PAGE = 100;
const RLUSD = { issuer: "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De", code: "RLUSD" };
const site = () => getEnv().publicOrigin.replace(/\/+$/, "");

/** All pools from 100 XRP, with lookups. Cached by the AMM cache (1 minute). */
async function poolIndex() {
  const d = await hubData("pools", "/pools?min_xrp=100");
  if (d.__index) return d.__index;
  const byToken = new Map(), byId = new Map();
  for (const p of d.pools || []) { byToken.set(`${p.code}|${p.issuer}`, p); byId.set(p.id, p); }
  for (const p of d.iou || []) byId.set(p.id, p);
  Object.defineProperty(d, "__index", { value: { at: d.at, pools: d.pools || [], iou: d.iou || [], byToken, byId }, enumerable: false });
  return d.__index;
}

/** XRP pools by the XRP in them, largest first: the order of /tokens and of the ranks on token pages. Kept with the list. */
function rankedTokens(ix) {
  if (!ix.ranked) Object.defineProperty(ix, "ranked", { value: [...ix.pools].sort((a, b) => b.xrp - a.xrp), enumerable: false });
  return ix.ranked;
}

/** A pool's analytics (the hub's pool detail); kept 30 minutes for these pages. null when the hub can't give it now. */
async function detailOf(p) {
  try { return (await hubData("seo", `/pools/${p.id}`)).detail || null; } catch (err) {
    logger.info({ err: err.message, pool: p.id }, "[SEO] pool detail not available");
    return null;
  }
}

/** Inline SVG line of daily closes [[t, close, vol]], for the token page (no script needed). */
export function sparkline(points, w = 640, h = 160) {
  const pts = (points || []).filter((x) => Number(x[1]) > 0);
  if (pts.length < 2) return "";
  const ys = pts.map((x) => Number(x[1])), lo = Math.min(...ys), hi = Math.max(...ys), span = hi - lo || hi * 0.01 || 1;
  const X = (i) => (i / (pts.length - 1)) * (w - 8) + 4, Y = (v) => h - 6 - ((v - lo) / span) * (h - 12);
  const d = pts.map((x, i) => `${i ? "L" : "M"}${X(i).toFixed(1)} ${Y(Number(x[1])).toFixed(1)}`).join(" ");
  const up = ys[ys.length - 1] >= ys[0];
  return `<svg class="spark ${up ? "up" : "down"}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Daily closing price over the last ${pts.length} days"><path d="${d} L${X(pts.length - 1).toFixed(1)} ${h} L4 ${h} Z" class="fill"/><path d="${d}" class="line"/></svg>`;
}

/**
 * Search engine tags for an ordinary page of the app (help, legal) when the public pages are on; undefined when
 * they are off, so community installs keep plain pages. crumbs: [[name, path]] after Home.
 */
export async function pageSeo(path, description, crumbs = [], type = "article") {
  if (!(await getSetting("seo.public_pages").catch(() => false))) return undefined;
  return { canonical: `${site()}${path}`, robots: "index, follow", description, type, ld: [breadcrumbLd(site(), [["Home", "/"], ...crumbs])] };
}

export function seoRouter() {
  const r = Router();
  const on = () => getSetting("seo.public_pages").catch(() => false);
  const minXrp = () => getSetting("seo.min_xrp").catch(() => 1000);
  const newsUrl = () => getSetting("seo.news_url").catch(() => "");
  const gate = async (req, res, next) => ((await on()) ? next() : next("router"));
  const render = (res, view, o) => res.render(view, { ...o, seoPages: true, seo: { canonical: `${site()}${o.path}`, robots: o.index === false ? "noindex, follow" : "index, follow, max-image-preview:large", description: o.description, ld: o.ld || [], type: o.ogType || "website", image: o.image, imageAlt: o.imageAlt } });
  const unavailable = (res, err) => {
    logger.warn({ err: err.message }, "[SEO] pool list not available");
    res.status(503).set("Retry-After", "120").render("error", { title: "Not available right now", message: "The market data can't be read right now. Please try again in a minute." });
  };

  r.get("/robots.txt", async (req, res) => res.type("text/plain").set("Cache-Control", "public, max-age=3600").send(robotsTxt(site(), await on())));

  r.get("/sitemap.xml", gate, async (req, res) => {
    res.type("application/xml").set("Cache-Control", "public, max-age=600").send(sitemapIndex(site(), ["sitemap-pages.xml", "sitemap-tokens.xml", "sitemap-pools.xml"], new Date().toISOString()));
  });
  r.get("/sitemap-pages.xml", gate, async (req, res) => {
    const legal = (res.locals.app?.legal || []).map((p) => `/${p.name}`);
    const help = visiblePages(false).map((p) => `/help/${p.slug}`);
    res.type("application/xml").set("Cache-Control", "public, max-age=600").send(sitemapXml(["/", "/tokens", "/pools", "/pools/new", "/markets/xrp-rlusd", "/swap", "/help", ...help, ...legal].map((u) => ({ loc: `${site()}${u}` }))));
  });
  r.get(["/sitemap-tokens.xml", "/sitemap-pools.xml"], gate, async (req, res) => {
    let ix;
    try { ix = await poolIndex(); } catch (err) { return res.status(503).set("Retry-After", "120").type("text/plain").send("not available right now"); }
    const min = await minXrp(), lastmod = ix.at;
    const list = req.path === "/sitemap-tokens.xml" ? ix.pools.filter((p) => indexable(p, min)) : ix.iou.filter((p) => indexable(p, min));
    res.type("application/xml").set("Cache-Control", "public, max-age=600").send(sitemapXml(list.map((p) => ({ loc: `${site()}${poolPath(p)}`, lastmod }))));
  });

  // Tokens: every XRP pool from 100 XRP, the largest first
  r.get(["/tokens", "/tokens/page/:n"], gate, async (req, res, next) => {
    const page = req.params.n === undefined ? 1 : Number(req.params.n);
    if (!Number.isInteger(page) || page < 1 || (req.params.n !== undefined && page === 1)) return req.params.n === "1" ? res.redirect(301, "/tokens") : next("router");
    let ix;
    try { ix = await poolIndex(); } catch (err) { return unavailable(res, err); }
    const min = await minXrp();
    const all = rankedTokens(ix), pages = Math.max(1, Math.ceil(all.length / PER_PAGE));
    if (page > pages) return next("router");
    const rows = all.slice((page - 1) * PER_PAGE, page * PER_PAGE);
    const total = all.reduce((s, p) => s + p.xrp, 0);
    render(res, "seo/tokens", {
      title: page === 1 ? "XRP Ledger tokens: prices and AMM liquidity" : `XRP Ledger tokens, page ${page}`, path: page === 1 ? "/tokens" : `/tokens/page/${page}`,
      description: `${amount(all.length)} tokens on the XRP Ledger with an AMM pool of at least 100 XRP, ${compact(total)} XRP of liquidity in all. Price, liquidity, holders and risk for each, updated live.`,
      rows, page, pages, min, count: all.length, total, at: ix.at, tokenPath, price, label, compact, amount, RISK_WORDS, indexable,
      ld: [breadcrumbLd(site(), [["Home", "/"], ["Tokens", "/tokens"]])]
    });
  });

  // One token: its AMM pool with XRP
  r.get("/token/:slug", gate, async (req, res, next) => {
    const t = parseTokenSlug(req.params.slug);
    if (!t) return next("router");
    let ix;
    try { ix = await poolIndex(); } catch (err) { return unavailable(res, err); }
    const p = ix.byToken.get(`${t.code}|${t.issuer}`);
    if (!p) return next("router");
    if (req.path !== tokenPath(p)) return res.redirect(301, tokenPath(p)); // one address per token (encoding)
    const [min, detail] = await Promise.all([minXrp(), detailOf(p)]);
    const meta = tokenMeta(p, detail);
    const ranked = rankedTokens(ix), i = ranked.indexOf(p);
    const near = ranked.slice(Math.max(0, i - 3), i + 4).map((q) => ({ p: q, rank: ranked.indexOf(q) + 1 }));
    const listPage = Math.floor(i / PER_PAGE) + 1;
    const pairs = ix.iou.filter((q) => (q.issuer === p.issuer && q.cur === p.cur) || (q.issuer2 === p.issuer && q.cur2 === p.cur)).sort((a, b) => b.xrp - a.xrp).slice(0, 10);
    render(res, "seo/token", {
      title: meta.title, path: tokenPath(p), description: meta.description, index: indexable(p, min), ogType: "article",
      p, detail, story: tokenStory(p, detail), reasons: riskReasons(p), pairs, near, rank: i + 1, count: ranked.length, rankPage: listPage === 1 ? "/tokens" : `/tokens/page/${listPage}`, newsUrl: await newsUrl(), at: ix.at, poolPath, tokenPath, price, label, compact, amount, pct, RISK_WORDS,
      spark: sparkline(detail?.candles?.["1d"]), ld: tokenLd(site(), p, res.locals.app?.name || "XRPL TOOLS"),
      image: `${site()}/og/${p.id}.png`, imageAlt: `${p.code} price in XRP, liquidity, volume, holders and risk, with a 90-day chart`
    });
  });

  // Share picture of a token page (drawn by the hub, kept a day in browsers and 10 minutes here)
  r.get("/og/:file", gate, async (req, res, next) => {
    const m = /^(r[1-9A-HJ-NP-Za-km-z]{24,34})\.png$/.exec(req.params.file);
    if (!m) return next("router");
    let ix;
    try { ix = await poolIndex(); } catch (err) { return unavailable(res, err); }
    const p = ix.byId.get(m[1]);
    if (!p || p.iou) return next("router");
    try {
      const f = await hubFile("card", `/cards/${p.id}.png`);
      if (f.status !== 200) return res.redirect(302, "/assets/social.png");
      res.set({ "Content-Type": "image/png", "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" }).send(f.body);
    } catch {
      res.redirect(302, "/assets/social.png");
    }
  });

  // A pool: token/token pools have their own page; an XRP pool is its token's page
  r.get("/pool/:account", gate, async (req, res, next) => {
    if (!isAddress(req.params.account)) return next("router");
    let ix;
    try { ix = await poolIndex(); } catch (err) { return unavailable(res, err); }
    const p = ix.byId.get(req.params.account);
    if (!p) return next("router");
    if (!p.iou) return res.redirect(301, tokenPath(p));
    const min = await minXrp();
    const a = ix.byToken.get(`${p.code}|${p.issuer}`), b = ix.byToken.get(`${p.code2}|${p.issuer2}`);
    render(res, "seo/pool", {
      title: `${p.code}/${p.code2} AMM pool on the XRP Ledger`, path: `/pool/${p.id}`, index: indexable(p, min),
      description: `The ${p.code}/${p.code2} AMM pool on the XRP Ledger holds about ${compact(p.xrp * 2)} XRP in value. Liquidity, price of each side, fee and risk check, live.`,
      p, a, b, reasons: riskReasons(p), at: ix.at, tokenPath, price, label, compact, amount, RISK_WORDS,
      ld: [breadcrumbLd(site(), [["Home", "/"], ["Pools", "/pools"], [`${p.code}/${p.code2}`, `/pool/${p.id}`]])]
    });
  });

  r.get("/pools", gate, async (req, res) => {
    let ix;
    try { ix = await poolIndex(); } catch (err) { return unavailable(res, err); }
    const min = await minXrp();
    const xrpPools = [...ix.pools].sort((a, b) => b.xrp - a.xrp).slice(0, 100);
    const iou = [...ix.iou].sort((a, b) => b.xrp - a.xrp).slice(0, 100);
    render(res, "seo/pools", {
      title: "XRPL AMM pools: liquidity and fees", path: "/pools",
      description: `The largest automated market maker pools on the XRP Ledger: ${amount(ix.pools.length)} XRP pools and ${amount(ix.iou.length)} token/token pools from 100 XRP, with liquidity, fee and risk.`,
      xrpPools, iou, counts: { xrp: ix.pools.length, iou: ix.iou.length }, min, at: ix.at, tokenPath, poolPath, price, label, compact, amount, RISK_WORDS,
      ld: [breadcrumbLd(site(), [["Home", "/"], ["Pools", "/pools"]])]
    });
  });

  r.get("/pools/new", gate, async (req, res) => {
    let radar = [], ix;
    try { [ix, radar] = await Promise.all([poolIndex(), hubData("radar", "/radar").then((d) => d.pools || [])]); } catch (err) { return unavailable(res, err); }
    const rows = radar.map((n) => ({ n, p: ix.byId.get(n.id) || null }));
    render(res, "seo/new_pools", {
      title: "New AMM pools on the XRP Ledger (last 24 hours)", path: "/pools/new", index: radar.length > 0, // an empty list is thin content
      description: `${radar.length} AMM pools were created on the XRP Ledger in the last 24 hours. Their first liquidity, liquidity providers and trades, live from the ledger.`,
      rows, tokenPath, poolPath, compact, amount, RISK_WORDS, ld: [breadcrumbLd(site(), [["Home", "/"], ["Pools", "/pools"], ["New pools", "/pools/new"]])]
    });
  });

  r.get("/markets/xrp-rlusd", gate, async (req, res, next) => {
    let ix;
    try { ix = await poolIndex(); } catch (err) { return unavailable(res, err); }
    const p = ix.byToken.get(`${RLUSD.code}|${RLUSD.issuer}`);
    if (!p) return next("router");
    const detail = await detailOf(p);
    const xrpUsd = p.xrp > 0 ? p.token / p.xrp : null;
    const inv = (detail?.candles?.["1d"] || []).map(([t, c, v]) => [t, c > 0 ? 1 / c : 0, v]);
    render(res, "seo/market", {
      title: "XRP/RLUSD price on the XRP Ledger", path: "/markets/xrp-rlusd", ogType: "article",
      description: `XRP priced in RLUSD directly on the XRP Ledger: 1 XRP = ${xrpUsd ? amount(xrpUsd, 4) : "–"} RLUSD in the XRP/RLUSD AMM pool, which holds ${compact(p.xrp)} XRP and ${compact(p.token)} RLUSD.`,
      p, detail, xrpUsd, spark: sparkline(inv), at: ix.at, tokenPath, compact, amount, pct,
      ld: [breadcrumbLd(site(), [["Home", "/"], ["Markets", "/markets/xrp-rlusd"], ["XRP/RLUSD", "/markets/xrp-rlusd"]])]
    });
  });

  r.get("/swap", gate, async (req, res) => {
    let p = null;
    try { p = (await poolIndex()).byToken.get(`${RLUSD.code}|${RLUSD.issuer}`) || null; } catch { /* the page works without the numbers */ }
    render(res, "seo/swap", {
      title: "Swap XRP and RLUSD on the XRP Ledger", path: "/swap",
      description: "Swap XRP and RLUSD, or any token with an AMM pool, directly on the XRP Ledger. You sign in your own wallet; nothing is held for you.",
      p, xrpUsd: p && p.xrp > 0 ? p.token / p.xrp : null, amount, compact, ld: [breadcrumbLd(site(), [["Home", "/"], ["Swap", "/swap"]])]
    });
  });

  return r;
}
