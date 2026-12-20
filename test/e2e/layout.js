// Layout check in real Chrome: no page may be wider than the screen, and cards keep their distance, on phone, tablet and desktop.
//   node test/e2e/layout.js     (needs: npm run dev:services, google-chrome)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";

const PORT = Number(process.env.E2E_PORT || 5894);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.E2E_SCREENSHOTS || "";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xt-layout-"));
process.env.TEST_ENV_OVERRIDES = JSON.stringify({ PUBLIC_URL: BASE, PORT: String(PORT), CUSTOM_DIR: path.join(dir, "custom"), UPDATES_DIR: path.join(dir, "updates") });
const { resetDatabase, newAgent, loginAs, teardown, adminWallet, query, getApp } = await import("../helpers/setup.js");
const { publishSite } = await import("../../src/agent/site.js");

await resetDatabase();
await query("INSERT INTO module_state (module_id, enabled) VALUES ('coding-agent', 1), ('website-builder', 1)");
await query("INSERT INTO app_setting (setting_key, value_json) VALUES ('legal.imprint_page', 'true')");
const site = path.join(path.dirname(new URL(import.meta.url).pathname), "site");
publishSite(new Map(fs.readdirSync(site).map((f) => [f, fs.readFileSync(path.join(site, f))])), { actor: "test" });
const agent = await newAgent();
const { token } = await loginAs(agent, adminWallet.classicAddress);
const [user] = await query("SELECT id FROM users LIMIT 1").catch(() => [{ id: 1 }]);
for (const n of [1, 2]) {
  await query("INSERT INTO webauthn_credential (user_id, wallet_address, credential_id, credential_public_key, last_used_at) VALUES (?, ?, ?, 'x', NOW())", [user.id, adminWallet.classicAddress, `VrdwBxlmzGtUj5nmiO0000000000000000000000${n}`]);
}

