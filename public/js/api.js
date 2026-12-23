// fetch wrapper: JSON in/out, CSRF header, consistent errors ({ ok:false, error, code }).
export function csrfToken() {
  const meta = document.querySelector('meta[name="csrf-token"]');
  if (meta?.content) return meta.content;
  const m = document.cookie.match(/(?:^|;\s*)xt_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : "";
}

export async function api(path, { method = "GET", body } = {}) {
  const headers = { Accept: "application/json" };
  if (method !== "GET") {
    headers["Content-Type"] = "application/json";
    headers["X-CSRF-Token"] = csrfToken();
  }
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers,
    credentials: "same-origin",
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let json = {};
  try { json = await res.json(); } catch {}
  if (typeof json.status !== "string") json.status = res.status; // an answer's own status ("success", "pending") stays
  if (!res.ok && json.ok !== false) json.ok = false;
  return json;
}

export async function apiOk(path, opts) {
  const json = await api(path, opts);
  if (json.ok === false) {
    const err = new Error(json.error || `request failed (${json.status})`);
    err.code = json.code || "";
    err.status = json.status;
    err.data = json;
    throw err;
  }
  return json;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function shortAddr(a) {
  const s = String(a || "");
  return s.length > 12 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s;
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (v !== false && v !== null && v !== undefined) node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

/** Load a classic script once (vendored libraries). */
const loaded = new Map();
export function loadScript(src) {
  if (!loaded.has(src)) {
    loaded.set(src, new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => { loaded.delete(src); reject(new Error(`failed to load ${src}`)); };
      document.head.append(s);
    }));
  }
  return loaded.get(src);
}

export async function loadXrpl() {
  if (!window.xrpl?.Wallet) await loadScript("/vendor/xrpl-latest-min.js");
  if (!window.xrpl?.Wallet) throw new Error("XRPL library unavailable in this browser");
  return window.xrpl;
}

export async function loadWebAuthnBrowser() {
  if (!window.SimpleWebAuthnBrowser) await loadScript("/vendor/simplewebauthn-browser.umd.min.js");
  return window.SimpleWebAuthnBrowser;
}

export async function loadSeedVault() {
  if (!window.XRPLToolsSeedVault) await loadScript("/js/seed_vault.js");
  return window.XRPLToolsSeedVault;
}

/**
 * A note for browsers without a passkey store of their own (Firefox and Opera on Linux, for example): there the
 * browser can only ask for a security key. Empty when the browser has one, or can't tell.
 */
export async function passkeyStoreHint() {
  const PKC = globalThis.PublicKeyCredential;
  if (!PKC) return "This browser can't use passkeys. Connect with Xaman or WalletConnect, or use another browser.";
  let store = null;
  let phone = null;
  try {
    if (typeof PKC.getClientCapabilities === "function") {
      const c = await PKC.getClientCapabilities();
      store = c.passkeyPlatformAuthenticator ?? c.userVerifyingPlatformAuthenticator ?? null;
      phone = c.hybridTransport ?? null;
    }
  } catch { /* older browsers: ask the older way */ }
  if (store === null) {
    try { store = await PKC.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { store = null; }
  }
  if (store !== false) return "";
  return "This browser has no passkey store of its own, so it may ask for a security key. Use a password manager with "
    + "passkeys (for example Bitwarden or KeePassXC), a security key" + (phone ? ", or your phone" : "")
    + ". Or connect with Xaman or WalletConnect.";
}

/** Fills a note element with the hint above (and shows it) when this browser needs it. */
export async function showPasskeyStoreHint(node) {
  if (!node) return;
  const text = await passkeyStoreHint();
  node.textContent = text;
  node.classList.toggle("hidden", !text);
}

/** Human message for passkey / vault errors. */
export function passkeyErrorMessage(err, fallback = "Passkey step failed.") {
  const name = String(err?.name || "");
  const code = String(err?.code || err?.data?.code || "").toUpperCase();
  if (name === "NotAllowedError") return "Passkey prompt was canceled or timed out.";
  if (name === "InvalidStateError") return "This passkey is already registered on this device.";
  if (name === "SecurityError") return "Passkeys need https (or localhost) and a matching domain.";
  const map = {
    WEBAUTHN_DISABLED: "Passkeys are disabled right now.",
    WEBAUTHN_CONFIG_MISSING: "Passkey service is not configured.",
    WEBAUTHN_SCOPE_RESTRICTED: "Passkeys can only be added while creating a passkey wallet.",
    NO_ACTIVE_CREDENTIAL: "No active passkey found for this account.",
    CREDENTIAL_NOT_FOUND: "This passkey is not registered here (or it was revoked).",
    VAULT_NOT_FOUND: "The wallet vault is not on this device. Passkey wallets sign only on the device where they were created.",
    VAULT_UNSUPPORTED: "This browser cannot use the secure wallet vault.",
    VAULT_PRF_UNSUPPORTED: "This passkey/browser has no PRF support.",
    VAULT_PRF_RESULT_MISSING: "This passkey/browser did not return a PRF result.",
    VAULT_PIN_REQUIRED: "Vault PIN is required.",
    VAULT_PIN_TOO_SHORT: "Vault PIN is too short.",
    VAULT_PIN_INVALID: "Vault PIN is wrong.",
    SESSION_REQUIRED: "Session expired. Connect again.",
    RATE_LIMITED: "Too many attempts. Wait a minute and retry.",
    ACCOUNT_NOT_FOUND: "This wallet is not activated yet. Send it at least the base reserve first.",
    ASSERT_VERIFY_FAILED: "Passkey verification failed.",
    SEED_PAYLOAD_REJECTED: "Refused: seeds are never sent to the server."
  };
  if (map[code]) return map[code];
  if (code.startsWith("CHALLENGE_")) return "Security challenge expired. Try again.";
  if (code.startsWith("VAULT_")) return "Wallet vault unlock failed.";
  return String(err?.message || fallback);
}
