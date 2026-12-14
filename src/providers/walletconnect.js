// WalletConnect v2.
// Storage: MySQL connect_wc_storage (survives restarts). Metadata from admin settings.
// The chain is requested via optionalNamespaces; the client is rebuilt when WalletConnect settings change.
import { query } from "../db/mysql.js";
import { getEnv } from "../config/env.js";
import { getSetting, onSettingsChange } from "../services/settings.js";
import { logger } from "../lib/logger.js";

const CHAIN_BY_NETWORK = { mainnet: "xrpl:0", testnet: "xrpl:1", devnet: "xrpl:2" };
const METHODS = ["xrpl_signTransaction", "xrpl_signTransactionFor"];
const EVENTS = ["chainChanged", "accountsChanged"];

export const wcStorage = {
  async getEntries() {
    try {
      const rows = await query("SELECT storage_key, storage_value FROM connect_wc_storage");
      return rows.map((r) => {
        const raw = r.storage_value;
        if (raw == null || raw === "") return [r.storage_key, undefined];
        try { return [r.storage_key, JSON.parse(raw)]; } catch { return [r.storage_key, raw]; }
      });
    } catch {
      return [];
    }
  },
  async getItem(key) {
    try {
      const rows = await query("SELECT storage_value FROM connect_wc_storage WHERE storage_key = ? LIMIT 1", [key]);
      const raw = rows[0]?.storage_value;
      if (raw == null || raw === "") return undefined;
      try { return JSON.parse(raw); } catch { return raw; }
    } catch {
      return undefined;
    }
  },
  async setItem(key, value) {
    let stored;
    try { stored = JSON.stringify(value); } catch { stored = "null"; }
    if (stored === undefined) stored = "null";
    try {
      await query(
        `INSERT INTO connect_wc_storage (storage_key, storage_value) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE storage_value = VALUES(storage_value)`,
        [key, stored]
      );
    } catch (err) {
      logger.warn({ err: err.message }, "[WALLETCONNECT] storage write failed");
    }
  },
  async removeItem(key) {
    try { await query("DELETE FROM connect_wc_storage WHERE storage_key = ?", [key]); } catch {}
  },
  async getKeys() {
    try {
      const rows = await query("SELECT storage_key FROM connect_wc_storage");
      return rows.map((r) => r.storage_key);
    } catch {
      return [];
    }
  }
};

let clientPromise = null;

export async function wcConfig() {
  const enabled = await getSetting("wc.enabled");
  const projectId = await getSetting("wc.project_id");
  const network = await getSetting("xrpl.network");
  const chainSetting = await getSetting("wc.chain_id");
  return {
    enabled,
    configured: !!projectId,
    projectId,
    chainId: chainSetting === "auto" ? CHAIN_BY_NETWORK[network] || "xrpl:0" : chainSetting
  };
}

export async function walletConnectMetadata() {
  const env = getEnv();
  const appName = await getSetting("app.name");
  const appDescription = await getSetting("app.description");
  const appIcon = (await getSetting("app.icon_url")) || `${env.publicUrl}/assets/logo/logo.png`;
  const iconList = String(await getSetting("wc.icon_urls") || "").split(",").filter(Boolean);
  return {
    name: (await getSetting("wc.name")) || appName,
    description: (await getSetting("wc.description")) || appDescription,
    url: (await getSetting("wc.url")) || env.publicUrl,
    icons: iconList.length ? iconList : [appIcon]
  };
}

export async function getWcClient() {
  const cfg = await wcConfig();
  if (!cfg.enabled || !cfg.configured) return null;
  if (clientPromise) return clientPromise;
  clientPromise = (async () => {
    const coreMod = await import("@walletconnect/core");
    const signMod = await import("@walletconnect/sign-client");
    const Core = coreMod?.Core || coreMod?.default?.Core || coreMod?.default;
    const SignClient = signMod?.SignClient || signMod?.default?.SignClient || signMod?.default;
    if (!Core || !SignClient) throw new Error("WalletConnect dependencies missing");
    const core = new Core({ projectId: cfg.projectId, storage: wcStorage });
    return SignClient.init({ core, metadata: await walletConnectMetadata() });
  })();
  try {
    return await clientPromise;
  } catch (err) {
    clientPromise = null;
    throw err;
  }
}

