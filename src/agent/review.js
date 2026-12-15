// A-204: checks before publishing, and the line diff for the review.
import { isText, extension } from "./files.js";
import { blockWarnings } from "../site/blocks.js";

const SECRET_WORD = /(seed|secret[\s_-]*key|private[\s_-]*key|recovery[\s_-]*phrase|mnemonic|passphrase)/i;
const ASKS = new RegExp(`\\b(enter|type in|paste|provide|submit|confirm|import)\\b[^.<>]{0,60}${SECRET_WORD.source}`, "i");

/**
 * files: Map path -> Buffer. errors block publishing, warnings are shown. Besides these checks, pages run in an isolated
 * frame that cannot send data anywhere (see routes/pages.js), so a page that slips through still has nowhere to send a seed.
 */
export function reviewSite(files) {
  const errors = [];
  const warnings = [];
  if (![...files.keys()].some((p) => extension(p) === "html")) errors.push({ path: "", message: "There is no page (.html) yet." });
  else if (!files.has("index.html")) warnings.push({ path: "", message: "There is no index.html: /p/ shows a list of your pages instead of a start page." });
  for (const [path, data] of files) {
    if (!isText(path)) continue;
    const text = data.toString("utf8");
    if (extension(path) === "html") for (const message of blockWarnings(text, (p) => files.has(p))) warnings.push({ path, message });
    const fields = text.match(/<(input|textarea)\b[^>]*>/gi) || [];
    if (fields.some((f) => /type\s*=\s*["']?password/i.test(f)) || /\.type\s*=\s*["']password/.test(text)) {
      errors.push({ path, message: "Password fields are not allowed. Visitors log in with their wallet, never on a page." });
    }
    if (fields.some((f) => SECRET_WORD.test(f))) errors.push({ path, message: "A form field asks for a seed or a secret key. This is never allowed." });
    else if (ASKS.test(text)) warnings.push({ path, message: "The text mentions entering a seed or secret key. Make sure the page only warns about it and never asks for it." });
    if (["html", "css", "svg"].includes(extension(path)) && /(<(script|img|link|iframe|source|video|audio)\b[^>]*(src|href)\s*=\s*["']?(https?:)?\/\/|url\(\s*["']?(https?:)?\/\/|@import\s+["'](https?:)?\/\/)/i.test(text)) {
      warnings.push({ path, message: "Loads something from another website. Pages can only use files from this draft, so that part will not show." });
    }
  }
  return { errors, warnings };
}

/** Files that no page, style or script names. Compared by file name, so a file in doubt counts as used. */
export function unusedFiles(files) {
  const texts = [...files].filter(([p]) => isText(p));
  return [...files.keys()].filter((p) => extension(p) !== "html" && !texts.some(([q, data]) => q !== p && data.includes(p.split("/").pop())));
}

/** Line diff with three lines of context: [{ t: " " | "+" | "-" | "…", s }] or null when too large. */
export function lineDiff(before, after, context = 3) {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  if (x.length * y.length > 4_000_000) return null;
  const w = y.length + 1;
  const lcs = new Uint32Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) lcs[i * w + j] = x[i] === y[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
  }
  const rows = a.slice(0, start).map((s) => ({ t: " ", s }));
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      rows.push({ t: " ", s: x[i] });
      i++;
      j++;
    } else if (i < x.length && (j >= y.length || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) rows.push({ t: "-", s: x[i++] });
    else rows.push({ t: "+", s: y[j++] });
  }
  for (const s of a.slice(a.length - end)) if (end) rows.push({ t: " ", s });
  const near = new Uint8Array(rows.length);
  rows.forEach((r, k) => {
    if (r.t !== " ") near.fill(1, Math.max(0, k - context), k + context + 1);
  });
  const out = [];
  rows.forEach((r, k) => {
    if (near[k]) out.push({ t: r.t, s: r.s.slice(0, 1000) });
    else if (out.at(-1)?.t !== "…") out.push({ t: "…", s: "" });
  });
  return out;
}
