#!/usr/bin/env bash
# Guided installer test (Sprint 7, DI-118) in a throwaway VM, answers given as XT_* variables:
#  1. server mode from this computer over SSH (sudo user, no TLS in the VM) → browser setup wizard;
#  2. "on this computer only" mode inside the VM (Ubuntu) as a normal user with sudo.
#   test/vm/guided-test.sh noble|jammy [SSH_PORT HTTP_PORT]
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REL="${1:-noble}"; SSHP="${2:-2260}"; HTTPP="${3:-18096}"
NAME="guided-$REL"
VM="$ROOT/test/vm/vm.sh"; KEY="$ROOT/.dev/vm/id_ed25519"
LOGDIR="$ROOT/.dev/vm"; FAIL=0
step() { printf '\n== %s\n' "$*"; }
check() { if eval "$2"; then echo "  ✔ $1"; else echo "  ✘ $1"; FAIL=$((FAIL + 1)); fi; }
cleanup() { [[ "${KEEP_VM:-0}" == 1 ]] && { echo "KEEP_VM=1: VM $NAME left running"; return; }; "$VM" down "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
v() { "$VM" ssh "$NAME" "$@"; }

"$VM" fetch "$REL"
step "VM $REL up"
"$VM" up "$NAME" "$REL" "$SSHP" "$HTTPP"
"$VM" push "$NAME" >/dev/null

step "1. server mode over SSH"
out="$(XT_MODE=server XT_HOST=127.0.0.1 XT_SSH_USER=ubuntu XT_SSH_PORT="$SSHP" \
  XT_SSH_ARGS="-i $KEY -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR" \
  XT_DOMAIN=localhost XT_EMAIL=test@example.com XT_CHECKIN=no XT_OPEN=no \
  XT_INSTALL_SH="$ROOT/install.sh" XT_INSTALL_ARGS="--no-tls --public-port $HTTPP --source /root/src" \
  bash "$ROOT/guided-install.sh" </dev/null 2>&1)" || true
printf '%s\n' "$out" > "$LOGDIR/$NAME-server.log"
code="$(printf '%s\n' "$out" | grep -oE '[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}' | tail -1)"
check "install log followed" '[[ "$out" == *"==> Starting XRPL TOOLS"* ]]'
check "domain check passed" '[[ "$out" == *"localhost points to this server"* ]]'
check "finished with the site address and a setup code" '[[ "$out" == *"Your site: http://localhost:$HTTPP"* && -n "$code" ]]'
[[ -n "$code" ]] || printf '%s\n' "$out" | tail -25
check "installer file and progress removed from the server" '[[ -z "$(v ls /tmp/xrpl-tools-install.sh /var/log/xrpl-tools-install.jsonl 2>/dev/null)" ]]'
if node "$ROOT/test/vm/wizard.mjs" "http://localhost:$HTTPP" "$code"; then echo "  ✔ wizard"; else echo "  ✘ wizard"; FAIL=$((FAIL + 1)); fi

step "1b. run again: repair"
out="$(XT_MODE=server XT_HOST=127.0.0.1 XT_SSH_USER=ubuntu XT_SSH_PORT="$SSHP" \
  XT_SSH_ARGS="-i $KEY -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR" \
  again=y XT_OPEN=no XT_INSTALL_SH="$ROOT/install.sh" XT_INSTALL_ARGS="--source /root/src" \
  bash "$ROOT/guided-install.sh" </dev/null 2>&1)" || true
check "repair says an admin exists" '[[ "$out" == *"An admin exists already"* ]]'
[[ "$out" == *"An admin exists already"* ]] || printf '%s\n' "$out" | tail -15
v xrpl-tools uninstall --yes >/dev/null

step "2. on this computer only (inside the VM, normal user with sudo)"
v bash -c 'cp /root/src/install.sh /root/src/guided-install.sh /tmp/ && chmod 644 /tmp/install.sh /tmp/guided-install.sh'
out="$("$VM" ssh "$NAME" runuser -u ubuntu -- env XT_MODE=local XT_PORT=15890 XT_CHECKIN=no XT_OPEN=no XT_INSTALL_SH=/tmp/install.sh XT_INSTALL_ARGS="--source /root/src" bash /tmp/guided-install.sh 2>&1 </dev/null)" || true
printf '%s\n' "$out" > "$LOGDIR/$NAME-local.log"
check "finished on http://localhost:15890 with a setup code" '[[ "$out" == *"Your site: http://localhost:15890"* ]] && printf "%s" "$out" | grep -qE "[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}"'
[[ "$out" == *"Your site: http://localhost:15890"* ]] || printf '%s\n' "$out" | tail -25
check "personal install, port closed to the network" '[[ "$(v ss -Hltn "sport = :15890" | awk "{print \$4}" | sort -u)" == "127.0.0.1:15890" ]]'

echo
[[ $FAIL -eq 0 ]] && echo "guided installer test on $REL: all good" || { echo "guided installer test on $REL: $FAIL failed"; exit 1; }
