// A-202: the only way from the sandbox to the AI provider. Listens on a unix socket bound into the sandbox.
// The sandbox holds a random token that is valid for one run and only here; the gateway replaces it with the
// admin's credential on the way out: the Anthropic API key for Claude Code, the access token of the admin's ChatGPT
// login for Codex. So the credential is never inside the sandbox, not in its environment and not on disk, and a
// fooled agent cannot leak it or send data to somebody else's provider account.
//
// Only the calls the agent needs pass: create a message or response, count tokens. Requests that would make the
// provider contact other servers (web search, web fetch, remote MCP servers, hosted code, images by URL) are refused.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";

export const API_UPSTREAM = "https://api.anthropic.com";
export const OPENAI_UPSTREAM = "https://api.openai.com";
const RESPONSE_HEADERS = ["content-type", "request-id", "x-request-id", "retry-after", "anthropic-organization-id"];
const MAX_BODY = 32 * 1024 * 1024;
const REMOTE_TOOL = /^(web_search|web_fetch|code_execution|mcp)/;

const sameToken = (a, b) => {
  const x = crypto.createHash("sha256").update(String(a)).digest();
  const y = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

/** True when content asks the provider to load something by URL or from its file store. */
function remoteSource(content, depth = 0) {
  if (!Array.isArray(content)) return false;
  if (depth > 5) return true;
  return content.some((c) => {
    const type = c?.source?.type;
    if (type !== undefined && !["base64", "text", "content"].includes(type)) return true;
    return remoteSource(c?.content, depth + 1) || remoteSource(c?.source?.content, depth + 1);
  });
}

/** Why a request body is refused, or null. Exported for tests. */
export function refusedBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "invalid_body";
  if (body.mcp_servers !== undefined || body.container !== undefined) return "remote_tools";
  if (body.tools !== undefined && !Array.isArray(body.tools)) return "invalid_body";
  for (const t of body.tools || []) if (REMOTE_TOOL.test(String(t?.type || ""))) return "remote_tools";
  if (remoteSource(body.system) || (Array.isArray(body.messages) && body.messages.some((m) => remoteSource(m?.content)))) return "remote_source";
  return null;
}

// Codex: everything that is not on these lists stays behind or is refused.
export const FILE_TOOLS = "mcp__files"; // the namespace of our own file tools (sandbox-files.cjs)
const RESPONSE_FIELDS = ["model", "input", "instructions", "tool_choice", "parallel_tool_calls", "reasoning", "include", "prompt_cache_key", "text", "client_metadata"];
const INPUT_ITEMS = new Set(["message", "function_call", "function_call_output", "reasoning"]);
const isLocalPart = (c) =>
  ["input_text", "output_text", "refusal", "text", "summary_text", "reasoning_text"].includes(c?.type) ||
  (c?.type === "input_image" && c.file_id === undefined && /^data:image\//.test(String(c.image_url)));

/** A Responses API request as it may leave: { body } or { reason }. Only our file tools remain. Exported for tests. */
export function cleanResponse(body, model) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray(body.input)) return { reason: "invalid_body" };
  if (body.model !== model) return { reason: "model_not_allowed" };
  for (const item of body.input) {
    if (!INPUT_ITEMS.has(item?.type ?? "message")) return { reason: "input_not_allowed" };
    for (const parts of [item.content, item.output]) if (Array.isArray(parts) && !parts.every(isLocalPart)) return { reason: "remote_source" };
  }
  const tools = (Array.isArray(body.tools) ? body.tools : [])
    .filter((t) => t?.type === "namespace" && t.name === FILE_TOOLS && Array.isArray(t.tools))
    .map((t) => ({ ...t, tools: t.tools.filter((f) => f?.type === "function") }));
  const out = {};
  for (const k of RESPONSE_FIELDS) if (body[k] !== undefined) out[k] = body[k];
  if (typeof out.tool_choice !== "string") delete out.tool_choice;
  return { body: { ...out, ...(tools.length ? { tools } : {}), store: false, stream: true } };
}

const LIMIT_CODE = "subscription_sharing_usage_limit_exceeded";

/** The error in an answer of OpenAI, plain or inside an event stream: { code, message } or null. */
export function responseError(text) {
  const read = (raw) => {
    try {
      const o = JSON.parse(raw);
      const e = o.error || o.response?.error || (o.detail ? { message: o.detail } : null);
      return e ? { code: String(e.code || e.type || ""), message: String(typeof e.message === "string" ? e.message : "").slice(0, 400) } : null;
    } catch {
      return null;
    }
  };
  return read(text.startsWith("data:") ? text.slice(5) : text);
}

