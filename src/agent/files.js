// A-204: which files a draft may contain. Used by the agent service (draft) and the app (publishing, serving).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const FILE_LIMITS = Object.freeze({ file: 8 * 1024 * 1024, total: 50 * 1024 * 1024, count: 500, depth: 6, path: 200 });

export const MIME = Object.freeze({
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8", txt: "text/plain; charset=utf-8", md: "text/plain; charset=utf-8", csv: "text/csv; charset=utf-8",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon",
  woff: "font/woff", woff2: "font/woff2", mp3: "audio/mpeg", mp4: "video/mp4", webm: "video/webm"
});
const TEXT = new Set(["html", "css", "js", "mjs", "json", "txt", "md", "csv", "svg"]);

export const extension = (p) => (String(p).match(/\.([a-z0-9]+)$/i)?.[1] || "").toLowerCase();
export const isText = (p) => TEXT.has(extension(p));

/** Why a path may not be part of a site, or null. No hidden files, no "..", known file types only. */
export function pathProblem(p) {
  if (typeof p !== "string" || !p || p.length > FILE_LIMITS.path) return "invalid name";
  const parts = p.split("/");
  if (parts.length > FILE_LIMITS.depth) return "too many folders";
  if (!parts.every((s) => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(s))) return "hidden file or unusual characters in the name";
  if (!Object.hasOwn(MIME, extension(p))) return "file type not allowed";
  return null;
}

export const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

/** Absolute path of a site file inside root, or null. Links are never followed, on no level. */
export function safeFile(root, p) {
  if (pathProblem(p)) return null;
  try {
    const base = fs.realpathSync(root);
    const want = path.join(base, p);
    return fs.realpathSync(want) === want && fs.lstatSync(want).isFile() ? want : null;
  } catch {
    return null;
  }
}

/** All files below root: { files: [{ path, size, sha256 }], skipped: [{ path, reason }], bytes }. */
export function listSite(root) {
  const files = [];
  const skipped = [];
  let bytes = 0;
  let seen = 0;
  const walk = (dir, prefix) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (++seen > FILE_LIMITS.count * 4) return;
      const rel = prefix + d.name;
      if (d.isDirectory()) {
        if (d.name.startsWith(".") || prefix.split("/").length > FILE_LIMITS.depth) skipped.push({ path: `${rel}/`, reason: "hidden or too deep" });
        else walk(path.join(dir, d.name), `${rel}/`);
        continue;
      }
      const size = d.isFile() ? fs.lstatSync(path.join(dir, d.name)).size : 0;
      const reason = !d.isFile() ? "not a plain file" : pathProblem(rel) || (size > FILE_LIMITS.file ? "larger than 8 MB" : null);
      if (reason) {
        skipped.push({ path: rel.slice(0, 200), reason });
        continue;
      }
      bytes += size;
      files.push({ path: rel, size, sha256: sha256(fs.readFileSync(path.join(dir, d.name))) });
    }
  };
  walk(root, "");
  return { files, skipped: skipped.slice(0, 50), bytes };
}

/** One value for the whole content: what the admin reviewed is what gets published. */
export const siteDigest = (files) => sha256(files.map((f) => `${f.path}\0${f.sha256}`).sort().join("\n"));
