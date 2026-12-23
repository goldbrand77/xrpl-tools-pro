import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import helmet from "helmet";
import compression from "compression";
import { pageViews } from "./services/stats.js";
import { getEnv, APP_VERSION } from "./config/env.js";
import { priceRouter } from "./routes/price.js";
import { ammRouter, universeCsp } from "./routes/amm.js";
import { onMainnet, priceShown } from "./services/price.js";
import { logger } from "./lib/logger.js";
import { resolveOwner } from "./services/session.js";
import { csrf } from "./middleware/security.js";
import { getSetting, getSettings } from "./services/settings.js";
import { connectRouter } from "./routes/connect.js";
import { webauthnRouter } from "./routes/webauthn.js";
import { sendRouter } from "./routes/send.js";
import { swapRouter } from "./routes/swap.js";
import { addressBookRouter } from "./routes/address_book.js";
import { orderRouter } from "./routes/order.js";
import { liquidityRouter } from "./routes/liquidity.js";
import { featuredPayRouter } from "./routes/featured.js";
import { signRouter } from "./routes/sign.js";
import { onboardingRouter, rejectSeedPayloads } from "./routes/onboarding.js";
import { adminRouter } from "./routes/admin.js";
import { healthRouter } from "./routes/health.js";
import { publicAccess } from "./services/roles.js";
import { setupGate, setupRouter } from "./routes/setup.js";
import { signedRegistry } from "./registry/hub.js";
import { signedReleases } from "./registry/releases.js";
import { installationFile, CHECK_PATH } from "./registry/checkin.js";
import { helpRouter } from "./routes/help.js";
import { contentRouter, pagesRouter, showHome, pagesOnline, MODULE as AGENT_MODULE } from "./routes/pages.js";
import { isModuleEnabled, moduleStates } from "./modules/builtin.js";
import { moduleCards, moduleMenu, modulePagesRouter, moduleTabs } from "./modules/installed.js";
import { adminNav, adminPlace } from "./admin/nav.js";
import { brandRouter } from "./routes/website.js";
import { siteLook } from "./site/config.js";
import { NOTICE_COOKIE, cookiePanel } from "./site/cookies.js";
import { getCookie } from "./lib/cookies.js";
import { publicPagesRouter, legalPages } from "./routes/public_pages.js";
import { countNewSupportMessages } from "./services/support.js";
import { seoRouter } from "./routes/seo.js";
import { oldHostGate, vaultMoveRouter } from "./routes/vault_move.js";
import { siteLd } from "./seo/pages.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Version stamp for /css, /js and /vendor links (?v=...): changes whenever any stylesheet, script or vendored library
// changes (every folder level) or the version does, so a versioned file can be cached for a year without going stale.
export function assetVersion(root = ROOT) {
  const h = crypto.createHash("sha256").update(APP_VERSION);
  const walk = (dir) => {
    let names = [];
    try { names = fs.readdirSync(path.join(root, dir)).sort(); } catch { return; }
    for (const n of names) {
      const rel = path.join(dir, n), f = path.join(root, rel);
      const st = fs.statSync(f);
      if (st.isDirectory()) walk(rel);
      else if (st.isFile()) h.update(rel).update(fs.readFileSync(f));
    }
  };
  for (const dir of ["public/css", "public/js", "public/vendor"]) walk(dir);
  return h.digest("hex").slice(0, 10);
}

/** Personal mode: answer only requests for this computer's own address. A web page that points another name at
 *  127.0.0.1 ("DNS rebinding") gets nothing. 127.0.0.1 and [::1] are sent to localhost, where passkeys work. */
