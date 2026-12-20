#!/usr/bin/env bash
# Personal install test in a throwaway VM (Sprint 7, DI-201): install.sh --local on a fresh Ubuntu without a domain.
# Checks: nothing reachable from the network, no nginx, firewall unchanged, progress file, host check,
# setup wizard in a real browser (through an SSH tunnel, the only way in), doctor, rerun, uninstall.
#   test/vm/local-test.sh noble|jammy [SSH_PORT HTTP_PORT]
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REL="${1:-noble}"; SSHP="${2:-2250}"; HTTPP="${3:-18095}"
NAME="local-$REL"; APP_PORT=15890
VM="$ROOT/test/vm/vm.sh"; KEY="$ROOT/.dev/vm/id_ed25519"
LOG="$ROOT/.dev/vm/$NAME-install.log"
FAIL=0
step() { printf '\n== %s\n' "$*"; }
check() { if eval "$2"; then echo "  ✔ $1"; else echo "  ✘ $1"; FAIL=$((FAIL + 1)); fi; }
TUNNEL=""
cleanup() {
  [[ -n "$TUNNEL" ]] && kill "$TUNNEL" 2>/dev/null || true
  [[ "${KEEP_VM:-0}" == 1 ]] && { echo "KEEP_VM=1: VM $NAME left running"; return; }
  "$VM" down "$NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT
v() { "$VM" ssh "$NAME" "$@"; }

"$VM" fetch "$REL"
step "VM $REL up"
"$VM" up "$NAME" "$REL" "$SSHP" "$HTTPP"
"$VM" push "$NAME" >/dev/null
# shellcheck disable=SC2034 # used inside the check string below
UFW_BEFORE="$(v ufw status | head -1)"

step "personal install (no domain)"
v bash /root/src/install.sh --local --port "$APP_PORT" --no-checkin --source /root/src --progress-file /root/progress.jsonl --yes | tee "$LOG"
code="$(grep -oE '[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}' "$LOG" | tail -1)"
check "setup code printed" '[[ -n "$code" ]]'

step "nothing open to the network"
check "app listens on 127.0.0.1 only" '[[ "$(v ss -Hltn "sport = :$APP_PORT" | awk "{print \$4}" | sort -u)" == "127.0.0.1:$APP_PORT" ]]'
check "no nginx installed" '! v bash -c "command -v nginx" >/dev/null'
check "nothing listens on port 80" '[[ -z "$(v ss -Hltn "sport = :80")" ]]'
check "firewall unchanged" '[[ "$(v ufw status | head -1)" == "$UFW_BEFORE" ]]'
check "not reachable through the VM network (port forward to the guest address)" '! curl -s -m 5 -o /dev/null "http://127.0.0.1:$HTTPP/"'

step "progress file"
v cat /root/progress.jsonl > "$ROOT/.dev/vm/$NAME-progress.jsonl"
check "every line is JSON" 'node -e "for (const l of require(\"fs\").readFileSync(process.argv[1], \"utf8\").trim().split(\"\\n\")) JSON.parse(l)" "$ROOT/.dev/vm/$NAME-progress.jsonl"'
check "done with url, local and the setup code" 'tail -1 "$ROOT/.dev/vm/$NAME-progress.jsonl" | node -e "const d = JSON.parse(require(\"fs\").readFileSync(0, \"utf8\")); process.exit(d.event === \"done\" && d.url === \"http://localhost:$APP_PORT\" && d.local === true && d.setup_code === \"$code\" ? 0 : 1)"'
check "progress file readable by root only" '[[ "$(v stat -c %a /root/progress.jsonl)" == 600 ]]'

step "host check inside the VM"
got="$(v curl -s -o /dev/null -w "%{http_code} %{redirect_url}" "http://localhost:$APP_PORT/" || true)"; echo "    localhost answered: $got"
check "localhost:$APP_PORT answers (a fresh install sends / to /setup)" '[[ "$(v curl -s -o /dev/null -w "%{http_code} %{redirect_url}" "http://localhost:$APP_PORT/")" =~ ^30[23]\ http://localhost:$APP_PORT/setup$ ]]'
check "127.0.0.1 is sent to localhost" '[[ "$(v curl -s -o /dev/null -w "%{redirect_url}" "http://127.0.0.1:$APP_PORT/setup")" == "http://localhost:$APP_PORT/setup" ]]'
check "another name is refused" '[[ "$(v curl -s -o /dev/null -w "%{http_code}" -H "Host: evil.example:$APP_PORT" "http://127.0.0.1:$APP_PORT/")" == 421 ]]'

step "setup wizard in the browser (SSH tunnel)"
ssh -i "$KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -N -L "127.0.0.1:$APP_PORT:127.0.0.1:$APP_PORT" -p "$SSHP" ubuntu@127.0.0.1 &
TUNNEL=$!
for _ in $(seq 1 20); do curl -s -m 2 -o /dev/null "http://localhost:$APP_PORT/healthz" && break; sleep 0.5; done
if node "$ROOT/test/vm/wizard.mjs" "http://localhost:$APP_PORT" "$code"; then echo "  ✔ wizard"; else echo "  ✘ wizard"; FAIL=$((FAIL + 1)); fi

step "doctor, status, rerun"
out="$(v xrpl-tools doctor || true)"; printf '%s\n' "$out"
check "doctor all good" '[[ "$out" == *"all good"* ]]'
out="$(v xrpl-tools status || true)"
check "status says personal" '[[ "$out" == *"personal: this computer only"* ]]'
out="$(v bash /root/src/install.sh --source /root/src --yes 2>&1 || true)"
check "rerun without flags keeps the personal install" '[[ "$out" == *"Site:     http://localhost:$APP_PORT"* ]]'
[[ "$out" == *"Site:     http://localhost:$APP_PORT"* ]] || printf '%s\n' "$out" | tail -20
check "a domain can't be added to a personal install" '! v bash /root/src/install.sh --source /root/src --domain tools.example.com --yes >/dev/null 2>&1'

step "uninstall"
check "uninstall" 'v xrpl-tools uninstall --yes >/dev/null'
check "app gone" '! v curl -s -m 3 -o /dev/null "http://localhost:$APP_PORT/healthz"'

echo
[[ $FAIL -eq 0 ]] && echo "personal install test on $REL: all good" || { echo "personal install test on $REL: $FAIL failed"; exit 1; }
