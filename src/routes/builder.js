// A-205: the Builder (Admin -> Builder), only while the Coding Agent module is active. Admins only: mounted in the admin router.
import crypto from "node:crypto";
import express, { Router } from "express";
import { isModuleEnabled, requireModule, serviceStatus } from "../modules/builtin.js";
import { getSettings, recordAdminAction } from "../services/settings.js";
import { clientIp } from "../middleware/security.js";
import { logger } from "../lib/logger.js";
import * as agent from "../agent/client.js";
import { accessToken, codexModel, loginStatus } from "../agent/chatgpt.js";
import { FILE_LIMITS, extension, isText, pathProblem, sha256, siteDigest } from "../agent/files.js";
import { currentVersion, listVersions, publishedFile, publishedFiles, publishSite, restoreVersion, unpublish } from "../agent/site.js";
import { lineDiff, reviewSite, unusedFiles } from "../agent/review.js";
import { MODULE, FRAME_SANDBOX, allowVideo, pageTitle, previewToken } from "./pages.js";
import { MENU_MAX, WEBSITE, menuSuggestions, parseMenu, saveSite, siteConfig } from "../site/config.js";
import fs from "node:fs";

const RUN_ID = /^[0-9a-f-]{36}$/;

/** All files of the draft, checked against the list they came from. */
async function loadDraft() {
  const d = await agent.draft();
  if (d.running) throw new Error("The agent is still working. Wait until it is done or stop it.");
  if (d.files.length > FILE_LIMITS.count || d.bytes > FILE_LIMITS.total) throw new Error("The draft is too large (at most 500 files and 50 MB).");
  const files = new Map();
  for (const f of d.files) {
    const data = await agent.readDraft(f.path);
    if (sha256(data) !== f.sha256) throw new Error("The draft changed while it was read. Try again.");
    files.set(f.path, data);
  }
  return { files, digest: siteDigest(d.files) };
}

