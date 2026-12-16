// Transactions a module may ask a user to sign. This list is the limit: whatever a module sends, only these exact
// shapes reach a wallet, and the app itself (not the module) writes the sentence the user reads before signing.
// Not on the list, on purpose: payments (Send has its own checks), keys (master key, regular key, signer list),
// deleting the account, and settings that can't be undone (No Freeze).
import { isValidClassicAddress } from "xrpl";
import { request } from "./client.js";
import { creditMemo } from "./memo.js";

export const PERMISSIONS = Object.freeze({
  "sign:trustline-remove": "Ask users to sign the removal of their own empty trust lines",
  "sign:offer-cancel": "Ask users to sign the cancellation of their own offers",
  "sign:account-settings": "Ask users to sign changes to simple account settings (domain, destination tag, what the account accepts)"
});

const MAX_DOMAIN_BYTES = 256;
const TF_SET_NO_RIPPLE = 0x00020000;
const TF_CLEAR_NO_RIPPLE = 0x00040000;
const TF_CLEAR_FREEZE = 0x00200000;
const TF_CLEAR_DEEP_FREEZE = 0x00800000;
const TF_FULLY_CANONICAL = 0x80000000;

/** AccountSet flags (asf*) users can switch, with both sentences. */
export const ACCOUNT_FLAGS = Object.freeze({
  1: { on: "Payments to your account need a destination tag. Payments without one are refused.", off: "Payments to your account no longer need a destination tag.", name: "destination tag" },
  3: { on: "Your account asks others not to send it XRP. Most apps respect that; the ledger does not enforce it.", off: "Your account accepts XRP again.", name: "incoming XRP" },
  12: { on: "Nobody can make offers for NFTs you own any more.", off: "Others can make offers for your NFTs again.", name: "incoming NFT offers" },
  13: { on: "Nobody can write checks to your account any more.", off: "Others can write checks to your account again.", name: "incoming checks" },
  14: { on: "Nobody can open payment channels to your account any more.", off: "Others can open payment channels to your account again.", name: "incoming payment channels" },
  15: { on: "Nobody can set up trust lines to your account any more.", off: "Others can set up trust lines to your account again.", name: "incoming trust lines" }
});

const onlyKeys = (o, keys) => Object.keys(o).every((k) => keys.includes(k));
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** "USD" or the text behind a 40-digit hex currency code. */
export function currencyName(code) {
  const c = String(code || "");
  if (!/^[0-9A-F]{40}$/i.test(c)) return c;
  if (c.startsWith("03")) return "LP token"; // share of an AMM pool
  const text = Buffer.from(c, "hex").toString("latin1").replace(/\0+$/g, "");
  return /^[\x20-\x7e]{1,20}$/.test(text) ? text : `${c.slice(0, 8)}…`;
}

