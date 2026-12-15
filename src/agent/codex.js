// How Codex runs in the sandbox. Codex normally works through a command line; here it gets none. Everything it
// brings is switched off, and it receives our own file tools instead (sandbox-files.cjs). The gateway checks this a
// second time: no other tool reaches the provider (cleanResponse in gateway.js).
import fs from "node:fs";
import path from "node:path";
import { GATEWAY_PORT } from "./sandbox.js";

const OFF = [
  "shell_tool", "unified_exec", "shell_snapshot", "view_image", "apps", "plugins", "remote_plugin", "hooks", "goals", "image_generation", "browser_use",
  "browser_use_external", "in_app_browser", "computer_use", "tool_suggest", "model_catalog_lookup", "model_catalog_in_context", "skill_mcp_dependency_install",
  "sleep_tool", "workspace_dependencies", "code_mode_host", "enable_request_compression"
];

const INTRO = `You are a coding agent. Work on the files with the tools list_files, read_file, search_files, write_file and edit_file; paths are relative to the draft folder. Look at what is there before you change it. Finish the whole task without asking back, then say briefly what you did.

`;

/** The model as Codex needs to know it: our instructions in place of the built-in ones, and no extra tools. */
const catalog = (model, rules) => ({
  models: [{
    slug: model, display_name: model, description: null, visibility: "list", supported_in_api: true, priority: 1, availability_nux: null, upgrade: null,
    default_reasoning_level: "medium", supported_reasoning_levels: ["low", "medium", "high"].map((effort) => ({ effort, description: "" })),
    base_instructions: INTRO + rules,
    shell_type: "disabled", apply_patch_tool_type: null, experimental_supported_tools: [], supports_search_tool: false, use_responses_lite: false,
    supports_reasoning_summaries: false, support_verbosity: false, default_verbosity: null, supports_parallel_tool_calls: true,
    truncation_policy: { mode: "tokens", limit: 60_000 }, context_window: 200_000, input_modalities: ["text", "image"]
  }]
});

const q = JSON.stringify; // strings and lists of strings are written the same way in TOML

export function codexConfig(model) {
  return `model = ${q(model)}
model_provider = "plan"
model_catalog_json = "/home/agent/.codex/models.json"
model_reasoning_effort = "medium"
approval_policy = "never"
sandbox_mode = "read-only"
web_search = "disabled"
project_doc_max_bytes = 0
check_for_update_on_startup = false
include_permissions_instructions = false
include_environment_context = false
include_apps_instructions = false

[model_providers.plan]
name = "ChatGPT plan"
base_url = "http://127.0.0.1:${GATEWAY_PORT}/v1"
env_key = "AGENT_RUN_TOKEN"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false

[mcp_servers.files]
command = "/opt/node/bin/node"
args = ["/opt/sandbox/files.cjs"]
default_tools_approval_mode = "approve"
required = true

[agents]
enabled = false

[skills.bundled]
enabled = false

[analytics]
enabled = false

[history]
persistence = "none"

[features]
${OFF.map((f) => `${f} = false`).join("\n")}
`;
}

/** Write Codex's configuration into the fresh home of a run. */
export function prepareCodex(home, { model, rules }) {
  const dir = path.join(home, ".codex");
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.writeFileSync(path.join(dir, "config.toml"), codexConfig(model), { mode: 0o600 });
  fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify(catalog(model, rules)), { mode: 0o600 });
}

export const codexArgs = () => ["exec", "--json", "--strict-config", "--skip-git-repo-check", "--ephemeral", "-C", "/workspace", "-"];

const NAMES = { list_files: "Glob", read_file: "Read", search_files: "Grep", write_file: "Write", edit_file: "Edit" };

/** Codex's output -> our events. One per run: the summary is the last thing Codex said. */
export function codexEvents(clip) {
  let last = "";
  let turns = 0;
  return (msg) => {
    const item = msg?.item;
    if (msg?.type === "item.completed" && item?.type === "agent_message" && String(item.text || "").trim()) {
      last = clip(item.text);
      return [{ type: "text", text: last }];
    }
    if (item?.type === "mcp_tool_call") {
      turns += msg.type === "item.started" ? 1 : 0;
      if (msg.type === "item.started") return [{ type: "tool", tool: NAMES[item.tool] || clip(item.tool, 40), target: clip(item.arguments?.path || item.arguments?.text || "", 300) }];
      if (msg.type === "item.completed" && item.status === "failed") {
        return [{ type: "tool_error", text: clip(item.error?.message || (item.result?.content || []).map((c) => c?.text || "").join(" "), 500) }];
      }
    }
    if (msg?.type === "turn.completed") {
      const tokens = (Number(msg.usage?.input_tokens) || 0) + (Number(msg.usage?.output_tokens) || 0);
      return [{ type: "result", ok: true, reason: "success", text: last, turns, cost_usd: null, tokens }];
    }
    if (msg?.type === "turn.failed") return [{ type: "result", ok: false, reason: "failed", text: clip(msg.error?.message || "", 1000), turns, cost_usd: null }];
    return [];
  };
}
