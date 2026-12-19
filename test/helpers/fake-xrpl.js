// A local stand-in for an XRPL node (WebSocket, rippled's JSON answers). Tests that need the node point the app here,
// so nothing reaches a real node. `answers[command](request)` returns a result object, or throws { error } for an error.
import WebSocket from "ws";

export const LEDGER = 1000;

export const defaultAnswers = {
  server_info: () => ({ info: { build_version: "2.5.0", server_state: "full", validated_ledger: { seq: LEDGER, age: 1, reserve_base_xrp: 1, reserve_inc_xrp: 0.2, base_fee_xrp: 0.00001 } } }),
  ledger: () => ({ ledger_index: LEDGER, validated: true }),
  fee: () => ({ drops: { base_fee: "10", median_fee: "5000", minimum_fee: "10", open_ledger_fee: "10" } })
};

export async function startFakeXrpl(answers = {}) {
  const asked = [];
  const all = { ...defaultAnswers, ...answers };
  const wss = new WebSocket.Server({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => wss.on("listening", resolve));
  wss.on("connection", (socket) => socket.on("message", async (raw) => {
    const req = JSON.parse(raw);
    asked.push(req);
    const answer = (body) => socket.send(JSON.stringify({ id: req.id, type: "response", ...body }));
    const fn = all[req.command];
    if (!fn) return answer({ status: "error", error: "unknownCmd", error_message: `fake node: no answer for ${req.command}`, request: req });
    try {
      return answer({ status: "success", result: await fn(req) });
    } catch (err) {
      return answer({ status: "error", error: err.error || "internal", error_message: err.message || "", request: req });
    }
  }));
  return {
    url: `ws://127.0.0.1:${wss.address().port}`,
    asked,
    answers: all,
    set(command, fn) { all[command] = fn; },
    close: () => new Promise((resolve) => { for (const c of wss.clients) c.terminate(); wss.close(resolve); })
  };
}
