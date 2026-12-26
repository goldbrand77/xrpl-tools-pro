// Admin panel setting definitions. `help` is the hint under a field, `more` an optional link to the explanation: [text, address].
// Resolution at runtime: DB value (admin panel) -> env fallback -> default.

export const GROUPS = Object.freeze([
  { id: "xrpl", title: "XRPL node", description: "The connection to the XRP Ledger.", help: "/help/settings#xrpl-node" },
  { id: "general", title: "General", description: "Name and description of your site.", help: "/help/settings#general" },
  { id: "connect", title: "Connect", description: "Rules for every login.", help: "/help/settings#connect" },
  { id: "xaman", title: "Xaman", description: "You get the keys in the Xaman developer console (apps.xumm.dev).", help: "/help/settings#xaman" },
  { id: "walletconnect", title: "WalletConnect", description: "You get the project ID at dashboard.reown.com.", help: "/help/settings#walletconnect" },
  { id: "webauthn", title: "Passkey", description: "Login with fingerprint, face or device PIN.", help: "/help/settings#passkey" },
  { id: "vault", title: "Passkey wallet", description: "Wallets that people create in their browser. The secret key stays on their device.", help: "/help/settings#passkey-wallet" },
  { id: "social", title: "Social login", description: "People join with X or Google. Their new wallet is created in their browser and secured with a passkey.", help: "/help/settings#social-login" },
  { id: "payments", title: "Send and receive", description: "XRP payments under My Account. People sign them in their own wallet.", help: "/help/settings#send-and-receive" },
  { id: "swap", title: "Swap", description: "Swap XRP and RLUSD under My Account, on the exchange of the XRP Ledger. People sign in their own wallet.", help: "/help/settings#swap" },
  { id: "seo", title: "Search engines", description: "Public pages for every token and pool, sitemaps and robots.txt.", help: "/help/settings#search-engines" },
  { id: "support", title: "Support", description: "The form where visitors write to you.", help: "/help/settings#support" },
  { id: "legal", title: "Legal pages", description: "Your answers fill the legal pages. The texts are templates, not legal advice.", help: "/help/legal-pages" },
  { id: "agent", title: "Coding agent", module: "coding-agent", description: "Claude Code or Codex builds your pages. Choose the agent and connect it.", help: "/help/coding-agent" },
  { id: "updates", title: "Automatic updates", description: "How new releases get onto your server.", help: "/help/updates-and-backups" },
  { id: "modules", title: "Module hub", description: "Where the list of available modules comes from.", help: "/help/settings#module-hub" }
]);

const T = {
  string: "string",
  secret: "secret",
  bool: "bool",
  int: "int",
  decimal: "decimal", // a number with at most `decimals` places; the form's arrows move by `step`
  url: "url",
  wsUrl: "wsUrl",
  enum: "enum",
  urlList: "urlList",
  text: "text" // several lines of plain text
};
export const TYPES = T;

