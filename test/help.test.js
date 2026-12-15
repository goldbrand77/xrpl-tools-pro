// Help wiki (Sprint 3 R-7xx): rendering, safety of the Markdown, admin-only pages, search index, header icon.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown, adminWallet } from "./helpers/setup.js";
import { loadPages, parseFrontMatter, plainText, fillPlaceholders, fillText, slugify } from "../src/help/wiki.js";

before(resetDatabase);
after(teardown);

describe("help renderer", () => {
  test("front matter, slug and order come from the file", () => {
    const { meta, body } = parseFrontMatter("---\ntitle: A page\ngroup: Start here\nadmin: true\n---\n\nText");
    assert.deepEqual(meta, { title: "A page", group: "Start here", admin: "true" });
    assert.equal(body.trim(), "Text");
    assert.equal(slugify("Send XRP, now!"), "send-xrp-now");
  });

  test("raw HTML and script links in Markdown are never rendered", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "help-"));
    try {
      fs.writeFileSync(
        path.join(dir, "01-evil.md"),
        "---\ntitle: Evil\n---\n<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[click](javascript:alert(1)) [data](data:text/html;base64,PHNjcmlwdD4=) [ok](https://xrpl.army)\n"
      );
      fs.writeFileSync(path.join(dir, "notes.md"), "ignored: no number prefix");
      const pages = loadPages(dir);
      assert.equal(pages.length, 1);
      const { html } = pages[0];
      assert.doesNotMatch(html, /<script|<img|<[^>]*onerror|href="javascript:|href="data:/i);
      assert.match(html, /&lt;script&gt;/);
      assert.match(html, /<a href="https:\/\/xrpl.army" target="_blank" rel="noopener noreferrer">ok<\/a>/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("headings get ids and the page contents list", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "help-"));
    try {
      fs.writeFileSync(path.join(dir, "01-a.md"), "---\ntitle: A\n---\nIntro\n\n## First part\n\nOne\n\n## First part\n\nTwo\n\n```\n## not a heading\n```\n");
      const [page] = loadPages(dir);
      assert.deepEqual(page.toc, [{ id: "first-part", text: "First part" }, { id: "first-part-2", text: "First part" }]);
      assert.match(page.html, /<h2 id="first-part-2">/);
      assert.deepEqual(page.sections.map((s) => s.id), ["", "first-part", "first-part-2"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("placeholders are filled and escaped", () => {
    const values = { appName: "<b>My</b> Tools", cli: "xrpl-tools-staging" };
    assert.equal(fillPlaceholders("{{app}} · sudo {{cli}} update", values), "&lt;b&gt;My&lt;/b&gt; Tools · sudo xrpl-tools-staging update");
    assert.equal(fillPlaceholders("{{app}}", values, false), "<b>My</b> Tools");
    assert.equal(fillText("<i>{{app}}</i>", values), "&lt;i&gt;&lt;b&gt;My&lt;/b&gt; Tools&lt;/i&gt;");
    assert.equal(plainText("1. **Bold** [link](/x)\n- item `code`"), "Bold link item code");
  });

  test("shipped pages: unique slugs, titles, internal links point at real pages", () => {
    const pages = loadPages();
    assert.ok(pages.length >= 9);
    const slugs = new Set(pages.map((p) => p.slug));
    assert.equal(slugs.size, pages.length);
    for (const p of pages) {
      assert.ok(p.title && p.description, `${p.slug} has title and description`);
      for (const [, slug] of p.html.matchAll(/href="\/help\/([a-z0-9-]+)/g)) assert.ok(slugs.has(slug), `${p.slug} links to missing page ${slug}`);
    }
    assert.ok(pages.some((p) => p.admin), "some pages are admin-only");
  });
});

describe("help pages", () => {
  test("index, page, prev/next and the header book icon", async () => {
    const agent = await newAgent();
    const index = await agent.get("/help").expect(200);
    assert.match(index.text, /How to use XRPL TOOLS/);
    assert.match(index.text, /class="icon-link desk active" aria-label="Help and documentation"/);
    assert.match(index.text, /href="\/help\/send-and-receive"/);

    const page = await agent.get("/help/send-and-receive").expect(200);
    assert.match(page.text, /<h1>Send and receive<\/h1>/);
    assert.match(page.text, /aria-current="page">Send and receive/);
    assert.match(page.text, /On this page/);
    assert.match(page.text, /class="prev" href="\/help\/passkey-wallet"/);
    assert.match(page.text, /class="next" href="\/help\/modules"/);

    const home = await agent.get("/").expect(200);
    assert.match(home.text, /href="\/help" class="icon-link desk"/);
    await agent.get("/help/does-not-exist").expect(404);
  });

  test("admin pages: hidden from visitors and users, shown to admins", async () => {
    const visitor = await newAgent();
    await visitor.get("/help/admin-panel").expect(404);
    const vIndex = await visitor.get("/help").expect(200);
    assert.doesNotMatch(vIndex.text, /admin-panel|updates-and-backups/);
    const vSearch = await visitor.get("/help/search.json").expect(200);
    assert.ok(!vSearch.body.pages.some((p) => p.slug === "admin-panel"));
    assert.ok(vSearch.body.pages.some((p) => p.slug === "faq"));

    const user = await newAgent();
    await loginAs(user, xrpl.Wallet.generate().classicAddress);
    await user.get("/help/updates-and-backups").expect(404);

    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    const page = await admin.get("/help/updates-and-backups").expect(200);
    assert.match(page.text, /sudo xrpl-tools update/);
    const search = await admin.get("/help/search.json").expect(200);
    const entry = search.body.pages.find((p) => p.slug === "admin-panel");
    assert.ok(entry && entry.sections.some((s) => s.heading === "Maintenance mode"));
  });

  test("the server command in the help follows XT_CLI", async () => {
    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    process.env.XT_CLI = "xrpl-tools-staging";
    try {
      const page = await admin.get("/help/updates-and-backups").expect(200);
      assert.match(page.text, /sudo xrpl-tools-staging update/);
      assert.doesNotMatch(page.text, /\{\{cli\}\}/);
    } finally {
      delete process.env.XT_CLI;
    }
  });
});

describe("docs", () => {
  test("docs/SETTINGS.md matches src/config/settings.js", async () => {
    const { render } = await import("../scripts/settings-doc.js");
    assert.equal(fs.readFileSync("docs/SETTINGS.md", "utf8"), render(), "run: node scripts/settings-doc.js");
  });
});
