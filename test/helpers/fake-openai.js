// Stand-in for the OpenAI API: speaks just enough of the Responses API (streaming) for the real Codex to work
// against it. `script` is a list of turns; each turn is a list of { text } or { call, args, namespace }.
// Every request is recorded, so tests can check what left the sandbox.
import http from "node:http";
import zlib from "node:zlib";

export async function startFakeOpenai({ accessToken, script, fail, valid = (t) => t === accessToken }) {
  const requests = [];
  const api = { fail };
  let turn = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", () => {
      let raw = Buffer.concat(chunks);
      if (req.headers["content-encoding"] === "zstd") raw = zlib.zstdDecompressSync(raw);
      const body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const json = (status, o) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(o));
      };
      if (!valid(String(req.headers.authorization).slice(7))) return json(401, { error: { message: "invalid token", code: "invalid_token" } });
      if (req.method === "GET" && req.url.startsWith("/v1/models")) {
        return json(200, { models: [{ slug: "gpt-test", display_name: "GPT Test", visibility: "list" }, { slug: "gpt-hidden", display_name: "Hidden", visibility: "hide" }] });
      }
      if (api.fail) return json(api.fail.status, { error: api.fail.error });
      const items = script[Math.min(turn++, script.length - 1)].map((b, i) =>
        b.call
          ? { type: "function_call", id: `fc_${requests.length}_${i}`, call_id: `call_${requests.length}_${i}`, name: b.call, ...(b.namespace ? { namespace: b.namespace } : {}), arguments: JSON.stringify(b.args || {}), status: "completed" }
          : { type: "message", id: `msg_${requests.length}_${i}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: b.text, annotations: [] }] }
      );
      const id = `resp_${requests.length}`;
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send("response.created", { response: { id } });
      items.forEach((item, output_index) => {
        send("response.output_item.added", { output_index, item });
        send("response.output_item.done", { output_index, item });
      });
      send("response.completed", { response: { id, status: "completed", output: items, usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 15 } } });
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return Object.assign(api, {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    stop: () => {
      server.close();
      server.closeAllConnections();
    }
  });
}
