// Browser check of a fresh install: setup code -> passkey wallet -> claim admin -> admin panel.
//   node test/vm/wizard.mjs http://localhost:18080 XXXX-XXXX-XXXX-XXXX [screenshot-dir]
// Uses real Chrome with a WebAuthn virtual authenticator (PRF). The VM install must use --no-tls with
// --domain localhost so that the browser origin (http://localhost:PORT) is a valid passkey origin.
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const [BASE, CODE, SHOTS = ""] = process.argv.slice(2);
if (!BASE || !CODE) {
  console.error("usage: node test/vm/wizard.mjs <base-url> <setup-code> [screenshot-dir]");
  process.exit(2);
}
let failures = 0;
const check = (cond, label) => {
  console.log(`  ${cond ? "✔" : "✘"} ${label}`);
  if (!cond) failures += 1;
};
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(60000);
  page.on("pageerror", (err) => console.log("  [pageerror]", err.message));
  const cdp = await page.createCDPSession();
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true }
  });

  await page.goto(`${BASE}/`, { waitUntil: "networkidle0" });
  check(page.url() === `${BASE}/setup`, "fresh install sends / to /setup");
  await shot(page, "10-setup-code");

  await page.type("#setup-code", "WRONG-CODE-0000-0000");
  await Promise.all([page.waitForNavigation(), page.click('form[action="/setup/code"] button')]);
  check((await page.content()).includes("not valid"), "wrong code is refused");

  await page.type("#setup-code", CODE);
  await Promise.all([page.waitForNavigation(), page.click('form[action="/setup/code"] button')]);
  check((await page.content()).includes("Code accepted"), "setup code accepted");
  await shot(page, "11-setup-connect");

  // No Xaman/WalletConnect keys on a fresh install: create a passkey wallet.
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0" }), page.click('a[href="/wallet/create"]')]);
  // Visitors in the EU/UK answer the cookie notice first; it depends on the browser's time zone.
  if (await page.$eval("#cookie-notice", (p) => !p.hidden)) await page.click('[data-cookies="necessary"]');
  await page.click("#btn-generate");
  await page.waitForFunction(() => document.getElementById("wallet-address").textContent.startsWith("r"));
  const address = (await page.$eval("#wallet-address", (e) => e.textContent)).trim();
  await page.click("#seed-ack");
  await page.click("#btn-passkey");
  await page.waitForFunction(() => !document.getElementById("btn-complete").disabled);
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0" }), page.click("#btn-complete")]);
  check(page.url() === `${BASE}/setup`, "after wallet creation the wizard continues at /setup");
  check((await page.content()).includes(address.slice(0, 8)), "claim step shows the new wallet");
  await shot(page, "12-setup-claim");

  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0" }), page.click('form[action="/setup/claim"] button')]);
  check(page.url() === `${BASE}/admin?welcome=1`, "claim leads to the admin panel");
  check((await page.content()).includes("Setup finished"), "welcome notice shown");
  await shot(page, "13-admin-welcome");

  await page.goto(`${BASE}/setup`, { waitUntil: "networkidle0" });
  check(page.url() === `${BASE}/admin`, "setup is closed afterwards");

  await page.goto(`${BASE}/admin/admins`, { waitUntil: "networkidle0" });
  check((await page.content()).includes(address), "Admins page lists the new admin");
  await shot(page, "14-admins");

  await page.goto(`${BASE}/admin/modules`, { waitUntil: "networkidle0" });
  const modulesText = await page.$eval("main", (e) => e.innerText);
  check(/Modules/.test(modulesText), "Modules page renders");
  console.log(`    modules page: ${modulesText.replace(/\s+/g, " ").slice(0, 220)}`);
  await shot(page, "15-modules");

  console.log(JSON.stringify({ admin: address }));
} finally {
  await browser.close();
}
console.log(failures ? `WIZARD FAILED (${failures})` : "WIZARD PASSED");
process.exit(failures ? 1 : 0);
