// Forms with data-confirm ask before they are sent (no inline scripts: CSP). A ticked box can bring its own question.
document.addEventListener("submit", (e) => {
  const form = e.target.closest("form[data-confirm]");
  if (form && !window.confirm(form.querySelector("input[data-confirm]:checked")?.dataset.confirm || form.dataset.confirm)) e.preventDefault();
});
