// Admin panel setting definitions.
// Resolution at runtime: DB value (admin panel) -> env fallback -> default.

export const GROUPS = Object.freeze([
  { id: "xrpl", title: "XRPL node", description: "The XRPL node the stack reads from and submits to." },
  { id: "general", title: "General", description: "Name and branding shown to users and in wallet apps." },
  { id: "connect", title: "Connect", description: "Login sessions." },
  { id: "xaman", title: "Xaman", description: "Login with Xaman (SignIn payload). Keys from the Xaman developer console." },
  { id: "walletconnect", title: "WalletConnect", description: "Login with WalletConnect v2. Project ID from the Reown dashboard." },
  { id: "webauthn", title: "Passkey", description: "Passkey registration and passkey login." },
  { id: "vault", title: "Passkey wallet", description: "Wallet created in the browser; seed encrypted on the device and unlocked with the passkey." },
  { id: "payments", title: "Send and receive", description: "XRP payments from the Wallet page. Every payment is signed in the user's own wallet; this server never holds keys." },
  { id: "support", title: "Support and legal", description: "The /support form and the operator details shown on the Terms of Service and Privacy Policy pages." },
  { id: "updates", title: "Updates", description: "New releases come from the registry hub, signed with its key. The server installs them; this app only asks for it." },
  { id: "modules", title: "Modules", description: "Where the list of available modules comes from. The list is signed by the hub and checked here." }
]);

const T = {
  string: "string",
  secret: "secret",
  bool: "bool",
  int: "int",
  url: "url",
  wsUrl: "wsUrl",
  enum: "enum",
  urlList: "urlList"
};
export const TYPES = T;

