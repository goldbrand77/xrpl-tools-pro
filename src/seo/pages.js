// Public pages for search engines: one page per token (its AMM pool with XRP) and per token/token pool, lists, and
// sitemaps. Pure helpers here (for tests); src/routes/seo.js reads the data from the hub and renders.
//
// Index rule: a page is indexed only when its pool holds at least the minimum XRP (setting seo.min_xrp) and the risk
// shield shows no high risk. Every other page still opens for people, with "noindex, follow".

const ADDR = /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/;

/** The address of a token page: /token/<code>-<issuer>. The code keeps its case (ARMY and army are two tokens). */
export const tokenPath = (p) => `/token/${encodeURIComponent(p.code)}-${p.issuer}`;
export const poolPath = (p) => (p.iou ? `/pool/${p.id}` : tokenPath(p));

/** "<code>-<issuer>" → { code, issuer }, or null. */
export function parseTokenSlug(slug) {
  const m = /^(.+)-(r[1-9A-HJ-NP-Za-km-z]{24,34})$/.exec(String(slug || ""));
  if (!m) return null;
  let code;
  try { code = decodeURIComponent(m[1]); } catch { return null; }
  if (!code || code.length > 40) return null;
  return { code, issuer: m[2] };
}
export const isAddress = (a) => ADDR.test(String(a || ""));

/** Should search engines index this pool's page? */
export const indexable = (p, minXrp) => !!p && (p.iou ? p.xrp * 2 : p.xrp) >= minXrp && (p.rk ?? 0) < 2;

export const RISK_WORDS = ["low", "medium", "high"];
/** The risk shield's reasons, in the words of the universe's pool card (public/js/universe/app.js RISK_TEXT). */
export const RISK_TEXT = Object.freeze({
  reported: "Reported as a scam in the xrpl.to token database. Xaman refuses to sign for tokens on its scam list.",
  lookalike: "Uses the code of a listed stablecoin, but comes from a different issuer than the listed one.",
  frozen: "The issuer has frozen all trust lines of this token (global freeze).",
  clawback: "The issuer can claw back tokens from holders.",
  issuer_keys: "The issuer still holds its keys: it can change its settings and issue more tokens.",
  freeze: "The issuer can freeze trust lines.",
  lp_pull_high: "The 5 largest LP holders could withdraw most of the liquidity: 80 % or more of the LP tokens are with them and not locked.",
  lp_pull: "The 5 largest LP holders could withdraw half or more of the liquidity.",
  issuer_lp: "The issuer holds half or more of the LP tokens.",
  blackholed: "The issuer is blackholed: its keys are given up, so its settings and supply can't change.",
  no_freeze: "The issuer has given up the right to freeze.",
  lp_locked: "Half or more of the LP tokens are locked (held by blackholed accounts)."
});
/** Reasons of a pool: [{ text, good }]. */
export const riskReasons = (p) => [...(p.rf || []).map((c) => ({ text: RISK_TEXT[c] || c.replace(/_/g, " "), good: false })), ...(p.rg || []).map((c) => ({ text: RISK_TEXT[c] || c.replace(/_/g, " "), good: true }))];

const nf = (d = 0) => new Intl.NumberFormat("en-US", { maximumFractionDigits: d, minimumFractionDigits: 0 });
/** 1234567 → "1,234,567"; small numbers with enough digits to see them. */
export function amount(n, digits = 2) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "–";
  if (v !== 0 && Math.abs(v) < 1) return Number(v.toPrecision(4)).toString();
  return nf(Math.abs(v) >= 1000 ? 0 : digits).format(v);
}
export const compact = (n) => {
  const v = Number(n) || 0, a = Math.abs(v);
  return a >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : a >= 1e4 ? `${(v / 1e3).toFixed(1)}K` : amount(v);
};
export const pct = (p) => (p === null || p === undefined || !Number.isFinite(Number(p)) ? null : `${p > 0 ? "+" : ""}${Number(p).toFixed(Math.abs(p) >= 10 ? 1 : 2)}%`);
export const price = (p) => (p.token > 0 ? p.xrp / p.token : null);
export const label = (p) => (p.name && p.name.toUpperCase() !== String(p.code).toUpperCase() ? `${p.code} (${p.name})` : String(p.code));

/** Title and description of a token page: the most searched words first, real numbers in the description. */
export function tokenMeta(p, detail = null) {
  const px = price(p);
  const title = `${p.code} price, AMM pool and liquidity on the XRP Ledger`;
  const ch = detail?.changes?.["1d"]?.price_pct;
  const vol = detail?.volume?.["1d"]?.xrp;
  const parts = [`${label(p)} on the XRP Ledger: ${px ? `${amount(px)} XRP` : "price n/a"}${pct(ch) ? ` (${pct(ch)} 24h)` : ""}`, `${compact(p.xrp)} XRP liquidity in its AMM pool`];
  if (vol) parts.push(`${compact(vol)} XRP traded in 24h`);
  if (p.holders) parts.push(`${amount(p.holders)} holders`);
  return { title, description: `${parts.join(", ")}. Live data, risk check and swap.`.slice(0, 300) };
}

