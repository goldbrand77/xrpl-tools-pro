// Runs INSIDE the sandbox: the file tools of agents that bring none of their own (Codex). A minimal MCP server
// on stdin/stdout with five tools that reach the draft folder and nothing else: no commands, no network, no
// delete. CommonJS without imports from the core code, which is not visible in the sandbox.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const ROOT = fs.realpathSync(process.env.XT_FILES_ROOT || "/workspace");
const MAX_TEXT = 2 * 1024 * 1024;
const MAX_IMAGE = 4 * 1024 * 1024;
const MAX_LIST = 2000;
const IMAGES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

const str = (description) => ({ type: "string", description });
const tool = (name, description, properties, required, readOnlyHint) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  annotations: { readOnlyHint, destructiveHint: false, idempotentHint: readOnlyHint, openWorldHint: false }
});
const TOOLS = [
  tool("list_files", "List all files in the draft folder with their size in bytes.", {}, [], true),
  tool("read_file", "Read a file. Text comes as it is; png, jpg, gif and webp come as a picture.", { path: str("File name, relative to the draft folder") }, ["path"], true),
  tool("search_files", "Find a text (not a pattern, upper and lower case are the same) in all text files. Gives file, line number and line.", { text: str("The text to find") }, ["text"], true),
  tool("write_file", "Create a file or replace its whole content.", { path: str("File name, relative to the draft folder"), content: str("The full new content") }, ["path", "content"], false),
  tool("edit_file", "Replace one piece of text in a file. old_text must occur exactly once, unless replace_all is true.", { path: str("File name, relative to the draft folder"), old_text: str("The exact text to replace"), new_text: str("The text to put in its place"), replace_all: { type: "boolean", description: "Replace every occurrence" } }, ["path", "old_text", "new_text"], false)
];

const fail = (message) => {
  throw Object.assign(new Error(message), { expected: true });
};

/** A path from the model -> absolute path inside the draft folder, also after links are followed. */
function inside(p, forWriting = false) {
  if (typeof p !== "string" || !p || p.length > 500 || p.includes("\0")) fail("invalid path");
  const full = path.resolve(ROOT, p);
  const ok = (x) => x === ROOT || x.startsWith(ROOT + path.sep);
  if (!ok(full) || full === ROOT) fail("this path is outside the draft folder");
  if (path.relative(ROOT, full).split(path.sep).some((x) => x.startsWith("."))) fail("names that start with a dot are not allowed");
  let there = full; // the closest part that exists: a link in it must not lead outside
  while (!fs.lstatSync(there, { throwIfNoEntry: false })) there = path.dirname(there);
  let real;
  try {
    real = fs.realpathSync(there);
  } catch {
    fail("this path is a broken link");
  }
  if (!ok(real)) fail("this path leads outside the draft folder");
  const st = fs.statSync(full, { throwIfNoEntry: false });
  if (st && !st.isFile()) fail("this is not a file");
  if (!st && !forWriting) fail("there is no such file");
  return full;
}

function walk() {
  const out = [];
  const go = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (out.length >= MAX_LIST) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) go(p);
      else if (e.isFile()) out.push({ p, name: path.relative(ROOT, p), size: fs.statSync(p).size });
    }
  };
  go(ROOT);
  return out;
}

function readText(full) {
  if (fs.statSync(full).size > MAX_TEXT) fail("this file is too large to read");
  const raw = fs.readFileSync(full);
  if (raw.includes(0)) fail("this is not a text file");
  return raw.toString("utf8");
}

const text = (t) => ({ content: [{ type: "text", text: t }] });
const CALLS = {
  list_files: () => text(walk().map((f) => `${f.name}\t${f.size}`).join("\n") || "The folder is empty."),
  read_file: (a) => {
    const full = inside(a.path);
    const mimeType = IMAGES[path.extname(full).toLowerCase()];
    if (!mimeType) return text(readText(full));
    if (fs.statSync(full).size > MAX_IMAGE) fail("this picture is too large to look at");
    return { content: [{ type: "image", mimeType, data: fs.readFileSync(full).toString("base64") }] };
  },
  search_files: (a) => {
    if (typeof a.text !== "string" || !a.text) fail("text is empty");
    const want = a.text.toLowerCase();
    const hits = [];
    for (const f of walk()) {
      if (f.size > MAX_TEXT) continue;
      const raw = fs.readFileSync(f.p);
      if (raw.includes(0)) continue;
      raw.toString("utf8").split("\n").forEach((line, i) => {
        if (hits.length < 200 && line.toLowerCase().includes(want)) hits.push(`${f.name}:${i + 1}: ${line.trim().slice(0, 300)}`);
      });
    }
    return text(hits.join("\n") || "Not found.");
  },
  write_file: (a) => {
    if (typeof a.content !== "string") fail("content is missing");
    if (Buffer.byteLength(a.content) > MAX_TEXT) fail("the content is too large");
    const full = inside(a.path, true);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, a.content);
    return text("Written.");
  },
  edit_file: (a) => {
    if (typeof a.old_text !== "string" || !a.old_text || typeof a.new_text !== "string") fail("old_text or new_text is missing");
    const full = inside(a.path);
    const parts = readText(full).split(a.old_text);
    if (parts.length === 1) fail("old_text was not found in the file");
    if (parts.length > 2 && a.replace_all !== true) fail(`old_text occurs ${parts.length - 1} times; give more of the text around it`);
    const next = parts.join(a.new_text);
    if (Buffer.byteLength(next) > MAX_TEXT) fail("the content is too large");
    fs.writeFileSync(full, next);
    return text("Changed.");
  }
};

function answer(m) {
  if (m.method === "initialize") {
    return { protocolVersion: String(m.params?.protocolVersion || "2025-06-18"), capabilities: { tools: {} }, serverInfo: { name: "files", version: "1" } };
  }
  if (m.method === "ping") return {};
  if (m.method === "tools/list") return { tools: TOOLS };
  if (m.method === "tools/call") {
    const name = m.params?.name;
    if (!Object.hasOwn(CALLS, name)) return { ...text("unknown tool"), isError: true };
    try {
      return CALLS[name](m.params.arguments || {});
    } catch (err) {
      return { ...text(err.expected ? err.message : `this did not work (${err.code || "error"})`), isError: true };
    }
  }
  return null;
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    if (m?.id === undefined || !m.method) continue; // a notification
    const result = answer(m);
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, ...(result ? { result } : { error: { code: -32601, message: "method not found" } }) }) + "\n");
  }
});
process.stdin.on("end", () => process.exit(0));
