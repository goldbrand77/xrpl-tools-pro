// Website Builder: design templates. A template is four colors plus font and corners; everything else is derived, so any
// choice gives a complete, readable set. The variables are the ones in public/css/app.css and in the admin's own pages.
export const TEMPLATES = Object.freeze({
  midnight: { name: "Midnight", bg: "#0b0f14", panel: "#121821", text: "#e6edf5", accent: "#3fb6ff", font: "system", corners: "soft" },
  daylight: { name: "Daylight", bg: "#f6f8fb", panel: "#ffffff", text: "#152033", accent: "#0b66d0", font: "system", corners: "soft" },
  graphite: { name: "Graphite", bg: "#17181a", panel: "#212327", text: "#f1f1ef", accent: "#f2b544", font: "system", corners: "sharp" },
  forest: { name: "Forest", bg: "#0d1713", panel: "#14231c", text: "#e8f2ec", accent: "#57d68d", font: "rounded", corners: "round" },
  paper: { name: "Paper", bg: "#fbf8f2", panel: "#ffffff", text: "#2a241c", accent: "#a3421c", font: "serif", corners: "sharp" },
  violet: { name: "Violet", bg: "#12101c", panel: "#1c192b", text: "#eeebfa", accent: "#a993ff", font: "rounded", corners: "round" }
});
export const FONTS = Object.freeze({
  system: { name: "Modern", css: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
  rounded: { name: "Rounded", css: 'ui-rounded, "SF Pro Rounded", "Hiragino Maru Gothic ProN", Quicksand, Nunito, system-ui, sans-serif' },
  serif: { name: "Classic", css: 'Charter, "Bitstream Charter", "Iowan Old Style", Georgia, Cambria, serif' },
  mono: { name: "Technical", css: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" }
});
export const CORNERS = Object.freeze({ sharp: { name: "Sharp", css: "3px" }, soft: { name: "Soft", css: "10px" }, round: { name: "Round", css: "18px" } });
export const COLORS = Object.freeze({ bg: "Background", panel: "Cards", text: "Text", accent: "Buttons and links" });
export const DEFAULT_DESIGN = Object.freeze({ template: "midnight", colors: {}, font: "", corners: "" });

const HEX = /^#[0-9a-f]{6}$/;
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hex = (c) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
/** p = share of b. */
const mix = (a, b, p) => hex(rgb(a).map((v, i) => v * (1 - p) + rgb(b)[i] * p));
const luminance = (h) => {
  const [r, g, b] = rgb(h).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

/** Checked design from a form or file. Throws with a sentence for the admin. */
export function parseDesign(raw) {
  const template = String(raw?.template || "midnight");
  if (!Object.hasOwn(TEMPLATES, template)) throw new Error("Unknown template.");
  const colors = {};
  for (const k of Object.keys(COLORS)) {
    const v = String(raw?.colors?.[k] || "").toLowerCase();
    if (!v || v === TEMPLATES[template][k]) continue;
    if (!HEX.test(v)) throw new Error(`${COLORS[k]}: use a color like #3fb6ff.`);
    colors[k] = v;
  }
  const font = String(raw?.font || "");
  const corners = String(raw?.corners || "");
  if (font && !Object.hasOwn(FONTS, font)) throw new Error("Unknown font.");
  if (corners && !Object.hasOwn(CORNERS, corners)) throw new Error("Unknown corner style.");
  const c = { ...TEMPLATES[template], ...colors };
  for (const on of ["bg", "panel"]) {
    const where = on === "bg" ? "background" : "card";
    if (contrast(c.text, c[on]) < 4.5) throw new Error(`The text would be hard to read on the ${where} color. Choose colors that differ more.`);
    if (contrast(c.accent, c[on]) < 3) throw new Error(`Links would be hard to read on the ${where} color. Choose a stronger color for buttons and links.`);
  }
  return { template, colors, font, corners };
}

/** CSS variables of a checked design. */
export function themeVars(design = DEFAULT_DESIGN) {
  const t = TEMPLATES[design.template];
  const { bg, panel, text, accent } = { ...t, ...design.colors };
  const dark = luminance(bg) < 0.2;
  let muted = mix(text, bg, 0.4);
  for (let p = 0.36; p > 0 && Math.min(contrast(muted, bg), contrast(muted, panel)) < 4.5; p -= 0.04) muted = mix(text, bg, p);
  const ink = contrast("#ffffff", accent) >= contrast("#0a0f16", accent) ? "#ffffff" : mix("#000000", accent, 0.08);
  return {
    "color-scheme": dark ? "dark" : "light",
    "--bg": bg,
    "--panel": panel,
    "--panel-2": mix(panel, text, 0.05),
    "--line": mix(panel, text, dark ? 0.13 : 0.16),
    "--input": dark ? mix(bg, panel, 0.3) : mix(panel, "#ffffff", 0.6),
    "--text": text,
    "--muted": muted,
    "--accent": accent,
    "--accent-ink": ink,
    "--ok": dark ? "#37c88a" : "#0d7a4a",
    "--warn": dark ? "#f0b429" : "#8a5a00",
    "--bad": dark ? "#ff6b6b" : "#b3261e",
    "--radius": CORNERS[design.corners || t.corners].css,
    "--font": FONTS[design.font || t.font].css
  };
}

/** The stylesheet that carries a design. Values come from the fixed lists above or are checked hex colors. */
export const themeCss = (design) => `:root{${Object.entries(themeVars(design)).map(([k, v]) => `${k}:${v}`).join(";")}}`;
