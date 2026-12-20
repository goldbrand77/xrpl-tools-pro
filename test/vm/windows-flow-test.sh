#!/usr/bin/env bash
# Windows installer (desktop/) against a throwaway VM: the same SSH and install calls the app makes, with a password
# login as a sudo user, host key checks, a connection dropped on purpose, the browser setup wizard, then a repair.
#   test/vm/windows-flow-test.sh noble|jammy [SSH_PORT HTTP_PORT]
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REL="${1:-noble}"; SSHP="${2:-2270}"; HTTPP="${3:-18099}"
NAME="win-$REL"; VM="$ROOT/test/vm/vm.sh"; FAIL=0
PW="Xt-test-$(openssl rand -hex 6)"
cleanup() { [[ "${KEEP_VM:-0}" == 1 ]] && { echo "KEEP_VM=1: VM $NAME left running"; return; }; "$VM" down "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
[[ -d "$ROOT/desktop/node_modules/ssh2" ]] || (cd "$ROOT/desktop" && npm ci --no-audit --no-fund --loglevel=error)

"$VM" fetch "$REL"
printf '\n== VM %s up\n' "$REL"
"$VM" up "$NAME" "$REL" "$SSHP" "$HTTPP"
"$VM" push "$NAME" >/dev/null
# A password login, as most VPS providers give it (cloud images allow keys only).
"$VM" ssh "$NAME" bash -c "echo 'ubuntu:$PW' | chpasswd && printf 'PasswordAuthentication yes\nKbdInteractiveAuthentication yes\n' > /etc/ssh/sshd_config.d/00-xt-test.conf && (systemctl restart ssh || systemctl restart sshd)"

run_flow() {
  XT_HOST=127.0.0.1 XT_PORT="$SSHP" XT_USER=ubuntu XT_PASSWORD="$PW" XT_DOMAIN=localhost XT_EMAIL=test@example.com \
    XT_INSTALL_SH="$ROOT/install.sh" XT_INSTALL_ARGS="--no-tls --public-port $HTTPP --source /root/src" XT_EXPECT="$1" \
    node "$ROOT/desktop/test/vm-flow.js"
}
printf '\n== fresh install\n'
out="$(run_flow install 2>&1)" || FAIL=$((FAIL + 1)); printf '%s\n' "$out"
code="$(printf '%s\n' "$out" | sed -n 's/^SETUP_CODE=//p')"
if [[ -n "$code" ]] && node "$ROOT/test/vm/wizard.mjs" "http://localhost:$HTTPP" "$code"; then echo "  ✔ wizard"; else echo "  ✘ wizard"; FAIL=$((FAIL + 1)); fi

printf '\n== run again: repair\n'
out="$(run_flow repair 2>&1)" || FAIL=$((FAIL + 1)); printf '%s\n' "$out"
[[ "$out" == *"ADMIN_EXISTS=1"* ]] && echo "  ✔ repair: an admin exists" || { echo "  ✘ repair: no admin_exists"; FAIL=$((FAIL + 1)); }

echo
[[ $FAIL -eq 0 ]] && echo "windows installer flow on $REL: all good" || { echo "windows installer flow on $REL: $FAIL failed"; exit 1; }
