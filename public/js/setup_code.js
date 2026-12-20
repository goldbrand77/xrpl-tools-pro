// Setup: the guided installers open /setup#code=XXXX-XXXX-XXXX-XXXX. The code sits after "#", so the browser
// never sends it to the server or a log; it is put into the field and removed from the address bar.
(function () {
  const m = /^#code=([A-Za-z0-9-]{1,32})$/.exec(location.hash);
  if (!m) return;
  history.replaceState(null, "", location.pathname + location.search);
  const input = document.getElementById("setup-code");
  if (!input) return;
  input.value = m[1].toUpperCase();
  input.form?.querySelector('button[type="submit"]')?.focus();
})();
