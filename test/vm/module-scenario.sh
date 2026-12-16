#!/usr/bin/env bash
# Runs inside the test VM as root, after a normal install. Installs, updates and removes a small signed module the way
# the admin page does it (a request file written by the app's user, carried out by the root updater), and checks that
#   1. files belong to root and the app's user can't change them
#   2. a module that doesn't start, or whose database file fails, steps back by itself
#   3. a package that was changed, or signed by somebody else, is refused
#   4. older versions, unknown modules, invalid requests and links are refused
#   5. "back" and "remove" work, data is kept or deleted as asked
#   6. the running service sends its daily check-in, with the module in it, and nothing when it is switched off
# Leaves version 1.1.0 installed for the checks after the reboot.
set -Eeuo pipefail
SLUG=xrpl-tools; LIB=/var/lib/$SLUG; ETC=/etc/$SLUG; BASE=/opt/$SLUG; APP_USER=xrpltools
MODULES=/var/lib/$SLUG-modules; HUB=/root/module-hub; ID=test-notes; DB=xrpl_tools
PORT="$(grep -E '^PORT=' "$ETC/install.conf" | cut -d= -f2)"; PORT="${PORT:-5890}"
REQ="$LIB/updates/request/modules.json"; ST="$BASE/updater/modules.json"
export APP_ROOT; APP_ROOT="$(readlink -f "$BASE/current")"
NODE="$BASE/node/bin/node"
step() { printf '\n-- %s\n' "$*"; }
fail() { echo "FAILED: $*" >&2; cat "$ST" >&2 || true; journalctl -u "$SLUG" -n 20 --no-pager >&2 || true; exit 1; }
trap 'echo "FAILED in line $LINENO" >&2' ERR
env_set() { grep -vE "^$1=" "$ETC/env" > "$ETC/env.new" || true; echo "$1=$2" >> "$ETC/env.new"; chown root:$APP_USER "$ETC/env.new"; chmod 0640 "$ETC/env.new"; mv "$ETC/env.new" "$ETC/env"; }
offer() { printf '{"version":"%s","as":"%s"}\n' "$1" "${2:-good}" > "$HUB/offer.json"; }
# The timer starts the updater once a minute. Here it runs many times in a row, which systemd would stop.
run_updater() {
  systemctl reset-failed "$SLUG-updater.service" 2>/dev/null || true
  systemctl start "$SLUG-updater.service" || { journalctl -u "$SLUG-updater.service" -n 30 --no-pager >&2; fail "the updater did not run"; }
}
request() { rm -f "$REQ"; runuser -u "$APP_USER" -- sh -c "printf '%s\n' '$1' > $REQ.tmp && mv $REQ.tmp $REQ"; run_updater; [[ ! -e "$REQ" ]] || fail "request not removed"; }
install_v() { request "{\"action\":\"install\",\"id\":\"$ID\",\"version\":\"$1\"}"; }
expect() { grep -q "\"state\":\"$1\"" "$ST" || fail "state is not $1"; grep -qE "$2" "$ST" || fail "message: $2"; }
running() { sed -n 's/.*"'$ID'":{"version":"\([0-9.]*\)".*/\1/p' "$MODULES/state.json"; }
page() { curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/m/$ID/assets/notes.css"; }
is_up() { [[ "$(page)" == "$1" ]] || fail "module page answers $(page), not $1"; curl -fs "http://127.0.0.1:$PORT/healthz" >/dev/null || fail "app is not up"; }

step "a hub for this test"
eval "$(cd /root/src/test/vm && "$NODE" module-hub.mjs "$HUB" keys)"
env_set REGISTRY_PUBLIC_KEY "$REGISTRY_PUBLIC_KEY"
env_set PACKAGE_PUBLIC_KEYS "$PACKAGE_PUBLIC_KEYS"
env_set REGISTRY_URL "http://127.0.0.1:5999/api/v1/registry/modules"
offer 1.0.0
systemd-run -q --unit=module-hub-test --setenv=APP_ROOT="$APP_ROOT" --working-directory=/root/src/test/vm "$NODE" module-hub.mjs "$HUB" 5999
systemctl restart "$SLUG"
for _ in $(seq 1 30); do curl -fs http://127.0.0.1:5999/api/v1/registry/modules >/dev/null && curl -fs "http://127.0.0.1:$PORT/healthz" >/dev/null && break; sleep 1; done
is_up 404

step "1. install"
install_v 1.0.0
expect success "Version 1.0.0 is installed"
is_up 200
[[ -z "$(find "$MODULES" ! -user root -o ! -group root -o -perm /022)" ]] || fail "module files must belong to root and be writable only by root"
runuser -u "$APP_USER" -- sh -c "echo x >> $MODULES/$ID/1.0.0/index.js" 2>/dev/null && fail "the app can change a module"
runuser -u "$APP_USER" -- sh -c "echo x > $MODULES/state.json" 2>/dev/null && fail "the app can change the list of modules"
mysql -N "$DB" -e "INSERT INTO mod_test_notes__note (body) VALUES ('keep me')" || fail "the module's table is missing"

step "2. broken versions step back"
offer 1.0.1 broken; install_v 1.0.1
expect failed "broken on purpose.*Version 1.0.0 runs again"
[[ "$(running)" == 1.0.0 && ! -e "$MODULES/$ID/1.0.1" ]] || fail "did not step back"
is_up 200
offer 1.0.2 migration; install_v 1.0.2
expect failed "database files failed.*Version 1.0.0 runs again"
[[ "$(running)" == 1.0.0 ]] || fail "did not step back after a failed database file"
is_up 200

step "3. changed or foreign packages"
offer 1.1.0 changed; install_v 1.1.0
expect failed "differs from the one in the signed module list.*Nothing was changed"
offer 1.1.0 foreign; install_v 1.1.0
expect failed "signature of the package is not valid.*Nothing was changed"
[[ "$(running)" == 1.0.0 && ! -e "$MODULES/$ID/1.1.0" ]] || fail "a refused package left something behind"

step "4. old versions and invalid requests"
offer 1.1.0; install_v 1.1.0
expect success "Updated from 1.0.0 to 1.1.0"
offer 1.0.0; install_v 1.0.0
expect failed "Version 1.1.0 is installed already"
request '{"action":"install","id":"../../etc","version":"1.0.0"}'
expect failed "not valid"
request '{"action":"install","id":"other-module","version":"1.0.0"}'
expect failed "does not offer this module"
echo '{"action":"uninstall","id":"test-notes"}' > /root/elsewhere.json
runuser -u "$APP_USER" -- ln -s /root/elsewhere.json "$REQ"
run_updater
expect failed "not valid"
[[ ! -L "$REQ" && -f /root/elsewhere.json && "$(running)" == 1.1.0 ]] || fail "a link was followed"

step "5. back, remove, delete data"
request "{\"action\":\"back\",\"id\":\"$ID\"}"
expect success "Version 1.0.0 runs again"
is_up 200
request "{\"action\":\"uninstall\",\"id\":\"$ID\"}"
expect success "Its data is kept"
is_up 404
[[ ! -e "$MODULES/$ID" && "$(mysql -N "$DB" -e 'SELECT body FROM mod_test_notes__note')" == "keep me" ]] || fail "data not kept"
offer 1.0.0; install_v 1.0.0; expect success "is installed"
request "{\"action\":\"uninstall\",\"id\":\"$ID\",\"wipe\":true}"
expect success "its data are deleted"
[[ -z "$(mysql -N "$DB" -e "SHOW TABLES LIKE 'mod\_test\_notes%'")" ]] || fail "tables not deleted"

step "6. check-in"
offer 1.1.0; install_v 1.1.0; expect success "Version 1.1.0 is installed"
sleep 130 # the first one goes out two minutes after the start
[[ ! -e "$HUB/checkin.json" ]] || fail "installed with --no-checkin, but a check-in was sent"
env_set HUB_CHECKIN 1
systemctl restart "$SLUG"
for _ in $(seq 1 80); do [[ "$(mysql -N "$DB" -e 'SELECT COUNT(*) FROM hub_checkin')" == 1 ]] && break; sleep 2; done
# This server had an admin before its first check-in, so the first message would wait for seven days.
mysql "$DB" -e "UPDATE hub_checkin SET not_before = NULL"
systemctl restart "$SLUG"
for _ in $(seq 1 80); do [[ -s "$HUB/checkin.json" ]] && break; sleep 2; done
[[ -s "$HUB/checkin.json" ]] || fail "no check-in arrived"
grep -q '"format":"xrpl-tools-checkin/1"' "$HUB/checkin.json" && grep -q "{\"id\":\"$ID\",\"version\":\"1.1.0\",\"active\":true}" "$HUB/checkin.json" || { cat "$HUB/checkin.json" >&2; fail "the check-in does not name the module"; }
cat "$HUB/checkin.json"; echo

step "backup holds the modules"
"$SLUG" backup >/dev/null
newest="$(ls -1t /var/backups/$SLUG/$SLUG-*.tar.gz | head -1)"
names="$(tar -xzOf "$newest" ./modules.tar | tar -tf -)"
grep -q "$ID/1.1.0/index.js" <<<"$names" || fail "backup has no modules"

systemctl stop module-hub-test
echo; echo "MODULE SCENARIO PASSED"
