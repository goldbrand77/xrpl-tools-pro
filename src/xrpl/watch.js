// Live wallet updates: follows accounts on the one shared XRPL connection and tells the open "My Account" pages when a
// confirmed transaction touched their account. The page then asks for balance and history again; nothing is taken from here
// but the fact that something happened (and the transaction's hash).
import { getClient, onClient } from "./client.js";
import { logger } from "../lib/logger.js";

const MAX_ACCOUNTS = 2000;
const watched = new Map(); // address -> Set of callbacks

/** Accounts a transaction changed (from its metadata) plus sender and receiver. */
export function touchedAccounts(ev) {
  const out = new Set();
  const tx = ev?.tx_json || ev?.transaction || {};
  for (const a of [tx.Account, tx.Destination]) if (typeof a === "string") out.add(a);
  for (const n of ev?.meta?.AffectedNodes || []) {
    const node = n.ModifiedNode || n.CreatedNode || n.DeletedNode;
    const f = node?.FinalFields || node?.NewFields || {};
    if (node?.LedgerEntryType === "AccountRoot" && f.Account) out.add(f.Account);
    if (node?.LedgerEntryType === "RippleState") for (const side of [f.HighLimit?.issuer, f.LowLimit?.issuer]) if (side) out.add(side);
  }
  return out;
}

function onTransaction(ev) {
  if (!ev?.validated) return;
  const hash = String(ev.hash || ev.transaction?.hash || "");
  for (const a of touchedAccounts(ev)) for (const cb of watched.get(a) || []) cb({ hash });
}

async function subscribe(client, accounts) {
  for (let i = 0; i < accounts.length; i += 200) await client.request({ command: "subscribe", accounts: accounts.slice(i, i + 200) });
}

// New connection (first one, after a break, other node): follow everything again. Something may have been missed: refresh.
onClient((client) => {
  client.on("transaction", onTransaction);
  if (!watched.size) return;
  subscribe(client, [...watched.keys()])
    .then(() => {
      for (const set of watched.values()) for (const cb of set) cb({ hash: "" });
    })
    .catch((err) => logger.warn({ err: err.message }, "[XRPL] could not follow accounts"));
});

/** Follow an account. Returns a function that ends it. */
export function watchAccount(address, cb) {
  let set = watched.get(address);
  if (!set) {
    if (watched.size >= MAX_ACCOUNTS) throw new Error("too many accounts are followed");
    set = new Set();
    watched.set(address, set);
    getClient()
      .then((c) => subscribe(c, [address]))
      .catch((err) => logger.warn({ err: err.message }, "[XRPL] could not follow account"));
  }
  set.add(cb);
  return () => {
    set.delete(cb);
    if (set.size || watched.get(address) !== set) return;
    watched.delete(address);
    getClient()
      .then((c) => (watched.has(address) ? null : c.request({ command: "unsubscribe", accounts: [address] })))
      .catch(() => {});
  };
}
