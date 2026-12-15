const amount = document.getElementById("amount");
const price = document.getElementById("price");
const result = document.getElementById("result");
const number = (field) => (field.value.trim() === "" ? NaN : Number(field.value.trim().replace(",", ".")));

function update() {
  const value = number(amount) * number(price);
  result.textContent = Number.isFinite(value) && value >= 0
    ? `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : "Enter both numbers";
}

amount.addEventListener("input", update);
price.addEventListener("input", update);