const PROVIDERS = {
  claude: {
    routes: new Set(["POST /v1/messages", "POST /v1/messages/count_tokens"]),
    headers: ["content-type", "accept", "anthropic-version", "anthropic-beta", "user-agent"],
    auth: (key) => ({ "x-api-key": key }),
    check: (body, raw) => {
      const reason = refusedBody(body);
      return reason ? { reason } : { raw };
    }
  },
  codex: {
    routes: new Set(["POST /v1/responses"]),
    headers: ["content-type", "accept", "user-agent"],
    auth: (token) => ({ authorization: `Bearer ${token}`, originator: "xrpl_tools" }),
    check: (body, raw, run) => {
      const r = cleanResponse(body, run.model);
      return r.reason ? r : { raw: Buffer.from(JSON.stringify(r.body)) };
    },
    errors: true // look for errors in the answer, so that a reached limit ends the run with a clear message
  }
};

/**
 * @param {{ socketPath: string, upstream?: string, openaiUpstream?: string, onEvent?: (e: object) => void }} o
 * Returns { open({ provider, token, apiKey, model, maxRequests, onKeyRefused, onLimit, onError }), renew(apiKey), close(), stop() }. Without an open run everything is refused.
 */
export async function startGateway(o) {
  const upstreams = { claude: new URL(o.upstream || API_UPSTREAM), codex: new URL(o.openaiUpstream || OPENAI_UPSTREAM) };
  const onEvent = o.onEvent || (() => {});
  let run = null;
  const active = new Set();

  const refuse = (res, status, reason) => {
    onEvent({ type: "gateway", allowed: false, reason });
    if (res.headersSent) return res.destroy();
    res.writeHead(status, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify({ type: "error", error: { type: "permission_error", message: `blocked by sandbox: ${reason}` } }));
  };

  function watchErrors(up, current) {
    const stream = /event-stream/.test(String(up.headers["content-type"]));
    let buf = "";
    const found = (e) => {
      if (!e) return;
      current.onError?.(e);
      if (e.code === LIMIT_CODE) current.onLimit?.();
    };
    up.setEncoding("utf8");
    up.on("data", (d) => {
      buf += d;
      if (!stream) return void (buf = buf.slice(0, 64 * 1024));
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const l of lines) if (/^data: ?\{"type":"(response\.failed|error)"/.test(l)) found(responseError(l));
    });
    up.on("end", () => {
      if (up.statusCode >= 400) found(responseError(buf) || { code: "", message: `status ${up.statusCode}` });
    });
  }

  const server = http.createServer((req, res) => {
    res.on("error", () => {});
    const route = `${req.method} ${String(req.url).split("?")[0]}`;
    const token = req.headers["x-api-key"] || String(req.headers.authorization || "").replace(/^Bearer /i, "");
    if (!run || !sameToken(token, run.token)) return refuse(res, 401, "no_active_run");
    const current = run;
    const provider = PROVIDERS[run.provider];
    const upstream = upstreams[run.provider];
    if (!provider.routes.has(route)) return refuse(res, 403, "route_not_allowed");
    if (++run.requests > run.maxRequests) return refuse(res, 403, "request_limit");
    const chunks = [];
    let size = 0;
    req.on("error", () => {});
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        refuse(res, 413, "body_too_large");
        return req.destroy();
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (size > MAX_BODY) return;
      const raw = Buffer.concat(chunks);
      let parsed;
      try {
        parsed = JSON.parse(raw.toString("utf8"));
      } catch {}
      const checked = provider.check(parsed, raw, current);
      if (checked.reason) return refuse(res, 403, checked.reason);
      const headers = { host: upstream.host, "content-length": String(checked.raw.length), ...provider.auth(current.apiKey) };
      for (const h of provider.headers) if (req.headers[h]) headers[h] = req.headers[h];
      const out = (upstream.protocol === "http:" ? http : https).request(
        { protocol: upstream.protocol, hostname: upstream.hostname, port: upstream.port || undefined, method: "POST", path: provider === PROVIDERS.codex ? "/v1/responses" : req.url, headers },
        (up) => {
          const back = {};
          for (const h of RESPONSE_HEADERS) if (up.headers[h]) back[h] = up.headers[h];
          res.writeHead(up.statusCode, back);
          up.on("error", () => res.destroy());
          up.pipe(res);
          if (provider.errors) watchErrors(up, current);
          // The provider does not accept the key: end the run now, the agent would only retry for minutes.
          if (up.statusCode === 401) current.onKeyRefused?.();
        }
      );
      active.add(out);
      out.on("close", () => active.delete(out));
      out.on("error", () => refuse(res, 502, "provider_unreachable"));
      res.on("close", () => out.destroy());
      out.end(checked.raw);
    });
  });

  fs.rmSync(o.socketPath, { force: true });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.socketPath, resolve);
  });
  fs.chmodSync(o.socketPath, 0o600);
  const close = () => {
    run = null;
    for (const r of active) r.destroy();
  };
  return {
    open: ({ provider = "claude", maxRequests = 300, ...o }) => {
      run = { provider, maxRequests, ...o, requests: 0 };
    },
    /** A new access token for the active run: those of a ChatGPT login are valid for an hour. */
    renew: (apiKey) => {
      if (run) run.apiKey = apiKey;
    },
    close,
    stop: () => {
      close();
      server.close();
      server.closeAllConnections?.();
    }
  };
}