const server = getApp().listen(PORT);
// Without the test tool's feature switches: normal Chrome gives the sandboxed frame a process of its own.
const browser = await puppeteer.launch({ ignoreDefaultArgs: puppeteer.defaultArgs().filter((a) => a.startsWith("--disable-features")), executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
let failures = 0;
try {
  await browser.setCookie({ name: "xt_session", value: token, domain: "localhost", path: "/" });
  const page = await browser.newPage();
  await browser.setCookie({ name: "xt_cookies", value: (await agent.get("/")).text.match(/data-version="(\w+)"/)[1], domain: "localhost", path: "/" });
  const open = async (url, width) => {
    await page.setViewport({ width, height: 850, isMobile: width < 700, hasTouch: width < 700 });
    await page.goto(`${BASE}${url}`, { waitUntil: "load" });
    await new Promise((r) => setTimeout(r, 350));
  };
  const measure = () => page.evaluate(() => {
    const out = [];
    const shown = (e) => e && e.getClientRects().length > 0;
    const name = (e) => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""}${e.classList.length ? `.${[...e.classList].join(".")}` : ""}`;
    const width = document.documentElement.clientWidth;
    for (const n of document.body.childNodes) if (n.nodeType === 3 && n.textContent.trim()) out.push(`loose text on the page: ${n.textContent.trim().slice(0, 60)}`);
    if (!document.querySelector('script[src^="/js/connect.js"]')) out.push("the Connect script is missing");
    if (document.documentElement.scrollWidth > width) {
      const wide = [...document.querySelectorAll("body *")].filter((e) => shown(e) && e.getBoundingClientRect().right > width + 1);
      out.push(`wider than the screen (${document.documentElement.scrollWidth} > ${width}): ${wide.slice(-3).map(name).join(", ")}`);
    }
    for (const card of document.querySelectorAll(".card, .cards, .tabs")) {
      if (!shown(card)) continue;
      const a = card.getBoundingClientRect();
      for (const e of card.querySelectorAll("button, a, input, table, p, code")) {
        if (shown(e) && !e.closest(".table-scroll, .code-block, pre, .tabs") && e.getBoundingClientRect().right > a.right + 1) out.push(`${name(e)} sticks out of ${name(card)}`);
      }
      for (const e of card.querySelectorAll(".table-scroll")) {
        let n = e.nextElementSibling;
        while (n && !shown(n)) n = n.nextElementSibling;
        if (shown(e) && n && n.getBoundingClientRect().top - e.getBoundingClientRect().bottom < 8) out.push(`${name(n)} touches the table in ${name(card)}`);
      }
      let next = card.nextElementSibling;
      while (next && !shown(next)) next = next.nextElementSibling;
      if (!next) continue;
      let b = next.getBoundingClientRect();
      if (next.getAttribute("role") === "tabpanel") b = next.firstElementChild.getBoundingClientRect();
      const below = b.top >= a.bottom - 1;
      const gap = below ? b.top - a.bottom : b.left - a.right;
      if (gap < 10) out.push(`only ${Math.round(gap)} px between ${name(card)} and ${name(next)}`);
    }
    return [...new Set(out)];
  });
  const pages = ["/", "/p/calculator", "/account#send", "/account#receive", "/account#history", "/account#security", "/get-app", "/support", "/terms", "/privacy", "/risk", "/imprint", "/help", "/help/coding-agent", "/help/legal-pages", "/help/admin-panel", "/wallet/create",
    "/admin", "/admin/messages", "/admin/settings", "/admin/settings/legal", "/admin/settings/webauthn", "/admin/settings/agent", "/admin/builder", "/admin/pages", "/admin/website", "/admin/modules", "/admin/modules/coding-agent", "/admin/modules/website-builder", "/admin/updates", "/admin/admins", "/admin/audit"];
  for (const url of pages) {
    const found = [];
    for (const width of [320, 390, 768, 1280]) {
      await page.goto("about:blank");
      await open(url, width);
      if (url.includes("#")) await page.evaluate((t) => document.getElementById(`tab-${t}`).click(), url.split("#")[1]);
      await new Promise((r) => setTimeout(r, 100));
      const title = await page.title();
      if (/not found/i.test(title)) found.push("page not found");
      for (const f of await measure()) found.push(`${width}: ${f}`);
      if (SHOTS && width === Number(process.env.E2E_SHOT_WIDTH || 390)) await page.screenshot({ path: path.join(SHOTS, `layout${url.replace(/[/#]/g, "-")}.png`), fullPage: true });
    }
    failures += found.length;
    console.log(`${found.length ? "  ✘" : "  ✔"} ${url}${found.map((f) => `\n      ${f}`).join("")}`);
  }
  // Own pages get their full height, whoever is first: the page in the frame or our script.
  const slow = await browser.newPage();
  await slow.setViewport({ width: 1280, height: 900 });
  await slow.setRequestInterception(true);
  slow.on("request", (r) => setTimeout(() => r.continue().catch(() => {}), r.url().includes("/js/page.js") ? 1200 : 0));
  await slow.goto(`${BASE}/`, { waitUntil: "load" });
  await new Promise((r) => setTimeout(r, 600));
  const inside = await (await (await slow.$(".site-frame")).contentFrame()).evaluate(() => [document.documentElement.scrollHeight, innerHeight]);
  if (inside[0] > inside[1] + 1 || (await slow.$eval(".site-frame", (f) => f.style.height)) === "") { failures++; console.log("  ✘ own page with a slow script: cut off", inside); } else console.log("  ✔ own page with a slow script has its full height");
  await slow.close();

  const check = (ok, label, info = "") => { if (!ok) failures++; console.log(`${ok ? "  ✔" : "  ✘"} ${label} ${ok ? "" : info}`); };
  const shot = (n) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${n}.png`) });
  // The cookie panel: by itself only where the law asks for consent, hides nothing at the end of the page, and keeps the answer.
  const panelOpen = () => page.$eval("#cookie-notice", (p) => !p.hidden);
  const stored = async () => (await browser.cookies()).find((c) => c.name === "xt_cookies")?.value;
  const version = await page.$eval("#cookie-notice", (p) => p.dataset.version);
  await browser.deleteCookie({ name: "xt_cookies", value: version, domain: "localhost", path: "/" });
  const ask = "Europe/Berlin Europe/London Atlantic/Canary Europe/Istanbul America/Sao_Paulo Asia/Seoul Asia/Shanghai Asia/Kolkata Asia/Bangkok Asia/Saigon Asia/Jakarta Asia/Riyadh Asia/Dubai Africa/Johannesburg Africa/Nairobi Africa/Lagos America/Toronto America/Buenos_Aires America/Mexico_City UTC".split(" ");
  const quiet = "America/Chicago America/New_York America/Vancouver Asia/Tokyo Australia/Sydney Pacific/Auckland Asia/Singapore America/Bogota".split(" ");
  const wrong = [];
  for (const zone of [...ask, ...quiet]) {
    await page.emulateTimezone(zone);
    await page.goto(`${BASE}/support`, { waitUntil: "load" });
    if ((await panelOpen()) !== ask.includes(zone)) wrong.push(zone);
  }
  check(!wrong.length, `cookie panel: asks in ${ask.length} time zones, stays away in ${quiet.length}`, wrong.join(", "));
  await page.emulateTimezone("Europe/Berlin");
  for (const width of [320, 390, 1280]) {
    await open("/support", width);
    await shot(`cookies-${width}`);
    const end = () => page.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); const b = document.getElementById("cookie-notice").getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, footer: document.querySelector(".footer").getBoundingClientRect().bottom, w: document.documentElement.clientWidth, h: innerHeight }; });
    const ok = (r) => r.footer <= r.top + 1 && r.left >= 0 && r.right <= r.w && r.bottom <= r.h;
    let r = await end();
    check(ok(r) && r.bottom - r.top < r.h / 2, `cookie panel at ${width}: fits, the footer stays reachable`, JSON.stringify(r));
    await page.click('[data-cookies="adjust"]');
    await new Promise((x) => setTimeout(x, 200));
    r = await end();
    check(r.top > 56 && r.bottom <= r.h && (await page.$eval(".cookie-details", (d) => d.innerText.includes("xt_session"))), `cookie panel at ${width}: the details fit below the header`, JSON.stringify(r));
    await shot(`cookies-${width}-details`);
  }
  await open("/support", 1280);
  await page.click("#cookie-notice .switch input[name=functional]");
  await page.click('[data-cookies="save"]');
  check(!(await panelOpen()) && (await stored()) === `${version}.functional`, "cookie panel: Save selection keeps exactly the selection", await stored());
  await open("/support", 1280);
  check(!(await panelOpen()), "cookie panel: the answer is remembered");
  await page.click("#cookie-menu summary");
  await page.click("[data-open-cookies]");
  check((await panelOpen()) && (await page.$eval("input[name=functional]", (i) => i.checked)), "cookie panel: the footer opens it again with the saved choice");
  await page.click('[data-cookies="all"]');
  check((await stored()) === `${version}.performance.functional.advertising`, "cookie panel: Accept all", await stored());
  for (const width of [320, 390, 1280]) {
    await open("/support", width);
    const y = await page.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); return scrollY; });
    await page.click("#cookie-menu summary");
    await new Promise((x) => setTimeout(x, 150));
    const d = await page.evaluate(() => { const b = document.querySelector(".foot-drop").getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, h: innerHeight, y: scrollY, w: document.documentElement.clientWidth, text: document.querySelector(".foot-drop").innerText }; });
    check(d.left >= 0 && d.right <= d.w && d.top > 56 && d.bottom < d.h && d.y === y && /Allowed: necessary, performance/.test(d.text), `cookie menu at ${width}: inside the screen, shows the choice`, JSON.stringify(d));
    await shot(`cookies-menu-${width}`);
  }
  await page.click("[data-withdraw-cookies]");
  check((await stored()) === version && /Consent withdrawn\. Allowed: necessary\./.test(await page.$eval("#cookie-state", (e) => e.textContent)), "cookie menu: one click withdraws the consent", await stored());
  await shot("cookies-menu-withdrawn");
  await page.click("[data-open-cookies]");
  await page.click('[data-cookies="necessary"]');
  check((await stored()) === version, "cookie panel: Only necessary", await stored());
  await page.emulateTimezone("America/Chicago");

  // The admin menu on a phone: content first, one tap to the menu, search to a single setting.
  await open("/admin/messages", 390);
  const top = await page.$eval("h1", (h) => Math.round(h.getBoundingClientRect().top));
  check(top < 200, "phone: the page starts at the top, not below the menu", top);
  await shot("nav-1-page");
  await page.click("[data-open-menu]");
  const rows = await page.$$eval("#mobile-menu .an a, #mobile-menu .an summary", (l) => l.filter((e) => e.checkVisibility()).length);
  check(rows <= 8, "phone: the admin menu opens short", rows);
  await shot("nav-2-menu");
  await page.type("#mobile-menu .an-find", "maint");
  await page.waitForSelector("#mobile-menu .an-found a");
  await shot("nav-3-search");
  await Promise.all([page.waitForNavigation(), page.keyboard.press("Enter")]);
  await new Promise((r) => setTimeout(r, 500));
  const field = await page.$eval(".field.found", (f) => ({ text: f.innerText, top: f.getBoundingClientRect().top }));
  check(/Maintenance mode/.test(field.text) && field.top > 56 && field.top < 700, "phone: the search leads to the single setting", JSON.stringify(field));
  await shot("nav-4-setting");
  await page.click(".menu-toggle");
  await page.evaluate(() => [...document.querySelectorAll("#mobile-menu .an-all a")].find((a) => a.textContent.trim().startsWith("Send and receive")).click());
  await new Promise((r) => setTimeout(r, 500));
  check(await page.evaluate(() => document.getElementById("mobile-menu").hidden && document.querySelector(".side .an-all a.active")?.textContent.trim() === "Send and receive" && document.querySelector("h1").textContent === "Send and receive"), "phone: a settings topic opens its own page and is marked");
  await page.goto("about:blank");
  await open("/admin/settings/xaman", 1280);
  check(await page.$eval("#admin-nav", (n) => n.getBoundingClientRect().top > 56 && n.getBoundingClientRect().top < 120), "desktop: the menu stays in view on a long page");
  await shot("nav-5-desktop-settings");
  await open("/admin/settings/modules", 1280);
  check(await page.evaluate(() => { const a = document.querySelector("#admin-nav a.active").getBoundingClientRect(); return scrollY === 0 && a.top > 60 && a.bottom < innerHeight && document.elementFromPoint(a.left + 20, a.top + 10)?.matches("a.active"); }), "desktop: the last topic is in view in the menu");
  await shot("nav-7-last-topic");
  await open("/admin/website", 1280);
  check(await page.evaluate(() => !document.querySelector("#admin-nav details:last-of-type").open), "desktop: the settings list is folded outside of Settings");
  await shot("nav-6-desktop");
} catch (err) {
  failures++;
  console.error(err);
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
  await teardown();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failures ? `\nFAILED: ${failures}` : "\nLAYOUT PASSED");
process.exit(failures ? 1 : 0);
