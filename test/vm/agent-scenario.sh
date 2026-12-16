#!/usr/bin/env bash
# Runs inside the test VM as root, after a normal install (Sprint 4, A-201/A-207). Checks the Coding Agent
# module end to end on a real server:
#   1. users, groups and folders are separated (the agent can't read the app's settings)
#   2. the agent service is installed but off until the module is activated
#   3. the sandbox escape tests pass as the agent user (with this distribution's AppArmor rules)
#   4. activation through the root timer starts the service; the sandbox works under its systemd hardening;
#      the app can talk to it; deactivation stops it; bad requests change nothing
set -Eeuo pipefail
SLUG=xrpl-tools; LIB=/var/lib/$SLUG; ETC=/etc/$SLUG; BASE=/opt/$SLUG; APP_USER=xrpltools
AGENT_USER=xrpltools-agent; AGENT_DIR=/var/lib/$SLUG-agent; UNIT=$SLUG-agent
NODE=$BASE/node/bin/node
REQ="$LIB/updates/request/agent.json"
step() { printf '\n-- %s\n' "$*"; }
fail() { echo "FAILED: $*" >&2; journalctl -u "$UNIT" -n 20 --no-pager >&2 || true; cat "$BASE/updater/agent.json" >&2 2>/dev/null || true; exit 1; }
request() { runuser -u "$APP_USER" -- sh -c "printf '%s\n' '$1' > $REQ.tmp && mv $REQ.tmp $REQ"; }
run_updater() { systemctl reset-failed "$SLUG-updater.service" 2>/dev/null || true; systemctl start "$SLUG-updater.service"; }
agent_state() { grep -oE '"state":"[a-z]*"' "$BASE/updater/agent.json" | cut -d'"' -f4; }

step "users, groups, folders"
command -v bwrap >/dev/null || fail "bubblewrap not installed"
id "$AGENT_USER" >/dev/null || fail "no agent user"
id -nG "$AGENT_USER" | tr ' ' '\n' | grep -qx "$APP_USER" && fail "agent user is in the app's group"
id -nG "$APP_USER" | tr ' ' '\n' | grep -qx "$AGENT_USER" || fail "app user not in the agent's group"
[[ "$(stat -c '%U:%G %a' "$AGENT_DIR")" == "$AGENT_USER:$AGENT_USER 750" ]] || fail "agent folder permissions: $(stat -c '%U:%G %a' "$AGENT_DIR")"
runuser -u "$AGENT_USER" -- cat "$ETC/env" >/dev/null 2>&1 && fail "agent user can read the app's settings"
runuser -u "$AGENT_USER" -- ls "$LIB" >/dev/null 2>&1 && fail "agent user can list the app's data folder"
grep -q "^AGENT_SOCKET=/run/$SLUG-agent/agent.sock$" "$ETC/env" || fail "AGENT_SOCKET missing in env"

step "service installed, off until the module is activated"
[[ -f "/etc/systemd/system/$UNIT.service" ]] || fail "unit missing"
systemctl is-enabled --quiet "$UNIT" && fail "agent service enabled at install"
systemctl is-active --quiet "$UNIT" && fail "agent service running at install"

step "sandbox escape tests as the agent user"
T="$(mktemp -d /tmp/xt-agent-test.XXXX)"
cp -a /root/src/src /root/src/test /root/src/package.json "$T/"
chown -R "$AGENT_USER:$AGENT_USER" "$T"; chmod 0755 "$T"
(cd "$T" && runuser -u "$AGENT_USER" -- env HOME="$T" XT_REQUIRE_SANDBOX=1 NODE_DIR="$BASE/node" "$NODE" --test --test-reporter=tap test/agent-sandbox.test.js) \
  > "$T/out.txt" 2>&1 || true
grep -E '^# (pass|fail)' "$T/out.txt" || true
grep -q '^# fail 0' "$T/out.txt" || { grep -B2 -A25 'not ok' "$T/out.txt" | head -120; fail "sandbox tests failed"; }
rm -rf "$T"

