// A request that waits in a wallet (Xaman, WalletConnect): which wallet signs, and what became of the request.
// Shared by Send (routes/send.js) and by changes a module asks for (services/signing.js).
// "success" only after the validated ledger shows exactly the approved transaction.
import * as pay from "../xrpl/payment.js";
import * as xaman from "../providers/xaman.js";
import * as wc from "../providers/walletconnect.js";
import { getActiveCredentials } from "../webauthn/store.js";

export const REQUEST_TTL_SEC = 30 * 60;
export const LEDGER_WINDOW = 300; // LastLedgerSequence = validated + 300 (about 15-20 minutes)
export const WC_EXPIRY_SEC = 600;
export const XAMAN_LATE = "The request timed out after 60 seconds. If you sign the open request now, it is still sent and shown here. Otherwise decline it in Xaman.";
const SCAN_EVERY_MS = 4_000;
const FINAL = ["success", "failed", "rejected", "expired"];
export const isFinal = (status) => FINAL.includes(status);

/** How this session signs: "XAMAN" | "WALLETCONNECT" | "WEBAUTHN" | null (+ reason). */
export async function signMethod(owner) {
  if (owner.provider === "XAMAN") {
    const cfg = await xaman.xamanConfig();
    return cfg.enabled && cfg.configured ? { method: "XAMAN" } : { method: null, reason: "Xaman is not available on this instance right now." };
  }
  if (owner.provider === "WALLETCONNECT") {
    const cfg = await wc.wcConfig();
    if (!cfg.enabled || !cfg.configured) return { method: null, reason: "WalletConnect is not available on this instance right now." };
    const topic = String(owner.provider_meta?.wc_topic || "");
    const active = topic ? await wc.topicIsActive(topic) : false;
    if (active === false) return { method: null, reason: "Your WalletConnect session has ended. Disconnect and connect your wallet again to sign.", code: "WC_SESSION_GONE" };
    return { method: "WALLETCONNECT" };
  }
  if (owner.provider === "WEBAUTHN") {
    const creds = await getActiveCredentials(owner.user_account_id, owner.wallet_address);
    return creds.length ? { method: "WEBAUTHN" } : { method: null, reason: "No active passkey for this wallet." };
  }
  return { method: null, reason: "This login cannot sign transactions." };
}

export function explorerTxUrl(network, hash) {
  const base = pay.EXPLORERS[network] || pay.EXPLORERS.mainnet;
  return hash ? `${base}/transactions/${hash}` : "";
}

/**
 * Advance a pending request by asking Xaman / the ledger. Returns the (possibly updated) row.
 * kind: { save(row), finish(row, status, extra), verify(hash, expected), find(expected, startLedger), mismatch }
 */
