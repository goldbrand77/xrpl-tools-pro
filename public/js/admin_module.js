// Admin → Modules → one module: while the server installs or removes something, ask until it is done, then load the page
// again. The app restarts in between, so a question without an answer is normal.
const page = document.getElementById("module-page");
async function check() {
  let busy = true;
  try {
    const res = await fetch(page.dataset.progress, { headers: { Accept: "application/json" }, cache: "no-store" });
    if (res.status === 401 || res.status === 403) return location.reload();
    if (res.ok) busy = (await res.json()).busy;
  } catch {}
  if (busy) return setTimeout(check, 2000);
  return location.reload();
}
if (page?.dataset.busy === "1") setTimeout(check, 2000);