export function compare(draftFiles, online) {
  const before = new Map(online.map((f) => [f.path, f.sha256]));
  const now = new Set(draftFiles.map((f) => f.path));
  return [
    ...draftFiles.map((f) => ({ path: f.path, size: f.size, text: isText(f.path), change: !before.has(f.path) ? "added" : before.get(f.path) !== f.sha256 ? "changed" : "" })),
    ...online.filter((f) => !now.has(f.path)).map((f) => ({ path: f.path, size: f.size, text: isText(f.path), change: "removed" }))
  ].sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** The agents that can be used now, and which one is the admin's choice. */
async function agentChoice(s) {
  const ready = [];
  if (s["agent.api_key"]) ready.push({ id: "claude", name: "Claude Code" });
  if ((await loginStatus()).connected) ready.push({ id: "codex", name: "Codex" });
  return { ready, chosen: ready.find((a) => a.id === s["agent.provider"])?.id || "" };
}

/** An access token is valid for an hour. While a task runs, hand a renewed one to the agent service. */
function keepLogin(id, current) {
  const timer = setInterval(async () => {
    try {
      const t = await accessToken();
      if (t === current ? (await agent.agentStatus()).running === id : await agent.renewRun(id, t)) return void (current = t);
      clearInterval(timer);
    } catch (err) {
      logger.warn({ err: err.message }, "[BUILDER] login not renewed");
    }
  }, 60_000);
  timer.unref();
  setTimeout(() => clearInterval(timer), 65 * 60_000).unref();
}

export function builderRouter() {
  const r = Router();
  r.use(requireModule(MODULE));
  const audit = (req, action, detail) => recordAdminAction(req.owner.wallet_address, action, clientIp(req), String(detail || "").slice(0, 64)).catch(() => {});
  // JSON routes: our own errors are written for the admin.
  const json = (fn) => async (req, res) => {
    try {
      res.json({ ok: true, ...(await fn(req, res)) });
    } catch (err) {
      logger.warn({ err: err.message, path: req.path }, "[BUILDER] refused");
      res.status(400).json({ ok: false, error: String(err.message).slice(0, 400) });
    }
  };

  r.get("/", async (req, res) => {
    const s = await getSettings();
    allowVideo(res);
    res.render("admin/builder", {
      title: "Builder",
      pagesOn: await isModuleEnabled(WEBSITE),
      agents: await agentChoice(s),
      provider: s["agent.provider"],
      service: serviceStatus("agent"),
      budget: s["agent.max_budget_usd"],
      minutes: s["agent.max_minutes"],
      previewBase: `/p-draft/${await previewToken(req.owner.wallet_address)}/`,
      sandbox: FRAME_SANDBOX
    });
  });

  r.get("/state", json(async () => {
    const d = await agent.draft();
    const online = publishedFiles();
    const version = currentVersion();
    const draftDigest = siteDigest(d.files);
    return {
      running: d.running,
      undo: d.undo,
      digest: draftDigest,
      dirty: version === null ? d.files.length > 0 : draftDigest !== siteDigest(online),
      files: compare(d.files, online),
      skipped: d.skipped,
      version,
      versions: listVersions().map(({ version: v, at, actor, note, files }) => ({ version: v, at, actor, note, files })),
      runs: await agent.recentRuns()
    };
  }));

  r.get("/review", json(async () => {
    const { files, digest } = await loadDraft();
    let menu = null;
    if (await isModuleEnabled(WEBSITE)) {
      const online = new Set(publishedFiles().map((f) => f.path));
      const pages = [...files].filter(([p]) => extension(p) === "html").map(([p, data]) => ({ file: p, title: pageTitle(data.toString("utf8")), added: !online.has(p) }));
      menu = { pages: menuSuggestions(pages), free: MENU_MAX - siteConfig().menu.length };
    }
    return { digest, ...reviewSite(files), menu };
  }));

  r.get("/unused", json(async () => ({ files: unusedFiles((await loadDraft()).files) })));

  r.get("/diff", json(async (req) => {
    const p = String(req.query.path || "");
    if (pathProblem(p) || !isText(p)) throw new Error("No text comparison for this file.");
    const online = publishedFile(p);
    const before = online ? fs.readFileSync(online, "utf8") : "";
    const inDraft = (await agent.draft()).files.some((f) => f.path === p);
    const after = inDraft ? (await agent.readDraft(p)).toString("utf8") : "";
    return { rows: lineDiff(before, after) };
  }));

  r.post("/run", json(async (req) => {
    const s = await getSettings();
    const which = String(req.body?.agent || s["agent.provider"]);
    const id = crypto.randomUUID();
    const task = { id, agent: which, prompt: String(req.body?.prompt || ""), maxMinutes: s["agent.max_minutes"] };
    if (which === "codex") {
      const model = await codexModel(s["agent.codex_model"]);
      const apiKey = await accessToken();
      await agent.startRun({ ...task, apiKey, model });
      keepLogin(id, apiKey);
    } else {
      if (!s["agent.api_key"]) throw new Error("Set an API key first (Admin → Settings → Coding agent).");
      await agent.startRun({ ...task, apiKey: s["agent.api_key"], model: s["agent.model"] === "default" ? "" : s["agent.model"], maxBudgetUsd: s["agent.max_budget_usd"] });
    }
    await audit(req, "AGENT_RUN", `${which} ${id}`);
    return { id };
  }));

  r.post("/stop", json(async (req) => {
    const id = String(req.body?.id || "");
    if (!RUN_ID.test(id)) throw new Error("Unknown run.");
    await audit(req, "AGENT_STOP", id);
    return { stopped: await agent.stopRun(id) };
  }));

  // Server-sent events: what the agent does, live. The browser reconnects by itself and continues after the last event.
  r.get("/runs/:id/stream", async (req, res) => {
    if (!RUN_ID.test(req.params.id)) return res.status(404).end();
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    const beat = setInterval(() => res.write(": still here\n\n"), 15_000);
    let done = false;
    try {
      await agent.followRun(
        req.params.id,
        (e) => {
          done ||= e.type === "done";
          res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
        },
        { after: Number(req.get("last-event-id")) || 0, signal: gone.signal }
      );
    } catch (err) {
      logger.warn({ err: err.message }, "[BUILDER] stream ended");
    } finally {
      clearInterval(beat);
    }
    if (!done) res.write("event: lost\ndata: {}\n\n");
    return res.end();
  });

  r.post("/upload", express.raw({ type: "application/octet-stream", limit: FILE_LIMITS.file }), json(async (req) => {
    const p = String(req.query.path || "");
    const problem = pathProblem(p);
    if (problem) throw new Error(`${p || "File"}: ${problem}.`);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Error(`${p}: the file is empty.`);
    await agent.putDraft(p, req.body);
    await audit(req, "AGENT_UPLOAD", p);
    return {};
  }));

  r.post("/remove", json(async (req) => {
    const paths = req.body?.paths;
    if (!Array.isArray(paths) || !paths.length || paths.length > FILE_LIMITS.count || paths.some((p) => pathProblem(p))) throw new Error("Choose the files to remove.");
    await agent.removeDraft(paths);
    await audit(req, "AGENT_FILE_REMOVE", paths.length === 1 ? paths[0] : `${paths.length} files`);
    return {};
  }));

  r.post("/undo", json(async (req) => {
    await agent.undoRun();
    await audit(req, "AGENT_UNDO_RUN");
    return {};
  }));

  // Back to the online version (or to an empty draft when nothing is online).
  r.post("/discard", json(async (req) => {
    await agent.clearDraft();
    for (const f of publishedFiles()) await agent.putDraft(f.path, fs.readFileSync(publishedFile(f.path)));
    await audit(req, "AGENT_DISCARD");
    return {};
  }));

  r.post("/publish", json(async (req) => {
    const { files, digest } = await loadDraft();
    if (digest !== req.body?.digest) throw new Error("The draft changed since you looked at it. Review it again, then publish.");
    const { errors } = reviewSite(files);
    if (errors.length) throw new Error(`Not published: ${errors.map((e) => (e.path ? `${e.path}: ` : "") + e.message).join(" ")}`);
    // New menu entries are checked before anything goes online.
    const entries = Array.isArray(req.body?.menu) ? req.body.menu : [];
    const menu = entries.length && (await isModuleEnabled(WEBSITE)) ? parseMenu([...siteConfig().menu, ...entries]) : null;
    const version = publishSite(files, { actor: req.owner.wallet_address, note: req.body?.note });
    await audit(req, "AGENT_PUBLISH", `version ${version}`);
    if (menu) {
      saveSite({ menu });
      await audit(req, "SITE_MENU");
    }
    return { version };
  }));

  r.post("/restore", json(async (req) => {
    if (!restoreVersion(Number(req.body?.version))) throw new Error("This version does not exist any more.");
    await audit(req, "AGENT_RESTORE", `version ${Number(req.body.version)}`);
    return {};
  }));

  r.post("/offline", json(async (req) => {
    unpublish();
    await audit(req, "AGENT_OFFLINE");
    return {};
  }));

  r.use((err, req, res, next) => {
    if (err?.type === "entity.too.large") return res.status(413).json({ ok: false, error: "The file is larger than 8 MB." });
    return next(err);
  });
  return r;
}
