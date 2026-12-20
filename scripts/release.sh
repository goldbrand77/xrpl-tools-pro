#!/usr/bin/env bash
# Prepare a release: scripts/release.sh v0.2.1-rc.1 (release candidate → staging) or v0.2.1 (→ production).
# A candidate and its release share the same version in package.json/install.sh (0.2.1); the final tag
# goes on the commit of the last good candidate.
# Checks the tree, runs the tests, tags, and writes dist/install.sh.sha256 and the guided installer
# dist/xrpl-tools-installer.sh (pinned to this tag) for the GitHub release.
# Pushing the tag and creating the GitHub release are separate, deliberate steps (printed at the end).
set -Eeuo pipefail
cd "$(dirname "$0")/.."
tag="${1:-}"
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$ ]] || { echo "usage: scripts/release.sh vX.Y.Z[-rc.N]" >&2; exit 1; }
base="${tag%%-rc.*}"
[[ -z "$(git status --porcelain)" ]] || { echo "working tree not clean" >&2; exit 1; }
pkg="v$(node -p 'require("./package.json").version')"
[[ "$pkg" == "$base" ]] || { echo "package.json says $pkg, not $base" >&2; exit 1; }
grep -q "^DEFAULT_VERSION=\"$base\"" install.sh || { echo "install.sh DEFAULT_VERSION is not $base" >&2; exit 1; }
grep -q "^## $base " CHANGELOG.md || { echo "CHANGELOG.md has no section '## $base (date)'" >&2; exit 1; }
git rev-parse -q --verify "refs/tags/$tag" >/dev/null && { echo "tag $tag exists" >&2; exit 1; }
npm test
git tag -a "$tag" -m "XRPL TOOLS $tag"
mkdir -p dist
sha256sum install.sh > dist/install.sh.sha256
# Guided installer (Mac Terminal, Ubuntu): pinned to this tag and to the checksum of its install.sh.
sed -e "s/@VERSION@/$tag/" -e "s/@INSTALL_SHA256@/$(cut -d' ' -f1 dist/install.sh.sha256)/" guided-install.sh > dist/xrpl-tools-installer.sh
grep -q '@VERSION@\|@INSTALL_SHA256@' dist/xrpl-tools-installer.sh && { echo "guided installer not rendered" >&2; exit 1; }
(cd dist && sha256sum xrpl-tools-installer.sh > xrpl-tools-installer.sh.sha256)
cat dist/install.sh.sha256 dist/xrpl-tools-installer.sh.sha256
cat <<EOT

Tagged $tag. Next:
  git push origin main $tag
  gh release create $tag install.sh dist/install.sh.sha256 dist/xrpl-tools-installer.sh dist/xrpl-tools-installer.sh.sha256 --title "XRPL TOOLS $tag" $([[ $tag == *-rc.* ]] && echo --prerelease) --notes-file <(sed -n '/^## $base /,/^## v/p' CHANGELOG.md | sed '1d;\$d')
EOT