export async function advanceRequest(row, kind) {
  if (isFinal(row.status)) return row;
  const expected = row.expected;

  // 1) Learn the hash from the wallet side.
  if (!row.tx_hash && row.provider === "XAMAN" && !row.late) {
    const r = await xaman.getTransactionResult(row.xaman_uuid, expected.TransactionType);
    if (r.state === "pending") {
      if (r.opened && !row.opened) { row = { ...row, opened: true }; await kind.save(row); }
    } else if (r.state === "rejected") {
      return kind.finish(row, "rejected", { code: "USER_DECLINED" });
    } else if (r.state === "expired" && r.opened) {
      // It may still be signed in Xaman. From here on only the ledger is asked, not Xaman.
      row = { ...row, opened: true, late: true };
      await kind.save(row);
    } else if (r.state === "expired") {
      return kind.finish(row, "expired", { code: "PAYLOAD_EXPIRED" });
    } else if (r.state === "signed") {
      if (r.account && r.account !== expected.Account) {
        return kind.finish(row, "failed", { code: "ACCOUNT_MISMATCH", message: "Xaman signed with a different account than the one you are logged in with." });
      }
      if (!/^[0-9A-F]{64}$/.test(r.txid)) return kind.finish(row, "failed", { code: "NO_TXID", message: "Xaman did not return a transaction id." });
      row = { ...row, status: "submitted", tx_hash: r.txid };
      await kind.save(row);
    } else {
      return kind.finish(row, "failed", { code: r.reason || "XAMAN_INVALID", message: "The Xaman request could not be verified." });
    }
  }
  if (!row.tx_hash && row.provider === "WALLETCONNECT" && row.wc_error) {
    // Some wallets sign, submit and then report the ledger's result as an error. A tec result is in a ledger (the
    // search below finds it with its hash); tef, tem, tel and ter mean the ledger refused it. Anything else: not signed.
    const code = String(row.wc_error).match(/\b(te[cfmlr][A-Z_]+)\b/)?.[1] || "";
    if (code && !code.startsWith("tec")) return kind.finish(row, "failed", { code, message: `The XRP Ledger refused the transaction (${code}). Nothing was changed.` });
    if (!code) return kind.finish(row, "rejected", { code: "USER_DECLINED", message: `Your wallet did not sign: ${row.wc_error}` });
  }

  // 2) Ledger: a known hash is verified directly; without a hash from the wallet the transaction is searched for.
  const search = !row.tx_hash && (row.provider === "WALLETCONNECT" || row.late);
  if (row.tx_hash) {
    const v = await kind.verify(row.tx_hash, expected);
    if (v.state === "success") return kind.finish(row, "success", { ledger_index: v.ledger_index });
    if (v.state === "failed") return kind.finish(row, "failed", { code: v.code, ledger_index: v.ledger_index });
    if (v.state === "mismatch") return kind.finish(row, "failed", { code: v.code, message: kind.mismatch });
  } else if (search && Date.now() - (row.last_scan_at || 0) > SCAN_EVERY_MS) {
    row = { ...row, last_scan_at: Date.now() };
    await kind.save(row);
    const found = await kind.find(expected, row.start_ledger);
    if (found.state === "success") return kind.finish(row, "success", { tx_hash: found.hash, ledger_index: found.ledger_index });
    if (found.state === "failed") return kind.finish(row, "failed", { tx_hash: found.hash, code: found.code, ledger_index: found.ledger_index });
  }

  // 3) Expiry: past LastLedgerSequence nothing can validate any more.
  if (row.status !== "pending" || Date.now() - row.created_at > 60_000) {
    const current = await pay.validatedLedgerIndex().catch(() => null);
    if (current && current > expected.LastLedgerSequence) {
      if (search) {
        const found = await kind.find(expected, row.start_ledger);
        if (found.state === "success") return kind.finish(row, "success", { tx_hash: found.hash, ledger_index: found.ledger_index });
      }
      if (row.tx_hash) { // it may have made it into the last possible ledger since step 2
        const v = await kind.verify(row.tx_hash, expected);
        if (v.state === "success") return kind.finish(row, "success", { ledger_index: v.ledger_index });
        if (v.state === "failed") return kind.finish(row, "failed", { code: v.code, ledger_index: v.ledger_index });
      }
      return kind.finish(row, "expired", { code: "LEDGER_EXPIRED" });
    }
  }
  return row;
}

/** WalletConnect: the request lives in this process; its outcome is written through load/save. */
export async function askWalletConnect({ owner, tx, row, load, save }) {
  const topic = String(owner.provider_meta?.wc_topic || "");
  const chainId = await wc.sessionChain(topic, String(owner.provider_meta?.wc_chainId || ""));
  await save(row);
  wc.requestSignAndSubmit({ topic, chainId, tx, expirySec: WC_EXPIRY_SEC })
    .then(async (hash) => {
      const prev = (await load()) || row;
      if (prev.status !== "pending") return;
      await save(hash ? { ...prev, status: "submitted", tx_hash: hash } : { ...prev, status: "submitted" });
    })
    .catch(async (err) => {
      const prev = (await load()) || row;
      if (prev.status !== "pending") return;
      await save({ ...prev, wc_error: String(err?.message || "declined or timed out").slice(0, 160) });
    })
    .catch(() => {}); // Redis away: the status check finds the transaction on the ledger
}
