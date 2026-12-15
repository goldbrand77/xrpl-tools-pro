// The app's side of the agent service: one JSON line out, JSON lines back, over the unix socket that only
// the app user and the agent user can open.
import net from "node:net";
import path from "node:path";

const socketPath = () => path.resolve(process.env.AGENT_SOCKET || ".dev/agent/run/agent.sock");

/** Connect, send one request, call onLine(object) per answer line. Resolves when the connection closes. */
function talk(req, onLine, { timeoutMs = 0, signal } = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(socketPath(), () => sock.write(JSON.stringify(req) + "\n"));
    let buf = "";
    const abort = () => sock.destroy();
    signal?.addEventListener("abort", abort, { once: true });
    sock.setEncoding("utf8");
    if (timeoutMs) sock.setTimeout(timeoutMs, () => sock.destroy(new Error("the agent service does not answer")));
    sock.on("data", (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        try {
          onLine(JSON.parse(line), sock);
        } catch (err) {
          sock.destroy(err);
        }
      }
    });
    sock.on("error", (err) => reject(["ENOENT", "ECONNREFUSED", "EACCES"].includes(err.code) ? new Error("the agent service is not running") : err));
    sock.on("close", () => {
      signal?.removeEventListener("abort", abort);
      resolve();
    });
  });
}

async function ask(req) {
  let answer = null;
  await talk(req, (line, sock) => {
    answer = line;
    sock.end();
  }, { timeoutMs: 10_000 });
  if (!answer) throw new Error("the agent service does not answer");
  return answer;
}

export const agentStatus = () => ask({ op: "ping" });

export async function startRun({ id, agent, prompt, apiKey, model, maxMinutes, maxBudgetUsd }) {
  const a = await ask({ op: "run", id, agent, prompt, api_key: apiKey, model, max_minutes: maxMinutes, max_budget_usd: maxBudgetUsd });
  if (!a.ok) throw new Error(a.error || "the run could not be started");
  return a.id;
}

export const stopRun = async (id) => Boolean((await ask({ op: "stop", id })).ok);

/** A fresh access token for a run in progress. False when the run is over. */
export const renewRun = async (id, apiKey) => Boolean((await ask({ op: "renew", id, api_key: apiKey })).ok);

/** Events of a run, stored ones first, then live until it is done (or the signal aborts). */
export async function followRun(id, onEvent, { after = 0, signal } = {}) {
  let first = true;
  await talk({ op: "follow", id, after }, (line) => {
    if (!first) return onEvent(line);
    first = false;
    if (!line.ok) throw new Error(line.error || "unknown run");
  }, { signal });
}

// The draft ------------------------------------------------------------------------------------------------
const must = async (req) => {
  const a = await ask(req);
  if (!a.ok) throw new Error(a.error || "the agent service refused the request");
  return a;
};

export const draft = () => must({ op: "draft" });
export const recentRuns = async () => (await must({ op: "runs" })).runs;
export const readDraft = async (path) => Buffer.from((await must({ op: "read", path })).data, "base64");
export const putDraft = (path, data) => must({ op: "put", path, data: Buffer.from(data).toString("base64") });
/** One path or several. */
export const removeDraft = (path) => must({ op: "remove", path });
export const clearDraft = () => must({ op: "clear" });
/** Deletes the draft and the texts of all earlier tasks. */
export const wipeDraft = () => must({ op: "wipe" });
export const undoRun = () => must({ op: "undo" });
