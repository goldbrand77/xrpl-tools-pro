// The frame of the admin's own pages. The page inside is isolated and untrusted: only these messages are accepted, only from
// that frame, and every value is checked. It can ask for a height, a scroll position, a page of this site, the XRP price, and, right after
// a click, for the viewer with images of its own files or a YouTube video. Nothing else.
(function () {
  const frame = document.querySelector("iframe[data-page-base]");
  if (!frame) return;
  let grown = 0;
  let height = 0;
  // The page reports its height by itself, but it can be faster than this script: then nobody hears it. So we ask, now and
  // after every load. "*": the isolated page has no origin that could be named, and the question is not a secret.
  const ask = () => frame.contentWindow?.postMessage({ xt: "size" }, "*");
  frame.addEventListener("load", () => { grown = 0; height = 0; ask(); });
  window.addEventListener("message", (e) => {
    if (e.source !== frame.contentWindow || !e.data || typeof e.data !== "object") return;
    const { xt, value } = e.data;
    if (xt === "height" && Number.isFinite(value)) {
      const h = Math.min(Math.max(Math.ceil(value), 120), 30000);
      if (h > height && ++grown > 200) return; // a page that grows with its own frame
      height = h;
      frame.style.height = `${h}px`;
    } else if (xt === "scroll" && Number.isFinite(value)) {
      window.scrollTo({ top: window.scrollY + frame.getBoundingClientRect().top + value - 70, behavior: "smooth" });
    } else if (xt === "page" && typeof value === "string" && /^[A-Za-z0-9_-][A-Za-z0-9._/-]{0,199}$|^$/.test(value) && !value.includes("..")) {
      // Preview: the editor or the Builder opens the page itself, so its page list always names the page that is shown.
      if (frame.dataset.preview) { if (frame.dispatchEvent(new CustomEvent("xt-page", { detail: value, cancelable: true }))) frame.src = frame.dataset.preview + value; }
      else window.location.assign(frame.dataset.pageBase + value.replace(/(^|\/)index\.html$|\.html$/, "$1"));
    } else if (xt === "site" && typeof value === "string" && /^\/(?!\/)[A-Za-z0-9._/-]{0,200}(\?[A-Za-z0-9._=&-]{0,200})?$/.test(value)) {
      if (frame.dataset.preview) window.open(value, "_blank", "noopener");
      else window.location.assign(value);
    } else if (xt === "price") {
      // Public numbers, the same for everybody. "*": the isolated page has no origin that could be named.
      rate().then((value) => frame.contentWindow?.postMessage({ xt: "price", value }, "*"));
    } else if (xt === "view" && value && typeof value === "object" && navigator.userActivation?.isActive !== false) {
      if (typeof value.video === "string" && /^[A-Za-z0-9_-]{11}$/.test(value.video)) show([{ video: value.video, text: text(value.text) }], 0);
      else if (Array.isArray(value.images)) {
        const base = frame.dataset.preview || "/p-content/";
        const list = value.images.slice(0, 60).filter((i) => typeof i?.src === "string" && i.src.startsWith(base) && /^[A-Za-z0-9_-][A-Za-z0-9._/-]{0,199}\.(png|jpe?g|gif|webp|avif|svg)$/i.test(i.src.slice(base.length)) && !i.src.includes("..")).map((i) => ({ src: i.src, text: text(i.text) }));
        if (list.length) show(list, Number.isInteger(value.at) && list[value.at] ? value.at : 0);
      }
    }
  });
  ask();

  let price = null;
  let asked = 0;
  function rate() {
    if (!price || Date.now() - asked > 50_000) {
      asked = Date.now();
      price = fetch("/api/v1/price", { headers: { Accept: "application/json" } }).then((r) => r.json()).then((j) => (j.ok ? { rlusd: j.rlusd, change_24h: j.change_24h, supply: j.supply, age_s: j.age_s } : null)).catch(() => null);
    }
    return price;
  }

  // The viewer: one image or video over the whole screen. It belongs to the site, not to the page in the frame.
  const text = (t) => (typeof t === "string" ? t.slice(0, 200) : "");
  const make = (tag, cls, label) => {
    const n = document.createElement(tag);
    n.className = cls;
    if (tag === "button") { n.type = "button"; n.setAttribute("aria-label", label); }
    return n;
  };
  let viewer = null;
  function show(list, at) {
    if (viewer) return;
    const d = viewer = make("dialog", "viewer");
    d.setAttribute("aria-label", list[0].video ? "Video" : "Image");
    const stage = make("div", "viewer-stage");
    const caption = make("p", "viewer-text");
    const close = make("button", "viewer-btn viewer-close", "Close");
    const back = make("button", "viewer-btn viewer-back", "Previous image");
    const next = make("button", "viewer-btn viewer-next", "Next image");
    close.textContent = "×";
    back.textContent = "‹";
    next.textContent = "›";
    const go = (n) => {
      at = (n + list.length) % list.length;
      const item = list[at];
      let content;
      if (item.video) {
        content = document.createElement("iframe");
        content.title = item.text || "YouTube video";
        content.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
        content.allowFullscreen = true;
        content.referrerPolicy = "strict-origin-when-cross-origin"; // YouTube refuses to play without it
        content.src = `https://www.youtube-nocookie.com/embed/${item.video}?autoplay=1&rel=0`;
      } else {
        content = document.createElement("img");
        content.alt = item.text;
        content.src = item.src;
      }
      stage.replaceChildren(content);
      caption.textContent = [item.text, list.length > 1 ? `${at + 1} / ${list.length}` : ""].filter(Boolean).join(" · ");
    };
    back.hidden = next.hidden = list.length < 2;
    back.addEventListener("click", () => go(at - 1));
    next.addEventListener("click", () => go(at + 1));
    close.addEventListener("click", () => d.close());
    stage.addEventListener("click", (e) => { if (e.target === stage) d.close(); });
    d.addEventListener("keydown", (e) => {
      if (list.length < 2) return;
      if (e.key === "ArrowLeft") go(at - 1);
      if (e.key === "ArrowRight") go(at + 1);
    });
    d.addEventListener("close", () => { d.remove(); viewer = null; document.documentElement.classList.remove("viewing"); });
    d.append(stage, caption, back, next, close);
    document.body.append(d);
    document.documentElement.classList.add("viewing");
    go(at);
    d.showModal();
    close.focus();
  }
})();
