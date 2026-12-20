// The installer's screens in Chrome, with a fake bridge (window.xt): every step from Start to Done, no console
// errors, screenshots. node test/ui.mjs [screenshot-dir]
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const { default: puppeteer } = await import(path.join(here, "../../node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js"));
const SHOTS = process.argv[2] || "";
let failed = 0;
const check = (ok, label) => { console.log(`  ${ok ? "✔" : "✘"} ${label}`); if (!ok) failed += 1; };

const fake = () => {
  const L = { log: [], event: [], finished: [] };
  let connects = 0;
  let dnsCalls = 0;
  window.__calls = [];
  window.xt = {
    info: async () => ({ version: "0.7.0", release: "v0.7.0", pinned: true, servers: [] }),
    chooseKey: async () => ({ ok: true, name: "id_ed25519" }),
    connect: async (input) => {
      window.__calls.push(["connect", input]);
      connects += 1;
      if (!input.trustFingerprint) return { ok: false, code: "HOST_KEY_UNKNOWN", error: "Confirm", fingerprint: "SHA256:k3v8Qm2hT7W0bX1yZ9aF4cD6eG8iJ0lN2pR5sU7wY9A" };
      return { ok: true, fingerprint: input.trustFingerprint, facts: { os: "ubuntu-24.04", name: "Ubuntu 24.04.1 LTS", memMb: 1967, diskMb: 23000, installed: false, running: false }, judged: { ok: true, problems: [], warnings: [], sudo: "" } };
    },
    dns: async (d) => { dnsCalls += 1; return dnsCalls === 1 ? { ok: false, domain: d, serverIp: "203.0.113.10", domainIps: [] } : { ok: true, domain: d, serverIp: "203.0.113.10", domainIps: ["203.0.113.10"] }; },
    install: async (input) => {
      window.__calls.push(["install", input]);
      const steps = ["Checking this server", "Installing missing system packages", "Preparing user, directories and Node.js", "Fetching XRPL TOOLS v0.7.0", "Writing configuration", "Starting XRPL TOOLS v0.7.0", "Configuring nginx for tools.example.com", "Done"];
      let i = 0;
      const t = setInterval(() => {
        if (i < steps.length) { L.event.forEach((f) => f({ event: "step", n: i + 1, title: steps[i] })); L.log.forEach((f) => f(`==> ${steps[i]}\n    ✔ ok\n`)); i += 1; return; }
        clearInterval(t);
        if (!window.__noFinish) L.finished.forEach((f) => f({ ok: true, url: "https://tools.example.com", setup_code: "ABCD-EFGH-JKLM-NPQR", admin_exists: false }));
      }, 60);
      return { ok: true };
    },
    open: async (url) => { window.__calls.push(["open", url]); return true; },
    help: async () => true,
    onLog: (f) => L.log.push(f),
    onEvent: (f) => L.event.push(f),
    onFinished: (f) => L.finished.push(f)
  };
};

const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox", "--allow-file-access-from-files"] });
const page = await browser.newPage();
await page.setViewport({ width: 940, height: 720 });
const problems = [];
page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
page.on("pageerror", (e) => problems.push(e.message));
await page.evaluateOnNewDocument(fake);
const shot = async (n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `win-${n}.png`) }); };
const visible = (name) => page.$eval(`[data-screen="${name}"]`, (s) => !s.hidden);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

await page.goto(`file://${path.join(here, "../src/renderer/index.html")}`);
await wait(200);
check(await visible("welcome"), "starts on the welcome screen");
check((await page.$eval("#version", (n) => n.textContent)) === "XRPL TOOLS v0.7.0", "shows the release");
await shot("1-welcome");
await page.click("#go-server");
check(await visible("server"), "server screen");
await page.type("#host", "203.0.113.10");
await page.type("#password", "secret");
await page.click("#connect");
await wait(200);
check(await page.$eval("#fingerprint-box", (n) => !n.classList.contains("hidden")), "fingerprint is shown before connecting");
await shot("2-fingerprint");
await page.click("#trust");
await wait(200);
check(await page.$eval("#facts-box", (n) => !n.classList.contains("hidden")), "server check shown");
check((await page.evaluate(() => window.__calls.filter((c) => c[0] === "connect").at(-1)[1].trustFingerprint)).startsWith("SHA256:"), "second connect carries the confirmed fingerprint");
await shot("3-server-checked");
await page.click("#facts-next");
check(await visible("site"), "domain screen");
await page.click("#site-next");
check((await page.$eval('[data-for="domain"]', (n) => n.textContent)).includes("domain"), "missing domain is explained");
await page.type("#domain", "localhost");
await page.type("#email", "you@example.com");
await page.click("#site-next");
await wait(200);
check((await page.$eval('[data-for="domain"]', (n) => n.textContent)).includes("domain") && await page.$eval("#dns-box", (n) => n.classList.contains("hidden")), "a release build refuses localhost on the domain screen");
await page.$eval("#domain", (n) => { n.value = ""; });
await page.$eval("#email", (n) => { n.value = ""; });
await page.type("#domain", "tools.example.com");
await page.type("#email", "you@example.com");
await shot("4-domain");
await page.click("#site-next");
await wait(200);
check(await page.$eval("#dns-box", (n) => !n.classList.contains("hidden")), "DNS record to create is shown");
check((await page.$eval("#dns-ip", (n) => n.textContent)) === "203.0.113.10", "with the server's IP");
await shot("5-dns");
await page.evaluate(() => { window.__noFinish = true; });
await page.click("#dns-check");
await wait(300);
check(await visible("install"), "install screen once DNS is right");
await wait(400);
await page.click(".log summary");
await shot("6-install");
await page.evaluate(() => { window.__noFinish = false; });
const call = await page.evaluate(() => window.__calls.find((c) => c[0] === "install")[1]);
check(call.domain === "tools.example.com" && call.email === "you@example.com" && call.checkin === true, "install gets domain, e-mail and check-in");
// finish: a second run that ends
await page.evaluate(() => window.xt.install({}));
await wait(800);
check(await visible("done"), "done screen");
check((await page.$eval("#setup-code", (n) => n.textContent)) === "ABCD-EFGH-JKLM-NPQR", "setup code shown");
await shot("7-done");
await page.click("#open-setup");
await wait(100);
check((await page.evaluate(() => window.__calls.find((c) => c[0] === "open")[1])) === "https://tools.example.com/setup#code=ABCD-EFGH-JKLM-NPQR", "Open setup opens the site with the code after #");
check(problems.length === 0, `no console errors${problems.length ? `: ${problems.join(" | ")}` : ""}`);
await browser.close();
console.log(failed ? `ui: ${failed} failed` : "ui: all good");
process.exit(failed ? 1 : 0);