const CURRENCY_RE = /^([A-Za-z0-9?!@#$%^&*<>(){}[\]|]{3}|[0-9A-F]{40})$/;

/**
 * Check a transaction a module wants signed. Returns { tx, permission, title, text, frees } or { error }. frees: how many
 * ledger objects can disappear with it (each one gives reserve back).
 * `tx` is built anew from the checked fields; nothing else of the module's object is used. The memo comes from the app, too.
 */
export function moduleTransaction(input, account) {
  const { done, ...out } = checkChange(input, account);
  if (!out.error) out.tx.Memos = [creditMemo(done)];
  return out;
}

/** done: what the memo says. */
function checkChange(input, account) {
  if (!isObject(input)) return { error: "transaction missing" };
  if (input.Account !== undefined && input.Account !== account) return { error: "a module can only ask for the user's own account" };
  const type = input.TransactionType;

  if (type === "TrustSet") {
    const l = input.LimitAmount;
    if (!onlyKeys(input, ["TransactionType", "Account", "LimitAmount", "QualityIn", "QualityOut", "Flags"])) return { error: "unexpected field" };
    if (!isObject(l) || !onlyKeys(l, ["currency", "issuer", "value"]) || !CURRENCY_RE.test(String(l.currency)) || l.currency === "XRP") return { error: "currency not valid" };
    if (!isValidClassicAddress(String(l.issuer)) || l.issuer === account) return { error: "issuer not valid" };
    if (String(l.value) !== "0") return { error: "a module can only remove trust lines, not create or change them" };
    if ((input.QualityIn ?? 0) !== 0 || (input.QualityOut ?? 0) !== 0) return { error: "quality must be 0" };
    const flags = input.Flags ?? 0;
    const allowed = TF_SET_NO_RIPPLE | TF_CLEAR_NO_RIPPLE | TF_CLEAR_FREEZE | TF_CLEAR_DEEP_FREEZE;
    if (!Number.isInteger(flags) || flags < 0 || flags & ~allowed) return { error: "flags not allowed" };
    if (flags & TF_SET_NO_RIPPLE && flags & TF_CLEAR_NO_RIPPLE) return { error: "flags not allowed" };
    const name = currencyName(l.currency);
    return {
      permission: "sign:trustline-remove",
      done: "Removed trustline",
      frees: 1,
      tx: { TransactionType: "TrustSet", Account: account, LimitAmount: { currency: l.currency, issuer: l.issuer, value: "0" }, QualityIn: 0, QualityOut: 0, Flags: flags },
      title: `Remove the trust line for ${name}`,
      text: `Your account stops accepting ${name} from the issuer ${l.issuer}. You can set the trust line up again later.`
    };
  }

  if (type === "OfferCancel") {
    if (!onlyKeys(input, ["TransactionType", "Account", "OfferSequence"])) return { error: "unexpected field" };
    if (!Number.isInteger(input.OfferSequence) || input.OfferSequence < 1 || input.OfferSequence > 4294967295) return { error: "offer number not valid" };
    return {
      permission: "sign:offer-cancel",
      done: "Canceled offer",
      frees: 1,
      tx: { TransactionType: "OfferCancel", Account: account, OfferSequence: input.OfferSequence },
      title: `Cancel offer ${input.OfferSequence}`,
      text: "The offer leaves the exchange of the XRP Ledger. Parts that were already traded stay traded."
    };
  }

  if (type === "AccountSet") {
    if (!onlyKeys(input, ["TransactionType", "Account", "Domain", "SetFlag", "ClearFlag"])) return { error: "unexpected field" };
    const given = ["Domain", "SetFlag", "ClearFlag"].filter((k) => input[k] !== undefined);
    if (given.length !== 1) return { error: "one setting per signature" };
    if (given[0] === "Domain") {
      const hex = String(input.Domain);
      if (!/^([0-9A-Fa-f]{2})*$/.test(hex) || hex.length > MAX_DOMAIN_BYTES * 2) return { error: "domain not valid" };
      const text = Buffer.from(hex, "hex").toString("latin1");
      if (text && !/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(text)) return { error: "domain not valid" };
      return {
        permission: "sign:account-settings",
        done: text ? "Set domain" : "Removed domain",
        tx: { TransactionType: "AccountSet", Account: account, Domain: hex.toUpperCase() },
        title: text ? `Set the domain of your account to ${text}` : "Remove the domain from your account",
        text: text ? "Everybody can see this domain on the ledger. It shows which website belongs to the account." : "The account no longer names a website."
      };
    }
    const on = given[0] === "SetFlag";
    const flag = ACCOUNT_FLAGS[input[given[0]]];
    if (!Number.isInteger(input[given[0]]) || !flag) return { error: "this account setting is not open to modules" };
    return {
      permission: "sign:account-settings",
      done: "Changed account setting",
      tx: { TransactionType: "AccountSet", Account: account, [given[0]]: input[given[0]] },
      title: `Change the setting: ${flag.name}`,
      text: `${on ? flag.on : flag.off} You can change this back at any time.`
    };
  }
  return { error: "this transaction type is not open to modules" };
}

// What a wallet or the app adds while preparing and signing.
const FILLED_IN = new Set(["Fee", "Sequence", "LastLedgerSequence", "SigningPubKey", "TxnSignature", "NetworkID", "TicketSequence", "SourceTag", "Memos",
  "hash", "date", "ledger_index", "inLedger", "ctid", "meta", "validated", "close_time_iso", "ledger_hash"]);

/** JSON with sorted keys, so equal values compare equal. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}

/** Is the transaction on the ledger the one the user approved? Any other field is a mismatch. */
export function sameTransaction(tx, expected) {
  const keys = new Set([...Object.keys(tx || {}), ...Object.keys(expected || {})]);
  for (const k of keys) {
    if (FILLED_IN.has(k)) continue;
    if (k === "Flags") {
      const plain = (v) => (Number(v || 0) & ~TF_FULLY_CANONICAL) >>> 0;
      if (plain(tx.Flags) !== plain(expected.Flags)) return false;
      continue;
    }
    // Wallets may leave out a quality of 0: it means "default" either way.
    if ((k === "QualityIn" || k === "QualityOut") && !tx[k] && !expected[k]) continue;
    if (canonical(tx[k]) !== canonical(expected[k])) return false;
  }
  return true;
}

/** Same answers as evaluateLedgerTx in payment.js: pending, success, failed or mismatch. */
export function evaluateAction(result, expected) {
  if (!result?.validated) return { state: "pending" };
  if (!sameTransaction(result.tx_json || result.tx || result, expected)) return { state: "mismatch", code: "TX_MISMATCH" };
  const code = String(result.meta?.TransactionResult || "");
  if (code !== "tesSUCCESS") return { state: "failed", code, ledger_index: result.ledger_index ?? null };
  return { state: "success", ledger_index: result.ledger_index ?? null };
}

export async function verifyAction(hash, expected) {
  if (!/^[0-9A-F]{64}$/i.test(String(hash || ""))) return { state: "pending" };
  try {
    const res = await request({ command: "tx", transaction: String(hash).toUpperCase() });
    return evaluateAction(res.result, expected);
  } catch (err) {
    if (err?.data?.error === "txnNotFound") return { state: "pending" };
    throw err;
  }
}

/** A wallet that returned no hash: look for the approved transaction in the account's newest ones. */
export async function findAction(expected, startLedger) {
  const res = await request({ command: "account_tx", account: expected.Account, ledger_index_min: startLedger ? Number(startLedger) : -1, ledger_index_max: -1, limit: 30, forward: false });
  for (const item of res.result?.transactions || []) {
    const tx = item.tx_json || item.tx;
    if (!tx) continue;
    const v = evaluateAction({ ...item, tx_json: tx }, expected);
    if (v.state === "success" || v.state === "failed") return { ...v, hash: item.hash || tx.hash };
  }
  return { state: "pending" };
}
