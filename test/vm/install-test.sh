#!/usr/bin/env bash
# Full installer test in a throwaway VM (used by the nightly CI job, works locally too):
# fresh install → browser setup wizard → rerun → update → rollback → signed one-click updates → coding agent sandbox → modules → reboot → uninstall.
#   test/vm/install-test.sh noble|jammy [SSH_PORT HTTP_PORT]
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REL="${1:-noble}"; SSHP="${2:-2240}"; HTTPP="${3:-18090}"
NAME="ci-$REL"
VM="$ROOT/test/vm/vm.sh"
LOG="$ROOT/.dev/vm/$NAME-install.log"
step() { printf '\n== %s\n' "$*"; }
cleanup() { [[ "${KEEP_VM:-0}" == 1 ]] && { echo "KEEP_VM=1: VM $NAME left running"; return; }; "$VM" down "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

"$VM" fetch "$REL"
step "VM $REL up"
"$VM" up "$NAME" "$REL" "$SSHP" "$HTTPP"
"$VM" push "$NAME" >/dev/null

step "fresh install"
"$VM" ssh "$NAME" bash /root/src/install.sh --domain localhost --no-tls --no-checkin --public-port "$HTTPP" --source /root/src --yes | tee "$LOG"
code="$(grep -oE '[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}' "$LOG" | tail -1)"
[[ -n "$code" ]] || { echo "no setup code printed"; exit 1; }

step "setup wizard in the browser"
node "$ROOT/test/vm/wizard.mjs" "http://localhost:$HTTPP" "$code"

step "rerun (repair, no flags)"
"$VM" ssh "$NAME" bash /root/src/install.sh --source /root/src --yes | tail -3

step "update to a newer version"
"$VM" ssh "$NAME" bash -c 'rm -rf /root/src2 && cp -a /root/src /root/src2 && sed -i "s/\"version\": \"[0-9.]*\"/\"version\": \"9.9.9\"/" /root/src2/package.json && xrpl-tools update --source /root/src2' | tail -3
curl -fs "http://localhost:$HTTPP/healthz" | grep -q '"version":"9.9.9"' || { echo "update did not switch the version"; exit 1; }

step "rollback"
"$VM" ssh "$NAME" xrpl-tools rollback | tail -1

step "signed release channel and root updater (R-406)"
"$VM" ssh "$NAME" bash /root/src/test/vm/update-scenario.sh

step "Coding Agent module: sandbox and service (A-201/A-207)"
"$VM" ssh "$NAME" bash /root/src/test/vm/agent-scenario.sh

step "Modules: install, step back, refuse, remove"
"$VM" ssh "$NAME" bash /root/src/test/vm/module-scenario.sh

step "reboot"
"$VM" reboot "$NAME"
for _ in $(seq 1 30); do curl -fs "http://localhost:$HTTPP/healthz" >/dev/null && break; sleep 3; done
"$VM" ssh "$NAME" xrpl-tools doctor | tail -3
curl -fs -o /dev/null "http://localhost:$HTTPP/m/test-notes/assets/notes.css" || { echo "the module is gone after the reboot"; exit 1; }

step "uninstall"
"$VM" ssh "$NAME" xrpl-tools uninstall --yes | tail -2
"$VM" ssh "$NAME" bash -c '! ls -d /opt/xrpl-tools /etc/xrpl-tools /usr/local/bin/xrpl-tools /var/lib/xrpl-tools-agent /var/lib/xrpl-tools-modules 2>/dev/null && ! id xrpltools-agent 2>/dev/null'
echo; echo "INSTALL TEST PASSED ($REL)"
