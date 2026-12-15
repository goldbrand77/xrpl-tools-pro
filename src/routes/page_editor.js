// Website Builder (Admin -> Pages): build pages from ready-made blocks. Works on the same draft as the Builder, without the
// agent and without an API key. Publishing stays in the Builder, with its checks and versions.
import express, { Router } from "express";
import { requireModule } from "../modules/builtin.js";
import { recordAdminAction } from "../services/settings.js";
import { clientIp } from "../middleware/security.js";
import { logger } from "../lib/logger.js";
import * as agent from "../agent/client.js";
import { extension, pathProblem, sha256 } from "../agent/files.js";
import { WEBSITE } from "../site/config.js";
import { BLOCKS, BLOCKS_MAX, blockFiles, cleanBlock, emptyPage, fileName, isImage, readPage, writePage } from "../site/blocks.js";
import { coverName, fetchCover } from "../site/youtube.js";
import { FRAME_SANDBOX, allowVideo, pageTitle, previewToken } from "./pages.js";

const isPage = (p) => typeof p === "string" && !pathProblem(p) && extension(p) === "html";

async function readyDraft() {
  const d = await agent.draft();
  if (d.running) throw new Error("The agent is working on the draft. Wait until it is done.");
  return d;
}

/** Title as the admin typed it. */
function cleanTitle(raw) {
  const t = String(raw || "").replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
  if (!t || t.length > 80) throw new Error("Give the page a title of up to 80 characters.");
  return t;
}

async function store(files, file, html) {
  const known = new Map(files.map((f) => [f.path, f.sha256]));
  for (const [name, data] of blockFiles()) {
    if (known.get(name) !== sha256(data)) await agent.putDraft(name, data);
  }
  const data = Buffer.from(html);
  if (known.get(file) !== sha256(data)) await agent.putDraft(file, data);
  return sha256(data);
}

/** Puts the preview images of videos without an own image into the draft. Returns has(path) and a note for the admin. */
async function addCovers(files, blocks) {
  const known = new Set(files.map((f) => f.path));
  let note = "";
  for (const video of new Set(blocks.filter((b) => b.type === "slider").flatMap((b) => b.data.items).filter((i) => i.video && !i.image).map((i) => i.video))) {
    if (known.has(coverName(video))) continue;
    const data = await fetchCover(video);
    if (data) {
      await agent.putDraft(coverName(video), data);
      known.add(coverName(video));
    } else note = "YouTube has no preview image for this video. Check the address, or choose an image.";
  }
  return { has: (p) => known.has(p), note, images: [...known].filter(isImage) };
}

// After an update of XRPL TOOLS the blocks may look different. Their styles are shared, so all pages change together.
async function refresh(d, pages) {
  const known = new Map(d.files.map((f) => [f.path, f.sha256]));
  if (!known.has("blocks.css")) return;
  const current = [...blockFiles()].every(([name, data]) => known.get(name) === sha256(data));
  for (const [file, text] of pages) {
    const { body, blocks } = readPage(text);
    if (!blocks.length || (current && !text.includes('data-video="'))) continue;
    const { has } = await addCovers(d.files, blocks);
    const html = writePage(text, { body, blocks, file, has });
    if (html === text) continue;
    await agent.putDraft(file, Buffer.from(html));
    pages.set(file, html);
  }
  if (!current) for (const [name, data] of blockFiles()) await agent.putDraft(name, data); // last: if something fails, the next call repeats it
}

export function pageEditorRouter() {
  const r = Router();
  r.use(requireModule(WEBSITE));
  r.use(express.json({ limit: "2mb" })); // whole pages; the rest of the site accepts 200 KB (src/app.js)
  const json = (fn) => async (req, res) => {
    try {
      res.json({ ok: true, ...(await fn(req)) });
    } catch (err) {
      logger.warn({ err: err.message, path: req.path }, "[PAGES] refused");
      res.status(err.status || 400).json({ ok: false, error: String(err.message).slice(0, 400) });
    }
  };

  r.get("/", async (req, res) => {
    allowVideo(res);
    res.render("admin/pages", {
      title: "Pages",
      data: { blocks: BLOCKS, max: BLOCKS_MAX },
      previewBase: `/p-draft/${await previewToken(req.owner.wallet_address)}/`,
      sandbox: FRAME_SANDBOX
    });
  });

  // All pages and images of the draft, and the page that is being edited.
  r.get("/state", json(async (req) => {
    let d = await readyDraft();
    const html = new Map();
    for (const f of d.files) if (isPage(f.path)) html.set(f.path, (await agent.readDraft(f.path)).toString("utf8"));
    await refresh(d, html);
    d = await readyDraft();
    const pages = [...html].map(([file, text]) => ({ file, title: pageTitle(text) || file })).sort((a, b) => (b.file === "index.html") - (a.file === "index.html") || a.file.localeCompare(b.file));
    const file = html.has(req.query.page) ? req.query.page : pages[0]?.file;
    return {
      pages,
      images: d.files.filter((f) => isImage(f.path)).map((f) => f.path),
      page: file ? { file, title: pageTitle(html.get(file)), sha: sha256(Buffer.from(html.get(file))), ...readPage(html.get(file)) } : null
    };
  }));

  r.post("/new", json(async (req) => {
    const title = cleanTitle(req.body?.title);
    const d = await readyDraft();
    const file = fileName(title, new Set(d.files.map((f) => f.path)));
    const blocks = [{ type: "hero", data: cleanBlock("hero", { ...BLOCKS.hero.sample, title }) }];
    await store(d.files, file, writePage(emptyPage(), { title, body: "<!--xt-block:0-->", blocks, file }));
    await recordAdminAction(req.owner.wallet_address, "PAGE_NEW", clientIp(req), file.slice(0, 64)).catch(() => {});
    return { file };
  }));

  r.post("/save", json(async (req) => {
    const file = req.body?.file;
    if (!isPage(file)) throw new Error("Unknown page.");
    const title = cleanTitle(req.body?.title);
    const d = await readyDraft();
    const now = d.files.find((f) => f.path === file);
    if (!now || now.sha256 !== req.body?.sha) throw Object.assign(new Error("This page was changed somewhere else. Load it again."), { status: 409 });
    const html = (await agent.readDraft(file)).toString("utf8");
    // The body comes back from the editor: own content as the admin changed it, with a place for every block.
    const body = req.body?.body;
    const raw = req.body?.blocks;
    if (typeof body !== "string" || !Array.isArray(raw)) throw new Error("The page is not complete. Load it again.");
    const blocks = raw.map((b) => ({ type: String(b?.type), data: cleanBlock(String(b?.type), b?.data) }));
    const { has, note, images } = await addCovers(d.files, blocks);
    return { sha: await store(d.files, file, writePage(html, { title, body, blocks, file, has })), note, images };
  }));
  return r;
}
