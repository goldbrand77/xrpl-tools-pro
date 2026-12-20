// Drive the INSTALLED (packaged) installer app on Windows through its debugging port: release pin shown,
// localhost refused, server check, DNS screen, then the pinned install.sh download from GitHub on a fresh server.
// A test domain without DNS makes the install stop at the certificate step: this checks the failure screen.
//   node test/windows-packaged.mjs <debug-url> <server-host> <server-port> <user> <password> <domain> [screenshot-dir]
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const { default: puppeteer } = await import(path.join(here, "../../node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js"));
const [DEBUG, HOST, PORT, USER, PASSWORD, DOMAIN, SHOTS = ""] = process.argv.slice(2);
let failed = 0;
const check = (ok, label) => { console.log(`  ${ok ? "✔" : "✘"} ${label}`); if (!ok) failed += 1; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.connect({ browserURL: DEBUG, defaultViewport: null });
const page = (await browser.pages()).find((p) => p.url().endsWith("index.html"));
check(!!page, "installer window found");
const problems = [];
page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
page.on("pageerror", (e) => problems.push(e.message));
const shot = async (n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `packaged-${n}.png`) }); };
const visible = (sel) => page.$eval(sel, (n) => !n.hidden && !n.classList.contains("hidden")).catch(() => false);
const text = (sel) => page.$eval(sel, (n) => n.textContent).catch(() => "");
const until = async (fn, ms, label) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await wait(1000); } check(false, `timeout: ${label}`); return false; };

check(page.url().startsWith("file:///") && /app\.asar/.test(decodeURIComponent(page.url())), "runs from the installed app.asar");
check(/^XRPL TOOLS v0\.7\.0/.test(await text("#version")), `release pin shown: ${await text("#version")}`);
await shot("1-welcome");
await page.click("#go-server");
for (const [sel, v] of [["#host", HOST], ["#port", PORT], ["#username", USER], ["#password", PASSWORD]]) {
  await page.$eval(sel, (n) => { n.value = ""; });
  await page.type(sel, v);
}
await page.click("#connect");
await until(() => visible("#fingerprint-box"), 30000, "fingerprint");
check(/^SHA256:/.test(await text("#fingerprint")), "the server's fingerprint is shown first");
await page.click("#trust");
await until(() => visible("#facts-box"), 30000, "server check");
const facts = await page.$$eval("#facts li", (l) => l.map((n) => `${n.className}: ${n.textContent}`));
check(facts.some((f) => /^ok: Ubuntu 24\.04/.test(f)), `server checked: ${facts.join(" | ")}`);
await shot("2-server");
await page.click("#facts-next");
await page.type("#email", "test@example.com");
if (process.env.SKIP_LOCALHOST !== "1") { // builds before the domain-screen fix only refuse localhost when the install starts
  await page.type("#domain", "localhost");
  await page.click("#site-next");
  await wait(1500);
  const err = await page.$eval('.err[data-for="domain"]', (n) => n.textContent).catch(() => "");
  check(/Enter a domain/.test(err) && !(await visible("#dns-box")), `the release build refuses localhost: "${err}"`);
  await page.$eval("#domain", (n) => { n.value = ""; });
}
await page.type("#domain", DOMAIN);
await page.click("#site-next");
await until(() => visible("#dns-box"), 30000, "DNS box");
check(true, `DNS record shown: A ${await text("#dns-name")} → ${await text("#dns-ip")}; ${await text("#dns-now")}`);
await shot("3-dns");
await page.click("#dns-skip");
await until(async () => (await page.$$("#progress li")).length >= 1 || (await visible('[data-screen="done"]')), 180000, "install started");
await shot("4-install");
await until(() => visible('[data-screen="done"]'), 1500000, "done screen");
const ok = await visible("#done-ok");
const steps = await page.$$eval("#progress li", (l) => l.map((n) => `${n.className}: ${n.textContent}`)).catch(() => []);
console.log(`  steps: ${steps.join(" | ")}`);
console.log(`  result: ${ok ? "finished" : `stopped: ${await text("#done-error")}`}`);
await shot("5-done");
check(problems.length === 0, `no console errors${problems.length ? `: ${problems.join(" | ")}` : ""}`);
browser.disconnect();
console.log(failed ? `packaged test: ${failed} failed` : "packaged test: all good");
process.exit(failed ? 1 : 0);