step "activate: the root timer starts the service"
request '{"action":"enable","actor":"vm-test"}'
run_updater
[[ ! -e "$REQ" ]] || fail "request not consumed"
for _ in $(seq 1 20); do [[ -S /run/$SLUG-agent/agent.sock ]] && break; sleep 0.5; done
systemctl is-active --quiet "$UNIT" || fail "agent service did not start"
[[ "$(agent_state)" == active ]] || fail "status file not active"
[[ "$(stat -c '%U:%G %a' /run/$SLUG-agent/agent.sock)" == "$AGENT_USER:$AGENT_USER 660" ]] || fail "control socket permissions"
[[ "$(ps -o uid= -p "$(systemctl show -p MainPID --value "$UNIT")" | tr -d ' ')" == "$(id -u "$AGENT_USER")" ]] || fail "service does not run as the agent user"

step "the app talks to the service; the sandbox works under the service's hardening"
answer="$(runuser -u "$APP_USER" -- "$NODE" -e '
  const s = require("net").connect(process.argv[1], () => s.write(JSON.stringify({ op: "ping" }) + "\n"));
  s.once("data", (d) => { process.stdout.write(String(d)); s.end(); });
  s.on("error", (e) => { console.log("ERR " + e.code); });' "/run/$SLUG-agent/agent.sock")"
echo "$answer"
grep -q '"ok":true' <<<"$answer" || fail "no answer from the agent service"
grep -q '"sandbox":{"ok":true}' <<<"$answer" || fail "sandbox not available inside the service"
grep -q '"allow":\[\]' <<<"$answer" || fail "the egress proxy allows hosts"
grep -q '"tools":true' <<<"$answer" || fail "agent tools not installed"
CLAUDE="$(readlink -f "$BASE/agent-tools/current/bin/claude")"
[[ "$(stat -c '%U' "$CLAUDE")" == root ]] || fail "agent tools not owned by root"
runuser -u "$AGENT_USER" -- test -w "$CLAUDE" && fail "the agent user can change its tools"

step "a run with the real Claude Code under the service's hardening (no valid key: the provider refuses it)"
runuser -u "$APP_USER" -- env AGENT_SOCKET="/run/$SLUG-agent/agent.sock" "$NODE" --input-type=module -e '
  import { startRun, followRun } from "'"$BASE"'/current/src/agent/client.js";
  const id = crypto.randomUUID();
  await startRun({ id, prompt: "Say hello.", apiKey: "invalid-key-for-the-vm-test", maxMinutes: 1 });
  await followRun(id, (e) => console.log(JSON.stringify(e)));' | tee /tmp/agent-run.txt
grep -q '"state":"key_refused"' /tmp/agent-run.txt || fail "the run did not reach the provider through the gateway"
runuser -u nobody -- "$NODE" -e 'require("net").connect(process.argv[1]).on("connect",()=>{console.log("open");process.exit(0)}).on("error",()=>process.exit(0))' "/run/$SLUG-agent/agent.sock" 2>/dev/null | grep -q open && fail "other users can reach the agent service"

step "the draft is written through the service; published versions have their own folder"
runuser -u "$APP_USER" -- env AGENT_SOCKET="/run/$SLUG-agent/agent.sock" "$NODE" --input-type=module -e '
  import { putDraft, readDraft, draft } from "'"$BASE"'/current/src/agent/client.js";
  await putDraft("index.html", Buffer.from("<h1>vm</h1>"));
  const d = await draft();
  if (String(await readDraft("index.html")) !== "<h1>vm</h1>" || d.files.length !== 1) process.exit(1);' || fail "draft not writable through the service"
[[ "$(stat -c '%U' "$AGENT_DIR/workspace/index.html")" == "$AGENT_USER" ]] || fail "draft files belong to the wrong user"
grep -q "^CUSTOM_DIR=$LIB/custom$" "$ETC/env" || fail "CUSTOM_DIR missing in env"
systemctl show -p ReadWritePaths "$SLUG" | grep -q "$LIB/custom" || fail "the app service cannot write published versions"
runuser -u "$AGENT_USER" -- ls "$LIB/custom" >/dev/null 2>&1 && fail "agent user can reach the published versions"

step "bad requests change nothing"
request '{"action":"rm -rf /"}'
run_updater
systemctl is-active --quiet "$UNIT" || fail "bad request stopped the service"

step "deactivate: the root timer stops the service"
request '{"action":"disable","actor":"vm-test"}'
run_updater
systemctl is-active --quiet "$UNIT" && fail "agent service still running"
systemctl is-enabled --quiet "$UNIT" && fail "agent service still enabled"
[[ "$(agent_state)" == inactive ]] || fail "status file not inactive"

echo "AGENT SCENARIO PASSED"
