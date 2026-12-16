#!/usr/bin/env bash
# Runs inside the test VM as root, after a normal install (R-406). Turns the install into its own
# registry hub with a local git repository, then checks the update system end to end:
#   1. a signed release requested from the admin panel is installed by the root updater
#   2. a release whose tag was moved after publishing is refused
#   3. a tag that is not in the signed release list is refused
#   4. a request that is not a release tag is dropped
#   5. files in the custom folder survive every update
set -Eeuo pipefail
SLUG=xrpl-tools; LIB=/var/lib/$SLUG; ETC=/etc/$SLUG; BASE=/opt/$SLUG; APP_USER=xrpltools
PORT="$(grep -E '^PORT=' "$ETC/install.conf" | cut -d= -f2)"; PORT="${PORT:-5890}"
REQ="$LIB/updates/request/request.json"
step() { printf '\n-- %s\n' "$*"; }
fail() { echo "FAILED: $*" >&2; cat "$BASE/updater/status.json" >&2 || true; tail -20 "$BASE/updater/last-update.log" >&2 || true; exit 1; }
version() { curl -fs "http://127.0.0.1:$PORT/healthz" | grep -oE '"version":"[^"]*"' | cut -d'"' -f4; }
state() { grep -oE '"state":"[a-z_]*"' "$BASE/updater/status.json" | cut -d'"' -f4; }
request() { runuser -u "$APP_USER" -- sh -c "printf '%s\n' '$1' > $REQ.tmp && mv $REQ.tmp $REQ"; }
# The timer starts the updater once a minute. Here it runs many times in a row, which systemd would stop.
run_updater() {
  systemctl reset-failed "$SLUG-updater.service" 2>/dev/null || true
  systemctl start "$SLUG-updater.service" || { journalctl -u "$SLUG-updater.service" -n 30 --no-pager >&2; fail "the updater did not run"; }
}
env_set() { grep -vE "^$1=" "$ETC/env" > "$ETC/env.new" || true; echo "$1=$2" >> "$ETC/env.new"; chown root:$APP_USER "$ETC/env.new"; chmod 0640 "$ETC/env.new"; mv "$ETC/env.new" "$ETC/env"; }

step "updater timer installed and alive"
systemctl is-enabled --quiet "$SLUG-updater.timer" || fail "updater timer not enabled"
run_updater
[[ -f "$BASE/updater/alive" ]] || fail "updater did not touch alive"
[[ "$(stat -c '%U:%G %a' "$BASE/updater")" == "root:$APP_USER 750" ]] || fail "status folder permissions"

step "this install becomes its own hub, with a local git repository"
keys="$(cd "$BASE/current" && "$BASE/node/bin/node" scripts/registry-keygen.js)"
env_set REGISTRY_HUB 1
env_set REGISTRY_SIGNING_KEY "$(sed -n 's/^REGISTRY_SIGNING_KEY=//p' <<<"$keys")"
env_set REGISTRY_PUBLIC_KEY "$(sed -n 's/^# public key (key id [0-9a-f]*): //p' <<<"$keys")"
env_set REGISTRY_URL "http://127.0.0.1:$PORT/api/v1/registry/modules"
sed -i -e 's#^HUB=.*#HUB=1#' -e 's#^REPO=.*#REPO=/root/rel.git#' "$ETC/install.conf"
grep -q '^HUB=' "$ETC/install.conf" || echo "HUB=1" >> "$ETC/install.conf"
systemctl restart "$SLUG"
for _ in $(seq 1 30); do version >/dev/null && break; sleep 1; done

make_release() { # make_release VERSION → commit, tagged in /root/rel.git
  local v="$1" w=/root/rel-work
  rm -rf "$w"; cp -a /root/src "$w"; rm -rf "$w/.git" "$w/node_modules"
  sed -i "s/\"version\": \"[^\"]*\"/\"version\": \"$v\"/" "$w/package.json"
  [[ -d /root/rel.git ]] || git init -q --bare /root/rel.git
  git -C "$w" init -q; git -C "$w" add -A
  git -C "$w" -c user.email=ci@test -c user.name=ci commit -qm "release $v"
  git -C "$w" tag -f "v$v" >/dev/null
  git -C "$w" push -qf /root/rel.git "refs/tags/v$v" 2>/dev/null
  git -C "$w" rev-parse HEAD
}

step "custom work before the updates"
install -d -o "$APP_USER" -g "$APP_USER" "$LIB/custom"
echo "my page" > "$LIB/custom/keep.txt"; chown "$APP_USER:$APP_USER" "$LIB/custom/keep.txt"

step "1. signed release, requested from the admin panel"
make_release 9.9.10 >/dev/null
"$SLUG" release publish v9.9.10 --now --notes "Test release." | tail -1
curl -fs "http://127.0.0.1:$PORT/api/v1/registry/releases" | grep -q 'v9.9.10' || fail "hub does not serve the release"
request '{"tag":"v9.9.10","reason":"admin","actor":"vm"}'
run_updater
[[ "$(state)" == success ]] || fail "update to v9.9.10 not successful"
[[ "$(version)" == 9.9.10 ]] || fail "v9.9.10 not running"
[[ ! -e "$REQ" ]] || fail "request not removed"
grep -q "matches the signed release list" "$BASE/updater/last-update.log" || fail "commit check not logged"

step "2. tag moved after publishing: refused"
make_release 9.9.11 >/dev/null
"$SLUG" release publish v9.9.11 --now | tail -1
echo "// changed" >> /root/rel-work/README.md
git -C /root/rel-work add -A && git -C /root/rel-work -c user.email=ci@test -c user.name=ci commit -qm "moved"
git -C /root/rel-work tag -f v9.9.11 >/dev/null
git -C /root/rel-work push -qf /root/rel.git refs/tags/v9.9.11 2>/dev/null
request '{"tag":"v9.9.11","reason":"auto"}'
run_updater
[[ "$(state)" == failed ]] || fail "moved tag was not refused"
grep -q "Refused" "$BASE/updater/status.json" || fail "refusal reason missing"
[[ "$(version)" == 9.9.10 ]] || fail "version changed after a refused update"

step "3. tag not in the signed list: refused"
make_release 9.9.12 >/dev/null
request '{"tag":"v9.9.12","reason":"admin"}'
run_updater
[[ "$(state)" == failed ]] || fail "unlisted tag was not refused"
grep -q "not in the hub's signed release list" "$BASE/updater/status.json" || fail "reason missing"
[[ "$(version)" == 9.9.10 ]] || fail "version changed"

step "4. invalid request dropped"
request '{"tag":"main; rm -rf /","reason":"admin"}'
run_updater
[[ "$(state)" == failed && ! -e "$REQ" ]] || fail "invalid request not dropped"
grep -q "not valid" "$BASE/updater/status.json" || fail "reason missing"

step "5. custom work untouched"
[[ "$(cat "$LIB/custom/keep.txt")" == "my page" ]] || fail "custom file changed"

echo; echo "UPDATE SCENARIO PASSED"
