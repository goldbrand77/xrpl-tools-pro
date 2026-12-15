#!/usr/bin/env bash
# Install the Coding Agent's tools (pinned Claude Code and Codex) into a folder: install-tools.sh <target> [npm]
# Versions and checksums come from package-lock.json next to this script; npm refuses anything else. No
# install scripts of packages run. Each version gets its own folder; "current" is switched at the end, so an
# interrupted install changes nothing. Exits at once when the right version is already there.
set -Eeuo pipefail
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET="${1:?target folder}"; NPM="${2:-npm}"
ID="$(sha256sum "$SRC/package-lock.json" | cut -c1-16)"
[[ "$(readlink "$TARGET/current" 2>/dev/null)" == "$ID" && -x "$TARGET/current/bin/claude" && -x "$TARGET/current/bin/codex" ]] && exit 0
case "$(uname -m)" in
  x86_64) arch=x64; triple=x86_64-unknown-linux-musl ;;
  aarch64) arch=arm64; triple=aarch64-unknown-linux-musl ;;
  *) echo "no agent builds for $(uname -m)" >&2; exit 1 ;;
esac
mkdir -p "$TARGET"; TARGET="$(cd "$TARGET" && pwd)"; chmod 0755 "$TARGET"
tmp="$(mktemp -d "$TARGET/.new-XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
cp "$SRC/package.json" "$SRC/package-lock.json" "$tmp/"
(cd "$tmp" && "$NPM" ci --ignore-scripts --no-audit --no-fund --loglevel=error --no-update-notifier --cache "$tmp/.cache")
rm -rf "$tmp/.cache" "$tmp"/node_modules/@anthropic-ai/*-musl   # builds for other systems: not needed
bin="node_modules/@anthropic-ai/claude-code-linux-$arch/claude"
[[ -x "$tmp/$bin" ]] || { echo "Claude Code binary missing after install" >&2; exit 1; }
mkdir "$tmp/bin"
ln -s "../$bin" "$tmp/bin/claude"
# Codex: only the program itself stays. Its helpers (voice, code runner, own sandbox, search) are not used here.
vendor="$tmp/node_modules/@openai/codex-linux-$arch/vendor/$triple"
[[ -x "$vendor/bin/codex" ]] || { echo "Codex binary missing after install" >&2; exit 1; }
mv "$vendor/bin/codex" "$tmp/bin/codex"; rm -rf "$vendor"
chmod -R go=rX,u=rwX "$tmp"; chmod 0755 "$tmp/$bin" "$tmp/bin/codex"
rm -rf "${TARGET:?}/$ID"
mv "$tmp" "$TARGET/$ID"
ln -sfn "$ID" "$TARGET/current.new" && mv -T "$TARGET/current.new" "$TARGET/current"
# Older versions: not needed any more (a running agent keeps its open files until its run ends).
for d in "$TARGET"/*/; do d="$(basename "$d")"; [[ "$d" == "$ID" || "$d" == current ]] || rm -rf "${TARGET:?}/$d"; done
