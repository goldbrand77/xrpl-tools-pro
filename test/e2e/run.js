// End-to-end run in real Chrome with the WebAuthn virtual authenticator, against the XRPL testnet.
//   npm run test:e2e        (needs: npm run dev:services, google-chrome, internet)
// Steps: admin creates a passkey wallet (PRF vault) -> admin panel -> switch node to testnet (live) ->
// passkey login -> signed XRP payment validated on testnet -> second user with PIN vault (no PRF) ->
// user is refused by the admin panel.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import mysql from "mysql2/promise";
import Redis from "ioredis";
import xrpl from "xrpl";
import puppeteer from "puppeteer-core";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = Number(process.env.E2E_PORT || 5891);
const BASE = `http://localhost:${PORT}`;
const TESTNET = process.env.E2E_TESTNET_WS || "wss://s.altnet.rippletest.net:51233";
const TESTNET_FALLBACK = "wss://testnet.xrpl-labs.com";
const FAUCET = "https://faucet.altnet.rippletest.net/accounts";
const SHOTS = process.env.E2E_SCREENSHOTS || "";
const CHROME = process.env.CHROME_PATH || "/usr/bin/google-chrome";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(cond, label) {
  if (cond) log(`  ✔ ${label}`);
  else { failures += 1; log(`  ✘ ${label}`); }
}

async function fund(address) {
  for (let i = 0; i < 4; i += 1) {
    const res = await fetch(FAUCET, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ destination: address }) }).catch(() => null);
    if (res?.ok) return true;
    await sleep(3000);
  }
  return false;
}

async function waitFunded(client, address, timeoutMs = 60000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      await client.request({ command: "account_info", account: address, ledger_index: "validated" });
      return true;
    } catch {
      await sleep(2000);
    }
  }
  return false;
}

async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

async function newPage(browser, { prf, seed }) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.setDefaultTimeout(60000);
  page.on("pageerror", (err) => log("  [pageerror]", err.message));
  page.on("console", (msg) => { if (msg.type() === "error") log("  [console]", msg.text()); });
  const cdp = await page.createCDPSession();
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: prf, automaticPresenceSimulation: true }
  });
  if (seed) {
    // Deterministic wallet for the admin (ADMIN_WALLETS is fixed at boot).
    await page.evaluateOnNewDocument((s) => {
      let real;
      Object.defineProperty(window, "xrpl", {
        configurable: true,
        get() { return real; },
        set(v) { real = v; if (v?.Wallet) v.Wallet.generate = () => v.Wallet.fromSeed(s); }
      });
    }, seed);
  }
  return { ctx, page, cdp, authenticatorId };
}

async function createWallet(page, { pin } = {}) {
  await page.goto(`${BASE}/wallet/create`, { waitUntil: "networkidle2" });
  if (await page.$eval("#cookie-notice", (p) => !p.hidden)) await page.click('[data-cookies="all"]');
  await page.click("#btn-generate");
  await page.waitForFunction(() => document.getElementById("wallet-address").textContent.startsWith("r"));
  const address = await page.$eval("#wallet-address", (e) => e.textContent.trim());
  const seedShown = await page.$eval("#seed-value", (e) => e.textContent.trim());
  await page.click("#seed-ack");
  await page.click("#btn-passkey");
  if (pin) {
    await page.waitForSelector("#pin-box:not(.hidden)");
    await page.type("#pin-input", pin);
    await page.type("#pin-input2", pin);
    await page.click("#btn-pin");
  }
  await page.waitForFunction(() => !document.getElementById("btn-complete").disabled);
  const strategyText = await page.$eval("#wc-status", (e) => e.textContent);
  await shot(page, pin ? "02-wallet-create-pin" : "01-wallet-create-prf");
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle2" }), page.click("#btn-complete")]);
  return { address, seedShown, strategyText };
}

async function session(page) {
  return page.evaluate(async () => (await fetch("/api/v1/session")).json());
}

