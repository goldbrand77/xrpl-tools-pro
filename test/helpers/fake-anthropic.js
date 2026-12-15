// Stand-in for the AI provider (A-202): speaks just enough of the Messages API (streaming and plain) for the
// real Claude Code to work against it. `script` is a list of turns; each turn is a list of content blocks.
// Every request is recorded, so tests can check what left the sandbox.
import http from "node:http";

export async function startFakeAnthropic({ apiKey, script, delayMs = 0 }) {
  const requests = [];
  let turn = 0;
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", async () => {
      const body = JSON.parse(raw || "{}");
      requests.push({ url: req.url, headers: req.headers, body });
      const json = (status, o) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(o));
      };
      if (req.headers["x-api-key"] !== apiKey) {
        return json(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
      }
      if (req.url.startsWith("/v1/models")) return json(200, { data: [] });
      if (req.url.startsWith("/v1/messages/count_tokens")) return json(200, { input_tokens: 10 });
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      // Requests without our tools are side questions of the CLI: answer them without using up a turn.
      const blocks = body.tools?.length ? script[Math.min(turn++, script.length - 1)] : [{ type: "text", text: "ok" }];
      const stop = blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn";
      const message = {
        id: `msg_${requests.length}`, type: "message", role: "assistant", model: body.model,
        stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 }
      };
      const content = blocks.map((b, i) => (b.type === "tool_use" ? { id: `toolu_${requests.length}_${i}`, ...b } : b));
      if (!body.stream) return json(200, { ...message, content, stop_reason: stop });
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send("message_start", { message: { ...message, content: [] } });
      content.forEach((b, index) => {
        const tool = b.type === "tool_use";
        send("content_block_start", { index, content_block: tool ? { ...b, input: {} } : { type: "text", text: "" } });
        send("content_block_delta", { index, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(b.input) } : { type: "text_delta", text: b.text } });
        send("content_block_stop", { index });
      });
      send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
      send("message_stop", {});
      return res.end();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    stop: () => {
      server.close();
      server.closeAllConnections();
    }
  };
}