export const DEFINITIONS = Object.freeze([
  // XRPL
  { key: "xrpl.node_primary", group: "xrpl", type: T.wsUrl, label: "Primary node", env: "XRPL_NODE_PRIMARY", default: "wss://s2.ripple.com", required: true, help: "WebSocket URL (wss://). Use Test before you switch." },
  { key: "xrpl.node_fallback", group: "xrpl", type: T.wsUrl, label: "Fallback node", env: "XRPL_NODE_FALLBACK", default: "wss://s1.ripple.com", help: "Used when the primary node is unreachable. Leave empty to disable." },
  { key: "xrpl.network", group: "xrpl", type: T.enum, label: "Network", env: "XRPL_NETWORK", default: "mainnet", options: ["mainnet", "testnet", "devnet"], help: "Used for WalletConnect chain ids and wallet UX." },
  { key: "xrpl.connect_timeout_ms", group: "xrpl", type: T.int, label: "Connect timeout (ms)", env: "XRPL_CONNECT_TIMEOUT_MS", default: 8000, min: 1000, max: 60000 },

  // General
  { key: "app.name", group: "general", type: T.string, label: "App name", env: "APP_NAME", default: "XRPL TOOLS", maxLength: 64 },
  { key: "app.description", group: "general", type: T.string, label: "Description", env: "APP_DESCRIPTION", default: "Professional XRPL tool stack for the XRP community", maxLength: 160 },
  { key: "app.icon_url", group: "general", type: T.url, label: "Icon URL", env: "APP_ICON_URL", default: "", help: "Absolute https URL. Empty: PUBLIC_URL + /assets/logo/logo.png. Wallet apps only show icons that are publicly reachable." },
  { key: "app.maintenance_mode", group: "general", type: T.bool, label: "Maintenance mode", env: "APP_MAINTENANCE_MODE", default: false, help: "Blocks new logins for everyone except admins." },

  // Connect
  { key: "connect.enabled", group: "connect", type: T.bool, label: "Connect enabled", env: "CONNECT_ENABLED", default: true },
  { key: "session.ttl_days", group: "connect", type: T.int, label: "Session lifetime (days)", env: "SESSION_TTL_DAYS", default: 7, min: 1, max: 90, help: "Sliding expiry: every visit extends the session." },

  // Xaman
  { key: "xaman.enabled", group: "xaman", type: T.bool, label: "Xaman enabled", env: "XAMAN_ENABLED", default: true },
  { key: "xaman.api_key", group: "xaman", type: T.string, label: "API key", env: "XAMAN_API_KEY", default: "", maxLength: 128 },
  { key: "xaman.api_secret", group: "xaman", type: T.secret, label: "API secret", env: "XAMAN_API_SECRET", default: "" },

  // WalletConnect
  { key: "wc.enabled", group: "walletconnect", type: T.bool, label: "WalletConnect enabled", env: "WALLETCONNECT_ENABLED", default: true },
  { key: "wc.project_id", group: "walletconnect", type: T.secret, label: "Project ID", env: "WALLETCONNECT_PROJECT_ID", default: "" },
  { key: "wc.name", group: "walletconnect", type: T.string, label: "Name shown in wallet", env: "WALLETCONNECT_NAME", default: "", maxLength: 64, help: "Empty: app name." },
  { key: "wc.description", group: "walletconnect", type: T.string, label: "Description shown in wallet", env: "WALLETCONNECT_DESCRIPTION", default: "", maxLength: 160, help: "Empty: app description." },
  { key: "wc.url", group: "walletconnect", type: T.url, label: "dApp URL", env: "WALLETCONNECT_URL", default: "", help: "Empty: PUBLIC_URL." },
  { key: "wc.chain_id", group: "walletconnect", type: T.enum, label: "Requested chain", env: "WALLETCONNECT_CHAIN_ID", default: "auto", options: ["auto", "xrpl:0", "xrpl:1", "xrpl:2"], help: "auto: from network (mainnet xrpl:0, testnet xrpl:1, devnet xrpl:2). Requested as optional; the wallet's XRPL account is accepted." },
  { key: "wc.icon_urls", group: "walletconnect", type: T.urlList, label: "Icon URLs", env: "WALLETCONNECT_ICON_URLS", default: "", help: "Comma-separated absolute URLs. Empty: app icon." },

  // Support and legal
  { key: "support.enabled", group: "support", type: T.bool, label: "Support form enabled", env: "SUPPORT_ENABLED", default: true, help: "Messages arrive in Admin -> Messages (bell icon)." },
  { key: "support.max_per_hour", group: "support", type: T.int, label: "Max messages / hour per visitor", env: "SUPPORT_MAX_PER_HOUR", default: 5, min: 1, max: 100 },
  { key: "legal.operator", group: "support", type: T.string, label: "Operator", env: "LEGAL_OPERATOR", default: "", maxLength: 160, help: "Person or company that runs this site, as named in the Terms and the Privacy Policy. Empty: app name." },
  { key: "legal.address", group: "support", type: T.string, label: "Operator address", env: "LEGAL_ADDRESS", default: "", maxLength: 240, help: "Postal address, if the law of your country requires one. Empty: not shown." },
  { key: "legal.contact_email", group: "support", type: T.string, label: "Contact email", env: "LEGAL_CONTACT_EMAIL", default: "", maxLength: 254, help: "Shown on the legal pages. Empty: the support form is the contact." },
  { key: "legal.governing_law", group: "support", type: T.string, label: "Governing law", env: "LEGAL_GOVERNING_LAW", default: "", maxLength: 120, help: "For example: the laws of Germany. Empty: the law of the operator's place of business." },
  { key: "legal.updated", group: "support", type: T.string, label: "Last updated", env: "LEGAL_UPDATED", default: "", maxLength: 40, help: "Date shown on both legal pages. Empty: the release date of this version." },

  // Passkey (WebAuthn)
  { key: "webauthn.enabled", group: "webauthn", type: T.bool, label: "Passkey enabled", env: "WEBAUTHN_ENABLED", default: true },
  { key: "webauthn.onboarding_only", group: "webauthn", type: T.bool, label: "Registration during onboarding only", env: "WEBAUTHN_ONBOARDING_ONLY", default: false, help: "Off: users connected with Xaman/WalletConnect can add a passkey for passkey login." },
  { key: "webauthn.rp_id", group: "webauthn", type: T.string, label: "RP ID", env: "WEBAUTHN_RP_ID", default: "", maxLength: 253, help: "Empty: host of PUBLIC_URL. Changing it invalidates existing passkeys." },
  { key: "webauthn.rp_name", group: "webauthn", type: T.string, label: "RP name", env: "WEBAUTHN_RP_NAME", default: "", maxLength: 64, help: "Empty: app name." },
  { key: "webauthn.expected_origin", group: "webauthn", type: T.url, label: "Expected origin", env: "WEBAUTHN_EXPECTED_ORIGIN", default: "", help: "Empty: origin of PUBLIC_URL." },
  { key: "webauthn.require_uv", group: "webauthn", type: T.bool, label: "Require user verification", env: "WEBAUTHN_REQUIRE_USER_VERIFICATION", default: true },
  { key: "webauthn.challenge_ttl_sec", group: "webauthn", type: T.int, label: "Challenge TTL (s)", env: "WEBAUTHN_CHALLENGE_TTL_SEC", default: 300, min: 30, max: 3600 },
  { key: "webauthn.assertion_timeout_ms", group: "webauthn", type: T.int, label: "Ceremony timeout (ms)", env: "WEBAUTHN_ASSERTION_TIMEOUT_MS", default: 120000, min: 10000, max: 600000 },
  { key: "webauthn.max_assertions_per_min", group: "webauthn", type: T.int, label: "Max assertions / minute", env: "WEBAUTHN_MAX_ASSERTIONS_PER_MINUTE", default: 12, min: 1, max: 600 },
  { key: "webauthn.max_sign_attempts_per_min", group: "webauthn", type: T.int, label: "Max sign attempts / minute", env: "WEBAUTHN_MAX_SIGN_ATTEMPTS_PER_MINUTE", default: 12, min: 1, max: 600 },
  { key: "webauthn.max_registrations_per_day", group: "webauthn", type: T.int, label: "Max registrations / day", env: "WEBAUTHN_MAX_REGISTRATIONS_PER_DAY", default: 5, min: 1, max: 100 },

  // Passkey wallet (device vault)
  { key: "vault.enabled", group: "vault", type: T.bool, label: "Passkey wallet enabled", env: "WEBAUTHN_DEVICE_VAULT_ENABLED", default: true, help: "Shows 'Create wallet with passkey'." },
  { key: "vault.require_prf", group: "vault", type: T.bool, label: "Require PRF", env: "WEBAUTHN_DEVICE_VAULT_REQUIRE_PRF", default: true, help: "When the device has no PRF and the PIN vault is on, the PIN vault is used." },
  { key: "vault.require_uv", group: "vault", type: T.bool, label: "Require user verification for unlock", env: "WEBAUTHN_DEVICE_VAULT_REQUIRE_UV", default: true },
  { key: "vault.prf_retry", group: "vault", type: T.int, label: "PRF retries", env: "WEBAUTHN_PRF_RETRY", default: 2, min: 0, max: 2 },
  { key: "vault.pin_enabled", group: "vault", type: T.bool, label: "PIN vault fallback", env: "WEBAUTHN_PIN_VAULT_ENABLED", default: true },
  { key: "vault.pin_min_length", group: "vault", type: T.int, label: "PIN minimum length", env: "WEBAUTHN_PIN_VAULT_MIN_LENGTH", default: 6, min: 4, max: 32 },
  { key: "vault.pin_pbkdf2_iterations", group: "vault", type: T.int, label: "PIN PBKDF2 iterations", env: "WEBAUTHN_PIN_VAULT_PBKDF2_ITERATIONS", default: 310000, min: 100000, max: 5000000 },
  { key: "vault.pin_max_attempts", group: "vault", type: T.int, label: "PIN max attempts", env: "WEBAUTHN_PIN_VAULT_MAX_ATTEMPTS", default: 5, min: 1, max: 20 },
  // Send and receive (Sprint 3)
  { key: "payments.send_enabled", group: "payments", type: T.bool, label: "Sending enabled", env: "PAYMENTS_SEND_ENABLED", default: true, help: "Off: the Wallet page shows balance, Receive and history only. Maintenance mode also pauses sending (admins excepted)." },
  { key: "payments.max_xrp", group: "payments", type: T.int, label: "Maximum per payment (XRP)", env: "PAYMENTS_MAX_XRP", default: 100000, min: 1, max: 100000, help: "Upper limit for one payment. 100000 is the hard ceiling of this release." },
  { key: "payments.max_per_hour", group: "payments", type: T.int, label: "Payments per user and hour", env: "PAYMENTS_MAX_PER_HOUR", default: 30, min: 1, max: 1000, help: "Started payments (signed or not) per wallet and hour." },
  // Updates (Sprint 3, R-4xx)
  { key: "updates.auto", group: "updates", type: T.enum, label: "Install automatically", env: "UPDATES_AUTO", default: "security", options: ["off", "security", "all"], help: "security: security fixes install by themselves, other releases wait for your click. all: every release in your channel. off: only by hand." },
  { key: "updates.window_start_utc", group: "updates", type: T.int, label: "Update window starts (hour, UTC)", env: "UPDATES_WINDOW_START_UTC", default: 3, min: 0, max: 23, help: "Automatic updates start only in the 3 hours from this hour. Updates by button start right away." },
  { key: "updates.channel", group: "updates", type: T.enum, label: "Channel", env: "UPDATES_CHANNEL", default: "stable", options: ["stable", "beta"], help: "beta also offers release candidates. For test installs only." },
  // Module registry (Sprint 2)
  { key: "registry.url", group: "modules", type: T.url, label: "Registry URL", env: "REGISTRY_URL", default: "https://hub.xrpl.army/api/v1/registry/modules", required: true, help: "Hub that publishes the signed module list." },
  { key: "registry.public_key", group: "modules", type: T.string, label: "Registry public key", env: "REGISTRY_PUBLIC_KEY", default: "", maxLength: 64, pattern: /^[A-Za-z0-9+/]{43}=$/, patternHelp: "a base64 Ed25519 public key (44 characters)", help: "Empty: the hub keys built into this release. Set it only to trust another hub." },
  { key: "vault.allow_manual_seed_prompt", group: "vault", type: T.bool, label: "Allow manual seed prompt", env: "WEBAUTHN_ALLOW_MANUAL_SEED_PROMPT", default: false, help: "Lets the browser ask for the seed when the vault can't be unlocked. Keep off." }
]);

