/* Device seed vault: the wallet seed encrypted in IndexedDB, unlocked with the passkey (PRF) or a PIN.
 * Global: window.XRPLToolsSeedVault. */
"use strict";

(function attachSeedVault(globalObj) {
  if (!globalObj || typeof globalObj !== "object") return;
  if (globalObj.XRPLToolsSeedVault) return;

  const DB_NAME = "xrpl_tools_webauthn_vault";
  const DB_VERSION = 1;
  const STORE_NAME = "seed_vault_v1";
  const VAULT_VERSION = "v1";
  const HELPER_BUILD = "xt-20261214";
  const PRF_LABEL_DEFAULT = "XRPL.TOOLS seed unwrap v1";
  const HKDF_INFO_DEFAULT = "XRPL.TOOLS/seed-vault/v1";
  const STRATEGY_PRF = "PRF_VAULT";
  const STRATEGY_PIN = "PIN_VAULT";
  const PRF_RETRY_DEFAULT = 2;
  const PIN_MIN_LENGTH_DEFAULT = 6;
  const PIN_PBKDF2_ITERATIONS_DEFAULT = 310000;
  const PIN_KDF_DEFAULT = "PBKDF2-SHA256";
  const PIN_SALT_BYTES = 16;

  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder();

  const nowIso = () => new Date().toISOString();
  const normalizeVaultStrategy = (valueRaw) => {
    const value = String(valueRaw || "").trim().toUpperCase().replace(/[^A-Z0-9_]+/g, "_");
    if (!value) return "UNKNOWN";
    if (value === "PRF" || value === "PRF_VAULT" || value === "WEBAUTHN_PRF") return STRATEGY_PRF;
    if (value === "PIN" || value === "PIN_VAULT" || value === "PIN_DERIVED" || value === "PIN_DERIVED_VAULT") return STRATEGY_PIN;
    if (value === "EXTERNAL" || value === "EXTERNAL_FALLBACK" || value === "EXTERNAL_WALLET") return "EXTERNAL_FALLBACK";
    return "UNKNOWN";
  };

  const parseMajorVersion = (versionRaw) => {
    const text = String(versionRaw || "").trim();
    if (!text) return "";
    const major = Number.parseInt(text.split(".")[0], 10);
    if (!Number.isFinite(major) || major < 0) return "";
    return String(major);
  };

  const detectClientProfile = () => {
    const nav = globalObj.navigator || {};
    const ua = String(nav.userAgent || "").trim();
    const platform = String(nav.platform || "").trim();
    const uaLc = ua.toLowerCase();

    let browserFamily = "UNKNOWN";
    let browserVersion = "";
    let browserMajor = "";
    let osFamily = "UNKNOWN";
    let osVersion = "";
    let osMajor = "";

    const browserPatterns = [
      { name: "EDG", re: /edg\/([\d.]+)/i },
      { name: "CHROME", re: /chrome\/([\d.]+)/i },
      { name: "FIREFOX", re: /firefox\/([\d.]+)/i },
      { name: "SAFARI", re: /version\/([\d.]+).*safari/i }
    ];
    for (let i = 0; i < browserPatterns.length; i += 1) {
      const match = ua.match(browserPatterns[i].re);
      if (!match) continue;
      browserFamily = browserPatterns[i].name;
      browserVersion = String(match[1] || "").trim().slice(0, 24);
      browserMajor = parseMajorVersion(browserVersion);
      break;
    }

    if (/android/i.test(ua)) {
      osFamily = "ANDROID";
      const m = ua.match(/android\s([\d.]+)/i);
      osVersion = String(m && m[1] || "").trim().slice(0, 24);
      osMajor = parseMajorVersion(osVersion);
    } else if (/(iphone|ipad|ipod)/i.test(ua)) {
      osFamily = "IOS";
      const m = ua.match(/os\s([\d_]+)/i);
      osVersion = String(m && m[1] || "").trim().replace(/_/g, ".").slice(0, 24);
      osMajor = parseMajorVersion(osVersion);
    } else if (/mac os x/i.test(ua)) {
      osFamily = "MACOS";
      const m = ua.match(/mac os x\s([\d_]+)/i);
      osVersion = String(m && m[1] || "").trim().replace(/_/g, ".").slice(0, 24);
      osMajor = parseMajorVersion(osVersion);
    } else if (/windows nt/i.test(ua)) {
      osFamily = "WINDOWS";
      const m = ua.match(/windows nt\s([\d.]+)/i);
      osVersion = String(m && m[1] || "").trim().slice(0, 24);
      osMajor = parseMajorVersion(osVersion);
    } else if (/linux/i.test(ua)) {
      osFamily = "LINUX";
    }

    let deviceClass = "DESKTOP";
    if (/ipad|tablet/i.test(uaLc)) deviceClass = "TABLET";
    else if (/mobile|iphone|android/i.test(uaLc)) deviceClass = "MOBILE";

    return {
      user_agent: ua.slice(0, 180),
      platform: platform.slice(0, 80),
      language: String(nav.language || "").slice(0, 32),
      browser_family: browserFamily,
      browser_version: browserVersion,
      browser_major: browserMajor,
      os_family: osFamily,
      os_version: osVersion,
      os_major: osMajor,
      device_class: deviceClass
    };
  };

  const makeError = (code, message, details = null) => {
    const err = new Error(String(message || code || "seed vault error").trim());
    err.code = String(code || "SEED_VAULT_ERROR").trim().toUpperCase() || "SEED_VAULT_ERROR";
    if (details && typeof details === "object") {
      try { err.details = details; } catch {}
    }
    return err;
  };

  const isSupported = () => !!(
    globalObj.indexedDB
    && globalObj.crypto
    && globalObj.crypto.subtle
    && globalObj.PublicKeyCredential
    && globalObj.navigator
    && globalObj.navigator.credentials
    && typeof globalObj.navigator.credentials.get === "function"
  );

  const toUint8Array = (value) => {
    if (!value) return new Uint8Array(0);
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (Array.isArray(value)) return new Uint8Array(value);
    return new Uint8Array(0);
  };

  const cloneBytes = (value) => {
    const bytes = toUint8Array(value);
    return bytes.length ? new Uint8Array(bytes) : new Uint8Array(0);
  };

  const bytesToBase64url = (value) => {
    const bytes = toUint8Array(value);
    if (!bytes.length) return "";
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    return globalObj.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  };

  const base64urlToBytes = (valueRaw) => {
    const value = String(valueRaw || "").trim();
    if (!value) return new Uint8Array(0);
    let b64 = value.replace(/-/g, "+").replace(/_/g, "/");
    while ((b64.length % 4) !== 0) b64 += "=";
    const binary = globalObj.atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  };

  const zeroBytes = (value) => {
    const bytes = toUint8Array(value);
    if (!bytes.length) return;
    try { bytes.fill(0); } catch {}
  };

  const normalizeWalletAddress = (value) => String(value || "").trim();

  const normalizeCredentialId = (value) => String(value || "").trim();

  const randomBytes = (length) => {
    const out = new Uint8Array(Math.max(0, Number(length || 0)));
    globalObj.crypto.getRandomValues(out);
    return out;
  };

  const digestHexSha256 = async (value) => {
    const bytes = toUint8Array(value);
    const digest = await globalObj.crypto.subtle.digest("SHA-256", bytes);
    const out = Array.from(new Uint8Array(digest), (item) => item.toString(16).padStart(2, "0")).join("");
    return out;
  };

  const openDb = () => new Promise((resolve, reject) => {
    if (!globalObj.indexedDB) {
      reject(makeError("VAULT_STORAGE_UNAVAILABLE", "IndexedDB is not available in this browser"));
      return;
    }
    let request;
    try {
      request = globalObj.indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(makeError("VAULT_STORAGE_OPEN_FAILED", err && err.message ? err.message : "Failed to open IndexedDB"));
      return;
    }
    request.onerror = () => {
      reject(makeError("VAULT_STORAGE_OPEN_FAILED", request.error && request.error.message ? request.error.message : "Failed to open IndexedDB"));
    };
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "wallet_address" });
      }
    };
    request.onsuccess = () => resolve(request.result);
  });

  const withStore = async (mode, handler) => {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      let settled = false;
      const tx = db.transaction(STORE_NAME, mode);
      const store = tx.objectStore(STORE_NAME);
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        try { db.close(); } catch {}
        if (err) reject(err);
        else resolve(value);
      };
      tx.onabort = () => finish(makeError("VAULT_STORAGE_TX_ABORTED", tx.error && tx.error.message ? tx.error.message : "IndexedDB transaction aborted"));
      tx.onerror = () => finish(makeError("VAULT_STORAGE_TX_FAILED", tx.error && tx.error.message ? tx.error.message : "IndexedDB transaction failed"));
      tx.oncomplete = () => finish(null, undefined);

      try {
        handler(store, tx, finish);
      } catch (err) {
        finish(makeError("VAULT_STORAGE_HANDLER_FAILED", err && err.message ? err.message : "IndexedDB handler failed"));
      }
    });
  };

  const getRecord = async (walletAddressRaw) => {
    const walletAddress = normalizeWalletAddress(walletAddressRaw);
    if (!walletAddress) return null;
    return withStore("readonly", (store, tx, finish) => {
      const req = store.get(walletAddress);
      req.onerror = () => finish(makeError("VAULT_STORAGE_READ_FAILED", req.error && req.error.message ? req.error.message : "Failed to read vault record"));
      req.onsuccess = () => {
        finish(null, req.result || null);
        try { tx.abort(); } catch {}
      };
    });
  };

  // Ask the browser to keep this site's storage: without it the vault is "best effort" data, which a browser may delete
  // when space runs low or (Safari) after days without a visit. The answer doesn't stop anything; it is asked once per write.
  const keepStorage = async () => {
    try {
      const s = globalObj.navigator && globalObj.navigator.storage;
      if (s && s.persist && !(s.persisted && (await s.persisted()))) await s.persist();
    } catch {}
  };

  const putRecord = async (record) => {
    await withStore("readwrite", (store) => {
      store.put(record);
    });
    await keepStorage();
    return record;
  };

  const deleteRecord = async (walletAddressRaw) => {
    const walletAddress = normalizeWalletAddress(walletAddressRaw);
    if (!walletAddress) return;
    await withStore("readwrite", (store) => {
      store.delete(walletAddress);
    });
  };

  const buildAadBytes = (meta) => {
    const payload = JSON.stringify({
      version: VAULT_VERSION,
      wallet_address: String(meta && meta.wallet_address || "").trim(),
      credential_id_hash: String(meta && meta.credential_id_hash || "").trim().toLowerCase(),
      rp_id: String(meta && meta.rp_id || "").trim().toLowerCase(),
      vault_strategy: normalizeVaultStrategy(meta && meta.vault_strategy || ""),
      prf_label: String(meta && meta.prf_label || PRF_LABEL_DEFAULT).trim(),
      hkdf_info: String(meta && meta.hkdf_info || HKDF_INFO_DEFAULT).trim(),
      pin_kdf: String(meta && meta.pin_kdf || PIN_KDF_DEFAULT).trim(),
      pin_iterations: Number(meta && meta.pin_iterations || 0) || 0
    });
    return textEncoder.encode(payload);
  };

  const deriveAesKey = async ({ prfBytes, saltBytes, hkdfInfo }) => {
    const infoBytes = textEncoder.encode(String(hkdfInfo || HKDF_INFO_DEFAULT).trim() || HKDF_INFO_DEFAULT);
    const prfKey = await globalObj.crypto.subtle.importKey("raw", prfBytes, "HKDF", false, ["deriveKey"]);
    return globalObj.crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: saltBytes,
        info: infoBytes
      },
      prfKey,
      {
        name: "AES-GCM",
        length: 256
      },
      false,
      ["encrypt", "decrypt"]
    );
  };

  const deriveAesKeyFromPin = async ({ pin = "", saltBytes, iterations = PIN_PBKDF2_ITERATIONS_DEFAULT }) => {
    const pinValue = String(pin || "");
    const pinBytes = textEncoder.encode(pinValue);
    try {
      const baseKey = await globalObj.crypto.subtle.importKey("raw", pinBytes, "PBKDF2", false, ["deriveKey"]);
      return globalObj.crypto.subtle.deriveKey(
        {
          name: "PBKDF2",
          hash: "SHA-256",
          salt: saltBytes,
          iterations: Math.max(100000, Math.floor(Number(iterations || PIN_PBKDF2_ITERATIONS_DEFAULT)))
        },
        baseKey,
        {
          name: "AES-GCM",
          length: 256
        },
        false,
        ["encrypt", "decrypt"]
      );
    } finally {
      zeroBytes(pinBytes);
    }
  };

  const deriveCredentialIdAliases = (credentialIdRaw) => {
    const source = normalizeCredentialId(credentialIdRaw);
    if (!source) return [];
    const aliases = new Set([source]);
    try {
      const decoded = textDecoder.decode(base64urlToBytes(source)).trim();
      if (/^[\x20-\x7E]{8,200}$/.test(decoded)) {
        aliases.add(decoded);
      }
    } catch {}
    return Array.from(aliases.values());
  };

  const readFirstPrfBytes = (value) => {
    const directRaw = toUint8Array(value);
    if (directRaw.length) return directRaw;
    if (!value || typeof value !== "object") return new Uint8Array(0);
    const direct = toUint8Array(value.first);
    if (direct.length) return direct;
    const containers = ["results", "result", "output"];
    for (let i = 0; i < containers.length; i += 1) {
      const nested = value[containers[i]];
      const nestedFirst = nested && typeof nested === "object"
        ? toUint8Array(nested.first)
        : new Uint8Array(0);
      if (nestedFirst.length) return nestedFirst;
    }
    return new Uint8Array(0);
  };

  const safeObjectKeys = (value, limit = 20) => {
    if (!value || typeof value !== "object") return [];
    try {
      return Object.keys(value)
        .map((item) => String(item || "").trim())
        .filter(Boolean)
        .slice(0, Math.max(1, Number(limit || 20)));
    } catch {
      return [];
    }
  };

  const normalizePinIterations = (valueRaw) => {
    const raw = Number(valueRaw || PIN_PBKDF2_ITERATIONS_DEFAULT);
    if (!Number.isFinite(raw)) return PIN_PBKDF2_ITERATIONS_DEFAULT;
    return Math.max(100000, Math.min(1200000, Math.floor(raw)));
  };

  const normalizePinMinLength = (valueRaw) => {
    const raw = Number(valueRaw || PIN_MIN_LENGTH_DEFAULT);
    if (!Number.isFinite(raw)) return PIN_MIN_LENGTH_DEFAULT;
    return Math.max(4, Math.min(12, Math.floor(raw)));
  };

  const normalizePrfRetryCount = (valueRaw) => {
    const raw = Number(valueRaw || PRF_RETRY_DEFAULT);
    if (!Number.isFinite(raw)) return PRF_RETRY_DEFAULT;
    return Math.max(0, Math.min(2, Math.floor(raw)));
  };

  const assertPinValue = (pinRaw, {
    minLength = PIN_MIN_LENGTH_DEFAULT,
    codeRequired = "VAULT_PIN_REQUIRED",
    codeLength = "VAULT_PIN_TOO_SHORT"
  } = {}) => {
    const pin = String(pinRaw || "").trim();
    if (!pin) {
      throw makeError(codeRequired, "PIN is required for this vault strategy");
    }
    const minLen = normalizePinMinLength(minLength);
    if (pin.length < minLen) {
      throw makeError(codeLength, `PIN must be at least ${minLen} digits/characters`, {
        pin_min_length: minLen
      });
    }
    return pin;
  };

  const buildVaultStrategyPlan = ({ deviceVaultConfig = null } = {}) => {
    const cfg = deviceVaultConfig && typeof deviceVaultConfig === "object" ? deviceVaultConfig : {};
    const pinCfg = cfg.pin_fallback && typeof cfg.pin_fallback === "object" ? cfg.pin_fallback : {};
    const requirePrf = cfg.require_prf !== false;
    const prfRetry = normalizePrfRetryCount(cfg.prf_retry);
    const pinEnabled = !!pinCfg.enabled;
    const pinMinLength = normalizePinMinLength(pinCfg.min_length);
    const pinIterations = normalizePinIterations(pinCfg.pbkdf2_iterations);
    const order = [];
    if (requirePrf) order.push(STRATEGY_PRF);
    if (pinEnabled) order.push(STRATEGY_PIN);
    if (cfg.allow_manual_seed_prompt) order.push("MANUAL_SEED_PROMPT");
    order.push("EXTERNAL_FALLBACK");
    return {
      primary: order[0] || "EXTERNAL_FALLBACK",
      order,
      require_prf: !!requirePrf,
      prf_retry: prfRetry,
      pin_fallback_enabled: pinEnabled,
      pin_min_length: pinMinLength,
      pin_iterations: pinIterations,
      profile: detectClientProfile()
    };
  };

  const buildPrfDiagnostics = ({
    extResults = {},
    prfObj = {},
    credentialIds = [],
    attemptMode = "",
    prfRetry = PRF_RETRY_DEFAULT
  } = {}) => {
    const resultsObj = prfObj && typeof prfObj.results === "object" ? prfObj.results : null;
    const byCredentialObj = prfObj && typeof prfObj.resultsByCredential === "object" ? prfObj.resultsByCredential : null;
    const byCredentialIdObj = prfObj && typeof prfObj.resultsByCredentialId === "object" ? prfObj.resultsByCredentialId : null;
    const byCredentialAltObj = prfObj && typeof prfObj.byCredential === "object" ? prfObj.byCredential : null;
    const prfEnabledState = Object.prototype.hasOwnProperty.call(prfObj || {}, "enabled")
      ? String(prfObj.enabled)
      : "absent";
    return {
      seed_vault_helper_build: HELPER_BUILD,
      prf_attempt_mode: String(attemptMode || "").trim().toUpperCase() || "UNKNOWN",
      prf_retry: normalizePrfRetryCount(prfRetry),
      prf_extension_present: !!(extResults && typeof extResults === "object" && extResults.prf),
      prf_enabled_state: prfEnabledState.slice(0, 24),
      prf_top_level_keys: safeObjectKeys(prfObj, 24).join(",").slice(0, 220),
      prf_results_present: !!resultsObj,
      prf_results_keys: safeObjectKeys(resultsObj, 24).join(",").slice(0, 220),
      prf_results_count: resultsObj ? safeObjectKeys(resultsObj, 999).length : 0,
      prf_results_by_credential_present: !!byCredentialObj,
      prf_results_by_credential_count: byCredentialObj ? safeObjectKeys(byCredentialObj, 999).length : 0,
      prf_results_by_credential_id_present: !!byCredentialIdObj,
      prf_results_by_credential_id_count: byCredentialIdObj ? safeObjectKeys(byCredentialIdObj, 999).length : 0,
      prf_by_credential_present: !!byCredentialAltObj,
      prf_by_credential_count: byCredentialAltObj ? safeObjectKeys(byCredentialAltObj, 999).length : 0,
      credential_ids_count: Array.isArray(credentialIds) ? credentialIds.length : 0
    };
  };

  const normalizePrfRequestMode = (valueRaw) => {
    const value = String(valueRaw || "").trim().toUpperCase();
    if (value === "EVAL_ONLY") return "EVAL_ONLY";
    if (value === "BY_CREDENTIAL") return "BY_CREDENTIAL";
    if (value === "DUAL") return "DUAL";
    return "DUAL";
  };

  const parsePrfFirst = (assertion, {
    credentialIds = [],
    attemptMode = "",
    prfRetry = PRF_RETRY_DEFAULT
  } = {}) => {
    if (!assertion || typeof assertion !== "object") {
      throw makeError("VAULT_ASSERTION_REQUIRED", "WebAuthn assertion is required for PRF seed unlock");
    }
    const extResults = (typeof assertion.getClientExtensionResults === "function")
      ? assertion.getClientExtensionResults()
      : {};
    const prfMeta = extResults && extResults.prf && typeof extResults.prf === "object"
      ? extResults.prf
      : null;
    const prfObj = extResults && extResults.prf && typeof extResults.prf === "object"
      ? extResults.prf
      : {};
    const diagnostics = buildPrfDiagnostics({
      extResults,
      prfObj,
      credentialIds,
      attemptMode,
      prfRetry
    });
    if (prfMeta && prfMeta.enabled === false) {
      throw makeError("VAULT_PRF_UNSUPPORTED", "Authenticator does not support PRF extension on this device/browser", diagnostics);
    }
    const keysRaw = Array.isArray(credentialIds)
      ? credentialIds.map((item) => String(item || "").trim()).filter(Boolean)
      : [];
    const keySet = new Set();
    for (let i = 0; i < keysRaw.length; i += 1) {
      const key = keysRaw[i];
      if (!key) continue;
      keySet.add(key);
      if (key.includes("-") || key.includes("_")) {
        keySet.add(key.replace(/-/g, "+").replace(/_/g, "/"));
      }
      if (key.includes("+") || key.includes("/")) {
        keySet.add(key.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, ""));
      }
    }
    const keys = Array.from(keySet.values());

    const readFromMap = (map) => {
      if (!map || typeof map !== "object") return new Uint8Array(0);
      for (let i = 0; i < keys.length; i += 1) {
        const candidate = readFirstPrfBytes(map[keys[i]]);
        if (candidate.length) return candidate;
      }
      const entries = Object.values(map);
      for (let i = 0; i < entries.length; i += 1) {
        const candidate = readFirstPrfBytes(entries[i]);
        if (candidate.length) return candidate;
      }
      return new Uint8Array(0);
    };

    let out = readFirstPrfBytes(prfObj);
    if (!out.length) {
      const mapCandidates = [
        prfObj.resultsByCredential,
        prfObj.resultsByCredentialId,
        prfObj.byCredential,
        prfObj.results
      ];
      for (let i = 0; i < mapCandidates.length; i += 1) {
        out = readFromMap(mapCandidates[i]);
        if (out.length) break;
      }
      if (!out.length && prfObj.result && typeof prfObj.result === "object") {
        out = readFirstPrfBytes(prfObj.result);
      }
    }
    if (!out.length) {
      throw makeError("VAULT_PRF_RESULT_MISSING", "WebAuthn PRF result is missing for this assertion", diagnostics);
    }
    return out;
  };

  const buildPrfGetOptions = (rawOptions, {
    prfLabel = PRF_LABEL_DEFAULT,
    credentialId = "",
    requireUserVerification = true,
    prfMode = "DUAL"
  } = {}) => {
    const options = rawOptions && typeof rawOptions === "object"
      ? { ...rawOptions }
      : {};
    const challenge = options.challenge && toUint8Array(options.challenge).length
      ? toUint8Array(options.challenge)
      : randomBytes(32);
    const allowCredentials = Array.isArray(options.allowCredentials)
      ? options.allowCredentials.map((item) => ({ ...(item || {}) }))
      : [];
    if (!allowCredentials.length && credentialId) {
      const idBytes = base64urlToBytes(credentialId);
      if (idBytes.length) {
        allowCredentials.push({ type: "public-key", id: idBytes });
      }
    }
    const extensions = options.extensions && typeof options.extensions === "object"
      ? { ...options.extensions }
      : {};
    const existingPrf = extensions.prf && typeof extensions.prf === "object"
      ? { ...extensions.prf }
      : {};
    const prfSaltFirst = textEncoder.encode(String(prfLabel || PRF_LABEL_DEFAULT).trim() || PRF_LABEL_DEFAULT);
    let credentialIdForPrf = normalizeCredentialId(credentialId);
    if (!credentialIdForPrf && allowCredentials.length === 1) {
      const candidate = allowCredentials[0] && allowCredentials[0].id
        ? bytesToBase64url(allowCredentials[0].id)
        : "";
      credentialIdForPrf = normalizeCredentialId(candidate);
    }
    const prfCredentialKeys = deriveCredentialIdAliases(credentialIdForPrf);
    const mode = normalizePrfRequestMode(prfMode);
    const nextPrf = { ...existingPrf };
    const evalObj = existingPrf.eval && typeof existingPrf.eval === "object"
      ? { ...existingPrf.eval }
      : {};
    evalObj.first = cloneBytes(prfSaltFirst);

    const byCredential = {};
    if (prfCredentialKeys.length) {
      for (let i = 0; i < prfCredentialKeys.length; i += 1) {
        byCredential[prfCredentialKeys[i]] = { first: cloneBytes(prfSaltFirst) };
      }
    }

    if (mode === "EVAL_ONLY") {
      nextPrf.eval = evalObj;
      if (Object.prototype.hasOwnProperty.call(nextPrf, "evalByCredential")) delete nextPrf.evalByCredential;
    } else if (mode === "BY_CREDENTIAL") {
      if (Object.keys(byCredential).length) {
        nextPrf.evalByCredential = byCredential;
        if (Object.prototype.hasOwnProperty.call(nextPrf, "eval")) delete nextPrf.eval;
      } else {
        nextPrf.eval = evalObj;
        if (Object.prototype.hasOwnProperty.call(nextPrf, "evalByCredential")) delete nextPrf.evalByCredential;
      }
    } else {
      // Keep both shapes for compatibility where available.
      nextPrf.eval = evalObj;
      if (Object.keys(byCredential).length) nextPrf.evalByCredential = byCredential;
      else if (Object.prototype.hasOwnProperty.call(nextPrf, "evalByCredential")) delete nextPrf.evalByCredential;
    }
    extensions.prf = nextPrf;

    return {
      ...options,
      challenge,
      allowCredentials,
      extensions,
      userVerification: requireUserVerification ? "required" : (options.userVerification || "preferred")
    };
  };

  const createVaultFromSeed = async ({
    walletAddress,
    seed,
    credentialId,
    rpId = "",
    requireUserVerification = true,
    timeoutMs = 120000,
    prfLabel = PRF_LABEL_DEFAULT,
    hkdfInfo = HKDF_INFO_DEFAULT,
    prfRetry = PRF_RETRY_DEFAULT,
    prfModes = null
  } = {}) => {
    if (!isSupported()) {
      throw makeError("VAULT_UNSUPPORTED", "Browser does not support required seed vault APIs");
    }
    const account = normalizeWalletAddress(walletAddress);
    const seedText = String(seed || "").trim();
    const credential = normalizeCredentialId(credentialId);
    if (!account) throw makeError("VAULT_WALLET_REQUIRED", "Wallet address is required");
    if (!seedText) throw makeError("VAULT_SEED_REQUIRED", "Family seed is required");
    if (!credential) throw makeError("VAULT_CREDENTIAL_REQUIRED", "Credential ID is required");

    const rp = String(rpId || globalObj.location && globalObj.location.hostname || "").trim().toLowerCase();
    const assertionOptionsBase = {
      challenge: randomBytes(32),
      allowCredentials: [{ type: "public-key", id: base64urlToBytes(credential) }],
      rpId: rp || undefined,
      timeout: Number(timeoutMs || 0) > 0 ? Number(timeoutMs) : 120000
    };
    const prfRetryCount = normalizePrfRetryCount(prfRetry);
    const prfAttemptModesAll = ["BY_CREDENTIAL", "EVAL_ONLY", "DUAL"];
    // Callers can pin the attempts (e.g. one EVAL_ONLY try for a passkey on a phone: every try is a QR scan).
    const prfAttemptModes = Array.isArray(prfModes) && prfModes.length
      ? prfModes.filter((m) => prfAttemptModesAll.includes(m))
      : prfAttemptModesAll.slice(0, Math.max(1, Math.min(prfAttemptModesAll.length, prfRetryCount + 1)));

    const seedBytes = textEncoder.encode(seedText);
    let prfBytes = new Uint8Array(0);
    let saltBytes = new Uint8Array(0);
    let ivBytes = new Uint8Array(0);
    let aadBytes = new Uint8Array(0);
    let plaintextBytes = new Uint8Array(0);
    try {
      const credentialAliases = deriveCredentialIdAliases(credential);
      let lastPrfErr = null;
      for (let i = 0; i < prfAttemptModes.length; i += 1) {
        const attemptMode = prfAttemptModes[i];
        const assertionOptions = buildPrfGetOptions(assertionOptionsBase, {
          prfLabel,
          credentialId: credential,
          requireUserVerification,
          prfMode: attemptMode
        });
        const assertion = await globalObj.navigator.credentials.get({ publicKey: assertionOptions });
        try {
          prfBytes = parsePrfFirst(assertion, {
            credentialIds: credentialAliases,
            attemptMode,
            prfRetry: prfRetryCount
          });
          break;
        } catch (err) {
          if (err && err.code === "VAULT_PRF_RESULT_MISSING") {
            lastPrfErr = err;
            if (i < (prfAttemptModes.length - 1)) continue;
          }
          throw err;
        }
      }
      if (!prfBytes.length) {
        throw (lastPrfErr || makeError("VAULT_PRF_RESULT_MISSING", "WebAuthn PRF result is missing for this assertion", {
          seed_vault_helper_build: HELPER_BUILD,
          prf_attempt_mode: "UNKNOWN",
          prf_retry: prfRetryCount
        }));
      }
      saltBytes = randomBytes(32);
      ivBytes = randomBytes(12);
      const credentialHash = await digestHexSha256(base64urlToBytes(credential));
      aadBytes = buildAadBytes({
        wallet_address: account,
        credential_id_hash: credentialHash,
        rp_id: rp,
        vault_strategy: STRATEGY_PRF,
        prf_label: prfLabel,
        hkdf_info: hkdfInfo,
        pin_kdf: "",
        pin_iterations: 0
      });
      const aesKey = await deriveAesKey({ prfBytes, saltBytes, hkdfInfo });
      const cipherRaw = await globalObj.crypto.subtle.encrypt({
        name: "AES-GCM",
        iv: ivBytes,
        additionalData: aadBytes,
        tagLength: 128
      }, aesKey, seedBytes);
      plaintextBytes = new Uint8Array(cipherRaw);

      const record = {
        version: VAULT_VERSION,
        vault_strategy: STRATEGY_PRF,
        wallet_address: account,
        credential_id: credential,
        credential_id_hash: credentialHash,
        rp_id: rp,
        prf_label: String(prfLabel || PRF_LABEL_DEFAULT).trim() || PRF_LABEL_DEFAULT,
        hkdf_info: String(hkdfInfo || HKDF_INFO_DEFAULT).trim() || HKDF_INFO_DEFAULT,
        pin_kdf: "",
        pin_iterations: 0,
        pin_salt_b64u: "",
        salt_b64u: bytesToBase64url(saltBytes),
        iv_b64u: bytesToBase64url(ivBytes),
        ciphertext_b64u: bytesToBase64url(plaintextBytes),
        created_at: nowIso(),
        updated_at: nowIso(),
        last_unlock_at: null,
        migrated_from_manual_seed: false
      };
      await putRecord(record);
      return {
        ok: true,
        wallet_address: account,
        credential_id: credential,
        vault_ready: true,
        vault_strategy: STRATEGY_PRF,
        storage_backend: "indexeddb"
      };
    } finally {
      zeroBytes(seedBytes);
      zeroBytes(prfBytes);
      zeroBytes(saltBytes);
      zeroBytes(ivBytes);
      zeroBytes(aadBytes);
      zeroBytes(plaintextBytes);
    }
  };

  const createPinVaultFromSeed = async ({
    walletAddress,
    seed,
    pin,
    credentialId = "",
    rpId = "",
    pinMinLength = PIN_MIN_LENGTH_DEFAULT,
    pbkdf2Iterations = PIN_PBKDF2_ITERATIONS_DEFAULT
  } = {}) => {
    if (!globalObj.indexedDB || !globalObj.crypto || !globalObj.crypto.subtle) {
      throw makeError("VAULT_UNSUPPORTED", "Browser does not support required seed vault APIs");
    }
    const account = normalizeWalletAddress(walletAddress);
    const seedText = String(seed || "").trim();
    const credential = normalizeCredentialId(credentialId);
    let pinValue = assertPinValue(pin, { minLength: pinMinLength });
    if (!account) throw makeError("VAULT_WALLET_REQUIRED", "Wallet address is required");
    if (!seedText) throw makeError("VAULT_SEED_REQUIRED", "Family seed is required");
    const iterations = normalizePinIterations(pbkdf2Iterations);
    const rp = String(rpId || globalObj.location && globalObj.location.hostname || "").trim().toLowerCase();

    const seedBytes = textEncoder.encode(seedText);
    let saltBytes = new Uint8Array(0);
    let ivBytes = new Uint8Array(0);
    let aadBytes = new Uint8Array(0);
    let plaintextBytes = new Uint8Array(0);
    try {
      saltBytes = randomBytes(PIN_SALT_BYTES);
      ivBytes = randomBytes(12);
      const credentialHash = credential
        ? await digestHexSha256(base64urlToBytes(credential))
        : "";
      aadBytes = buildAadBytes({
        wallet_address: account,
        credential_id_hash: credentialHash,
        rp_id: rp,
        vault_strategy: STRATEGY_PIN,
        prf_label: "",
        hkdf_info: "",
        pin_kdf: PIN_KDF_DEFAULT,
        pin_iterations: iterations
      });
      const aesKey = await deriveAesKeyFromPin({
        pin: pinValue,
        saltBytes,
        iterations
      });
      const cipherRaw = await globalObj.crypto.subtle.encrypt({
        name: "AES-GCM",
        iv: ivBytes,
        additionalData: aadBytes,
        tagLength: 128
      }, aesKey, seedBytes);
      plaintextBytes = new Uint8Array(cipherRaw);

      const record = {
        version: VAULT_VERSION,
        vault_strategy: STRATEGY_PIN,
        wallet_address: account,
        credential_id: credential,
        credential_id_hash: credentialHash,
        rp_id: rp,
        prf_label: "",
        hkdf_info: "",
        pin_kdf: PIN_KDF_DEFAULT,
        pin_iterations: iterations,
        pin_salt_b64u: bytesToBase64url(saltBytes),
        salt_b64u: "",
        iv_b64u: bytesToBase64url(ivBytes),
        ciphertext_b64u: bytesToBase64url(plaintextBytes),
        created_at: nowIso(),
        updated_at: nowIso(),
        last_unlock_at: null,
        migrated_from_manual_seed: false
      };
      await putRecord(record);
      return {
        ok: true,
        wallet_address: account,
        credential_id: credential,
        vault_ready: true,
        vault_strategy: STRATEGY_PIN,
        storage_backend: "indexeddb"
      };
    } finally {
      zeroBytes(seedBytes);
      zeroBytes(saltBytes);
      zeroBytes(ivBytes);
      zeroBytes(aadBytes);
      zeroBytes(plaintextBytes);
      pinValue = "";
    }
  };

  const getVaultMeta = async ({ walletAddress } = {}) => {
    const account = normalizeWalletAddress(walletAddress);
    if (!account) {
      return {
        ok: true,
        found: false,
        vault_ready: false,
        vault_strategy: "UNKNOWN"
      };
    }
    const row = await getRecord(account);
    if (!row || typeof row !== "object") {
      return {
        ok: true,
        found: false,
        vault_ready: false,
        vault_strategy: "UNKNOWN"
      };
    }
    const strategy = normalizeVaultStrategy(
      row.vault_strategy
      || (String(row.pin_salt_b64u || "").trim() ? STRATEGY_PIN : STRATEGY_PRF)
    );
    const cipher = String(row.ciphertext_b64u || "").trim();
    const iv = String(row.iv_b64u || "").trim();
    const prfSalt = String(row.salt_b64u || "").trim();
    const pinSalt = String(row.pin_salt_b64u || "").trim();
    const vaultReady = strategy === STRATEGY_PIN
      ? !!(cipher && iv && pinSalt)
      : !!(cipher && iv && prfSalt);
    return {
      ok: true,
      found: true,
      wallet_address: account,
      vault_ready: vaultReady,
      vault_strategy: strategy,
      credential_id: normalizeCredentialId(row.credential_id),
      rp_id: String(row.rp_id || "").trim().toLowerCase(),
      pin_iterations: Number(row.pin_iterations || 0) || 0,
      pin_kdf: String(row.pin_kdf || "").trim(),
      created_at: row.created_at || null,
      updated_at: row.updated_at || null,
      last_unlock_at: row.last_unlock_at || null
    };
  };

  const hasVaultRecord = async ({ walletAddress } = {}) => {
    const meta = await getVaultMeta({ walletAddress });
    return !!(meta && meta.found && meta.vault_ready);
  };

  const decryptSeedFromAssertion = async ({
    walletAddress,
    assertion,
    credentialId = "",
    rpId = "",
    prfLabel = PRF_LABEL_DEFAULT,
    hkdfInfo = HKDF_INFO_DEFAULT
  } = {}) => {
    if (!isSupported()) {
      throw makeError("VAULT_UNSUPPORTED", "Browser does not support required seed vault APIs");
    }
    const account = normalizeWalletAddress(walletAddress);
    if (!account) throw makeError("VAULT_WALLET_REQUIRED", "Wallet address is required");
    const row = await getRecord(account);
    if (!row || typeof row !== "object") {
      throw makeError("VAULT_NOT_FOUND", "Seed vault record not found for this wallet");
    }
    const rowStrategy = normalizeVaultStrategy(
      row.vault_strategy
      || (String(row.pin_salt_b64u || "").trim() ? STRATEGY_PIN : STRATEGY_PRF)
    );
    if (rowStrategy !== STRATEGY_PRF) {
      throw makeError("VAULT_STRATEGY_MISMATCH", "Stored vault strategy requires PIN unlock, not PRF assertion", {
        vault_strategy: rowStrategy
      });
    }

    const recordCredential = normalizeCredentialId(row.credential_id);
    const requestedCredential = normalizeCredentialId(credentialId);
    if (recordCredential && requestedCredential && recordCredential !== requestedCredential) {
      throw makeError("VAULT_CREDENTIAL_MISMATCH", "Passkey credential does not match stored seed vault");
    }

    let prfBytes = new Uint8Array(0);
    let saltBytes = new Uint8Array(0);
    let ivBytes = new Uint8Array(0);
    let aadBytes = new Uint8Array(0);
    let cipherBytes = new Uint8Array(0);
    let plainBytes = new Uint8Array(0);
    try {
      prfBytes = parsePrfFirst(assertion, {
        credentialIds: deriveCredentialIdAliases(recordCredential || requestedCredential),
        attemptMode: "ASSERTION_PAYLOAD"
      });
      saltBytes = base64urlToBytes(row.salt_b64u);
      ivBytes = base64urlToBytes(row.iv_b64u);
      cipherBytes = base64urlToBytes(row.ciphertext_b64u);
      if (!saltBytes.length || !ivBytes.length || !cipherBytes.length) {
        throw makeError("VAULT_RECORD_INVALID", "Seed vault record is incomplete");
      }
      const effectiveCredential = recordCredential || requestedCredential;
      const effectiveRpId = String(row.rp_id || rpId || "").trim().toLowerCase();
      const credentialHash = String(row.credential_id_hash || "").trim().toLowerCase()
        || await digestHexSha256(base64urlToBytes(effectiveCredential));
      aadBytes = buildAadBytes({
        wallet_address: account,
        credential_id_hash: credentialHash,
        rp_id: effectiveRpId,
        vault_strategy: STRATEGY_PRF,
        prf_label: String(row.prf_label || prfLabel || PRF_LABEL_DEFAULT).trim() || PRF_LABEL_DEFAULT,
        hkdf_info: String(row.hkdf_info || hkdfInfo || HKDF_INFO_DEFAULT).trim() || HKDF_INFO_DEFAULT,
        pin_kdf: "",
        pin_iterations: 0
      });
      const aesKey = await deriveAesKey({
        prfBytes,
        saltBytes,
        hkdfInfo: String(row.hkdf_info || hkdfInfo || HKDF_INFO_DEFAULT).trim() || HKDF_INFO_DEFAULT
      });
      const plainRaw = await globalObj.crypto.subtle.decrypt({
        name: "AES-GCM",
        iv: ivBytes,
        additionalData: aadBytes,
        tagLength: 128
      }, aesKey, cipherBytes);
      plainBytes = new Uint8Array(plainRaw);
      const seed = textDecoder.decode(plainBytes).trim();
      if (!seed) {
        throw makeError("VAULT_DECRYPT_EMPTY", "Seed vault decrypt returned empty seed");
      }
      row.last_unlock_at = nowIso();
      row.updated_at = nowIso();
      await putRecord(row);
      return {
        ok: true,
        seed,
        wallet_address: account,
        credential_id: effectiveCredential,
        vault_ready: true,
        vault_strategy: STRATEGY_PRF
      };
    } catch (err) {
      if (err && err.code) throw err;
      throw makeError("VAULT_DECRYPT_FAILED", err && err.message ? err.message : "Seed vault decrypt failed");
    } finally {
      zeroBytes(prfBytes);
      zeroBytes(saltBytes);
      zeroBytes(ivBytes);
      zeroBytes(aadBytes);
      zeroBytes(cipherBytes);
      zeroBytes(plainBytes);
    }
  };

  const decryptSeedWithPin = async ({
    walletAddress,
    pin,
    credentialId = "",
    rpId = "",
    pinMinLength = PIN_MIN_LENGTH_DEFAULT
  } = {}) => {
    if (!globalObj.indexedDB || !globalObj.crypto || !globalObj.crypto.subtle) {
      throw makeError("VAULT_UNSUPPORTED", "Browser does not support required seed vault APIs");
    }
    const account = normalizeWalletAddress(walletAddress);
    if (!account) throw makeError("VAULT_WALLET_REQUIRED", "Wallet address is required");
    const row = await getRecord(account);
    if (!row || typeof row !== "object") {
      throw makeError("VAULT_NOT_FOUND", "Seed vault record not found for this wallet");
    }
    const rowStrategy = normalizeVaultStrategy(
      row.vault_strategy
      || (String(row.pin_salt_b64u || "").trim() ? STRATEGY_PIN : STRATEGY_PRF)
    );
    if (rowStrategy !== STRATEGY_PIN) {
      throw makeError("VAULT_STRATEGY_MISMATCH", "Stored vault strategy requires PRF assertion, not PIN unlock", {
        vault_strategy: rowStrategy
      });
    }

    const recordCredential = normalizeCredentialId(row.credential_id);
    const requestedCredential = normalizeCredentialId(credentialId);
    if (recordCredential && requestedCredential && recordCredential !== requestedCredential) {
      throw makeError("VAULT_CREDENTIAL_MISMATCH", "Passkey credential does not match stored seed vault");
    }
    const minLength = normalizePinMinLength(pinMinLength);
    let pinValue = assertPinValue(pin, { minLength });

    let saltBytes = new Uint8Array(0);
    let ivBytes = new Uint8Array(0);
    let aadBytes = new Uint8Array(0);
    let cipherBytes = new Uint8Array(0);
    let plainBytes = new Uint8Array(0);
    try {
      saltBytes = base64urlToBytes(row.pin_salt_b64u);
      ivBytes = base64urlToBytes(row.iv_b64u);
      cipherBytes = base64urlToBytes(row.ciphertext_b64u);
      if (!saltBytes.length || !ivBytes.length || !cipherBytes.length) {
        throw makeError("VAULT_RECORD_INVALID", "PIN vault record is incomplete");
      }
      const effectiveCredential = recordCredential || requestedCredential;
      const effectiveRpId = String(row.rp_id || rpId || "").trim().toLowerCase();
      const credentialHash = String(row.credential_id_hash || "").trim().toLowerCase()
        || (effectiveCredential ? await digestHexSha256(base64urlToBytes(effectiveCredential)) : "");
      const iterations = normalizePinIterations(row.pin_iterations || PIN_PBKDF2_ITERATIONS_DEFAULT);
      aadBytes = buildAadBytes({
        wallet_address: account,
        credential_id_hash: credentialHash,
        rp_id: effectiveRpId,
        vault_strategy: STRATEGY_PIN,
        prf_label: "",
        hkdf_info: "",
        pin_kdf: String(row.pin_kdf || PIN_KDF_DEFAULT).trim() || PIN_KDF_DEFAULT,
        pin_iterations: iterations
      });
      const aesKey = await deriveAesKeyFromPin({
        pin: pinValue,
        saltBytes,
        iterations
      });
      const plainRaw = await globalObj.crypto.subtle.decrypt({
        name: "AES-GCM",
        iv: ivBytes,
        additionalData: aadBytes,
        tagLength: 128
      }, aesKey, cipherBytes);
      plainBytes = new Uint8Array(plainRaw);
      const seed = textDecoder.decode(plainBytes).trim();
      if (!seed) {
        throw makeError("VAULT_DECRYPT_EMPTY", "Seed vault decrypt returned empty seed");
      }
      row.last_unlock_at = nowIso();
      row.updated_at = nowIso();
      await putRecord(row);
      return {
        ok: true,
        seed,
        wallet_address: account,
        credential_id: effectiveCredential,
        vault_ready: true,
        vault_strategy: STRATEGY_PIN
      };
    } catch (err) {
      if (err && err.code) throw err;
      throw makeError("VAULT_PIN_INVALID", err && err.message ? err.message : "PIN unlock failed");
    } finally {
      zeroBytes(saltBytes);
      zeroBytes(ivBytes);
      zeroBytes(aadBytes);
      zeroBytes(cipherBytes);
      zeroBytes(plainBytes);
      pinValue = "";
    }
  };

  // Domain move (DM-102): the encrypted rows go from the old site to the new one exactly as stored. The seed is never
  // decrypted for this; each row stays bound to its passkey or PIN and to its rp_id.
  const listRecords = () => withStore("readonly", (store, tx, finish) => {
    const req = store.getAll();
    req.onerror = () => finish(makeError("VAULT_STORAGE_READ_FAILED", req.error && req.error.message ? req.error.message : "Failed to read vault records"));
    req.onsuccess = () => {
      finish(null, Array.isArray(req.result) ? req.result : []);
      try { tx.abort(); } catch {}
    };
  });

  const B64U_RE = /^[A-Za-z0-9_-]*$/;
  const ADDRESS_RE = /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/;
  const HOST_RE = /^[a-z0-9.-]{1,253}$/;
  const ISO_RE = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;
  const b64uField = (v, max) => { const s = String(v ?? ""); return s.length <= max && B64U_RE.test(s) ? s : null; };
  const textField = (v, max) => { const s = String(v ?? ""); return s.length <= max && !/[\u0000-\u001f]/.test(s) ? s : null; };

  /** A clean copy of a vault row with known fields only, or null when anything is off. */
  const cleanVaultRecord = (row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    const strategy = normalizeVaultStrategy(row.vault_strategy);
    if (strategy !== STRATEGY_PRF && strategy !== STRATEGY_PIN) return null;
    const out = {
      version: row.version === VAULT_VERSION ? VAULT_VERSION : null,
      vault_strategy: strategy,
      wallet_address: ADDRESS_RE.test(String(row.wallet_address || "")) ? String(row.wallet_address) : null,
      credential_id: b64uField(row.credential_id, 1400),
      credential_id_hash: /^[a-f0-9]{0,64}$/.test(String(row.credential_id_hash || "")) ? String(row.credential_id_hash || "") : null,
      rp_id: HOST_RE.test(String(row.rp_id || "")) ? String(row.rp_id) : null,
      prf_label: textField(row.prf_label, 120),
      hkdf_info: textField(row.hkdf_info, 120),
      pin_kdf: textField(row.pin_kdf, 40),
      pin_iterations: Number.isInteger(row.pin_iterations) && row.pin_iterations >= 0 && row.pin_iterations <= 10_000_000 ? row.pin_iterations : null,
      pin_salt_b64u: b64uField(row.pin_salt_b64u, 200),
      salt_b64u: b64uField(row.salt_b64u, 200),
      iv_b64u: b64uField(row.iv_b64u, 200),
      ciphertext_b64u: b64uField(row.ciphertext_b64u, 1000),
      created_at: ISO_RE.test(String(row.created_at || "")) ? row.created_at : nowIso(),
      updated_at: nowIso(),
      last_unlock_at: null,
      migrated_from_manual_seed: row.migrated_from_manual_seed === true
    };
    if (Object.entries(out).some(([k, v]) => v === null && k !== "last_unlock_at")) return null;
    if (!out.iv_b64u || !out.ciphertext_b64u) return null;
    if (strategy === STRATEGY_PRF ? !out.salt_b64u : !out.pin_salt_b64u) return null;
    return out;
  };

  /** Every encrypted row on this device (for the move to the new address). */
  const exportVaultRecords = async () => (await listRecords()).map(cleanVaultRecord).filter(Boolean);

  /** Stores a moved row. Never replaces a wallet that is already here. Returns { ok, imported, reason }. */
  const importVaultRecord = async (row) => {
    const clean = cleanVaultRecord(row);
    if (!clean) return { ok: false, imported: false, reason: "invalid" };
    if (await getRecord(clean.wallet_address)) return { ok: true, imported: false, reason: "exists", wallet_address: clean.wallet_address };
    await putRecord(clean);
    return { ok: true, imported: true, wallet_address: clean.wallet_address };
  };

  const removeVault = async ({ walletAddress } = {}) => {
    const account = normalizeWalletAddress(walletAddress);
    if (!account) return { ok: true, removed: false };
    await deleteRecord(account);
    return { ok: true, removed: true };
  };

  globalObj.XRPLToolsSeedVault = {
    HELPER_BUILD,
    DB_NAME,
    STORE_NAME,
    VAULT_VERSION,
    PRF_LABEL_DEFAULT,
    HKDF_INFO_DEFAULT,
    STRATEGY_PRF,
    STRATEGY_PIN,
    PIN_MIN_LENGTH_DEFAULT,
    PIN_PBKDF2_ITERATIONS_DEFAULT,
    PIN_KDF_DEFAULT,
    normalizeVaultStrategy,
    detectClientProfile,
    buildVaultStrategyPlan,
    isSupported,
    buildPrfGetOptions,
    getVaultMeta,
    hasVaultRecord,
    createVaultFromSeed,
    createPinVaultFromSeed,
    decryptSeedFromAssertion,
    decryptSeedWithPin,
    exportVaultRecords,
    importVaultRecord,
    cleanVaultRecord,
    removeVault
  };
})(typeof window !== "undefined" ? window : globalThis);
