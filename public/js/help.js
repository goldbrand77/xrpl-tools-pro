// Help wiki search: loads the page index once, matches all words, ranks title > heading > text.
const input = document.getElementById("help-search");
const box = document.getElementById("help-results");
let index = null;
let loading = null;

function loadIndex() {
  loading ??= fetch("/help/search.json", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : { pages: [] }))
    .then((d) => (index = d.pages || []))
    .catch(() => (index = []));
  return loading;
}

const words = (q) => q.toLowerCase().split(/\s+/).filter((w) => w.length > 1 || /\d/.test(w)).slice(0, 8);

function search(q) {
  const ws = words(q);
  if (!ws.length) return [];
  const hits = [];
  for (const p of index) {
    for (const s of p.sections) {
      const title = p.title.toLowerCase();
      const heading = (s.heading || "").toLowerCase();
      const text = s.text.toLowerCase();
      const all = `${title} ${heading} ${text} ${p.description.toLowerCase()}`;
      if (!ws.every((w) => all.includes(w))) continue;
      let score = 0;
      for (const w of ws) {
        if (title.includes(w)) score += 6;
        if (heading.includes(w)) score += 4;
        if (text.includes(w)) score += 1;
      }
      hits.push({ page: p, section: s, score });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  // One hit per section, at most 3 per page, 12 in all.
  const perPage = new Map();
  return hits.filter((h) => {
    const n = perPage.get(h.page.slug) || 0;
    perPage.set(h.page.slug, n + 1);
    return n < 3;
  }).slice(0, 12);
}

function snippet(text, ws) {
  const lower = text.toLowerCase();
  let at = -1;
  for (const w of ws) {
    at = lower.indexOf(w);
    if (at >= 0) break;
  }
  const start = Math.max(0, at - 50);
  const cut = text.slice(start, start + 150);
  return (start > 0 ? "…" : "") + cut + (start + 150 < text.length ? "…" : "");
}

// Text with the search words marked, built from text nodes only.
function highlighted(text, ws) {
  const span = document.createElement("span");
  const pattern = new RegExp(`(${ws.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  for (const part of text.split(pattern)) {
    if (!part) continue;
    if (ws.includes(part.toLowerCase())) {
      const m = document.createElement("mark");
      m.textContent = part;
      span.append(m);
    } else {
      span.append(part);
    }
  }
  return span;
}

async function render() {
  const q = input.value.trim();
  if (!q) {
    box.classList.add("hidden");
    box.replaceChildren();
    return;
  }
  await loadIndex();
  if (input.value.trim() !== q) return;
  const ws = words(q);
  const hits = search(q);
  const summary = document.createElement("p");
  summary.className = "search-summary";
  summary.textContent = hits.length ? `${hits.length} result${hits.length === 1 ? "" : "s"}` : "Nothing found. Try other words.";
  const links = hits.map((h) => {
    const a = document.createElement("a");
    a.href = `/help/${h.page.slug}${h.section.id ? `#${h.section.id}` : ""}`;
    const title = document.createElement("strong");
    title.textContent = h.section.heading ? `${h.page.title} › ${h.section.heading}` : h.page.title;
    a.append(title, highlighted(snippet(h.section.text || h.page.description, ws), ws));
    return a;
  });
  box.replaceChildren(summary, ...links);
  box.classList.remove("hidden");
}

if (input && box) {
  let timer = null;
  input.addEventListener("focus", loadIndex, { once: true });
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(render, 120);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      input.value = "";
      render();
      input.blur();
    } else if (e.key === "Enter") {
      const first = box.querySelector("a");
      if (first) location.href = first.href;
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    e.preventDefault();
    input.focus();
  });
}