export const DEFINITIONS = Object.freeze([
  // XRPL
  { key: "xrpl.node_primary", group: "xrpl", type: T.wsUrl, label: "Primary node", env: "XRPL_NODE_PRIMARY", default: "wss://s2.ripple.com", required: true, help: "Address of the XRPL node, starting with wss://. Test it before you save." },
  { key: "xrpl.node_fallback", group: "xrpl", type: T.wsUrl, label: "Fallback node", env: "XRPL_NODE_FALLBACK", default: "wss://s1.ripple.com", help: "Used when the primary node can't be reached. Leave empty for none." },
  { key: "xrpl.network", group: "xrpl", type: T.enum, label: "Network", env: "XRPL_NETWORK", default: "mainnet", options: ["mainnet", "testnet", "devnet"], help: "mainnet is the real network. Switching changes the ledger for everyone.", more: ["What changes?", "/help/settings#xrpl-node"] },
  { key: "xrpl.connect_timeout_ms", group: "xrpl", type: T.int, label: "Connection timeout (ms)", env: "XRPL_CONNECT_TIMEOUT_MS", default: 8000, min: 1000, max: 60000, advanced: true },

  // General
  { key: "app.name", group: "general", type: T.string, label: "Site name", env: "APP_NAME", default: "XRPL TOOLS", maxLength: 64 },
  { key: "app.description", group: "general", type: T.string, label: "Description", env: "APP_DESCRIPTION", default: "Professional XRPL tool stack for the XRP community", maxLength: 160 },
  { key: "app.icon_url", group: "general", type: T.url, label: "Icon for wallet apps", env: "APP_ICON_URL", default: "", help: "Public https address of an image. Empty: the standard logo." },
  { key: "price.show", group: "general", type: T.bool, label: "Show the XRP price", env: "PRICE_SHOW", default: true, help: "On Home, My Account and the admin overview. Price in RLUSD, from the XRP Ledger." },
  { key: "app.home", group: "general", type: T.enum, label: "Home page", env: "APP_HOME", default: "universe", options: ["universe", "classic"], labels: { universe: "AMM universe (live map of the XRPL AMM pools)", classic: "Classic (name, description and modules)" }, help: "The AMM universe reads its data from the module hub. A published Website Builder home page comes first." },
  { key: "seo.public_pages", group: "seo", type: T.bool, label: "Token and pool pages", env: "SEO_PUBLIC_PAGES", default: false, help: "A public page for every token and pool of the AMM universe (/tokens, /token/…, /pools), listed in the sitemap. Leave it off unless this site should be found for token searches: many sites with the same pages compete with each other.", more: ["How it works", "/help/settings#search-engines"] },
  { key: "seo.news_url", group: "seo", type: T.url, label: "News site", env: "SEO_NEWS_URL", default: "", help: "Public https address of a news site about the XRP Ledger market that belongs to you. Token pages link to it. Empty: no link." },
  { key: "seo.min_xrp", group: "seo", type: T.int, label: "Indexed from (XRP)", env: "SEO_MIN_XRP", default: 1000, min: 100, max: 1000000, help: "Only pools with at least this much XRP and without high risk are shown to search engines. Smaller pools still have a page, marked noindex." },
  { key: "app.maintenance_mode", group: "general", type: T.bool, label: "Maintenance mode", env: "APP_MAINTENANCE_MODE", default: false, help: "New logins and sending pause for everyone except admins." },

  // Connect
  { key: "connect.enabled", group: "connect", type: T.bool, label: "Login allowed", env: "CONNECT_ENABLED", default: true },
  { key: "session.ttl_days", group: "connect", type: T.int, label: "Stay logged in (days)", env: "SESSION_TTL_DAYS", default: 7, min: 1, max: 90, help: "Every visit starts the time again." },

  // Xaman
  { key: "xaman.enabled", group: "xaman", type: T.bool, label: "Login with Xaman", env: "XAMAN_ENABLED", default: true },
  { key: "xaman.api_key", group: "xaman", type: T.string, label: "API key", env: "XAMAN_API_KEY", default: "", maxLength: 128, more: ["Where do I get it?", "/help/settings#xaman"] },
  { key: "xaman.api_secret", group: "xaman", type: T.secret, label: "API secret", env: "XAMAN_API_SECRET", default: "", more: ["Where do I get it?", "/help/settings#xaman"] },

  // WalletConnect
  { key: "wc.enabled", group: "walletconnect", type: T.bool, label: "Login with WalletConnect", env: "WALLETCONNECT_ENABLED", default: true },
  { key: "wc.project_id", group: "walletconnect", type: T.secret, label: "Project ID", env: "WALLETCONNECT_PROJECT_ID", default: "", more: ["Where do I get it?", "/help/settings#walletconnect"] },
  { key: "wc.name", group: "walletconnect", type: T.string, label: "Name shown in the wallet", env: "WALLETCONNECT_NAME", default: "", maxLength: 64, help: "Empty: site name." },
  { key: "wc.description", group: "walletconnect", type: T.string, label: "Description shown in the wallet", env: "WALLETCONNECT_DESCRIPTION", default: "", maxLength: 160, help: "Empty: site description." },
  { key: "wc.url", group: "walletconnect", type: T.url, label: "Site address shown in the wallet", env: "WALLETCONNECT_URL", default: "", help: "Empty: this site's address.", advanced: true },
  { key: "wc.chain_id", group: "walletconnect", type: T.enum, label: "Network requested from the wallet", env: "WALLETCONNECT_CHAIN_ID", default: "auto", options: ["auto", "xrpl:0", "xrpl:1", "xrpl:2"], help: "auto follows your XRPL network.", advanced: true },
  { key: "wc.icon_urls", group: "walletconnect", type: T.urlList, label: "Icons shown in the wallet", env: "WALLETCONNECT_ICON_URLS", default: "", help: "Image addresses, separated by commas. Empty: the site icon.", advanced: true },

  // Support
  { key: "support.enabled", group: "support", type: T.bool, label: "Support form", env: "SUPPORT_ENABLED", default: true, help: "Messages arrive under Admin → Messages." },
  { key: "support.max_per_hour", group: "support", type: T.int, label: "Messages per visitor and hour", env: "SUPPORT_MAX_PER_HOUR", default: 5, min: 1, max: 100 },
  // Legal pages: answers of the operator, see legal/*.md
  { key: "legal.operator", group: "legal", type: T.string, label: "Operator", env: "LEGAL_OPERATOR", default: "", maxLength: 160, help: "Person or company that runs this site." },
  { key: "legal.address", group: "legal", type: T.string, label: "Operator address", env: "LEGAL_ADDRESS", default: "", maxLength: 240, help: "Street, city, state, country." },
  { key: "legal.contact_email", group: "legal", type: T.string, label: "Contact email", env: "LEGAL_CONTACT_EMAIL", default: "", maxLength: 254, help: "Empty: the support form is the contact." },
  { key: "legal.governing_law", group: "legal", type: T.string, label: "Governing law", env: "LEGAL_GOVERNING_LAW", default: "", maxLength: 160, help: "State or country, for example: Texas, USA", more: ["Examples", "/help/legal-pages#law-and-courts"] },
  { key: "legal.courts", group: "legal", type: T.string, label: "Courts", env: "LEGAL_COURTS", default: "", maxLength: 240, help: "Place, for example: Harris County, Texas. Empty: not mentioned.", more: ["Examples", "/help/legal-pages#law-and-courts"] },
  { key: "legal.min_age", group: "legal", type: T.int, label: "Minimum age", env: "LEGAL_MIN_AGE", default: 18, min: 13, max: 99 },
  { key: "legal.eu_uk", group: "legal", type: T.bool, label: "Offered to people in the EU or the UK", env: "LEGAL_EU_UK", default: true, help: "Adds the privacy and consumer rules for these countries. Recommended for a public site.", more: ["What does it change?", "/help/legal-pages#visitors-from-the-eu-and-the-uk"] },
  { key: "legal.cookie_notice", group: "legal", type: T.bool, label: "Cookie notice", env: "LEGAL_COOKIE_NOTICE", default: true, help: "Asks visitors from the EU, the UK and other countries with a consent rule on their first visit.", more: ["Which countries?", "/help/legal-pages#cookie-notice"] },
  { key: "legal.representative", group: "legal", type: T.string, label: "Representative in the EU or UK", env: "LEGAL_REPRESENTATIVE", default: "", maxLength: 300, help: "Name and address, if you have one.", more: ["When do I need one?", "/help/legal-pages#representative"] },
  { key: "legal.hosting", group: "legal", type: T.string, label: "Hosting provider", env: "LEGAL_HOSTING", default: "", maxLength: 200, help: "Company and country, for example: Example Hosting, USA" },
  { key: "legal.support_months", group: "legal", type: T.int, label: "Delete support messages after (months)", env: "LEGAL_SUPPORT_MONTHS", default: 12, min: 0, max: 120, help: "0: keep them.", more: ["What gets deleted?", "/help/legal-pages#automatic-deletion"] },
  { key: "legal.log_days", group: "legal", type: T.int, label: "Delete security logs after (days)", env: "LEGAL_LOG_DAYS", default: 90, min: 0, max: 3650, help: "0: keep them.", more: ["What gets deleted?", "/help/legal-pages#automatic-deletion"] },
  { key: "legal.updated", group: "legal", type: T.string, label: "Last updated", env: "LEGAL_UPDATED", default: "", maxLength: 40, help: "For example: December 15, 2026. Change it when you change something here." },
  { key: "legal.risk_page", group: "legal", type: T.bool, label: "Show the Risk Notice", env: "LEGAL_RISK_PAGE", default: true, help: "Explains the risks of digital assets." },
  { key: "legal.imprint_page", group: "legal", type: T.bool, label: "Show the Imprint", env: "LEGAL_IMPRINT_PAGE", default: false, help: "Required in some countries, for example Germany and Austria.", more: ["Do I need one?", "/help/legal-pages#imprint"] },
  { key: "legal.imprint_extra", group: "legal", type: T.text, label: "More for the Imprint", env: "LEGAL_IMPRINT_EXTRA", default: "", maxLength: 3000, help: "For example register number, VAT ID, represented by." },
  { key: "legal.terms_extra", group: "legal", type: T.text, label: "Your own additional terms", env: "LEGAL_TERMS_EXTRA", default: "", maxLength: 10000, help: "Added to the Terms of Service. An empty line starts a new paragraph." },
  { key: "legal.privacy_extra", group: "legal", type: T.text, label: "Your own addition to the Privacy Policy", env: "LEGAL_PRIVACY_EXTRA", default: "", maxLength: 10000, help: "Needed if your site collects more data than the text describes.", more: ["Examples", "/help/legal-pages#your-own-texts"] },

  // Passkey (WebAuthn)
  { key: "webauthn.enabled", group: "webauthn", type: T.bool, label: "Login with passkey", env: "WEBAUTHN_ENABLED", default: true },
  { key: "webauthn.onboarding_only", group: "webauthn", type: T.bool, label: "Passkeys only for new wallets", env: "WEBAUTHN_ONBOARDING_ONLY", default: false, help: "Off: people who use Xaman or WalletConnect can add a passkey too." },
  { key: "webauthn.rp_id", group: "webauthn", type: T.string, label: "Domain of the passkeys", env: "WEBAUTHN_RP_ID", default: "", maxLength: 253, help: "Careful: changing it makes all existing passkeys useless. Empty: this site's domain.", advanced: true, more: ["Read this first", "/help/settings#passkey"] },
  { key: "webauthn.rp_name", group: "webauthn", type: T.string, label: "Name shown with the passkey", env: "WEBAUTHN_RP_NAME", default: "", maxLength: 64, help: "Empty: site name.", advanced: true },
  { key: "webauthn.expected_origin", group: "webauthn", type: T.url, label: "Allowed site address", env: "WEBAUTHN_EXPECTED_ORIGIN", default: "", help: "Empty: this site's address.", advanced: true },
  { key: "webauthn.require_uv", group: "webauthn", type: T.bool, label: "Require fingerprint, face or PIN", env: "WEBAUTHN_REQUIRE_USER_VERIFICATION", default: true, advanced: true },
  { key: "webauthn.challenge_ttl_sec", group: "webauthn", type: T.int, label: "Login request valid for (seconds)", env: "WEBAUTHN_CHALLENGE_TTL_SEC", default: 300, min: 30, max: 3600, advanced: true },
  { key: "webauthn.assertion_timeout_ms", group: "webauthn", type: T.int, label: "Time to confirm on the device (ms)", env: "WEBAUTHN_ASSERTION_TIMEOUT_MS", default: 120000, min: 10000, max: 600000, advanced: true },
  { key: "webauthn.max_assertions_per_min", group: "webauthn", type: T.int, label: "Login attempts per minute", env: "WEBAUTHN_MAX_ASSERTIONS_PER_MINUTE", default: 12, min: 1, max: 600, advanced: true },
  { key: "webauthn.max_sign_attempts_per_min", group: "webauthn", type: T.int, label: "Signing attempts per minute", env: "WEBAUTHN_MAX_SIGN_ATTEMPTS_PER_MINUTE", default: 12, min: 1, max: 600, advanced: true },
  { key: "webauthn.max_registrations_per_day", group: "webauthn", type: T.int, label: "New passkeys per day", env: "WEBAUTHN_MAX_REGISTRATIONS_PER_DAY", default: 5, min: 1, max: 100, advanced: true },

  // Passkey wallet (device vault)
  { key: "vault.enabled", group: "vault", type: T.bool, label: "Create wallets with a passkey", env: "WEBAUTHN_DEVICE_VAULT_ENABLED", default: true, help: "Shows the button \"Create wallet with passkey\"." },
  { key: "vault.require_prf", group: "vault", type: T.bool, label: "Prefer protection by the passkey itself", env: "WEBAUTHN_DEVICE_VAULT_REQUIRE_PRF", default: true, help: "Devices that can't do this use the PIN, if it is allowed.", advanced: true },
  { key: "vault.require_uv", group: "vault", type: T.bool, label: "Require fingerprint, face or PIN to unlock", env: "WEBAUTHN_DEVICE_VAULT_REQUIRE_UV", default: true, advanced: true },
  { key: "vault.prf_retry", group: "vault", type: T.int, label: "Repeat attempts with the passkey", env: "WEBAUTHN_PRF_RETRY", default: 2, min: 0, max: 2, advanced: true },
  { key: "vault.pin_enabled", group: "vault", type: T.bool, label: "Allow a PIN as backup", env: "WEBAUTHN_PIN_VAULT_ENABLED", default: true, help: "For devices whose passkey can't protect the wallet by itself." },
  { key: "vault.pin_min_length", group: "vault", type: T.int, label: "Minimum length of the PIN", env: "WEBAUTHN_PIN_VAULT_MIN_LENGTH", default: 6, min: 4, max: 32 },
  { key: "vault.pin_pbkdf2_iterations", group: "vault", type: T.int, label: "Strength of the PIN encryption", env: "WEBAUTHN_PIN_VAULT_PBKDF2_ITERATIONS", default: 310000, min: 100000, max: 5000000, help: "Higher is safer and slower.", advanced: true },
  { key: "vault.pin_max_attempts", group: "vault", type: T.int, label: "Wrong PIN attempts allowed", env: "WEBAUTHN_PIN_VAULT_MAX_ATTEMPTS", default: 5, min: 1, max: 20, advanced: true },
  // Send and receive (Sprint 3)
  { key: "payments.send_enabled", group: "payments", type: T.bool, label: "Sending allowed", env: "PAYMENTS_SEND_ENABLED", default: true, help: "Off: My Account shows balance, Receive and history only." },
  { key: "payments.max_xrp", group: "payments", type: T.int, label: "Maximum per payment (XRP)", env: "PAYMENTS_MAX_XRP", default: 100000, min: 1, max: 100000, help: "At most 100000." },
  { key: "payments.max_per_hour", group: "payments", type: T.int, label: "Payments per user and hour", env: "PAYMENTS_MAX_PER_HOUR", default: 30, min: 1, max: 1000, help: "Payments that were started but not signed count too." },
  // Swap XRP <-> RLUSD. Pause: maintenance mode.
  { key: "swap.enabled", group: "swap", type: T.bool, label: "Swap allowed", env: "SWAP_ENABLED", default: true, help: "Off: no Swap card in My Account." },
  { key: "swap.max_xrp", group: "swap", type: T.int, label: "Maximum per swap (XRP)", env: "SWAP_MAX_XRP", default: 10000, min: 1, max: 100000, help: "RLUSD counts at the current price." },
  { key: "swap.pair_min_tvl_xrp", group: "swap", type: T.int, label: "Token/token pools: least size (XRP)", env: "SWAP_PAIR_MIN_TVL_XRP", default: 1000, min: 0, max: 10000000, help: "Swaps inside a pool of two tokens (no XRP side) are offered only when both sides together are worth at least this much XRP. Smaller pools move too much with every swap." },
  { key: "swap.max_per_hour", group: "swap", type: T.int, label: "Swaps per user and hour", env: "SWAP_MAX_PER_HOUR", default: 10, min: 1, max: 1000, help: "Swaps that were started but not signed count too." },
  { key: "swap.fee_percent", group: "swap", type: T.decimal, label: "Platform fee (%)", env: "SWAP_FEE_PERCENT", default: 0, min: 0, max: 3, step: 0.1, decimals: 2, help: "0 = no fee. For example 0.5 = 0.5 % or 0.25 = 0.25 %. At most 3 %. The arrows move 0.1 %, typing allows two decimals. Paid in XRP, only when the swap went through.", more: ["How is it paid?", "/help/settings#swap"] },
  { key: "swap.fee_account", group: "swap", type: T.string, label: "Fee wallet", env: "SWAP_FEE_ACCOUNT", default: "", maxLength: 35, pattern: /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/, patternHelp: "an XRPL address starting with r", help: "Receives the platform fee. Needed when the fee is above 0." },
  { key: "swap.fee_destination_tag", group: "swap", type: T.string, label: "Destination tag of the fee wallet", env: "SWAP_FEE_DESTINATION_TAG", default: "", maxLength: 10, pattern: /^\d{1,10}$/, patternHelp: "a whole number", help: "Only if the fee wallet needs one, for example at an exchange." },
  // Coding agent (Sprint 4, A-203)
  { key: "agent.provider", group: "agent", type: T.enum, label: "Agent that builds your pages", env: "AGENT_PROVIDER", default: "claude", options: ["claude", "codex"], labels: { claude: "Claude Code (Anthropic API key)", codex: "Codex (ChatGPT plan)" }, help: "With both connected you can also choose for every task in the Builder." },
  { key: "agent.max_minutes", group: "agent", type: T.int, label: "Time limit per task (minutes)", env: "AGENT_MAX_MINUTES", default: 15, min: 1, max: 60, help: "For both agents." },
  { key: "agent.nav_label", group: "agent", type: T.string, label: "Menu entry for your pages", env: "AGENT_NAV_LABEL", default: "Community", maxLength: 24, help: "Used while the Website Builder is off. Empty: no entry." },
  { key: "agent.api_key", group: "agent", part: "claude", type: T.secret, label: "Anthropic API key", env: "AGENT_API_KEY", default: "", maxLength: 300, pattern: /^[\x21-\x7e]{8,300}$/, patternHelp: "an API key without spaces", help: "Use a key only for this site and set a spending limit for it at Anthropic.", more: ["Where do I get one?", "/help/coding-agent#set-it-up"] },
  { key: "agent.model", group: "agent", part: "claude", type: T.enum, label: "Model", env: "AGENT_MODEL", default: "default", options: ["default", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"], labels: { default: "Standard", "claude-opus-5-5": "Opus 5.5", "claude-sonnet-5-5": "Sonnet 5.5", "claude-haiku-5-5": "Haiku 5.5" }, help: "Sonnet and Haiku cost less per task." },
  { key: "agent.max_budget_usd", group: "agent", part: "claude", type: T.int, label: "Spending limit per task (USD)", env: "AGENT_MAX_BUDGET_USD", default: 2, min: 1, max: 50, help: "The agent stops when a task reaches it." },
  { key: "agent.codex_model", group: "agent", part: "codex", type: T.string, label: "Model", env: "AGENT_CODEX_MODEL", default: "", maxLength: 64, pattern: /^[a-z0-9][a-z0-9.-]{0,63}$/, patternHelp: "a model name", help: "The models your ChatGPT account can use. Standard: the first one OpenAI offers." },
  // Updates (Sprint 3, R-4xx)
  { key: "updates.auto", group: "updates", type: T.enum, label: "Install automatically", env: "UPDATES_AUTO", default: "security", options: ["off", "security", "all"], help: "security: only security fixes. all: every release. off: only when you click.", more: ["How does it work?", "/help/updates-and-backups#automatic-updates"] },
  { key: "updates.window_start_utc", group: "updates", type: T.int, label: "Update window starts (hour, UTC)", env: "UPDATES_WINDOW_START_UTC", default: 3, min: 0, max: 23, help: "Automatic updates start within 3 hours from this hour." },
  { key: "updates.channel", group: "updates", type: T.enum, label: "Channel", env: "UPDATES_CHANNEL", default: "stable", options: ["stable", "beta"], help: "beta is for test installations only." },
  // Module registry (Sprint 2)
  { key: "registry.url", group: "modules", type: T.url, label: "Address of the module hub", env: "REGISTRY_URL", default: "https://hub.xrpl.army/api/v1/registry/modules", required: true, advanced: true },
  { key: "registry.public_key", group: "modules", type: T.string, label: "Key of the module hub", env: "REGISTRY_PUBLIC_KEY", default: "", maxLength: 64, pattern: /^[A-Za-z0-9+/]{43}=$/, patternHelp: "a base64 Ed25519 public key (44 characters)", placeholder: "Built-in key of the official hub", help: "Empty: the built-in key. Change it only to trust another hub.", advanced: true },
  { key: "amm.hub_url", group: "modules", type: T.url, label: "Address for the AMM data", env: "AMM_HUB_URL", default: "", help: "Where the AMM universe on the home page reads its data. Empty: the module hub above.", advanced: true },
  { key: "hub.checkin", group: "modules", type: T.bool, label: "Daily check-in", env: "HUB_CHECKIN", default: true, help: "Tells the module hub once a day: this installation exists, its version and its active modules." },
  { key: "vault.allow_manual_seed_prompt", group: "vault", type: T.bool, label: "Let users type their seed", env: "WEBAUTHN_ALLOW_MANUAL_SEED_PROMPT", default: false, help: "Keep this off. It helps only if a wallet can't be unlocked any more.", advanced: true },

  // Social login (Sprint 15): X or Google to join; the wallet is created in the browser with a passkey, as on Create wallet
  { key: "social.x_enabled", group: "social", type: T.bool, label: "Join with X", env: "SOCIAL_X_ENABLED", default: false, help: "Shows \"Continue with X\" in the connect window. Needs the client ID and secret below and the passkey wallet." },
  { key: "social.x_client_id", group: "social", type: T.string, label: "X client ID (OAuth 2.0)", env: "SOCIAL_X_CLIENT_ID", default: "", maxLength: 120, help: "X developer portal → your app → Keys and tokens → OAuth 2.0 Client ID and Client Secret (not the Consumer Key, Consumer Key Secret or Bearer Token). Callback address: your site + /api/v1/onboarding/social/x/callback", more: ["How to set it up", "/help/settings#social-login"] },
  { key: "social.x_client_secret", group: "social", type: T.secret, label: "X client secret (OAuth 2.0)", env: "SOCIAL_X_CLIENT_SECRET", default: "" },
  { key: "social.google_enabled", group: "social", type: T.bool, label: "Join with Google", env: "SOCIAL_GOOGLE_ENABLED", default: false, help: "Shows \"Continue with Google\" in the connect window. Needs the client ID and secret below and the passkey wallet." },
  { key: "social.google_client_id", group: "social", type: T.string, label: "Google client ID", env: "SOCIAL_GOOGLE_CLIENT_ID", default: "", maxLength: 200, help: "Google Cloud console → Credentials → OAuth client ID (Web application). Redirect URI: your site + /api/v1/onboarding/social/google/callback", more: ["How to set it up", "/help/settings#social-login"] },
  { key: "social.google_client_secret", group: "social", type: T.secret, label: "Google client secret", env: "SOCIAL_GOOGLE_CLIENT_SECRET", default: "" },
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
    case T.decimal: {
      const s = String(v).trim().replace(",", ".");
      const places = def.decimals ?? 2;
      if (!(places > 0 ? new RegExp(`^\\d+(\\.\\d{1,${places}})?$`) : /^\d+$/).test(s)) throw new Error(places ? `must be a number with at most ${places} decimal${places === 1 ? "" : "s"}` : "must be a whole number");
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
    case T.text: {
      const s = String(v).replace(/\r\n?/g, "\n").trim();
      if (def.maxLength && s.length > def.maxLength) throw new Error(`must be at most ${def.maxLength} characters`);
      if (/[\u0000-\u0008\u000b-\u001f]/.test(s)) throw new Error("must not contain control characters");
      return s;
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