/**
 * Our own description of a token from its data (never copied from anywhere): what it is, its pool, its price, its
 * holders, what the risk shield says. Returns paragraphs of plain text.
 */
export function tokenStory(p, detail = null) {
  const px = price(p), out = [];
  out.push(`${label(p)} is a token issued on the XRP Ledger by the account ${p.issuer}. Its automated market maker (AMM) pool with XRP holds ${amount(p.xrp)} XRP and ${amount(p.token)} ${p.code}${px ? `, which puts the price of one ${p.code} at ${amount(px)} XRP` : ""}.`);
  const facts = [];
  if (p.holders) facts.push(`${amount(p.holders)} accounts hold ${p.code}`);
  if (p.mc) facts.push(`its market value is about ${compact(p.mc)} USD`);
  if (p.fee !== undefined) facts.push(`the pool charges a trading fee of ${Number(p.fee.toFixed(3))}%`);
  if (facts.length) out.push(`${facts[0][0].toUpperCase()}${facts.join(", ").slice(1)}.`);
  const v1 = detail?.volume?.["1d"], c1 = detail?.changes?.["1d"], c7 = detail?.changes?.["7d"];
  if (v1?.xrp || c1?.price_pct !== null && c1?.price_pct !== undefined) {
    const bits = [];
    if (v1?.xrp) bits.push(`${amount(v1.xrp)} XRP was traded${v1.trades ? ` in ${amount(v1.trades)} trades` : ""}`);
    if (pct(c1?.price_pct)) bits.push(`the price moved ${pct(c1.price_pct)}`);
    if (pct(c1?.tvl_pct)) bits.push(`liquidity changed ${pct(c1.tvl_pct)}`);
    out.push(`In the last 24 hours ${bits.join(", ")}.${pct(c7?.price_pct) ? ` Over 7 days the price moved ${pct(c7.price_pct)}.` : ""}`);
  }
  const level = RISK_WORDS[p.rk ?? -1];
  if (level) out.push(`The risk shield of XRPL TOOLS rates this pool ${level} risk, with ${(p.rf || []).length} point${(p.rf || []).length === 1 ? "" : "s"} against it and ${(p.rg || []).length} in its favour (listed below).`);
  return out;
}

/** JSON-LD for a page: breadcrumbs, and for a token page a WebPage about the token with its update time. */
export function tokenLd(site, p, name) {
  const url = `${site}${tokenPath(p)}`;
  return [
    { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
      { "@type": "ListItem", position: 1, name, item: `${site}/` },
      { "@type": "ListItem", position: 2, name: "Tokens", item: `${site}/tokens` },
      { "@type": "ListItem", position: 3, name: p.code, item: url }] },
    { "@context": "https://schema.org", "@type": "WebPage", name: tokenMeta(p).title, url, dateModified: new Date().toISOString(),
      about: { "@type": "Thing", name: `${p.code} (XRP Ledger token)`, identifier: `${p.code}.${p.issuer}` },
      isPartOf: { "@type": "WebSite", name, url: `${site}/` } }
  ];
}

export function siteLd(site, name, description) {
  return [
    { "@context": "https://schema.org", "@type": "WebSite", name, url: `${site}/`, description },
    { "@context": "https://schema.org", "@type": "Organization", name, url: `${site}/`, logo: `${site}/assets/logo/icon-192.png`, sameAs: ["https://xrpl.army", "https://t.me/xrparmy_og", "https://x.com/XRParmy_pog"] }
  ];
}

export function breadcrumbLd(site, items) {
  return { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: items.map(([n, u], i) => ({ "@type": "ListItem", position: i + 1, name: n, item: `${site}${u}` })) };
}

/** robots.txt: private areas stay out; the sitemap when the public pages are on. */
export function robotsTxt(site, pagesOn) {
  return ["User-agent: *", "Disallow: /admin", "Disallow: /api/", "Disallow: /account", "Disallow: /wallet", "Disallow: /setup", "Disallow: /support", "Disallow: /connect", "Allow: /", "", ...(pagesOn ? [`Sitemap: ${site}/sitemap.xml`] : [])].join("\n") + "\n";
}

const xml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
export function sitemapXml(urls) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${xml(u.loc)}</loc>${u.lastmod ? `<lastmod>${xml(u.lastmod)}</lastmod>` : ""}</url>`).join("\n")}\n</urlset>\n`;
}
export function sitemapIndex(site, files, at) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${files.map((f) => `<sitemap><loc>${xml(`${site}/${f}`)}</loc><lastmod>${xml(at)}</lastmod></sitemap>`).join("\n")}\n</sitemapindex>\n`;
}
