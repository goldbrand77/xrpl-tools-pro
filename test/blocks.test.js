// Website Builder: ready-made blocks. Text stays text, own content is never touched, the draft stays the only place.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown, adminWallet, query } from "./helpers/setup.js";
import { startDaemon } from "../src/agent/daemon.js";
import { draft, putDraft, readDraft } from "../src/agent/client.js";
import { reviewSite } from "../src/agent/review.js";
import { resetModuleCache } from "../src/modules/builtin.js";
import { coverName } from "../src/site/youtube.js";
import { currentVersion, listVersions, publishSite } from "../src/agent/site.js";
import { saveSite, siteConfig } from "../src/site/config.js";
import { BLOCKS, blockWarnings, cleanBlock, emptyPage, fileName, readPage, writePage } from "../src/site/blocks.js";

const slots = (blocks) => blocks.map((b, i) => `<!--xt-block:${i}-->`).join("\n");
const page = (blocks, o = {}) => writePage(o.html || emptyPage(), { title: "T", file: "index.html", blocks, body: slots(blocks), ...o });
const block = (type, data) => ({ type, data: cleanBlock(type, data) });

describe("blocks", () => {
  test("every block can be written, read again and written the same way", () => {
    for (const [type, def] of Object.entries(BLOCKS)) {
      const one = page([block(type, def.sample)]);
      const { body, blocks } = readPage(one);
      assert.deepEqual(blocks, [block(type, def.sample)], type);
      assert.equal(page(blocks, { html: one, body }), one, `${type}: saving again changes nothing`);
    }
  });

  test("text is text: no field can bring in code or leave its comment", () => {
    const evil = `--> <script>alert(1)</script> <!-- /block --> "onerror='x' &lt; {{x}} $& $1`;
    for (const [type, def] of Object.entries(BLOCKS)) {
      const fill = (list) => Object.fromEntries(list.map((f) => [f.key, { line: evil.slice(0, f.max), area: evil, image: "a.png", link: "https://example.com/?a=1&b=2", video: "https://youtu.be/IcD3lg08Ru8", date: "2030-01-01T10:00:00.000Z", yes: true, choice: "<b>" }[f.type]]));
      const data = cleanBlock(type, { ...fill(def.fields), items: def.items && [fill(def.items.fields)] });
      const html = page([{ type, data }]);
      const body = html.slice(html.indexOf("<body"));
      assert.equal(body.match(/<script/g), null, type);
      assert.equal(body.match(/<!--/g).length, 2, type);
      assert.doesNotMatch(body.replace(/"[^"]*"/g, '""'), / on\w+=/, type);
      assert.deepEqual(readPage(html).blocks, [{ type, data }], type);
    }
  });

  test("links, images, dates and lengths are checked", () => {
    const hero = (d) => cleanBlock("hero", d);
    for (const link of ["about.html", "news/a.html#top", "/account", "/help/faq", "https://example.com/a?b=c"]) assert.equal(hero({ link }).link, link);
    for (const link of ["javascript:alert(1)", "//evil.test", "http://example.com", "../x.html", "/../x", "https://u:p@evil.test/", "data:text/html,x", "x.php", "https://a b.test"]) assert.throws(() => hero({ link }), /choose a page|not valid/, link);
    for (const image of ["../a.png", "https://x.test/a.png", "a.html", ".env", "a b.png"]) assert.throws(() => hero({ image }), /image/, image);
    assert.throws(() => cleanBlock("countdown", { date: "tomorrow" }), /date/);
    assert.throws(() => hero({ title: "x".repeat(121) }), /Welcome, Title: use up to 120/);
    assert.throws(() => cleanBlock("pricing", { items: [{}, {}, {}, {}, {}] }), /up to 4/);
    assert.throws(() => cleanBlock("constructor", {}), /Unknown/);
    assert.deepEqual(Object.keys(hero({ extra: 1, __proto__: { x: 1 } })), BLOCKS.hero.fields.map((f) => f.key));
  });

  test("videos: only YouTube, kept as a plain address", () => {
    const video = (v) => cleanBlock("slider", { items: [{ video: v }] }).items[0].video;
    for (const v of ["https://www.youtube.com/watch?v=IcD3lg08Ru8", "https://youtu.be/IcD3lg08Ru8?si=abc", "https://m.youtube.com/watch?list=x&v=IcD3lg08Ru8&t=3s", "https://www.youtube.com/shorts/IcD3lg08Ru8", "https://www.youtube-nocookie.com/embed/IcD3lg08Ru8", "https://www.youtube.com/live/IcD3lg08Ru8"]) assert.equal(video(v), "https://www.youtube.com/watch?v=IcD3lg08Ru8", v);
    for (const v of ["https://evil.test/watch?v=IcD3lg08Ru8", "https://youtube.com.evil.test/watch?v=IcD3lg08Ru8", "javascript:alert(1)", "https://www.youtube.com/watch?v=short", "https://www.youtube.com/@channel"]) assert.throws(() => video(v), /YouTube/, v);
    const html = page([block("slider", { items: [{ video: "https://youtu.be/IcD3lg08Ru8", title: "Song" }] })]);
    assert.match(html, /data-video="IcD3lg08Ru8"/);
    assert.match(html, /receives your IP address/);
    assert.doesNotMatch(html, /<iframe|ytimg/, "nothing is loaded from YouTube by the page");
  });

  test("own content stays exactly as it is; blocks stand where their place is", () => {
    const own = '<!doctype html>\n<html lang="de"><head><meta charset="utf-8"><title>Mine &amp; yours</title><link rel="stylesheet" href="style.css"></head>\n<body class="a">\n<main><h1>Hi $& there</h1></main>\n<script src="x.js"></script>\n</body></html>';
    const { body, blocks } = readPage(own);
    assert.equal(blocks.length, 0);
    const two = [block("faq", BLOCKS.faq.sample), block("hero", { title: "Second" })];
    const html = writePage(own, { title: "New <title> $&", file: "index.html", body: `<!--xt-block:0-->${body.replace("</main>", "<!--xt-block:1--></main>")}`, blocks: two });
    assert.match(html, /<main><h1>Hi \$& there<\/h1><!-- block:hero[\s\S]*<\/main>\n<script src="x.js"><\/script>/);
    assert.match(html, /<html lang="de">[\s\S]*<title>New &lt;title&gt; \$&amp;<\/title>[\s\S]*style\.css[\s\S]*blocks\.css[\s\S]*<body class="a">/);
    assert.match(html, /<h2>Second<\/h2>/, "the page has its h1 already");
    assert.deepEqual(readPage(html).blocks, two);
    for (const bad of ["", "<!--xt-block:0-->", "<!--xt-block:0--><!--xt-block:0-->", "<!--xt-block:0--><!--xt-block:2-->"]) assert.throws(() => writePage(own, { title: "x", file: "index.html", body: bad, blocks: two }), /not complete/, bad);
  });

  test("a block changed by hand becomes own content", () => {
    const html = page([block("text", { title: "One", text: "Two" })]).replace("<p>Two</p>", "<p>Two, by hand</p>");
    const { body, blocks } = readPage(html);
    assert.equal(blocks.length, 0);
    assert.match(body, /by hand/);
    assert.doesNotMatch(page(blocks, { html, body }), /block:text/);
  });

  test("hints before publishing, file names", () => {
    const html = page([block("faq", BLOCKS.faq.sample), block("text", { title: "Examples of our work", image: "gone.png" }), block("gallery", { items: [{}] })]);
    assert.deepEqual(blockWarnings(html, () => false), ["FAQ: there is still an example text.", "Text: the image gone.png is missing.", "Gallery: there are no images yet."]);
    assert.equal(reviewSite(new Map([["index.html", Buffer.from(html)]])).warnings.length, 3);
    assert.equal(reviewSite(new Map([["index.html", Buffer.from(page([block("text", { title: "Hello", text: "Real text." })]))]])).warnings.length, 0);
    const taken = new Set();
    for (const [title, name] of [["Start", "index.html"], ["Über uns & mehr!", "uber-uns-mehr.html"], ["Über uns & mehr", "uber-uns-mehr-2.html"], ["日本", "page.html"]]) {
      assert.equal(fileName(title, taken), name);
      taken.add(name);
    }
  });
});

describe("editor", () => {
  let dir, daemon, admin;
  const P = "/admin/pages";
  const state = async (file = "") => (await admin.get(`${P}/state?page=${file}`).expect(200)).body;
  const post = async (url, body, status = 200) => (await admin.postJson(`${P}${url}`, body).expect(status)).body;
  const text = async (f) => (await readDraft(f)).toString("utf8");

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "xt-blk-"));
    process.env.CUSTOM_DIR = path.join(dir, "custom");
    process.env.UPDATES_DIR = path.join(dir, "updates");
    await resetDatabase();
    await query("INSERT INTO module_state (module_id, enabled) VALUES ('coding-agent', 1), ('website-builder', 1)");
    resetModuleCache();
    daemon = await startDaemon({ AGENT_DIR: path.join(dir, "agent"), AGENT_TOOLS_DIR: path.join(dir, "tools"), AGENT_QUIET: "1" });
    process.env.AGENT_SOCKET = daemon.paths.control;
    admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
  });
  after(async () => {
    daemon?.stop();
    for (const k of ["CUSTOM_DIR", "UPDATES_DIR", "AGENT_SOCKET"]) delete process.env[k];
    await teardown();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("admins only", async () => {
    const user = await newAgent();
    await loginAs(user, xrpl.Wallet.generate().classicAddress);
    await user.get(P).expect(403);
    await user.postJson(`${P}/new`, { title: "x" }).expect(403);
    assert.match((await admin.get(P).expect(200)).text, /Build pages from ready-made blocks/);
    await admin.post(`${P}/new`).send({ title: "x" }).expect(403); // without the security token
  });

  test("new page, save, only what changed is accepted", async () => {
    assert.equal((await state()).page, null);
    await post("/new", { title: " " }, 400);
    assert.equal((await post("/new", { title: "Our club" })).file, "index.html");
    assert.deepEqual((await draft()).files.map((f) => f.path), ["blocks.css", "blocks.js", "index.html"]);
    const { page: p } = await state();
    assert.equal(p.title, "Our club");
    const blocks = [...p.blocks, { type: "faq", data: { title: "Questions", items: [{ title: "Why?", text: "Because." }] } }];
    const r = await post("/save", { file: p.file, title: "Club & friends", sha: p.sha, blocks, body: slots(blocks) });
    assert.match(await text("index.html"), /<h1>Our club<\/h1>[\s\S]*<summary>Why\?<\/summary>/);
    assert.equal((await state()).page.title, "Club & friends");
    assert.match((await post("/save", { file: p.file, title: "x", sha: p.sha, blocks, body: slots(blocks) }, 409)).error, /changed somewhere else/);
    assert.match((await post("/save", { file: p.file, title: "x", sha: r.sha, body: "<!--xt-block:0-->", blocks: [{ type: "hero", data: { link: "javascript:1" } }] }, 400)).error, /Welcome, Button leads to/);
    assert.equal((await state()).page.sha, r.sha, "a refused change saves nothing");
    await post("/save", { file: "../x.html", title: "x", sha: r.sha, body: "", blocks: [] }, 400);
  });

  test("pages from the agent: their content can be changed, large pages too", async () => {
    await putDraft("agent.html", "<!doctype html><title>Agent</title><h1>Made by the agent</h1>");
    const { page: p } = await state("agent.html");
    assert.deepEqual([p.body, p.blocks], ["<h1>Made by the agent</h1>", []]);
    const save = (body, blocks, status = 200) => post("/save", { file: p.file, title: "Agent", sha: p.sha, body, blocks }, status);
    await save(undefined, [], 400);
    await save("<!--xt-block:0-->", [], 400);
    const long = "x".repeat(400_000);
    await save(`<!--xt-block:0--><h1>Changed</h1><p>${long}</p>`, [{ type: "countdown", data: { title: "Soon" } }]);
    const html = await text("agent.html");
    assert.match(html, /<title>Agent<\/title>[\s\S]*<h2>Soon<\/h2>[\s\S]*<h1>Changed<\/h1>/);
    assert.ok(html.includes(long));
  });

  test("after an update all pages get the new blocks together; nothing else changes", async () => {
    const now = await text("agent.html");
    const css = await text("blocks.css");
    const { createHash } = await import("node:crypto");
    const old = now.replace("<h2>Soon</h2>", "<h2 class=\"old\">Soon</h2>").replace(/(<!-- block:countdown )[0-9a-f]{12}( .*-->\n)([\s\S]*?)(\n<!-- \/block)/, (all, a, b, inner, z) => a + createHash("sha256").update(inner).digest("hex").slice(0, 12) + b + inner + z);
    assert.notEqual(old, now);
    await putDraft("agent.html", Buffer.from(old));
    await state();
    assert.equal(await text("agent.html"), old, "nothing to do while the styles are the same");
    await putDraft("blocks.css", "/* an older one */");
    await state();
    assert.equal(await text("agent.html"), now);
    assert.equal(await text("blocks.css"), css);
  });

  test("only pages with a page frame may show YouTube", async () => {
    const csp = async (url) => (await admin.get(url)).headers["content-security-policy"];
    assert.match(await csp(P), /frame-src 'self' https:\/\/www\.youtube-nocookie\.com/);
    assert.doesNotMatch(await csp("/account"), /youtube/);
  });

  test("the preview image of a video is fetched once, by this server only", async () => {
    const asked = [];
    const real = globalThis.fetch;
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    globalThis.fetch = async (url) => {
      asked.push(String(url));
      if (url.includes("badbadbad00")) return new Response("<html>", { headers: { "content-type": "text/html" } });
      return url.includes("maxres") ? new Response("", { status: 404 }) : new Response(jpg, { headers: { "content-type": "image/jpeg" } });
    };
    try {
      const file = (await post("/new", { title: "Videos" })).file;
      const save = async (v, o = {}) => post("/save", { file, title: "Videos", sha: (await state(file)).page.sha, body: "<!--xt-block:0-->", blocks: [{ type: "slider", data: { items: [{ video: `https://youtu.be/${v}`, ...o }] } }] });
      const r = await save("IcD3lg08Ru8");
      assert.equal(r.note, "");
      assert.ok(r.images.includes("youtube-IcD3lg08Ru8.jpg"));
      assert.deepEqual(asked, ["https://i.ytimg.com/vi/IcD3lg08Ru8/maxresdefault.jpg", "https://i.ytimg.com/vi/IcD3lg08Ru8/hqdefault.jpg"]);
      assert.deepEqual(await readDraft(coverName("https://www.youtube.com/watch?v=IcD3lg08Ru8")), jpg);
      const html = await text(file);
      assert.match(html, /xb-pic"><img src="youtube-IcD3lg08Ru8\.jpg"/);
      assert.doesNotMatch(html, /ytimg/);
      await save("IcD3lg08Ru8", { image: "own.png" });
      assert.match(await text(file), /<img src="own\.png"/);
      assert.equal(asked.length, 2, "not fetched again");
      assert.match((await save("badbadbad00")).note, /no preview image/);
      assert.doesNotMatch(await text(file), /badbadbad00\.jpg/);
    } finally { globalThis.fetch = real; }
  });

  test("deactivate and delete all page data", async () => {
    publishSite(new Map([["index.html", Buffer.from("<title>x</title>")]]), { actor: "test" });
    saveSite({ menu: [{ label: "Club", href: "/" }] });
    const M = "/admin/modules/website-builder";
    assert.match((await admin.get(M).expect(200)).text, /Delete all page data/);
    const off = async (o) => {
      const csrf = (await admin.get(M)).text.match(/name="_csrf" value="([^"]+)"/)[1];
      return (await admin.post(`${M}/disable`).type("form").send({ _csrf: csrf, ...o }).expect(303)).headers.location;
    };
    // The service does not answer: nothing is deleted, the module stays on.
    const socket = process.env.AGENT_SOCKET;
    process.env.AGENT_SOCKET = path.join(dir, "none.sock");
    assert.match(await off({ wipe: "yes" }), /error=wipe/);
    process.env.AGENT_SOCKET = socket;
    assert.equal(currentVersion(), 1);
    await admin.get(P).expect(200);
    // Without the tick everything is kept.
    assert.equal(await off({}), M);
    assert.ok((await draft()).files.length && listVersions().length);
    await query("UPDATE module_state SET enabled = 1 WHERE module_id = 'website-builder'");
    resetModuleCache();
    assert.equal(await off({ wipe: "yes" }), `${M}?wiped=1`);
    assert.deepEqual([(await draft()).files, listVersions(), currentVersion(), siteConfig().menu[0].label], [[], [], null, "Home"]);
    assert.ok((await query("SELECT action FROM admin_audit_log")).some((a) => a.action === "PAGES_WIPE"));
    await query("UPDATE module_state SET enabled = 1 WHERE module_id = 'website-builder'");
    resetModuleCache();
    assert.equal((await state()).page, null);
  });

  test("off with the module", async () => {
    await query("UPDATE module_state SET enabled = 0 WHERE module_id = 'website-builder'");
    resetModuleCache();
    await admin.get(P).expect(404);
    await admin.get(`${P}/state`).expect(404);
  });
});