async function main() {
  // --- environment --------------------------------------------------------------
  const admin = xrpl.Wallet.generate();
  const dbName = "xrpl_tools_e2e";
  const env = {
    ...process.env,
    ENV_FILE: "/dev/null", // never read the developer's .env
    NODE_ENV: "development",
    LOG_LEVEL: process.env.E2E_LOG_LEVEL || "warn",
    PORT: String(PORT),
    PUBLIC_URL: BASE,
    MYSQL_HOST: "127.0.0.1",
    MYSQL_PORT: process.env.TEST_MYSQL_PORT || "3307",
    MYSQL_USER: "root",
    MYSQL_PASSWORD: "",
    MYSQL_DB: dbName,
    REDIS_URL: process.env.TEST_REDIS_URL || "redis://127.0.0.1:6391/2",
    REDIS_PREFIX: "xte2e:",
    SESSION_SECRET: crypto.randomBytes(32).toString("base64"),
    SETTINGS_ENC_KEY: crypto.randomBytes(32).toString("hex"),
    ADMIN_WALLETS: admin.classicAddress,
    HUB_CHECKIN: "0" // test runs never report to a hub
  };
  for (const k of Object.keys(env)) if (/^(XAMAN|WALLETCONNECT|XRPL_NODE|XRPL_NETWORK|WEBAUTHN|APP_|REGISTRY_|REPOSITORIES_DIR)/.test(k)) delete env[k];

  const root = await mysql.createConnection({ host: env.MYSQL_HOST, port: Number(env.MYSQL_PORT), user: "root" });
  await root.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await root.query(`CREATE DATABASE ${dbName} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
  await root.end();
  // Fresh Redis namespace: rate-limit counters from earlier runs would otherwise answer 429.
  const redis = new Redis(env.REDIS_URL);
  const stale = await redis.keys(`${env.REDIS_PREFIX}*`);
  if (stale.length) await redis.del(...stale);
  await redis.quit();

  log("funding admin wallet on testnet", admin.classicAddress);
  const funded = fund(admin.classicAddress);

  const run = (args) => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["--dns-result-order=ipv4first", ...args], { cwd: ROOT, env, stdio: "inherit" });
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${args.join(" ")} exited ${code}`))));
  });
  await run(["src/db/migrate.js"]);
  const server = spawn(process.execPath, ["--dns-result-order=ipv4first", "src/server.js"], { cwd: ROOT, env, stdio: ["ignore", "inherit", "inherit"] });
  const stopServer = () => { try { server.kill("SIGTERM"); } catch {} };
  process.on("exit", stopServer);
  for (let i = 0; i < 40; i += 1) {
    const ok = await fetch(`${BASE}/healthz`).then((r) => r.ok).catch(() => false);
    if (ok) break;
    await sleep(500);
  }

  const testnet = new xrpl.Client(TESTNET);
  await testnet.connect();
  check(await funded, "faucet accepted admin wallet");

  const browser = await puppeteer.launch({ defaultViewport: { width: 1280, height: 900 }, executablePath: CHROME, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    // --- 1. admin creates a passkey wallet (PRF vault) --------------------------------
    log("1. admin: create wallet with passkey (PRF)");
    const A = await newPage(browser, { prf: true, seed: admin.seed });
    const created = await createWallet(A.page);
    check(created.address === admin.classicAddress, "wallet address is the injected admin wallet");
    check(created.seedShown === admin.seed, "seed shown once on screen");
    check(/passkey on this device/i.test(created.strategyText), "vault secured with PRF passkey");
    let s = await session(A.page);
    check(s.connected && s.provider === "WEBAUTHN" && s.role === "admin", `session WEBAUTHN admin (${s.provider}/${s.role})`);
    check(A.page.url().startsWith(`${BASE}/account`), "redirected to /account");
    await shot(A.page, "03-account-admin");

    // --- 2. admin panel, live node switch to testnet ----------------------------------------
    log("2. admin panel: overview + switch node to testnet");
    await A.page.goto(`${BASE}/admin`, { waitUntil: "networkidle2" });
    const overview = await A.page.content();
    check(overview.includes("wss://s2.ripple.com"), "overview lists the default primary node (s2.ripple.com)");
    await shot(A.page, "04-admin-overview-mainnet");
    await A.page.goto(`${BASE}/admin/settings/xrpl`, { waitUntil: "networkidle2" });
    await shot(A.page, "05-admin-settings");
    const setField = async (id, value) => {
      await A.page.$eval(`[id="${id}"]`, (e, v) => { e.value = v; }, value);
    };
    await setField("f-xrpl.node_primary", TESTNET);
    await setField("f-xrpl.node_fallback", TESTNET_FALLBACK);
    await A.page.select('[id="f-xrpl.network"]', "testnet");
    await A.page.click('[data-test="xrpl"][data-url-field="f-xrpl.node_primary"]');
    await A.page.waitForFunction(() => /OK|Failed/.test(document.querySelector('[data-test-result="xrpl"]').textContent), { timeout: 30000 });
    const testOut = await A.page.$eval('[data-test-result="xrpl"]', (e) => e.textContent);
    check(testOut.startsWith("OK"), `test button on unsaved testnet URL: ${testOut}`);
    await Promise.all([A.page.waitForNavigation({ waitUntil: "networkidle2" }), A.page.click('form[data-group="xrpl"] button[type="submit"]')]);
    check((await A.page.content()).includes("Saved."), "settings saved notice");
    let switched = false;
    for (let i = 0; i < 20 && !switched; i += 1) {
      await sleep(1500);
      const ready = await fetch(`${BASE}/readyz`).then((r) => r.json()).catch(() => ({}));
      switched = ready?.checks?.xrpl?.url === TESTNET && ready.checks.xrpl.ok;
    }
    check(switched, "XRPL client reconnected to testnet without restart");
    await A.page.goto(`${BASE}/admin`, { waitUntil: "networkidle2" });
    await shot(A.page, "06-admin-overview-testnet");

    // secret handling in the UI
    await A.page.goto(`${BASE}/admin/settings/xaman`, { waitUntil: "networkidle2" });
    await A.page.type('[id="f-xaman.api_key"]', "e2e-key");
    await A.page.type('[id="f-xaman.api_secret"]', "e2e-secret-abcdefgh-1234");
    await Promise.all([A.page.waitForNavigation({ waitUntil: "networkidle2" }), A.page.click('form[data-group="xaman"] button[type="submit"]')]);
    const html = await A.page.content();
    check(!html.includes("e2e-secret-abcdefgh-1234"), "saved secret never rendered back");
    check(html.includes("ends 1234"), "secret shown masked (last 4)");

    // --- 3. logout + passkey login --------------------------------------------------------
    log("3. logout, passkey login");
    await A.page.goto(`${BASE}/`, { waitUntil: "networkidle2" });
    await Promise.all([A.page.waitForNavigation({ waitUntil: "networkidle2" }), A.page.click('[data-action="logout"]')]);
    s = await session(A.page);
    check(!s.connected, "logged out");
    await A.page.click('[data-action="open-connect"]');
    await A.page.waitForSelector('[data-provider="passkey"]:not(.hidden)');
    await shot(A.page, "07-connect-modal");
    check(!(await A.page.$eval('[data-provider="xaman"]', (e) => e.classList.contains("hidden"))), "Xaman button shown once keys are saved (enabled by default)");
    check(await A.page.$eval('[data-provider="walletconnect"]', (e) => e.classList.contains("hidden")), "WalletConnect button hidden (no project ID)");
    await Promise.all([A.page.waitForNavigation({ waitUntil: "networkidle2" }), A.page.click('[data-provider="passkey"]')]);
    s = await session(A.page);
    check(s.connected && s.account === admin.classicAddress && s.provider === "WEBAUTHN", "passkey login restored the admin session");

    // --- 4. signed payment validated on testnet ------------------------------------------
    log("4. passkey wallet payment on testnet");
    check(await waitFunded(testnet, admin.classicAddress), "admin wallet funded on testnet");
    const dest = xrpl.Wallet.generate();
    await A.page.goto(`${BASE}/account#send`, { waitUntil: "networkidle2" });
    await A.page.waitForFunction(() => /^\d/.test(document.getElementById("w-balance").textContent) && !document.getElementById("send-review-btn").disabled, { timeout: 30000 });
    check(await A.page.$eval("#rcv-qr", (e) => e.src.startsWith("data:image/png")), "receive QR shown");
    // Over the available balance: refused before anything is signed.
    await A.page.type("#send-dest", dest.classicAddress);
    await A.page.type("#send-amount", "99999");
    await A.page.click("#send-review-btn");
    await A.page.waitForFunction(() => document.querySelector('.err[data-for="amount_xrp"]').textContent.length > 0, { timeout: 30000 });
    check(/Not enough XRP/.test(await A.page.$eval('.err[data-for="amount_xrp"]', (e) => e.textContent)), "amount above the available balance refused");
    await A.page.$eval("#send-amount", (e) => { e.value = ""; });
    await A.page.type("#send-amount", "2");
    await A.page.type("#send-tag", "42");
    await A.page.click("#send-review-btn");
    await A.page.waitForSelector("#send-review:not(.hidden)", { timeout: 30000 });
    const warnings = await A.page.$eval("#r-warnings", (e) => e.textContent);
    check(/does not exist yet/.test(warnings), "review warns that the destination is new");
    await shot(A.page, "08-wallet-review");
    await A.page.click("#r-confirm");
    await A.page.waitForSelector("#p-new:not(.hidden)", { timeout: 120000 }).catch(() => {});
    const payOut = await A.page.$eval("#send-status", (e) => e.textContent);
    await shot(A.page, "08-wallet-payment");
    // Live balance: money arrives while the page is open; nobody reloads it.
    await A.page.waitForFunction(() => !document.getElementById("w-live").hidden, { timeout: 20000 });
    const before = await A.page.$eval("#w-balance", (x) => x.textContent);
    await A.page.evaluate(() => { window.notReloaded = true; });
    check(await fund(admin.classicAddress), "faucet sends more XRP");
    // The balance may still change because of the payment just sent: wait for the incoming one.
    await A.page.waitForFunction((b) => document.getElementById("w-balance").textContent !== b && /^Received /.test(document.getElementById("w-received").textContent), { timeout: 45000 }, before).catch(() => {});
    const now = await A.page.evaluate(() => ({ balance: document.getElementById("w-balance").textContent, note: document.getElementById("w-received").textContent, same: window.notReloaded === true }));
    check(now.same && now.balance !== before && /^Received \+/.test(now.note), `balance changed by itself: ${before} -> ${now.balance} (${now.note})`);
    await shot(A.page, "08-live-balance");
    check(/^Sent\. Validated/.test(payOut), `payment: ${payOut}`);
    const hash = await A.page.$eval("#send-status a", (e) => (e.href.match(/([0-9A-F]{64})$/) || [])[1]).catch(() => "");
    check(!!hash, "explorer link to the transaction");
    if (hash) {
      const tx = await testnet.request({ command: "tx", transaction: hash });
      check(tx.result.validated && tx.result.meta.TransactionResult === "tesSUCCESS", "tx validated tesSUCCESS on testnet");
      const t = tx.result.tx_json || tx.result;
      check(t.Destination === dest.classicAddress && t.DestinationTag === 42, "destination + tag as entered");
      const memo = Buffer.from(t.Memos?.[0]?.Memo?.MemoData || "", "hex").toString("utf8");
      check(memo === "Sent with XRPL TOOLS by xrpl.army", `credit memo on the ledger (${memo})`);
    }
    await A.page.waitForFunction((d) => document.getElementById("h-rows").textContent.includes(d.slice(0, 6)), { timeout: 30000 }, dest.classicAddress).catch(() => {});
    check((await A.page.$eval("#h-rows", (e) => e.textContent)).includes("Sent"), "payment listed in history");

    // --- 5. second user without PRF -> PIN vault, user role ------------------------------
    log("5. user: create wallet without PRF (PIN vault), admin refused");
    const B = await newPage(browser, { prf: false });
    const createdB = await createWallet(B.page, { pin: "246813" });
    check(/PIN/.test(createdB.strategyText), "PIN vault used when PRF is unavailable");
    s = await session(B.page);
    check(s.connected && s.role === "user" && s.provider === "WEBAUTHN", `user session (${s.role})`);
    const adminRes = await B.page.goto(`${BASE}/admin`, { waitUntil: "networkidle2" });
    check(adminRes.status() === 403, "user gets 403 on /admin");
    check(!(await B.page.content()).includes('href="/admin"'), "admin link hidden for users");
    log("   funding user wallet for PIN-vault payment");
    if ((await fund(createdB.address)) && (await waitFunded(testnet, createdB.address))) {
      await B.page.goto(`${BASE}/account#send`, { waitUntil: "networkidle2" });
      await B.page.waitForFunction(() => !document.getElementById("send-review-btn").disabled, { timeout: 30000 });
      await B.page.type("#send-dest", admin.classicAddress);
      await B.page.type("#send-amount", "1.5");
      await B.page.click("#send-review-btn");
      await B.page.waitForSelector("#r-pin-box:not(.hidden)", { timeout: 30000 });
      await B.page.type("#r-pin", "246813");
      await B.page.click("#r-confirm");
      await B.page.waitForSelector("#p-new:not(.hidden)", { timeout: 120000 }).catch(() => {});
      const payB = await B.page.$eval("#send-status", (e) => e.textContent);
      await shot(B.page, "09-wallet-pin-payment");
      check(/^Sent\. Validated/.test(payB), `PIN-vault payment: ${payB}`);
    } else {
      check(false, "faucet funding for user wallet");
    }

    // --- 6. audit trail -------------------------------------------------------------------
    await A.page.goto(`${BASE}/admin/audit`, { waitUntil: "networkidle2" });
    const audit = await A.page.content();
    check(audit.includes("SETTING_SET") && audit.includes("SIGN_INTENT_FINISH") && audit.includes("VAULT_SETUP"), "audit log shows settings, signing and vault events");
    check(audit.includes("VALIDATED") && audit.includes("PASSKEY"), "audit log lists the validated payments");
    await shot(A.page, "10-admin-audit");
  } finally {
    await browser.close().catch(() => {});
    await testnet.disconnect().catch(() => {});
    stopServer();
  }
  log(failures ? `E2E FAILED: ${failures} check(s)` : "E2E PASSED");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