async function recycleClient() {
  const prev = clientPromise;
  clientPromise = null;
  if (!prev) return;
  try {
    const c = await prev;
    await c?.core?.relayer?.transportClose?.();
  } catch {}
}

onSettingsChange((changed) => {
  if (changed.some((k) => k.startsWith("wc.") || k.startsWith("app.") || k === "xrpl.network")) {
    recycleClient().catch(() => {});
  }
});

function normalizeWcUri(raw) {
  const val = String(raw || "").trim();
  if (!val) return "";
  if (val.startsWith("wc:")) return val;
  try {
    const param = new URL(val).searchParams.get("uri");
    if (param && param.startsWith("wc:")) return param;
  } catch {}
  return val;
}

/**
 * Start a pairing. Returns { uri, approval } where approval() resolves to
 * { walletAddress, topic, chainId } or rejects when the user declines / it times out.
 */
export async function startPairing() {
  const client = await getWcClient();
  if (!client) return null;
  const cfg = await wcConfig();
  const { uri, approval } = await client.connect({
    optionalNamespaces: {
      xrpl: { chains: [cfg.chainId], methods: METHODS, events: EVENTS }
    }
  });
  const wcUri = normalizeWcUri(uri);
  if (!wcUri.startsWith("wc:")) throw new Error("walletconnect uri invalid");
  const waitApproval = async () => {
    const session = await approval();
    const topic = session?.topic || "";
    const accounts = session?.namespaces?.xrpl?.accounts || [];
    const acct = String(accounts[0] || "");
    const parts = acct.split(":");
    const walletAddress = parts.length === 3 ? parts[2] : "";
    const chainId = parts.length === 3 ? `${parts[0]}:${parts[1]}` : cfg.chainId;
    if (!topic) throw new Error("Missing WalletConnect topic");
    if (!walletAddress) throw new Error("Missing WalletConnect account");
    return { walletAddress, topic, chainId };
  };
  return { uri: wcUri, approval: waitApproval };
}

/** True when the WalletConnect session for this topic still exists. Unknown (client down) returns null. */
export async function topicIsActive(topic) {
  if (!topic) return false;
  try {
    const client = await getWcClient();
    if (!client?.session?.get) return null;
    try {
      const s = client.session.get(topic);
      return !!s && (!s.expiry || s.expiry * 1000 > Date.now());
    } catch {
      return false;
    }
  } catch {
    return null;
  }
}

export async function dropTopic(topic, message = "User disconnected") {
  if (!topic) return false;
  try {
    const client = await getWcClient();
    if (!client) return false;
    await client.disconnect({ topic, reason: { code: 6000, message: String(message).slice(0, 120) } });
    return true;
  } catch {
    return false;
  }
}

export async function shutdownWalletConnect() {
  await recycleClient();
}

/**
 * Ask the connected wallet to sign and submit a transaction.
 * Resolves with the transaction hash when the wallet returned one, "" otherwise; rejects when declined.
 */
export async function requestSignAndSubmit({ topic, chainId, tx, expirySec = 600 }) {
  const client = await getWcClient();
  if (!client) throw Object.assign(new Error("WalletConnect unavailable"), { code: "WC_UNAVAILABLE" });
  const result = await client.request({
    topic,
    chainId,
    expiry: expirySec,
    request: { method: "xrpl_signTransaction", params: { tx_json: tx, autofill: true, submit: true } }
  });
  const hash = result?.tx_hash || result?.hash || result?.txid || result?.result?.tx_hash || result?.result?.hash
    || result?.tx_json?.hash || result?.result?.tx_json?.hash || "";
  return /^[0-9A-Fa-f]{64}$/.test(String(hash)) ? String(hash).toUpperCase() : "";
}

/** Chain of a live session: the one stored at login if the session still lists it, else the session's first. */
export async function sessionChain(topic, preferred) {
  try {
    const client = await getWcClient();
    const s = client?.session?.get?.(topic);
    const chains = s?.namespaces?.xrpl?.chains || [];
    const accounts = s?.namespaces?.xrpl?.accounts || [];
    const fromAccounts = accounts.map((a) => String(a).split(":").slice(0, 2).join(":"));
    const all = [...chains, ...fromAccounts];
    if (preferred && (all.length === 0 || all.includes(preferred))) return preferred;
    return all[0] || preferred || (await wcConfig()).chainId;
  } catch {
    return preferred || (await wcConfig()).chainId;
  }
}
