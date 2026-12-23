// Domain move (DM-101, DM-102, DM-104). Only active when PREVIOUS_PUBLIC_URL is set.
// - The old address answers every page with a 301 to the same path on PUBLIC_URL. It keeps three things:
//   /.well-known/webauthn (WebAuthn related origins: the passkeys of the old domain may be used on the new one),
//   /vault-move (the page that hands the encrypted wallet vault of this browser to the new address) and the scripts
//   and styles that page needs.
// - On the new address, /vault-move is the page that receives the vault rows, checks each with one unlock and keeps it.
// The vault rows are copied exactly as stored: encrypted with the passkey or PIN, never decrypted for the move.
import { Router } from "express";
import { getEnv } from "../config/env.js";

const KEPT_PREFIXES = ["/js/", "/css/", "/assets/", "/vendor/"];
const KEPT_PATHS = new Set(["/vault-move", "/.well-known/webauthn", "/healthz", "/readyz", "/favicon.ico", "/theme.css"]);

const hostOf = (origin) => (origin ? new URL(origin).host.toLowerCase() : "");
// Host names only: nginx passes $host (no port), so an old address with a port still matches.
const nameOf = (host) => String(host || "").toLowerCase().replace(/:\d+$/, "");
export const onOldHost = (req) => {
  const old = getEnv().previousHost;
  return !!old && nameOf(req.headers.host) === old.toLowerCase();
};

/** Early in the stack: requests for the old address. Everything but the kept paths moves (301, same path). */
export function oldHostGate() {
  return (req, res, next) => {
    if (!onOldHost(req)) return next();
    const env = getEnv();
    if (req.path === "/.well-known/webauthn" && (req.method === "GET" || req.method === "HEAD")) {
      res.set("Cache-Control", "public, max-age=3600");
      return res.type("application/json").send(JSON.stringify({ origins: [env.publicOrigin] }));
    }
    if (KEPT_PATHS.has(req.path) || KEPT_PREFIXES.some((p) => req.path.startsWith(p))) {
      res.set("X-Robots-Tag", "noindex, nofollow");
      return next();
    }
    if (req.method === "GET" || req.method === "HEAD") return res.redirect(301, env.publicOrigin + req.originalUrl);
    return res.status(421).type("text/plain").send(`This site moved to ${env.publicOrigin}`);
  };
}

/** /vault-move on both addresses: sender on the old one, receiver on the new one. */
export function vaultMoveRouter() {
  const r = Router();
  r.get("/vault-move", (req, res, next) => {
    const env = getEnv();
    if (!env.previousOrigin) return next();
    res.set("X-Robots-Tag", "noindex, nofollow");
    res.set("Cache-Control", "no-store");
    if (onOldHost(req)) {
      // opened as a popup by the new address: it must keep its opener to answer
      res.set("Cross-Origin-Opener-Policy", "unsafe-none");
      return res.render("vault_move_send", { title: "Move your saved wallet", target: env.publicOrigin, targetHost: hostOf(env.publicOrigin) });
    }
    // opens the old address as a popup and must keep a handle on it
    res.set("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
    return res.render("vault_move", { title: "Move your saved wallet", source: env.previousOrigin, sourceHost: hostOf(env.previousOrigin) });
  });
  return r;
}