export function localHostOnly(env) {
  const canonical = new URL(env.publicOrigin).host; // localhost:PORT
  const port = canonical.split(":")[1] || "80";
  const loopback = new Set([`127.0.0.1:${port}`, `[::1]:${port}`]);
  return (req, res, next) => {
    const host = String(req.headers.host || "").toLowerCase();
    if (host === canonical) return next();
    if (loopback.has(host)) {
      if (req.path === "/healthz" || req.path === "/readyz") return next(); // install.sh and the CLI ask 127.0.0.1
      if (req.method === "GET" || req.method === "HEAD") return res.redirect(302, env.publicOrigin + req.originalUrl);
    }
    res.status(421).type("text/plain").send(`This XRPL TOOLS runs for this computer only. Open ${env.publicOrigin}`);
  };
}

export function createApp() {
  const ASSET_V = assetVersion();
  const env = getEnv();
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", env.trustProxy);
  if (env.localOnly) app.use(localHostOnly(env));
  app.set("view engine", "ejs");
  app.set("views", [path.join(ROOT, "views")]); // a list: views of installed modules find our partials through it

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          "default-src": ["'self'"],
          "script-src": ["'self'"],
          "style-src": ["'self'"],
          "img-src": ["'self'", "data:", "https:"],
          "connect-src": ["'self'"],
          "font-src": ["'self'"],
          "object-src": ["'none'"],
          "frame-ancestors": ["'none'"],
          "form-action": ["'self'"],
          "base-uri": ["'self'"],
          "upgrade-insecure-requests": env.publicUrl.startsWith("https://") ? [] : null
        }
      },
      crossOriginEmbedderPolicy: false,
      hsts: env.publicUrl.startsWith("https://")
    })
  );
  app.use(oldHostGate()); // after a domain move: the old address keeps only what it must (DM-104)
  // Compressed answers (brotli or gzip) for pages, styles, scripts and JSON; never for live event streams, which must
  // reach the browser line by line.
  app.use(compression({ filter: (req, res) => !String(res.getHeader("Content-Type") || "").startsWith("text/event-stream") && compression.filter(req, res) }));
  app.use(pageViews()); // our own apps only (STATS_TO_HUB): public page views for the hub's statistics

  app.use("/healthz", healthRouter());
  app.use("/readyz", healthRouter());

  // Static assets. Vendored browser libraries are served from node_modules (no CDN on pages that hold seeds).
  const staticOpts = { maxAge: env.isProd ? "1h" : 0, index: false };
  app.use("/assets", express.static(path.join(ROOT, "public/assets"), staticOpts));
  // Stylesheets and scripts: revalidated on every load (ETag, 304 when unchanged), so an update never
  // leaves a browser with old files next to new pages. Images keep the longer cache.
  // A link with the current stamp (?v=) names one exact file: cached for a year. Without it (module imports, old
  // links) the browser revalidates every time (ETag, 304 when unchanged).
  const codeOpts = { cacheControl: false, index: false };
  const codeCache = (req, res, next) => {
    res.setHeader("Cache-Control", req.query.v === ASSET_V ? "public, max-age=31536000, immutable" : "no-cache");
    next();
  };
  app.use("/css", codeCache, express.static(path.join(ROOT, "public/css"), codeOpts));
  app.use("/js", codeCache, express.static(path.join(ROOT, "public/js"), codeOpts));
  app.get("/vendor/xrpl-latest-min.js", (req, res) => res.sendFile(path.join(ROOT, "node_modules/xrpl/build/xrpl-latest-min.js")));
  app.get("/vendor/simplewebauthn-browser.umd.min.js", (req, res) =>
    res.sendFile(path.join(ROOT, "node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js"))
  );
  // TradingView Lightweight Charts (Apache-2.0, attribution shown under the swap chart).
  app.get("/vendor/lightweight-charts.standalone.production.js", (req, res) =>
    res.sendFile(path.join(ROOT, "node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js"))
  );
  // 3D force graph (MIT, includes three.js, MIT): the AMM universe on the home page. Licenses: public/vendor/3d-force-graph/LICENSE.
  app.use("/vendor/3d-force-graph", codeCache, express.static(path.join(ROOT, "public/vendor/3d-force-graph"), codeOpts));
  app.get("/favicon.ico", (req, res) => res.sendFile(path.join(ROOT, "public/assets/logo/icon-32.png")));

  app.get(CHECK_PATH, installationFile);

  app.use(brandRouter());
  app.use(contentRouter()); // files of the admin's own pages: no session, no cookies
  app.use("/api/amm", ammRouter()); // AMM universe data from the module hub: read only, no session, no cookies

  const json = express.json({ limit: "200kb" });
  app.use((req, res, next) => (req.path.startsWith("/admin/pages/") ? next() : json(req, res, next))); // whole pages: read there, for admins only
  app.use(express.urlencoded({ extended: false, limit: "100kb" }));
  app.use(resolveOwner);
  app.use(csrf);

  // View locals shared by all pages.
  app.use(async (req, res, next) => {
    try {
      const s = await getSettings();
      res.locals.app = { name: s["app.name"], description: s["app.description"], network: s["xrpl.network"], support: Boolean(s["support.enabled"]), price: priceShown(s), mainnet: onMainnet(s), legal: legalPages(s) };
      res.locals.cookiePanel = /^\/setup(\/|$)/.test(req.path) ? null : cookiePanel(s, getCookie(req, NOTICE_COOKIE));
      if (req.method === "GET" && s["agent.nav_label"] && (await pagesOnline())) res.locals.app.pages = s["agent.nav_label"];
    } catch {
      res.locals.app = { name: "XRPL TOOLS", description: "", network: "" };
    }
    res.locals.look = await siteLook();
    res.locals.owner = req.owner;
    res.locals.path = req.path;
    res.locals.appVersion = APP_VERSION;
    res.locals.assetV = ASSET_V;
    res.locals.vaultMoveFrom = env.previousOrigin ? new URL(env.previousOrigin).host : ""; // DM-102: offer the vault move
    res.locals.moduleMenu = req.method === "GET" ? await moduleMenu(Boolean(req.owner?.connected)).catch(() => []) : [];
    res.locals.adminNav = null;
    if (req.owner?.connected && req.owner.access?.isAdmin) {
      const states = await moduleStates().catch(() => new Map());
      res.locals.adminNav = adminNav({ path: req.path, enabled: (id) => Boolean(states.get(id)?.enabled) });
      res.locals.adminPlace = adminPlace(res.locals.adminNav);
    }
    // Bell icon in the header: new support messages, for admins only.
    res.locals.supportNew = 0;
    if (req.owner?.connected && req.owner.access?.isAdmin && req.method === "GET") {
      res.locals.supportNew = await countNewSupportMessages().catch(() => 0);
    }
    next();
  });

  // Search engines: private areas say noindex in a header too (robots.txt only asks crawlers not to visit).
  app.use((req, res, next) => {
    if (/^\/(admin|account|wallet|setup|support|connect|api)(\/|$)/.test(req.path)) res.set("X-Robots-Tag", "noindex, nofollow");
    next();
  });
  app.use(setupGate);
  app.use("/setup", setupRouter());

  const api = express.Router();
  if (env.registryHub) {
    // Registry hub: signed module list read from the repositories/ folders (Sprint 2, I4/I7).
    api.get("/registry/modules", async (req, res, next) => {
      try {
        res.set("Cache-Control", "public, max-age=300");
        res.json(await signedRegistry());
      } catch (err) {
        next(err);
      }
    });
    // Signed release channel (R-401): what installations may update to.
    api.get("/registry/releases", async (req, res, next) => {
      try {
        res.set("Cache-Control", "public, max-age=300");
        res.json(await signedReleases());
      } catch (err) {
        next(err);
      }
    });
  }
  api.use(rejectSeedPayloads);
  api.use(priceRouter());
  api.use(connectRouter());
  api.use(webauthnRouter());
  api.use(sendRouter());
  api.use(addressBookRouter());
  api.use(swapRouter());
  api.use(orderRouter());
  api.use(liquidityRouter());
  api.use(featuredPayRouter());
  api.use(signRouter());
  api.use(onboardingRouter());
  api.use((req, res) => res.status(404).json({ ok: false, error: "endpoint not found", code: "NOT_FOUND" }));
  api.use((err, req, res, next) => {
    if (err?.type === "entity.parse.failed") return res.status(400).json({ ok: false, error: "invalid JSON", code: "INVALID_JSON" });
    logger.error({ err: err?.message, path: req.path }, "[API] unhandled error");
    if (res.headersSent) return next(err);
    return res.status(500).json({ ok: false, error: "internal error", code: "INTERNAL" });
  });
  app.use("/api/v1", api);

  app.use("/admin", adminRouter());
  app.use("/help", helpRouter());
  app.use("/m", modulePagesRouter());
  app.use(seoRouter()); // token and pool pages, robots.txt, sitemaps (Settings → Search engines)
  app.use(vaultMoveRouter()); // after a domain move: wallet vault from the old address (DM-102)
  app.use(publicPagesRouter());
  app.use(pagesRouter());

  // Pages ------------------------------------------------------------------------
  app.get("/get-app", (req, res, next) => (res.locals.look.active ? res.render("get_app", { title: "Get this App" }) : next()));
  app.get("/", async (req, res) => {
    // Website Builder: the owner's published start page is Home.
    if (res.locals.look.active && showHome(res)) return;
    if ((await getSetting("app.home").catch(() => "universe")) === "universe") {
      res.setHeader("Content-Security-Policy", universeCsp(res.getHeader("Content-Security-Policy")));
      const origin = env.publicOrigin.replace(/\/+$/, "");
      const description = "Live 3D map of every AMM pool on the XRP Ledger: liquidity, prices, money flows, new pools and the risk of each pool. Swap, trade and provide liquidity from your own wallet.";
      return res.render("universe", {
        title: "XRPL AMM universe: live pools, prices and liquidity", seoPages: await getSetting("seo.public_pages").catch(() => false),
        seo: { canonical: `${origin}/`, robots: "index, follow, max-image-preview:large", description, ld: siteLd(origin, res.locals.app?.name || "XRPL TOOLS", description), type: "website" }
      });
    }
    const modules = await moduleCards(Boolean(req.owner.connected)).catch(() => []);
    res.render("index", { title: "Home", modules, maintenance: await getSetting("app.maintenance_mode").catch(() => false) });
  });
  app.get("/account", async (req, res) => {
    if (!req.owner.connected) return res.redirect(303, "/?connect=1&next=/account");
    res.render("account", { title: "My Account", access: publicAccess(req.owner.access), moduleTabs: await moduleTabs().catch(() => []) });
  });
  app.get("/wallet", (req, res) => res.redirect(302, "/account")); // until v0.3: an own page
  app.get("/wallet/create", (req, res) => {
    res.render("wallet_create", { title: "Create wallet with passkey" });
  });

  // Errors can happen before the session/settings middleware filled res.locals:
  // give the layout safe defaults so the error page itself never fails.
  const errorLocals = (res) => {
    res.locals.app ??= { name: "XRPL TOOLS", description: "", network: "" };
    res.locals.supportNew ??= 0;
    res.locals.owner ??= { connected: false, access: {} };
    res.locals.path ??= "";
    res.locals.csrfToken ??= "";
    res.locals.appVersion ??= APP_VERSION;
    res.locals.assetV ??= ASSET_V;
  };
  app.use((req, res) => {
    errorLocals(res);
    res.status(404).render("error", { title: "Not found", message: "This page does not exist." });
  });
  app.use((err, req, res, next) => {
    if (err?.type === "entity.parse.failed") return res.status(400).type("text/plain").send("invalid request body");
    logger.error({ err: err?.message, path: req.path }, "[APP] unhandled error");
    if (res.headersSent) return next(err);
    errorLocals(res);
    res.status(500).render("error", { title: "Error", message: "Something went wrong." }, (renderErr, html) => {
      if (renderErr) return res.type("text/plain").send("Something went wrong.");
      res.send(html);
    });
  });

  return app;
}
