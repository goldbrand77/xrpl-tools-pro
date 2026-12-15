import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import helmet from "helmet";
import { getEnv, APP_VERSION } from "./config/env.js";
import { logger } from "./lib/logger.js";
import { resolveOwner } from "./services/session.js";
import { csrf } from "./middleware/security.js";
import { getSetting, getSettings } from "./services/settings.js";
import { connectRouter } from "./routes/connect.js";
import { webauthnRouter } from "./routes/webauthn.js";
import { sendRouter } from "./routes/send.js";
import { onboardingRouter, rejectSeedPayloads } from "./routes/onboarding.js";
import { adminRouter } from "./routes/admin.js";
import { healthRouter } from "./routes/health.js";
import { publicAccess } from "./services/roles.js";
import { setupGate, setupRouter } from "./routes/setup.js";
import { signedRegistry } from "./registry/hub.js";
import { signedReleases } from "./registry/releases.js";
import { helpRouter } from "./routes/help.js";
import { publicPagesRouter } from "./routes/public_pages.js";
import { countNewSupportMessages } from "./services/support.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Version stamp for /css and /js links (?v=...): changes whenever a stylesheet or script changes,
// so browsers never combine new pages with cached old files after an update.
export function assetVersion(root = ROOT) {
  const h = crypto.createHash("sha256");
  for (const dir of ["public/css", "public/js"]) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(root, dir)).sort();
    } catch {
      continue;
    }
    for (const n of names) {
      const f = path.join(root, dir, n);
      if (fs.statSync(f).isFile()) h.update(n).update(fs.readFileSync(f));
    }
  }
  return h.digest("hex").slice(0, 10);
}

export function createApp() {
  const ASSET_V = assetVersion();
  const env = getEnv();
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", env.trustProxy);
  app.set("view engine", "ejs");
  app.set("views", path.join(ROOT, "views"));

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

  app.use("/healthz", healthRouter());
  app.use("/readyz", healthRouter());

  // Static assets. Vendored browser libraries are served from node_modules (no CDN on pages that hold seeds).
  const staticOpts = { maxAge: env.isProd ? "1h" : 0, index: false };
  app.use("/assets", express.static(path.join(ROOT, "public/assets"), staticOpts));
  // Stylesheets and scripts: revalidated on every load (ETag, 304 when unchanged), so an update never
  // leaves a browser with old files next to new pages. Images keep the longer cache.
  const codeOpts = { maxAge: 0, index: false };
  app.use("/css", express.static(path.join(ROOT, "public/css"), codeOpts));
  app.use("/js", express.static(path.join(ROOT, "public/js"), codeOpts));
  app.get("/vendor/xrpl-latest-min.js", (req, res) => res.sendFile(path.join(ROOT, "node_modules/xrpl/build/xrpl-latest-min.js")));
  app.get("/vendor/simplewebauthn-browser.umd.min.js", (req, res) =>
    res.sendFile(path.join(ROOT, "node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js"))
  );
  app.get("/favicon.ico", (req, res) => res.sendFile(path.join(ROOT, "public/assets/logo/icon-32.png")));

  app.use(express.json({ limit: "200kb" }));
  app.use(express.urlencoded({ extended: false, limit: "100kb" }));
  app.use(resolveOwner);
  app.use(csrf);

  // View locals shared by all pages.
  app.use(async (req, res, next) => {
    try {
      const s = await getSettings();
      res.locals.app = { name: s["app.name"], description: s["app.description"], network: s["xrpl.network"], support: Boolean(s["support.enabled"]) };
    } catch {
      res.locals.app = { name: "XRPL TOOLS", description: "", network: "" };
    }
    res.locals.owner = req.owner;
    res.locals.path = req.path;
    res.locals.appVersion = APP_VERSION;
    res.locals.assetV = ASSET_V;
    // Bell icon in the header: new support messages, for admins only.
    res.locals.supportNew = 0;
    if (req.owner?.connected && req.owner.access?.isAdmin && req.method === "GET") {
      res.locals.supportNew = await countNewSupportMessages().catch(() => 0);
    }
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
  api.use(connectRouter());
  api.use(webauthnRouter());
  api.use(sendRouter());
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
  app.use(publicPagesRouter());

  // Pages ------------------------------------------------------------------------
  app.get("/", async (req, res) => {
    res.render("index", { title: "Home", maintenance: await getSetting("app.maintenance_mode").catch(() => false) });
  });
  app.get("/account", (req, res) => {
    if (!req.owner.connected) return res.redirect(303, "/?connect=1&next=/account");
    res.render("account", { title: "Account", access: publicAccess(req.owner.access) });
  });
  app.get("/wallet", (req, res) => {
    if (!req.owner.connected) return res.redirect(303, "/?connect=1&next=/wallet");
    res.render("wallet", { title: "Wallet" });
  });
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
