#!/usr/bin/env bash
# Domain move in a throwaway VM (DM-109): install on old.test, `xrpl-tools move new.test`, then updates keep the new
# address; --old-site own leaves the old site alone; --behind-cloudflare adds the address rule; --previous-domain
# none ends the move. Names are made up (.test) and reached through the forwarded HTTP port with a Host header.
#   test/vm/move-test.sh noble|jammy [SSH_PORT HTTP_PORT]
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REL="${1:-noble}"; SSHP="${2:-2241}"; HTTPP="${3:-18091}"
NAME="move-$REL"
VM="$ROOT/test/vm/vm.sh"
OLD="old.test:$HTTPP"; NEW="new.test:$HTTPP"
step() { printf '\n== %s\n' "$*"; }
fail() { echo "FAILED: $*"; exit 1; }
cleanup() { [[ "${KEEP_VM:-0}" == 1 ]] && { echo "KEEP_VM=1: VM $NAME left running"; return; }; "$VM" down "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
# status, Location and body of one request to the VM's nginx for a host name
code() { curl -s -o /dev/null -w "%{http_code}" -H "Host: $1" "http://127.0.0.1:$HTTPP$2"; }
loc() { curl -s -o /dev/null -w "%{redirect_url}" -H "Host: $1" "http://127.0.0.1:$HTTPP$2"; }
body() { curl -s -H "Host: $1" "http://127.0.0.1:$HTTPP$2"; }
vm() { "$VM" ssh "$NAME" "$@"; }
moved_checks() {
  [[ "$(code "$NEW" /readyz)" == 200 ]] || fail "new address not ready"
  [[ "$(code "$NEW" /tokens)" != 301 ]] || fail "the new address redirects"
  [[ "$(loc "$OLD" "/tokens?x=1")" == "http://$NEW/tokens?x=1" ]] || fail "old address: no 301 to the same page ($(loc "$OLD" "/tokens?x=1"))"
  [[ "$(body "$OLD" /.well-known/webauthn)" == "{\"origins\":[\"http://$NEW\"]}" ]] || fail "old address: related origins ($(body "$OLD" /.well-known/webauthn))"
  [[ "$(code "$OLD" /vault-move)" == 200 ]] || fail "old address: no wallet move page"
  [[ "$(code "$NEW" /vault-move)" == 200 ]] || fail "new address: no wallet move page"
  vm grep -qx "PUBLIC_URL=http://$NEW" /etc/xrpl-tools/env || fail "PUBLIC_URL"
  vm grep -qx "PREVIOUS_PUBLIC_URL=http://$OLD" /etc/xrpl-tools/env || fail "PREVIOUS_PUBLIC_URL"
  vm grep -qx "PREVIOUS_DOMAIN=old.test" /etc/xrpl-tools/install.conf || fail "install.conf"
}

"$VM" fetch "$REL"
step "VM $REL up"
"$VM" up "$NAME" "$REL" "$SSHP" "$HTTPP"
"$VM" push "$NAME" >/dev/null

step "install on old.test"
vm bash /root/src/install.sh --domain old.test --no-tls --no-checkin --public-port "$HTTPP" --source /root/src --yes | tail -3
# an admin from the start (no setup wizard needed here): a made-up address, never funded
vm bash -c 'echo "ADMIN_WALLETS=rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh" >> /etc/xrpl-tools/env && systemctl restart xrpl-tools'
for _ in $(seq 1 30); do [[ "$(code "$OLD" /readyz)" == 200 ]] && break; sleep 2; done
[[ "$(code "$OLD" /readyz)" == 200 ]] || fail "old.test not ready"
[[ "$(code "$OLD" /tokens)" != 301 ]] || fail "old.test redirects before the move"

step "move to new.test"
vm xrpl-tools move new.test --source /root/src | tail -4
moved_checks
vm bash -c 'grep -Eq "server_name old\.test ?;" /etc/nginx/sites-available/xrpl-tools-old.test.conf' || fail "old site does not serve old.test alone"

step "update without options keeps the move"
vm xrpl-tools update --source /root/src | tail -2
moved_checks

step "the operator's own lines for the site stay across updates"
vm bash -c 'test -f /etc/nginx/xrpl-tools.d/README && printf "location = /operator-check { default_type text/plain; return 200 \"own\"; }\n" > /etc/nginx/xrpl-tools.d/check.conf'
vm xrpl-tools update --source /root/src | tail -1
[[ "$(body "$NEW" /operator-check)" == "own" ]] || fail "the operator's lines are not in the site"
[[ "$(code "$NEW" /readyz)" == 200 ]] || fail "new address with the operator's lines"
vm rm -f /etc/nginx/xrpl-tools.d/check.conf

step "--old-site own: the installer leaves the old site alone"
vm bash -c 'printf "server {\n    listen 80;\n    server_name old.test;\n    location / { return 200 \"landing\"; }\n}\n" > /etc/nginx/sites-available/xrpl-tools-old.test.conf && nginx -t 2>/dev/null && systemctl reload nginx'
vm xrpl-tools update --source /root/src --old-site own | tail -2
[[ "$(body "$OLD" /)" == "landing" ]] || fail "the installer changed the operator's old site"
vm grep -qx "OLD_SITE=own" /etc/xrpl-tools/install.conf || fail "OLD_SITE not saved"
vm xrpl-tools update --source /root/src | tail -1
[[ "$(body "$OLD" /)" == "landing" ]] || fail "a later update changed the operator's old site"
vm grep -qx "PREVIOUS_PUBLIC_URL=http://$OLD" /etc/xrpl-tools/env || fail "PREVIOUS_PUBLIC_URL lost"

step "--behind-cloudflare and back"
vm xrpl-tools update --source /root/src --behind-cloudflare | tail -1
vm bash -c 'test -f /etc/nginx/snippets/xrpl-tools-cloudflare-real-ip.conf && grep -q "include /etc/nginx/snippets/xrpl-tools-cloudflare-real-ip.conf;" /etc/nginx/sites-available/xrpl-tools-new.test.conf && nginx -t 2>/dev/null' || fail "Cloudflare rule missing"
[[ "$(code "$NEW" /readyz)" == 200 ]] || fail "new address after the Cloudflare rule"
vm xrpl-tools update --source /root/src --no-cloudflare | tail -1
vm bash -c '! test -f /etc/nginx/snippets/xrpl-tools-cloudflare-real-ip.conf && ! grep -q cloudflare /etc/nginx/sites-available/xrpl-tools-new.test.conf' || fail "Cloudflare rule not removed"

step "--previous-domain none ends the move; the operator's old site stays"
vm xrpl-tools update --source /root/src --previous-domain none | tail -1
vm bash -c '! grep -q "^PREVIOUS_PUBLIC_URL=" /etc/xrpl-tools/env && grep -qx "PREVIOUS_DOMAIN=" /etc/xrpl-tools/install.conf' || fail "the previous address is still set"
vm test -f /etc/nginx/sites-available/xrpl-tools-old.test.conf || fail "the operator's old site was removed"

step "a move with --old-site app writes the old site; ending the move removes it again"
vm xrpl-tools update --source /root/src --previous-domain old.test --old-site app | tail -1
vm bash -c 'head -1 /etc/nginx/sites-available/xrpl-tools-old.test.conf | grep -q "^# XRPL TOOLS"' || fail "old site not written by the installer"
moved_checks
vm xrpl-tools update --source /root/src --previous-domain none | tail -1
vm bash -c '! test -e /etc/nginx/sites-available/xrpl-tools-old.test.conf && ! test -e /etc/nginx/sites-enabled/xrpl-tools-old.test.conf' || fail "the installer's old site was not removed"
[[ "$(code "$NEW" /readyz)" == 200 ]] || fail "new address after ending the move"

step "uninstall"
vm xrpl-tools uninstall --yes | tail -1
vm bash -c '! test -e /etc/nginx/xrpl-tools.d' || fail "uninstall left the empty folder for own lines"
echo; echo "MOVE TEST PASSED ($REL)"
