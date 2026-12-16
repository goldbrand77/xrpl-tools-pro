// XRP price in RLUSD and the RLUSD supply on the XRP Ledger, for Home, My Account, the admin overview and the page block.
// First the module hub (signed, one small request a minute, only while somebody looks). With the check-in switched off,
// or when the hub does not answer, this server asks its own XRPL node. Visitors' browsers only ever talk to this server.
import { getSettings } from "./settings.js";
import { request } from "../xrpl/client.js";
import { readPrice, readSupply } from "../xrpl/market.js";
import { trustedKeys } from "../registry/client.js";
import { verifyDocument } from "../registry/sign.js";
import { logger } from "../lib/logger.js";

export const PRICE_FORMAT = "xrpl-tools-price/1";
const FRESH_MS = 60_000;
const MAX_AGE_MS = 5 * 60_000; // an older price from the hub is not used
const SHOW_MAX_MS = 60 * 60_000; // if nothing answers, the last price stays this long, with its age
const SUPPLY_MS = 10 * 60_000;
const HUB_PAUSE_MS = 5 * 60_000;
const HUB_TIMEOUT_MS = 4_000;

let last = null; // { rlusd, at, change_24h, supply, supply_at, source }
let checkedAt = 0;
let hubPause = 0;
let inFlight = null;
let ledgerSupply = null;
let ledger = { readPrice: () => readPrice(request), readSupply: () => readSupply(request) };

export const priceShown = (s) => Boolean(s["price.show"]);
/** The price always is the one of mainnet. On a test network only the hub can give it, and test XRP gets no value. */
export const onMainnet = (s) => s["xrpl.network"] === "mainnet";

const positive = (n) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null);
const time = (v) => { const t = Date.parse(v); return Number.isFinite(t) ? t : 0; };

/** Checks the hub's answer: signature, format, sensible numbers, not too old. Throws otherwise. */
export function readHubPrice(body, keys, now = Date.now()) {
  if (typeof body?.document !== "string" || !keys.some((k) => verifyDocument(body.document, body.signature, k))) throw new Error("the signature of the price is not valid");
  const d = JSON.parse(body.document);
  if (d.format !== PRICE_FORMAT) throw new Error("unknown price format");
  const at = time(d.at);
  if (!positive(d.rlusd) || !at) throw new Error("the hub sent no price");
  if (now - at > MAX_AGE_MS || at - now > MAX_AGE_MS) throw new Error("the hub's price is too old");
  return {
    rlusd: d.rlusd, at,
    change_24h: typeof d.change_24h === "number" && Number.isFinite(d.change_24h) ? d.change_24h : null,
    supply: positive(d.supply), supply_at: time(d.supply_at) || null, source: "hub"
  };
}

async function fromHub(s) {
  const u = new URL(s["registry.url"]);
  if (u.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(u.hostname)) throw new Error("the address of the module hub must use https");
  const res = await fetch(`${u.origin}/api/v1/price`, { headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(HUB_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`the hub answered with ${res.status}`);
  const text = await res.text();
  if (text.length > 5000) throw new Error("the hub's answer is too long");
  return readHubPrice(JSON.parse(text), await trustedKeys());
}

async function fromLedger() {
  const now = Date.now();
  const rlusd = await ledger.readPrice();
  if (!ledgerSupply || now - ledgerSupply.at > SUPPLY_MS) {
    // Not every node answers this one. The price is shown without it.
    const n = await ledger.readSupply().catch(() => null);
    if (n) ledgerSupply = { n, at: now };
  }
  return { rlusd, at: now, change_24h: null, supply: ledgerSupply?.n ?? null, supply_at: ledgerSupply?.at ?? null, source: "ledger" };
}

async function refresh(s) {
  const now = Date.now();
  if (s["hub.checkin"] && now >= hubPause) {
    try {
      return await fromHub(s);
    } catch (err) {
      hubPause = now + HUB_PAUSE_MS;
      logger.info({ err: err.message }, "[PRICE] not from the hub, asking the ledger");
    }
  }
  if (!onMainnet(s)) throw new Error("on a test network the price comes only from the hub");
  return fromLedger();
}

/** The newest price, at most a minute old if a source answers, otherwise the last one with its age. null: no price. */
export async function getPrice() {
  const s = await getSettings();
  if (!priceShown(s)) return null;
  if (Date.now() - checkedAt >= FRESH_MS) {
    inFlight ??= refresh(s)
      .then((p) => { last = p; })
      .catch((err) => logger.warn({ err: err.message }, "[PRICE] no source answers"))
      .finally(() => { checkedAt = Date.now(); inFlight = null; });
    await inFlight;
  }
  if (!last || Date.now() - last.at > SHOW_MAX_MS) return null;
  return { ...last, at: new Date(last.at).toISOString(), supply_at: last.supply_at ? new Date(last.supply_at).toISOString() : null, age_s: Math.max(0, Math.round((Date.now() - last.at) / 1000)) };
}

/** Tests only: forget everything; optionally replace the ledger. */
export function resetPrice(fake) {
  last = null; checkedAt = 0; hubPause = 0; inFlight = null; ledgerSupply = null;
  if (fake) ledger = fake;
}
