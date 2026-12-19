// Website Builder: design, menu, logo, start page as Home.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown, adminWallet, query } from "./helpers/setup.js";
import { TEMPLATES, contrast, parseDesign, themeCss, themeVars } from "../src/site/theme.js";
import { logoType, menuLabel, menuSuggestions, pageHref, parseMenu, siteConfig } from "../src/site/config.js";
import { publishSite, unpublish } from "../src/agent/site.js";
import { resetModuleCache } from "../src/modules/builtin.js";

let dir, admin;
const post = (url, body, status = 200) => admin.postJson(`/admin/website${url}`, body).expect(status);
const raw = (data, status = 200) => admin.post("/admin/website/logo").set("X-CSRF-Token", admin.csrf).set("Content-Type", "application/octet-stream").send(data).expect(status);
const module = (id, action, extra = {}) => admin.post(`/admin/modules/${id}/${action}`).type("form").send({ _csrf: admin.csrf, confirm: "yes", ...extra }).expect(303);

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "xt-web-"));
  process.env.CUSTOM_DIR = path.join(dir, "custom");
  process.env.UPDATES_DIR = path.join(dir, "updates");
  await resetDatabase();
  resetModuleCache();
  admin = await newAgent();
  await loginAs(admin, adminWallet.classicAddress);
});
after(async () => {
  delete process.env.CUSTOM_DIR;
  delete process.env.UPDATES_DIR;
  await teardown();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("design", () => {
  test("every template is readable: text, second text, links, buttons, states", () => {
    for (const id of Object.keys(TEMPLATES)) {
      const v = themeVars(parseDesign({ template: id }));
      for (const on of ["--bg", "--panel"]) {
        for (const k of ["--text", "--muted"]) assert.ok(contrast(v[k], v[on]) >= 4.5, `${id} ${k} on ${on}: ${contrast(v[k], v[on]).toFixed(2)}`);
        for (const k of ["--accent", "--ok", "--warn", "--bad"]) assert.ok(contrast(v[k], v[on]) >= 4.5, `${id} ${k} on ${on}: ${contrast(v[k], v[on]).toFixed(2)}`);
      }
      assert.ok(contrast(v["--accent-ink"], v["--accent"]) >= 4.5, `${id} button`);
    }
  });

  test("unreadable colors and anything that is not a color are refused", () => {
    assert.throws(() => parseDesign({ template: "midnight", colors: { text: "#101010" } }), /hard to read/);
    assert.throws(() => parseDesign({ template: "daylight", colors: { accent: "#f0f0f0" } }), /Links/);
    assert.throws(() => parseDesign({ colors: { bg: "red;}body{display:none" } }), /color like/);
    for (const bad of [{ template: "__proto__" }, { template: "constructor" }, { font: "x" }, { corners: "toString" }]) assert.throws(() => parseDesign(bad), /Unknown/);
    assert.doesNotMatch(themeCss(parseDesign({})), /[<>]|url\(/);
  });
});

describe("menu and logo checks", () => {
  test("menu targets", () => {
    const ok = [{ label: "Home", href: "/" }, { label: "About", href: "/p/about" }, { label: "Start", href: "/p/" }, { label: "X", href: "https://example.com/a?b=c" }];
    assert.deepEqual(parseMenu(ok), ok);
    for (const href of ["javascript:alert(1)", "http://example.com", "//evil.test", "/admin", "/p/../admin", "/p/.env", "https://user:pw@evil.test/", "", "data:text/html,x"]) assert.throws(() => parseMenu([{ label: "x", href }]), undefined, href);
    assert.throws(() => parseMenu([{ label: "", href: "/" }]), /name/);
    assert.throws(() => parseMenu([{ label: "<b>", href: "/" }]), /name/);
    assert.throws(() => parseMenu(Array(7).fill({ label: "x", href: "/" })), /up to 6/);
  });
  test("new pages are suggested with a short name", () => {
    assert.deepEqual(["index.html", "about.html", "news/index.html", "news/may.html"].map(pageHref), ["/p/", "/p/about", "/p/news", "/p/news/may"]);
    assert.equal(menuLabel("Stay safe from scams – XRPL TOOLS"), "Stay safe from scams");
    assert.equal(menuLabel("Self-made tools for the whole community"), "Self-made tools for the");
    assert.equal(menuLabel("x".repeat(40)).length, 24);
    const pages = [{ file: "index.html", title: "Home", added: true }, { file: "about.html", title: "About", added: true }, { file: "news/index.html", title: "", added: false }];
    const list = menuSuggestions(pages, [{ label: "Us", href: "/p/about" }]);
    assert.deepEqual(list, [{ href: "/p/news", label: "news/index", added: false }]);
    assert.doesNotThrow(() => parseMenu(menuSuggestions(pages, []).map(({ href, label }) => ({ href, label }))));
  });
  test("logo type comes from the content", () => {
    assert.equal(logoType(fs.readFileSync("public/assets/logo/icon-32.png")), "png");
    assert.equal(logoType(fs.readFileSync("public/assets/logo/logo.svg")), "svg");
    assert.equal(logoType(Buffer.from("<html><script>alert(1)</script>")), null);
  });
});

describe("module", () => {
  test("design and logo without any module; the menu needs the Website Builder", async () => {
    const page = (await admin.get("/admin/website").expect(200)).text;
    assert.match(page, /<h1>Design<\/h1>/);
    assert.doesNotMatch(page, /id="s-menu"/);
    assert.match((await admin.get("/admin").expect(200)).text, /href="\/admin\/website"/);
    await post("/menu", { menu: [{ label: "Club", href: "/" }] }, 404);
    await post("/design", { template: "daylight" });
    await raw(fs.readFileSync("public/assets/logo/icon-32.png"));
    const home = (await (await newAgent()).get("/").expect(200)).text;
    assert.match(home, /theme\.css\?v=/);
    assert.match(home, /src="\/brand\/[0-9a-f]{16}\.png"/);
    assert.doesNotMatch(home, /Get this App/);
    await (await newAgent()).get(home.match(/\/brand\/[0-9a-f]{16}\.png/)[0]).expect(200);
    await post("/logo/remove", {});
    await post("/design", { template: "midnight" });
    assert.doesNotMatch((await (await newAgent()).get("/").expect(200)).text, /theme\.css/, "the standard design needs no extra style sheet");
  });

  test("needs the Coding Agent, and keeps it on", async () => {
    await admin.get("/get-app").expect(404);
    assert.match((await module("website-builder", "enable")).headers.location, /error=requires/);
    assert.match((await admin.get("/admin/modules/website-builder").expect(200)).text, /This module needs/);
    await module("coding-agent", "enable");
    assert.equal((await module("website-builder", "enable")).headers.location, "/admin/modules/website-builder");
    assert.match((await module("coding-agent", "disable")).headers.location, /error=used/);
    await admin.get("/admin/website").expect(200);
  });

  test("only admins", async () => {
    const user = await newAgent();
    await loginAs(user, xrpl.Wallet.generate().classicAddress);
    await user.get("/admin/website").expect(403);
    await user.postJson("/admin/website/menu", { menu: [] }).expect(403);
  });

  test("design and menu change the site; fixed entries stay", async () => {
    await post("/design", { template: "daylight", colors: { accent: "#8a1c5b" }, corners: "round" });
    await post("/design", { template: "daylight", colors: { text: "#ffffff" } }, 400);
    await post("/menu", { menu: [{ label: "Our <i>club", href: "/" }] }, 400);
    await post("/menu", { menu: [{ label: "Club", href: "/" }, { label: "Partner", href: "https://example.com/" }] });
    const visitor = await newAgent();
    const home = (await visitor.get("/").expect(200)).text;
    assert.match(home, /<a href="\/" class="active">Club<\/a><a href="https:\/\/example\.com\/" class="" target="_blank" rel="noopener noreferrer">Partner<\/a>/);
    assert.match(home, /Get this App/);
    assert.match(home, /class="credit">Created with/);
    assert.doesNotMatch(home, />My Account</);
    assert.match((await admin.get("/")).text, /My Account[\s\S]*Get this App[\s\S]*Admin/);
    const css = await visitor.get(home.match(/href="(\/theme\.css[^"]+)"/)[1]).expect(200);
    assert.match(css.text, /--accent:#8a1c5b/);
    assert.match(css.text, /color-scheme:light/);
    await visitor.get("/get-app").expect(200);
  });

  test("logo: checked, sandboxed when opened directly, removable", async () => {
    await raw(Buffer.from("<html>"), 400);
    await raw(Buffer.alloc(600 * 1024), 413);
    await raw(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
    const url = (await admin.get("/")).text.match(/class="brand-logo" src="(\/brand\/[0-9a-f]{16}\.svg)"/)[1];
    const img = await (await newAgent()).get(url).expect(200);
    assert.match(img.headers["content-security-policy"], /^sandbox; default-src 'none'/);
    await admin.get("/brand/..%2fsite.json").expect(404);
    await post("/logo/remove", {});
    await admin.get(url).expect(404);
    assert.match((await admin.get("/")).text, /icon-64\.png/);
  });

  test("the published start page becomes Home and gets the design", async () => {
    publishSite(new Map([["index.html", Buffer.from("<!doctype html><html><head><title>Our club</title></head><body>Hi</body></html>")]]), { actor: "test" });
    const home = (await (await newAgent()).get("/").expect(200)).text;
    assert.match(home, /<title>Our club/);
    assert.match(home, /src="\/p-content\/index\.html"/);
    const content = (await (await newAgent()).get("/p-content/index.html").expect(200)).text;
    assert.match(content, /^<!doctype html><html><head><style>:root\{color-scheme:light;[^<]*--accent:#8a1c5b/);
  });

  test("entries of pages that are offline are left out of the menu", async () => {
    await post("/menu", { menu: [{ label: "Home", href: "/" }, { label: "Our events", href: "/p/events" }, { label: "Old page", href: "/p/gone" }] });
    publishSite(new Map([["index.html", Buffer.from("<title>a</title>")], ["events.html", Buffer.from("<title>b</title>")]]), { actor: "test" });
    const text = async () => (await (await newAgent()).get("/help").expect(200)).text;
    let page = await text();
    assert.match(page, /Our events/);
    assert.doesNotMatch(page, /Old page/);
    unpublish();
    page = await text();
    assert.doesNotMatch(page, /Our events/);
    assert.equal(siteConfig().menu.length, 3);
  });

  test("a damaged file falls back to the standard look; switching off keeps design and logo, settings stay", async () => {
    const file = path.join(process.env.CUSTOM_DIR, "site.json");
    const good = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, JSON.stringify({ menu: [{ label: "x", href: "javascript:1" }], design: { template: "nope" }, logo: "../../x" }));
    assert.deepEqual([siteConfig().menu[0].href, siteConfig().design.template, siteConfig().logo], ["/", "midnight", null]);
    fs.writeFileSync(file, good + " ");
    await module("website-builder", "disable");
    const home = (await (await newAgent()).get("/").expect(200)).text;
    assert.doesNotMatch(home, /Get this App|<iframe/);
    assert.match(home, /theme\.css/, "the design is not part of the module");
    assert.equal(siteConfig().design.template, "daylight");
    const audit = (await query("SELECT action FROM admin_audit_log")).map((a) => a.action);
    for (const a of ["SITE_DESIGN", "SITE_MENU", "SITE_LOGO", "SITE_LOGO_REMOVE"]) assert.ok(audit.includes(a), a);
  });
});

test("help page for admins", async () => {
  const agent = await newAgent();
  await agent.get("/help/website-builder").expect(404);
  await loginAs(agent, adminWallet.classicAddress);
  await agent.get("/help/website-builder").expect(200);
});
