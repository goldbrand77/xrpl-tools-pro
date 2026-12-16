// One persistent XRPL connection: primary node, fallback node, automatic failover and
// periodic return to primary. Node URLs come from the admin settings (xrpl.node_*).
// IPv4 is preferred process-wide (see src/server.js): some nodes behind a CDN answer 503 over IPv6.
import { Client, hashes } from "xrpl";
import { getSetting, onSettingsChange } from "../services/settings.js";
import { logger } from "../lib/logger.js";

const RETRY_PRIMARY_MS = 60_000;
const RECONNECT_BASE_MS = 2_000;
const RECONNECT_MAX_MS = 30_000;
const INFO_CACHE_MS = 5_000;

const state = {
  client: null,
  url: "",
  mode: "disconnected", // primary | fallback | disconnected
  connecting: null,
  lastError: "",
  lastSwitchAt: null,
  reconnectTimer: null,
  primaryTimer: null,
  attempts: 0,
  stopped: false,
  info: null,
  infoAt: 0
};

async function nodeConfig() {
  return {
    primary: await getSetting("xrpl.node_primary"),
    fallback: await getSetting("xrpl.node_fallback"),
    timeout: await getSetting("xrpl.connect_timeout_ms")
  };
}

async function openClient(url, timeout) {
  const client = new Client(url, { connectionTimeout: timeout, timeout: Math.max(timeout, 10_000) });
  await client.connect();
  return client;
}

async function closeClient(client) {
  if (!client) return;
  client.removeAllListeners("disconnected");
  try { await client.disconnect(); } catch {}
}

function scheduleReconnect() {
  if (state.stopped || state.reconnectTimer) return;
  const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.min(state.attempts, 4));
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    connect().catch(() => {});
  }, delay);
  state.reconnectTimer.unref?.();
}

function schedulePrimaryRetry() {
  if (state.stopped || state.primaryTimer) return;
  state.primaryTimer = setInterval(async () => {
    if (state.mode !== "fallback" || state.connecting) return;
    const cfg = await nodeConfig().catch(() => null);
    if (!cfg) return;
    try {
      const client = await openClient(cfg.primary, cfg.timeout);
      await adopt(client, cfg.primary, "primary");
      logger.info({ url: cfg.primary }, "[XRPL] back on primary node");
    } catch {}
  }, RETRY_PRIMARY_MS);
  state.primaryTimer.unref?.();
}

const clientListeners = [];
/** fn(client) runs for every new connection (first, reconnect, other node), and now if one exists. */
export function onClient(fn) {
  clientListeners.push(fn);
  if (state.client) fn(state.client);
}

async function adopt(client, url, mode) {
  const previous = state.client;
  state.client = client;
  state.url = url;
  state.mode = mode;
  state.attempts = 0;
  state.lastError = "";
  state.lastSwitchAt = new Date().toISOString();
  state.info = null;
  client.on("disconnected", (code) => {
    if (state.client !== client) return;
    logger.warn({ url, code }, "[XRPL] disconnected");
    state.mode = "disconnected";
    state.client = null;
    scheduleReconnect();
  });
  for (const fn of clientListeners) fn(client);
  if (previous && previous !== client) await closeClient(previous);
  if (mode === "fallback") schedulePrimaryRetry();
}

/** Connect (or reconnect) to the primary node, falling back if needed. Safe to call concurrently. */
export function connect() {
  if (state.connecting) return state.connecting;
  state.stopped = false;
  state.connecting = (async () => {
    const cfg = await nodeConfig();
    try {
      const client = await openClient(cfg.primary, cfg.timeout);
      await adopt(client, cfg.primary, "primary");
      logger.info({ url: cfg.primary }, "[XRPL] connected (primary)");
      return state;
    } catch (err) {
      state.lastError = `primary: ${err?.message || err}`;
      logger.warn({ url: cfg.primary, err: err?.message }, "[XRPL] primary connect failed");
    }
    if (cfg.fallback) {
      try {
        const client = await openClient(cfg.fallback, cfg.timeout);
        await adopt(client, cfg.fallback, "fallback");
        logger.warn({ url: cfg.fallback }, "[XRPL] connected (fallback)");
        return state;
      } catch (err) {
        state.lastError += ` | fallback: ${err?.message || err}`;
        logger.error({ url: cfg.fallback, err: err?.message }, "[XRPL] fallback connect failed");
      }
    }
    state.mode = "disconnected";
    state.attempts += 1;
    scheduleReconnect();
    const e = new Error(`XRPL node unreachable (${state.lastError})`);
    e.code = "XRPL_UNAVAILABLE";
    throw e;
  })().finally(() => { state.connecting = null; });
  return state.connecting;
}

export async function getClient() {
  if (state.client?.isConnected()) return state.client;
  await connect();
  if (!state.client?.isConnected()) {
    const e = new Error("XRPL node unavailable");
    e.code = "XRPL_UNAVAILABLE";
    throw e;
  }
  return state.client;
}

export async function request(payload) {
  const client = await getClient();
  return client.request(payload);
}

export async function autofill(tx) {
  const client = await getClient();
  return client.autofill(tx);
}

