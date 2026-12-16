// The credit memo. Every transaction made with this app carries one, in one style: "<what was done> with XRPL TOOLS by
// xrpl.army" (owner decision 2026-12-14 and 2026-12-16, like the footer credit). New kinds of transactions use
// creditMemo(), too. The memo is public forever: never put names, amounts or addresses into it.
const toHex = (text) => Buffer.from(text, "utf8").toString("hex").toUpperCase();

export const creditText = (done) => `${done} with XRPL TOOLS by xrpl.army`;
export const creditMemo = (done) => ({ Memo: { MemoType: toHex("text/plain"), MemoData: toHex(creditText(done)) } });

/** First readable text memo of a transaction (MemoData as UTF-8), or null. */
export function memoText(tx) {
  for (const m of Array.isArray(tx?.Memos) ? tx.Memos : []) {
    const hex = String(m?.Memo?.MemoData || "");
    if (!hex || hex.length > 2048 || !/^([0-9A-Fa-f]{2})+$/.test(hex)) continue;
    const text = Buffer.from(hex, "hex").toString("utf8").replace(/\0+$/g, "").trim();
    if (text && !/[\u0000-\u0008\u000b-\u001f\u007f�]/.test(text)) return text.slice(0, 140);
  }
  return null;
}
