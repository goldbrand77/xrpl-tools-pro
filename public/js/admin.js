// Admin settings: connection test buttons.
import { csrfToken } from "./api.js";

async function runTest(btn) {
  const kind = btn.dataset.test;
  const form = btn.closest("form");
  const out = btn.parentElement.querySelector("[data-test-result]") || form.querySelector("[data-test-result]");
  const body = {};
  if (btn.dataset.urlField) body.url = document.getElementById(btn.dataset.urlField)?.value || "";
  out.textContent = "Testing…";
  out.className = "status";
  btn.disabled = true;
  try {
    const res = await fetch(`/admin/test/${kind}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "X-CSRF-Token": csrfToken() },
      body: JSON.stringify(body)
    });
    const json = await res.json().catch(() => ({}));
    if (json.ok) {
      const parts = [];
      if (json.server_state) parts.push(`${json.server_state}, ledger ${json.validated_ledger}, ${json.latency_ms} ms`);
      if (json.key_accepted) parts.push("Anthropic accepts the key");
      if (json.application) parts.push(`app "${json.application}"`);
      if (json.relay_connected) parts.push(`relay connected (${json.chain_id})`);
      out.textContent = `OK ${parts.join(" · ")}`;
      out.className = "status ok";
    } else {
      out.textContent = `Failed: ${json.error || res.status}`;
      out.className = "status bad";
    }
  } catch (err) {
    out.textContent = `Failed: ${err.message}`;
    out.className = "status bad";
  } finally {
    btn.disabled = false;
  }
}

document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-test]");
  if (btn) runTest(btn);
});