/** Current node status for /readyz and the admin overview. */
export async function nodeStatus({ fresh = false } = {}) {
  const base = { url: state.url, mode: state.mode, last_error: state.lastError || null, last_switch_at: state.lastSwitchAt };
  if (!state.client?.isConnected()) return { ...base, connected: false };
  if (!fresh && state.info && Date.now() - state.infoAt < INFO_CACHE_MS) return { ...base, connected: true, ...state.info };
  const t0 = Date.now();
  const res = await state.client.request({ command: "server_info" });
  const info = res.result.info || {};
  state.info = {
    latency_ms: Date.now() - t0,
    // Clio servers (e.g. s1/s2.ripple.com) report no server_state; show the server type instead.
    server_state: info.server_state || (info.clio_version ? "clio" : null),
    build_version: info.build_version || (info.clio_version ? `clio ${info.clio_version}` : null),
    complete_ledgers: info.complete_ledgers || null,
    network_id: info.network_id ?? null,
    validated_ledger: info.validated_ledger?.seq ?? null,
    validated_ledger_age_s: info.validated_ledger?.age ?? null,
    reserve_base_xrp: info.validated_ledger?.reserve_base_xrp ?? null,
    reserve_inc_xrp: info.validated_ledger?.reserve_inc_xrp ?? null,
    base_fee_xrp: info.validated_ledger?.base_fee_xrp ?? null,
    peers: info.peers ?? null
  };
  state.infoAt = Date.now();
  return { ...base, connected: true, ...state.info };
}

/** One-off connection test for the admin panel. Does not touch the live connection. */
export async function testNode(url, timeout = 8000) {
  const t0 = Date.now();
  let client;
  try {
    client = await openClient(url, timeout);
    const res = await client.request({ command: "server_info" });
    const info = res.result.info || {};
    return {
      ok: true,
      latency_ms: Date.now() - t0,
      server_state: info.server_state || (info.clio_version ? "clio" : null),
      build_version: info.build_version || (info.clio_version ? `clio ${info.clio_version}` : null),
      validated_ledger: info.validated_ledger?.seq ?? null
    };
  } catch (err) {
    return { ok: false, error: String(err?.message || err).slice(0, 200) };
  } finally {
    await closeClient(client);
  }
}

/**
 * Submit a signed blob and wait until it is validated or can no longer be included.
 * A node that times out or drops the connection says nothing about the transaction, so the search goes on (over the
 * fallback node if needed) until the ledger itself has the answer. The same blob can be sent twice without harm.
 * Returns { ok, engine_result, validated, tx_result, hash, ledger_index }; unknown: true when no answer was found in time.
 */
export async function submitAndWait(txBlob, { lastLedgerSequence, timeoutMs = 300_000, pollMs = 1_000, rpc = request } = {}) {
  const hash = hashes.hashSignedTx(txBlob);
  const deadline = Date.now() + timeoutMs;
  const pause = () => new Promise((res) => setTimeout(res, pollMs));
  let engine = "";
  let message = "";
  let unsure = false; // a submit without an answer may have arrived all the same
  let tries = 0;
  let past = 0; // "not found" answers after the last possible ledger
  while (Date.now() < deadline) {
    if (!engine && tries < 5) {
      tries += 1;
      try {
        const r = (await rpc({ command: "submit", tx_blob: txBlob })).result || {};
        engine = String(r.engine_result || "");
        message = r.engine_result_message || "";
      } catch (err) {
        unsure = true;
        logger.warn({ err: err?.message, hash }, "[XRPL] submit not answered, looking on the ledger");
      }
      // tesSUCCESS / terQUEUED may validate; tec* validates with a failure result (fee claimed).
      // tef*, tem*, tel* and other ter* are final for this blob, unless an earlier try got through.
      const mayValidate = engine === "tesSUCCESS" || engine === "terQUEUED" || engine.startsWith("tec");
      if (engine && !mayValidate && !unsure) return { ok: false, engine_result: engine, engine_result_message: message, hash, validated: false };
    }
    await pause();
    try {
      // The ledger number first: a transaction missing after that can't have slipped in between the two questions.
      const seq = lastLedgerSequence ? Number((await rpc({ command: "ledger", ledger_index: "validated" })).result?.ledger_index) : 0;
      try {
        const tx = (await rpc({ command: "tx", transaction: hash })).result;
        if (tx?.validated) {
          const txResult = tx.meta?.TransactionResult || "";
          return { ok: txResult === "tesSUCCESS", engine_result: engine, tx_result: txResult, validated: true, hash, ledger_index: tx.ledger_index };
        }
      } catch (err) {
        if (err?.data?.error !== "txnNotFound") throw err;
        if (seq && seq > lastLedgerSequence) past += 1;
      }
      // Twice, because a busy node can know a ledger a moment before it knows its transactions.
      if (past >= 2) return { ok: false, engine_result: engine, tx_result: "EXPIRED", validated: false, hash };
    } catch {} // node away for a moment
  }
  return { ok: false, engine_result: engine, tx_result: "UNKNOWN", validated: false, unknown: true, hash };
}

export async function stop() {
  state.stopped = true;
  clearTimeout(state.reconnectTimer);
  clearInterval(state.primaryTimer);
  state.reconnectTimer = null;
  state.primaryTimer = null;
  const c = state.client;
  state.client = null;
  state.mode = "disconnected";
  await closeClient(c);
}

// Node settings changed in the admin panel: reconnect without restart.
onSettingsChange((changed) => {
  if (!changed.some((k) => k.startsWith("xrpl.node_") || k === "xrpl.connect_timeout_ms")) return;
  if (state.stopped) return;
  logger.info({ changed }, "[XRPL] node settings changed, reconnecting");
  (async () => {
    const old = state.client;
    state.client = null;
    state.mode = "disconnected";
    await closeClient(old);
    await connect();
  })().catch((err) => logger.error({ err: err.message }, "[XRPL] reconnect after settings change failed"));
});