export const BY_KEY = new Map(DEFINITIONS.map((d) => [d.key, d]));

export function definitionsForGroup(groupId) {
  return DEFINITIONS.filter((d) => d.group === groupId);
}

function isAbsUrl(value, protocols) {
  try {
    const u = new URL(value);
    return protocols.includes(u.protocol);
  } catch {
    return false;
  }
}

// Parse raw (string from form or env) into a typed value. Throws Error with a user-readable message.
export function parseValue(def, raw) {
  const v = raw === undefined || raw === null ? "" : raw;
  switch (def.type) {
    case T.bool: {
      if (typeof v === "boolean") return v;
      const s = String(v).trim().toLowerCase();
      if (["1", "true", "on", "yes"].includes(s)) return true;
      if (["0", "false", "off", "no", ""].includes(s)) return false;
      throw new Error("must be true or false");
    }
    case T.int: {
      const s = String(v).trim();
      if (!/^-?\d+$/.test(s)) throw new Error("must be a whole number");
      const n = Number(s);
      if (def.min !== undefined && n < def.min) throw new Error(`must be at least ${def.min}`);
      if (def.max !== undefined && n > def.max) throw new Error(`must be at most ${def.max}`);
      return n;
    }
    case T.enum: {
      const s = String(v).trim();
      if (!def.options.includes(s)) throw new Error(`must be one of: ${def.options.join(", ")}`);
      return s;
    }
    case T.wsUrl: {
      const s = String(v).trim();
      if (!s) {
        if (def.required) throw new Error("is required");
        return "";
      }
      if (!isAbsUrl(s, ["wss:", "ws:"])) throw new Error("must be a ws:// or wss:// URL");
      return s;
    }
    case T.url: {
      const s = String(v).trim().replace(/\/+$/, "");
      if (!s) {
        if (def.required) throw new Error("is required");
        return "";
      }
      if (!isAbsUrl(s, ["https:", "http:"])) throw new Error("must be an absolute http(s) URL");
      return s;
    }
    case T.urlList: {
      const parts = String(v).split(/[\s,;]+/).map((p) => p.trim()).filter(Boolean);
      for (const p of parts) if (!isAbsUrl(p, ["https:", "http:"])) throw new Error(`"${p}" is not an absolute http(s) URL`);
      return parts.join(",");
    }
    case T.secret:
    case T.string:
    default: {
      const s = String(v).trim();
      if (def.maxLength && s.length > def.maxLength) throw new Error(`must be at most ${def.maxLength} characters`);
      if (/[\u0000-\u001f]/.test(s)) throw new Error("must not contain control characters");
      if (s && def.pattern && !def.pattern.test(s)) throw new Error(`must be ${def.patternHelp || "in the expected format"}`);
      return s;
    }
  }
}
