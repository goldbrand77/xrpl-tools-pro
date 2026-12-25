#!/usr/bin/env bash
# XRPL TOOLS installer: sets up the root stack on a fresh or shared Ubuntu 22.04 / 24.04 server.
#
#   curl -fsSL https://raw.githubusercontent.com/goldbrand77/xrpl-tools-pro/v0.5.2/install.sh -o install.sh
#   sha256sum install.sh        # compare with install.sh.sha256 of the release
#   sudo bash install.sh --domain tools.example.com --email you@example.com
#   sudo bash install.sh --local                # this computer only: http://localhost:5890, no domain
#
# Safe to run again: it keeps secrets and data, repairs what is missing and switches releases with a
# health check (automatic rollback). It only adds its own pieces and never changes other apps:
# private Node runtime, own systemd services, own Redis on a Unix socket, own MySQL database and user,
# own nginx site, firewall rules only added. Docs: docs/INSTALL.md.
set -Eeuo pipefail

XT_INSTALLER_VERSION="0.8.0"
DEFAULT_VERSION="v0.9.0"
DEFAULT_REPO="https://github.com/goldbrand77/xrpl-tools-pro.git"
NODE_VERSION="24.24.0"
NODE_SHA256_X64="e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17"

LIB="/var/lib/xrpl-tools"   # for --help; the real paths are set after the options (they depend on --instance)

DOMAIN=""; EMAIL=""; VERSION=""; REPO=""; SOURCE=""; COMMIT=""; XRPL_NODE=""; EXTRA_DOMAINS=""; PORT=""; INSTANCE=""
TLS="letsencrypt"; STAGING=0; SKIP_DNS=0; FIREWALL=1; ASSUME_YES=0; HUB=0; PUBLIC_PORT=""; CHECKIN=1
LOCAL=0; PROGRESS_FILE=""; STEP_NO=0
PREVIOUS_DOMAIN=""; OLD_SITE=""; CLOUDFLARE=""; MOVED=0

# --- output ---------------------------------------------------------------------------------------
if [[ -t 1 ]]; then B=$'\e[1m'; G=$'\e[32m'; Y=$'\e[33m'; R=$'\e[31m'; N=$'\e[0m'; else B=""; G=""; Y=""; R=""; N=""; fi
# --progress-file: one JSON line per event, for tools that follow the install.
json_str() {
  local s="$1"
  s="${s//\\/\\\\}"; s="${s//\"/\\\"}"; s="${s//$'\n'/\\n}"; s="${s//$'\r'/}"; s="${s//$'\t'/ }"
  printf '"%s"' "$s"
}
progress() { # progress EVENT [,"key":value…]
  [[ -n "$PROGRESS_FILE" ]] || return 0
  printf '{"at":"%s","event":%s%s}\n' "$(date -u +%FT%TZ)" "$(json_str "$1")" "${2:-}" >> "$PROGRESS_FILE" 2>/dev/null || true
}
step() { STEP_NO=$((STEP_NO + 1)); progress step ",\"n\":$STEP_NO,\"title\":$(json_str "$*")"; printf '\n%s==> %s%s\n' "$B" "$*" "$N"; }
info() { printf '    %s\n' "$*"; }
ok()   { printf '    %s✔%s %s\n' "$G" "$N" "$*"; }
warn() { printf '    %s!%s %s\n' "$Y" "$N" "$*" >&2; }
die()  { progress failed ",\"message\":$(json_str "$*")"; printf '\n%s✘ %s%s\n' "$R" "$*" "$N" >&2; exit 1; }
on_err() { # once, and only for the main shell (not for failures inside $(...) that are handled)
  local rc=$? line=$1
  [[ $BASH_SUBSHELL -eq 0 && -z "${ERR_SHOWN:-}" ]] || return 0
  ERR_SHOWN=1
  progress failed ",\"message\":$(json_str "install.sh failed at line $line (exit $rc)")"
  printf '\n%s✘ install.sh failed at line %s (exit %s). Fix the cause and run it again: it is safe to re-run.%s\n' "$R" "$line" "$rc" "$N" >&2
}
trap 'on_err $LINENO' ERR

usage() {
  cat <<EOF
XRPL TOOLS installer $XT_INSTALLER_VERSION

Usage: sudo bash install.sh --domain <name> --email <address> [options]
       sudo bash install.sh --local [options]

  --domain NAME          Domain for the site (DNS A/AAAA record must point to this server)
  --local                This computer only, no domain: http://localhost:PORT, nothing reachable from
                         the network (no nginx, no certificate, firewall unchanged)
  --email ADDRESS        Contact for Let's Encrypt expiry notices
  --version TAG          Release to install (default $DEFAULT_VERSION)
  --repo URL             Git repository (default $DEFAULT_REPO)
  --source DIR           Install from a local copy instead of git (testing, offline)
  --commit HASH          Refuse the release unless its tag points at this commit (used by updates)
  --xrpl-node URL        Primary XRPL node (default wss://s2.ripple.com; change later in the admin panel)
  --extra-domain NAME    Another name served by the same site (repeatable), e.g. a registry hub name
  --previous-domain NAME The address this site had before a move (\`none\` ends it). A new --domain on an
                         existing site sets it to the old domain by itself. The old address then sends
                         every page to the new one (301) and keeps the passkeys and the wallet move.
  --old-site app|own     Who serves the previous domain: app (default) = this installer keeps an nginx site
                         for it that leads to the app; own = you serve it yourself (e.g. a landing page),
                         the installer never touches its nginx file
  --behind-cloudflare    The domain runs through Cloudflare: nginx takes the visitor's address from
                         Cloudflare's header (only from Cloudflare's addresses). --no-cloudflare undoes it
  --hub                  Registry hub mode: publish the signed module list of $LIB/repositories
  --no-tls               HTTP only (test VMs). Never on a public server.
  --public-port PORT     With --no-tls: public port in PUBLIC_URL (test VMs behind port forwarding)
  --staging              Let's Encrypt staging certificates (tests)
  --skip-dns-check       Don't check that the domain points to this server
  --no-firewall          Don't touch ufw
  --port PORT            Local app port (default 5890)
  --instance NAME        A further, separate install on the same server (e.g. staging): own user,
                         folders, database, services and command (xrpl-tools-NAME). Needs --port.
  --no-checkin           No daily check-in with the module hub (see Help: "Daily check-in"; change it later
                         in the admin panel)
  --progress-file FILE   Also write the progress as JSON lines to FILE (for tools that follow the install)
  --yes                  No questions; fail if something is missing
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --version) VERSION="${2:-}"; shift 2 ;;
    --repo) REPO="${2:-}"; shift 2 ;;
    --source) SOURCE="${2:-}"; shift 2 ;;
    --commit) COMMIT="${2:-}"; shift 2 ;;
    --xrpl-node) XRPL_NODE="${2:-}"; shift 2 ;;
    --extra-domain) EXTRA_DOMAINS="${EXTRA_DOMAINS:+$EXTRA_DOMAINS }${2:-}"; shift 2 ;;
    --previous-domain) PREVIOUS_DOMAIN="${2:-}"; [[ -n "$PREVIOUS_DOMAIN" ]] || die "--previous-domain needs a name (or none)"; shift 2 ;;
    --old-site) OLD_SITE="${2:-}"; shift 2 ;;
    --behind-cloudflare) CLOUDFLARE=1; shift ;;
    --no-cloudflare) CLOUDFLARE=0; shift ;;
    --hub) HUB=1; shift ;;
    --no-checkin) CHECKIN=0; shift ;;
    --no-tls) TLS="none"; shift ;;
    --public-port) PUBLIC_PORT="${2:-}"; shift 2 ;;
    --staging) STAGING=1; shift ;;
    --skip-dns-check) SKIP_DNS=1; shift ;;
    --no-firewall) FIREWALL=0; shift ;;
    --port) PORT="${2:-}"; shift 2 ;;
    --instance) INSTANCE="${2:-}"; shift 2 ;;
    --local) LOCAL=1; shift ;;
    --progress-file) PROGRESS_FILE="${2:-}"; shift 2 ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "Unknown option: $1" ;;
  esac
done

if [[ -n "$PROGRESS_FILE" ]]; then
  [[ "$PROGRESS_FILE" == /* ]] || { PROGRESS_FILE=""; die "--progress-file needs an absolute path"; }
  (umask 077; : > "$PROGRESS_FILE") || { PROGRESS_FILE=""; die "Can't write the progress file"; }
  progress started ",\"installer\":$(json_str "$XT_INSTALLER_VERSION")"
fi

# Names of this install. The default install keeps the plain names; --instance NAME gets its own set.
[[ -z "$INSTANCE" || "$INSTANCE" =~ ^[a-z][a-z0-9]{0,15}$ ]] || die "--instance: 1-16 lower case letters or digits, starting with a letter"
SLUG="xrpl-tools${INSTANCE:+-$INSTANCE}"
APP_USER="xrpltools${INSTANCE:+-$INSTANCE}"
# Coding Agent module (Sprint 4): its own user and folder; the service runs only while the module is active.
AGENT_USER="xrpltools-agent${INSTANCE:+-$INSTANCE}"
BASE="/opt/$SLUG"
ETC="/etc/$SLUG"
ENV_FILE="$ETC/env"
CONF_FILE="$ETC/install.conf"
LIB="/var/lib/$SLUG"
AGENT_DIR="/var/lib/$SLUG-agent"
MODULES_DIR="/var/lib/$SLUG-modules"
BACKUPS="/var/backups/$SLUG"
ACME_ROOT="/var/www/$SLUG-acme"
REDIS_SOCK="/run/$SLUG-redis/redis.sock"
DB_NAME="xrpl_tools${INSTANCE:+_$INSTANCE}"
DB_USER="$DB_NAME"
SVC="$SLUG"
RSVC="$SLUG-redis"
CLI="/usr/local/bin/$SLUG"

# Previous install: its settings are the defaults for this run (flags win).
PREV_RELEASE=""; CURRENT_RELEASE=""
if [[ -f "$CONF_FILE" ]]; then
  # shellcheck disable=SC1090
  source <(grep -E '^(DOMAIN|EMAIL|REPO|EXTRA_DOMAINS|TLS|HUB|PORT|PUBLIC_PORT|LOCAL|CURRENT_RELEASE|PREV_RELEASE|PREVIOUS_DOMAIN|OLD_SITE|CLOUDFLARE)=' "$CONF_FILE" | sed 's/^/CONF_/')
  DOMAIN="${DOMAIN:-${CONF_DOMAIN:-}}"; EMAIL="${EMAIL:-${CONF_EMAIL:-}}"; REPO="${REPO:-${CONF_REPO:-}}"
  EXTRA_DOMAINS="${EXTRA_DOMAINS:-${CONF_EXTRA_DOMAINS:-}}"; PUBLIC_PORT="${PUBLIC_PORT:-${CONF_PUBLIC_PORT:-}}"
  [[ "$HUB" == 1 ]] || HUB="${CONF_HUB:-0}"
  [[ "$TLS" == "none" ]] || TLS="${CONF_TLS:-$TLS}"
  CURRENT_RELEASE="${CONF_CURRENT_RELEASE:-}"; PREV_RELEASE="${CONF_PREV_RELEASE:-}"
  PORT="${PORT:-${CONF_PORT:-}}"
  # An install keeps its kind: a server site does not turn into a personal one, or back.
  if [[ "$LOCAL" == 1 && "${CONF_LOCAL:-0}" != 1 ]]; then die "This install serves ${CONF_DOMAIN:-a domain}. --local is only for a new install."; fi
  LOCAL="${CONF_LOCAL:-0}"
fi
if [[ -z "$PORT" ]]; then
  [[ -z "$INSTANCE" ]] || die "--instance needs its own --port (the default install uses 5890)"
  PORT=5890
fi
REPO="${REPO:-$DEFAULT_REPO}"
if [[ "$LOCAL" == 1 ]]; then
  [[ -z "$DOMAIN" || "$DOMAIN" == "localhost" ]] || die "--local and --domain don't go together: a personal install has no domain."
  [[ "$HUB" == 0 && -z "$EXTRA_DOMAINS" && -z "$PUBLIC_PORT" ]] || die "--local can't be combined with --hub, --extra-domain or --public-port."
  DOMAIN="localhost"; TLS="none"; FIREWALL=0; SKIP_DNS=1
fi
# Never downgrade by accident: without --version a rerun keeps a newer installed release.
INSTALLED_VERSION="$(basename "${CURRENT_RELEASE:-}")"
[[ "$INSTALLED_VERSION" =~ ^v[0-9] ]] || INSTALLED_VERSION=""
# Newer of two versions; a release candidate is older than its release (v1.2.3-rc.1 < v1.2.3).
newest() { printf '%s\n%s\n' "${1/-rc./~rc.}" "${2/-rc./~rc.}" | sort -V | tail -1 | sed 's/~rc\./-rc./'; }
if [[ -z "$VERSION" ]]; then
  VERSION="$DEFAULT_VERSION"
  if [[ -n "$INSTALLED_VERSION" && "$(newest "$INSTALLED_VERSION" "$DEFAULT_VERSION")" == "$INSTALLED_VERSION" ]]; then
    VERSION="$INSTALLED_VERSION"
  fi
elif [[ -n "$INSTALLED_VERSION" && "$VERSION" != "$INSTALLED_VERSION" && "$(newest "$INSTALLED_VERSION" "$VERSION")" == "$INSTALLED_VERSION" ]]; then
  warn "Downgrade: $INSTALLED_VERSION is installed, you asked for $VERSION. Database changes of newer releases stay."
  if [[ "$ASSUME_YES" != 1 && -r /dev/tty ]]; then
    read -r -p "    Continue? [y/N] " ans </dev/tty || true
    [[ "$ans" =~ ^[Yy] ]] || die "Stopped. Nothing changed."
  fi
fi

ask() { # ask VAR "question"
  local var="$1" q="$2" ans=""
  [[ -n "${!var}" ]] && return 0
  [[ "$ASSUME_YES" == 1 || ! -r /dev/tty ]] && die "Missing $q (use the flag, see --help)"
  read -r -p "    $q: " ans </dev/tty || true
  printf -v "$var" '%s' "$ans"
}

# --- preflight -------------------------------------------------------------------------------------
step "Checking this server"
[[ $EUID -eq 0 ]] || die "Run as root: sudo bash install.sh ..."
# Read os-release in a subshell: it defines VERSION, which would overwrite ours.
OS_ID="$(. /etc/os-release && echo "${ID:-}")"; OS_VER="$(. /etc/os-release && echo "${VERSION_ID:-}")"
OS_NAME="$(. /etc/os-release && echo "${PRETTY_NAME:-unknown}")"
[[ "$OS_ID" == "ubuntu" && ( "$OS_VER" == "22.04" || "$OS_VER" == "24.04" ) ]] \
  || die "Supported: Ubuntu 22.04 and 24.04. This is $OS_NAME."
[[ "$(uname -m)" == "x86_64" ]] || die "Supported: x86_64. This is $(uname -m)."
ok "$OS_NAME, $(uname -m)"

[[ "$LOCAL" == 1 ]] && ok "Personal install: this computer only (http://localhost:$PORT), nothing reachable from the network"
ask DOMAIN "Domain (e.g. tools.example.com)"
DOMAIN="${DOMAIN,,}"
NAME_RE='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
if [[ "$TLS" == "none" ]]; then
  [[ "$DOMAIN" =~ $NAME_RE || "$DOMAIN" == "localhost" ]] || die "Not a valid domain: $DOMAIN"
else
  [[ "$DOMAIN" =~ $NAME_RE ]] || die "Not a valid domain: $DOMAIN"
  # certbot reuses an existing account (e.g. a server that already has certificates): then no e-mail is needed.
  LE_ACCOUNT=0
  compgen -G "/etc/letsencrypt/accounts/acme-v02.api.letsencrypt.org/directory/*" >/dev/null && LE_ACCOUNT=1
  [[ "$LE_ACCOUNT" == 1 ]] || ask EMAIL "E-mail for Let's Encrypt notices"
  [[ -z "$EMAIL" && "$LE_ACCOUNT" == 1 ]] || [[ "$EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || die "Not a valid e-mail address: $EMAIL"
fi
for d in $EXTRA_DOMAINS; do [[ "$d" =~ $NAME_RE ]] || die "Not a valid domain: $d"; done
# Domain move (a site that changes its address keeps the old one as "previous": 301 to the new address,
# passkeys and the wallet move stay there). A new --domain on an existing site is such a move.
OLD_PREVIOUS="${CONF_PREVIOUS_DOMAIN:-}"
PREVIOUS_DOMAIN="${PREVIOUS_DOMAIN,,}"
if [[ -z "$PREVIOUS_DOMAIN" ]]; then
  PREVIOUS_DOMAIN="$OLD_PREVIOUS"
  if [[ -n "${CONF_DOMAIN:-}" && "${CONF_DOMAIN,,}" != "$DOMAIN" && "$LOCAL" != 1 ]]; then PREVIOUS_DOMAIN="${CONF_DOMAIN,,}"; MOVED=1; fi
fi
[[ "$PREVIOUS_DOMAIN" == "none" ]] && PREVIOUS_DOMAIN=""
OLD_SITE="${OLD_SITE:-${CONF_OLD_SITE:-app}}"
[[ "$OLD_SITE" == "app" || "$OLD_SITE" == "own" ]] || die "--old-site must be app or own"
CLOUDFLARE="${CLOUDFLARE:-${CONF_CLOUDFLARE:-0}}"
if [[ -n "$PREVIOUS_DOMAIN" ]]; then
  [[ "$LOCAL" != 1 ]] || die "A personal install has no domain to move from."
  [[ "$PREVIOUS_DOMAIN" =~ $NAME_RE || ( "$TLS" == "none" && "$PREVIOUS_DOMAIN" == "localhost" ) ]] || die "Not a valid domain: $PREVIOUS_DOMAIN"
  [[ "$PREVIOUS_DOMAIN" != "$DOMAIN" ]] || die "--previous-domain is the site's own domain ($DOMAIN)"
  for d in $EXTRA_DOMAINS; do [[ "$d" != "$PREVIOUS_DOMAIN" ]] || die "$d can't be an extra name and the previous domain at once"; done
fi
[[ "$CLOUDFLARE" == 0 || "$LOCAL" != 1 ]] || die "--behind-cloudflare is for server installs"
[[ "$PORT" =~ ^[0-9]+$ && "$PORT" -ge 1024 && "$PORT" -le 65535 ]] || die "--port must be 1024-65535"
[[ -z "$PUBLIC_PORT" || "$PUBLIC_PORT" =~ ^[0-9]+$ ]] || die "--public-port must be a number"
[[ -z "$SOURCE" || -f "$SOURCE/package.json" ]] || die "--source $SOURCE is not an XRPL TOOLS checkout"
[[ -z "$COMMIT" || "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || die "--commit needs a full 40-character commit hash"
[[ "$VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([.-][A-Za-z0-9.]+)?$ ]] || die "--version must look like v1.2.3"
# Other nginx sites that already serve one of our names: checked before anything changes, so a clash leaves
# the install as it was. -R: the files in sites-enabled are links (grep -r would skip them).
nginx_serving() { # nginx_serving NAME EXCLUDED_FILE_NAMES... → the other files that serve NAME
  local name="${1//./\\.}" f; shift
  { grep -RlsE "server_name[^;]*[[:space:]]$name([[:space:]]|;)" /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null || true; } \
    | while read -r f; do
        local skip=0 x; for x in "$@"; do [[ "$(basename "$f")" == "$x" ]] && skip=1; done
        [[ "$skip" == 1 ]] || echo "$f"
      done
}
if [[ "$LOCAL" != 1 ]]; then
  ours=("$SLUG-$DOMAIN.conf"); [[ -n "$PREVIOUS_DOMAIN" && "$OLD_SITE" == "app" ]] && ours+=("$SLUG-$PREVIOUS_DOMAIN.conf")
  for name in $DOMAIN $EXTRA_DOMAINS; do
    clash="$(nginx_serving "$name" "${ours[@]}" | tr '\n' ' ')"
    [[ -z "$clash" ]] || die "nginx already serves $name in: $clash. Not changing other sites."
  done
  if [[ -n "$PREVIOUS_DOMAIN" && "$OLD_SITE" == "app" ]]; then
    clash="$(nginx_serving "$PREVIOUS_DOMAIN" "${ours[@]}" | tr '\n' ' ')"
    [[ -z "$clash" ]] || die "nginx already serves $PREVIOUS_DOMAIN in: $clash. If that site is yours, run again with --old-site own."
  fi
fi

mem_mb=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
disk_mb=$(df -Pm / | awk 'NR==2 {print $4}')
(( disk_mb >= 3000 )) || die "Need at least 3 GB free disk space on /, found ${disk_mb} MB."
ok "${mem_mb} MB RAM, ${disk_mb} MB free disk"

if [[ -f "$ENV_FILE" ]]; then
  FRESH=0; info "Existing install found: repairing / updating it (data and secrets are kept)."
else
  FRESH=1
fi

port_owner() { { ss -Hltnp "sport = :$1" 2>/dev/null | grep -o 'users:(("[^"]*"' | head -1 | cut -d'"' -f2; } || true; }
if [[ "$LOCAL" == 0 ]]; then
  for p in 80 443; do
    o="$(port_owner "$p")"
    [[ -z "$o" || "$o" == "nginx" ]] || die "Port $p is used by '$o'. This installer needs nginx on 80/443."
  done
fi
o="$(port_owner "$PORT")"
[[ -z "$o" || "$FRESH" == 0 ]] || die "Port $PORT is already in use by '$o'. Pick another with --port."

# --- packages --------------------------------------------------------------------------------------
step "Installing missing system packages"
export DEBIAN_FRONTEND=noninteractive
need=()
[[ "$LOCAL" == 1 ]] || command -v nginx >/dev/null || need+=(nginx)
command -v curl >/dev/null || need+=(curl)
command -v git >/dev/null || need+=(git)
command -v xz >/dev/null || need+=(xz-utils)
command -v openssl >/dev/null || need+=(openssl)
command -v bwrap >/dev/null || need+=(bubblewrap)   # sandbox of the Coding Agent module
[[ "$TLS" == "letsencrypt" ]] && ! command -v certbot >/dev/null && need+=(certbot)
[[ "$FIREWALL" == 1 ]] && ! command -v ufw >/dev/null && need+=(ufw)
MYSQL_INSTALLED_BY_US=0; REDIS_INSTALLED_BY_US=0
if ! command -v mysqld >/dev/null; then need+=(mysql-server); MYSQL_INSTALLED_BY_US=1; fi
if ! command -v redis-server >/dev/null; then need+=(redis-server); REDIS_INSTALLED_BY_US=1; fi
if ((${#need[@]})); then
  info "apt install ${need[*]}"
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends "${need[@]}" >/dev/null
  ok "installed ${need[*]}"
else
  ok "nothing missing"
fi
# We only need the redis-server binary; our instance runs on a Unix socket. Stop the default 6379
# instance only if we just installed it (an existing Redis belongs to someone else).
if [[ "$REDIS_INSTALLED_BY_US" == 1 ]] && systemctl is-enabled --quiet redis-server 2>/dev/null; then
  systemctl disable --now redis-server >/dev/null 2>&1 || true
  info "default redis-server (6379) disabled: not needed"
fi

mysqld --version 2>/dev/null | grep -qi mariadb && die "MariaDB is not supported (MySQL 8 is required)."
mysql_major=$(mysqld --version | grep -oE 'Ver [0-9]+' | grep -oE '[0-9]+' || echo 0)
(( mysql_major >= 8 )) || die "MySQL 8 or newer is required (found $(mysqld --version))."
if [[ "$MYSQL_INSTALLED_BY_US" == 1 ]]; then systemctl enable --now mysql >/dev/null 2>&1; fi
mysql -uroot -N -e "SELECT 1" >/dev/null 2>&1 \
  || die "Can't log in to MySQL as root over the local socket. Configure /root/.my.cnf with admin credentials and run again."
ok "MySQL $(mysql -uroot -N -e 'SELECT VERSION()')"
MYSQL_SOCK="$(mysql -uroot -N -e 'SELECT @@socket')"
[[ -S "$MYSQL_SOCK" ]] || die "MySQL socket $MYSQL_SOCK not found."
if [[ "$LOCAL" == 0 ]]; then
  systemctl is-active --quiet nginx || systemctl enable --now nginx >/dev/null 2>&1
  ok "nginx $(nginx -v 2>&1 | sed -n 's#.*nginx/\([0-9.]*\).*#\1#p')"
fi

# --- user, directories, Node runtime ---------------------------------------------------------------
step "Preparing user, directories and Node.js $NODE_VERSION"
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$LIB" --no-create-home --shell /usr/sbin/nologin "$APP_USER"
  ok "user $APP_USER created"
fi
install -d -m 0755 "$BASE" "$BASE/releases"
install -d -m 0750 -o root -g "$APP_USER" "$ETC"
install -d -m 0750 -o "$APP_USER" -g "$APP_USER" "$LIB" "$LIB/redis"
# Read-only for the app: the hub admin adds module folders (sudo mkdir).
install -d -m 0755 -o root -g root "$LIB/repositories"
# Update requests: written by the app, read by the root updater. Its status lives in a root-owned folder
# outside $LIB (which the app owns), so the app can't swap it for a link.
install -d -m 0750 -o "$APP_USER" -g "$APP_USER" "$LIB/updates" "$LIB/updates/request"
install -d -m 0750 -o root -g "$APP_USER" "$BASE/updater"
# Custom work (R-405): pages, assets and styles the admin or the coding agent makes. Outside the release
# folders, so updates never touch it; included in every backup.
install -d -m 0750 -o "$APP_USER" -g "$APP_USER" "$LIB/custom"
# Coding Agent: own system user, not in the app's group (it must not read the app's settings). The app user
# joins the agent's group to talk to its service and to read drafts for review and publishing.
if ! id "$AGENT_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$AGENT_DIR" --no-create-home --shell /usr/sbin/nologin "$AGENT_USER"
  ok "user $AGENT_USER created"
fi
id -nG "$AGENT_USER" | tr ' ' '\n' | grep -qx "$APP_USER" && die "$AGENT_USER must not be in group $APP_USER"
usermod -aG "$AGENT_USER" "$APP_USER"
install -d -m 0750 -o "$AGENT_USER" -g "$AGENT_USER" "$AGENT_DIR"
# Installed modules: root puts them there after checking their signature, the app can only read them.
install -d -m 0755 -o root -g root "$MODULES_DIR"
install -d -m 0700 "$BACKUPS"
install -d -m 0755 "$ACME_ROOT"

NODE_DIR="$BASE/node-v$NODE_VERSION"
if [[ ! -x "$NODE_DIR/bin/node" ]]; then
  tmp="$(mktemp -d)"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz" -o "$tmp/node.tar.xz"
  echo "$NODE_SHA256_X64  $tmp/node.tar.xz" | sha256sum -c --quiet - || die "Node.js download failed its checksum."
  mkdir -p "$NODE_DIR"
  tar -xJf "$tmp/node.tar.xz" -C "$NODE_DIR" --strip-components=1
  rm -rf "$tmp"
  ok "Node.js $NODE_VERSION installed (checksum verified)"
fi
ln -sfn "$NODE_DIR" "$BASE/node"
NODE="$BASE/node/bin/node"
export PATH="$BASE/node/bin:$PATH"

# --- release ---------------------------------------------------------------------------------------
step "Fetching XRPL TOOLS $VERSION"
REL="$BASE/releases/$VERSION"
# A release folder from earlier counts only when it was built from the expected commit.
if [[ -f "$REL/.install-complete" && -z "$SOURCE" && -n "$COMMIT" && "$(cut -d' ' -f4 "$REL/RELEASE" 2>/dev/null)" != "$COMMIT" ]]; then
  rm -f "$REL/.install-complete"
fi
if [[ -f "$REL/.install-complete" && -z "$SOURCE" ]]; then
  ok "release $VERSION already present"
else
  rm -rf "$REL.tmp"; mkdir -p "$REL.tmp"
  if [[ -n "$SOURCE" ]]; then
    tar -C "$SOURCE" --exclude=./node_modules --exclude=./.git --exclude=./.env --exclude=./.dev \
        --exclude=./repositories --exclude=./releases.json --exclude=./coverage -cf - . | tar -C "$REL.tmp" -xf -
    echo "source $SOURCE $(date -u +%FT%TZ)" > "$REL.tmp/RELEASE"
  else
    git -c advice.detachedHead=false clone -q --depth 1 --branch "$VERSION" "$REPO" "$REL.tmp" \
      || die "Could not fetch $VERSION from $REPO."
    if [[ -n "$COMMIT" && "$(git -C "$REL.tmp" rev-parse HEAD)" != "$COMMIT" ]]; then
      rm -rf "$REL.tmp"
      die "Refused: $VERSION in $REPO is not commit $COMMIT (the tag moved). Nothing was changed."
    fi
    echo "git $REPO $VERSION $(git -C "$REL.tmp" rev-parse HEAD)" > "$REL.tmp/RELEASE"
    rm -rf "$REL.tmp/.git"
  fi
  # Dependencies without install scripts (none of the runtime packages needs one).
  (cd "$REL.tmp" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --no-update-notifier --loglevel=error >/dev/null) \
    || die "npm ci failed (network to registry.npmjs.org?)"
  chown -R root:root "$REL.tmp"; chmod -R go-w "$REL.tmp"
  touch "$REL.tmp/.install-complete"
  rm -rf "$REL"; mv "$REL.tmp" "$REL"
  ok "release ready in $REL ($(cut -d' ' -f1,3- "$REL/RELEASE"))"
fi

# --- configuration ---------------------------------------------------------------------------------
step "Writing configuration"
env_get() { [[ -f "$ENV_FILE" ]] && grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- || true; }
env_set() { # env_set KEY VALUE (keeps the file, replaces or appends one line)
  local tmpf; tmpf="$(mktemp "$ETC/.env.XXXXXX")"
  { [[ -f "$ENV_FILE" ]] && grep -vE "^$1=" "$ENV_FILE" || true; printf '%s=%s\n' "$1" "$2"; } > "$tmpf"
  chown root:"$APP_USER" "$tmpf"; chmod 0640 "$tmpf"; mv "$tmpf" "$ENV_FILE"
}
env_unset() { # env_unset KEY (removes the line, if there is one)
  [[ -f "$ENV_FILE" ]] && grep -qE "^$1=" "$ENV_FILE" || return 0
  local tmpf; tmpf="$(mktemp "$ETC/.env.XXXXXX")"
  grep -vE "^$1=" "$ENV_FILE" > "$tmpf" || true
  chown root:"$APP_USER" "$tmpf"; chmod 0640 "$tmpf"; mv "$tmpf" "$ENV_FILE"
}
if [[ "$LOCAL" == 1 ]]; then
  PUBLIC_URL="http://localhost:$PORT"
elif [[ "$TLS" == "none" ]]; then
  PUBLIC_URL="http://$DOMAIN${PUBLIC_PORT:+:$PUBLIC_PORT}"
else
  PUBLIC_URL="https://$DOMAIN"
fi
[[ -n "$(env_get SESSION_SECRET)" ]] || env_set SESSION_SECRET "$(openssl rand -base64 48 | tr -d '\n')"
[[ -n "$(env_get SETTINGS_ENC_KEY)" ]] || env_set SETTINGS_ENC_KEY "$(openssl rand -hex 32)"
# The password must pass MySQL's validate_password policy where it is on (upper, lower, digit, symbol).
# A stored password is only kept once the MySQL user exists (an earlier run may have failed before that).
DB_PASS="$(env_get MYSQL_PASSWORD)"
db_user_exists=$(mysql -uroot -N -e "SELECT COUNT(*) FROM mysql.user WHERE user='$DB_USER' AND host='localhost'")
if [[ -z "$DB_PASS" || "$db_user_exists" != 1 ]]; then DB_PASS="Xt9-$(openssl rand -hex 24)"; fi
env_set NODE_ENV production
env_set PORT "$PORT"
env_set BIND_HOST 127.0.0.1
env_set PUBLIC_URL "$PUBLIC_URL"
if [[ -n "$PREVIOUS_DOMAIN" ]]; then
  [[ "$TLS" == "none" ]] && PREVIOUS_URL="http://$PREVIOUS_DOMAIN${PUBLIC_PORT:+:$PUBLIC_PORT}" || PREVIOUS_URL="https://$PREVIOUS_DOMAIN"
  env_set PREVIOUS_PUBLIC_URL "$PREVIOUS_URL"
else
  env_unset PREVIOUS_PUBLIC_URL
fi
if [[ "$LOCAL" == 1 ]]; then env_set TRUST_PROXY false; env_set XT_LOCAL 1; else env_set TRUST_PROXY loopback; env_set XT_LOCAL 0; fi
env_set MYSQL_SOCKET "$MYSQL_SOCK"
env_set MYSQL_HOST localhost
env_set MYSQL_PORT 3306
env_set MYSQL_USER "$DB_USER"
env_set MYSQL_PASSWORD "$DB_PASS"
env_set MYSQL_DB "$DB_NAME"
env_set REDIS_URL "unix://$REDIS_SOCK?db=0"
env_set REDIS_PREFIX "xt:"
env_set REPOSITORIES_DIR "$LIB/repositories"
env_set UPDATES_DIR "$LIB/updates"
env_set UPDATER_STATUS_DIR "$BASE/updater"
env_set AGENT_SOCKET "/run/$SLUG-agent/agent.sock"
env_set CUSTOM_DIR "$LIB/custom"
env_set MODULES_DIR "$MODULES_DIR"
if [[ "$TLS" == "none" ]]; then env_set ALLOW_HTTP_PUBLIC_URL 1; else env_set ALLOW_HTTP_PUBLIC_URL 0; fi
[[ -n "$XRPL_NODE" ]] && env_set XRPL_NODE_PRIMARY "$XRPL_NODE"
[[ "$CHECKIN" == 1 ]] || env_set HUB_CHECKIN 0
if [[ "$HUB" == 1 ]]; then
  env_set REGISTRY_HUB 1
  if [[ -z "$(env_get REGISTRY_SIGNING_KEY)" ]]; then
    env_set REGISTRY_SIGNING_KEY "$("$NODE" "$REL/scripts/registry-keygen.js" --env | cut -d= -f2-)"
    ok "registry signing key created"
  fi
fi
ok "$ENV_FILE (secrets kept on re-run, readable only by root and $APP_USER)"
# Saved answers, so a rerun (also after a failed first run) needs no flags.
write_conf() {
  cat > "$CONF_FILE" <<EOF
# Written by install.sh $XT_INSTALLER_VERSION on $(date -u +%FT%TZ). Used by re-runs and xrpl-tools update.
DOMAIN=$DOMAIN
EMAIL=$EMAIL
REPO=$REPO
EXTRA_DOMAINS="$EXTRA_DOMAINS"
TLS=$TLS
HUB=$HUB
PORT=$PORT
PUBLIC_PORT=$PUBLIC_PORT
LOCAL=$LOCAL
CURRENT_RELEASE=$CURRENT_RELEASE
PREV_RELEASE=$PREV_RELEASE
PREVIOUS_DOMAIN=$PREVIOUS_DOMAIN
OLD_SITE=$OLD_SITE
CLOUDFLARE=$CLOUDFLARE
EOF
  chmod 0640 "$CONF_FILE"; chown root:"$APP_USER" "$CONF_FILE"
}
write_conf

# --- MySQL -----------------------------------------------------------------------------------------
step "Preparing the database"
db_exists=$(mysql -uroot -N -e "SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name='$DB_NAME'")
if [[ "$db_exists" == 1 && "$FRESH" == 1 ]]; then
  die "A database named $DB_NAME already exists but this server has no XRPL TOOLS config. Not touching it."
fi
mysql -uroot <<SQL
CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER IF NOT EXISTS '$DB_USER'@'localhost' IDENTIFIED BY '$DB_PASS';
ALTER USER '$DB_USER'@'localhost' IDENTIFIED BY '$DB_PASS';
GRANT ALL PRIVILEGES ON \`$DB_NAME\`.* TO '$DB_USER'@'localhost';
FLUSH PRIVILEGES;
SQL
ok "database $DB_NAME, user $DB_USER@localhost over the local socket (rights on this database only)"

# --- systemd services ------------------------------------------------------------------------------
step "Installing services"
REDIS_BIN="$(command -v redis-server)"
sed -e "s#@LIB@#$LIB#g" -e "s#@REDIS_SOCK@#$REDIS_SOCK#g" "$REL/deploy/redis.conf" > "$ETC/redis.conf"
chown root:"$APP_USER" "$ETC/redis.conf"; chmod 0640 "$ETC/redis.conf"
unit() { sed -e "s#@AGENT_USER@#$AGENT_USER#g" -e "s#@AGENT_DIR@#$AGENT_DIR#g" -e "s#@LIB@#$LIB#g" -e "s#@REDIS_BIN@#$REDIS_BIN#g" -e "s#@ETC@#$ETC#g" -e "s#@USER@#$APP_USER#g" -e "s#@BASE@#$BASE#g" \
  -e "s#@ENV_FILE@#$ENV_FILE#g" -e "s#@SLUG@#$SLUG#g" -e "s#@INSTANCE@#${INSTANCE:+ ($INSTANCE)}#g" "$REL/deploy/systemd/$1"; }
unit xrpl-tools-redis.service > "/etc/systemd/system/$RSVC.service"
unit xrpl-tools.service > "/etc/systemd/system/$SVC.service"
unit xrpl-tools-updater.service > "/etc/systemd/system/$SVC-updater.service"
unit xrpl-tools-updater.timer > "/etc/systemd/system/$SVC-updater.timer"
unit xrpl-tools-agent.service > "/etc/systemd/system/$SVC-agent.service"   # enabled only by the module
systemctl daemon-reload
systemctl enable --now "$RSVC" >/dev/null 2>&1
systemctl restart "$RSVC"
for _ in $(seq 1 20); do [[ -S "$REDIS_SOCK" ]] && break; sleep 0.5; done
[[ -S "$REDIS_SOCK" ]] || die "Redis did not start: journalctl -u $RSVC"
ok "$RSVC (socket $REDIS_SOCK)"

as_app() { runuser -u "$APP_USER" -- env ENV_FILE="$ENV_FILE" NODE_ENV=production "$@"; }

step "Running database migrations"
(cd "$REL" && as_app "$NODE" --dns-result-order=ipv4first src/db/migrate.js)

wait_ready() { # wait_ready SECONDS -> 0 when /readyz says MySQL+Redis+migrations are fine
  local deadline=$(( $(date +%s) + $1 )) body=""
  while (( $(date +%s) < deadline )); do
    body="$(curl -s -m 5 "http://127.0.0.1:$PORT/readyz" || true)"
    if [[ "$body" == *'"mysql":{"ok":true'* && "$body" == *'"redis":{"ok":true'* ]]; then
      [[ "$body" == *'"xrpl":{"ok":true'* ]] || warn "XRPL node not reachable yet (the app keeps retrying): $XRPL_NODE"
      return 0
    fi
    sleep 2
  done
  echo "$body" >&2
  return 1
}

step "Starting XRPL TOOLS $VERSION"
TARGET="$(readlink -f "$BASE/current" 2>/dev/null || true)"
ln -sfn "$REL" "$BASE/current.new" && mv -T "$BASE/current.new" "$BASE/current"
systemctl enable "$SVC" >/dev/null 2>&1
systemctl restart "$SVC"
if wait_ready 90; then
  ok "running: $(curl -s "http://127.0.0.1:$PORT/healthz")"
  if [[ -n "$TARGET" && "$TARGET" != "$REL" ]]; then PREV_RELEASE="$TARGET"; fi
  CURRENT_RELEASE="$REL"
else
  if [[ -n "$TARGET" && "$TARGET" != "$REL" && -d "$TARGET" ]]; then
    warn "New release is not healthy: rolling back to $TARGET"
    ln -sfn "$TARGET" "$BASE/current.new" && mv -T "$BASE/current.new" "$BASE/current"
    systemctl restart "$SVC"
    wait_ready 60 && warn "Rolled back. The previous release runs again." || warn "Rollback did not come up either."
  fi
  journalctl -u "$SVC" -n 30 --no-pager >&2 || true
  die "XRPL TOOLS did not become ready. Logs above (journalctl -u $SVC)."
fi

# --- nginx + TLS -----------------------------------------------------------------------------------
if [[ "$LOCAL" == 1 ]]; then
  step "Web address"
  ok "No web server needed: the app answers on 127.0.0.1:$PORT only, open it as $PUBLIC_URL"
else
step "Configuring nginx for $DOMAIN${EXTRA_DOMAINS:+ $EXTRA_DOMAINS}"
SITE="/etc/nginx/sites-available/$SLUG-$DOMAIN.conf"
ENABLED="/etc/nginx/sites-enabled/$SLUG-$DOMAIN.conf"
# The site of the previous domain (after a move). With --old-site app the installer writes it, so it is ours.
OLD_SITE_FILE=""; [[ -n "$PREVIOUS_DOMAIN" ]] && OLD_SITE_FILE="/etc/nginx/sites-available/$SLUG-$PREVIOUS_DOMAIN.conf"
# Behind Cloudflare: the visitor's address comes from Cloudflare's header, trusted only from Cloudflare's ranges.
CF_SNIPPET="/etc/nginx/snippets/$SLUG-cloudflare-real-ip.conf"
SITE_EXTRA_DIR="/etc/nginx/$SLUG.d"
if [[ ! -d "$SITE_EXTRA_DIR" ]]; then
  install -d -m 0755 "$SITE_EXTRA_DIR"
  printf '%s\n' "# Your own nginx lines for the XRPL TOOLS site go into *.conf files in this folder (inside its server block," \
    "# before the app's location /). install.sh and updates never change them. Test with: nginx -t" > "$SITE_EXTRA_DIR/README"
fi
if [[ "$CLOUDFLARE" == 1 ]]; then
  install -d /etc/nginx/snippets
  install -m 0644 "$REL/deploy/nginx/cloudflare-real-ip.conf" "$CF_SNIPPET"
fi
render_site() { # render_site TEMPLATE [FILE SERVER_NAMES CERT_NAME]
  local file="${2:-$SITE}" names="${3:-$DOMAIN $EXTRA_DOMAINS}" cert="${4:-$DOMAIN}" realip="" extra="" enabled
  enabled="/etc/nginx/sites-enabled/$(basename "$file")"
  [[ "$CLOUDFLARE" == 1 ]] && realip="include $CF_SNIPPET;"
  # Your own nginx lines for the site (e.g. paths served from elsewhere): kept across updates, main site only.
  [[ "$file" == "$SITE" ]] && extra="include $SITE_EXTRA_DIR/*.conf;"
  sed -e "s#@SERVER_NAMES@#$names#g" -e "s#@DOMAIN@#$cert#g" -e "s#@PORT@#$PORT#g" -e "s#@ACME_ROOT@#$ACME_ROOT#g" \
    -e "s#@REAL_IP@#$realip#g" -e "s#@SITE_EXTRA@#$extra#g" "$REL/deploy/nginx/$1" > "$file.new"
  mv "$file.new" "$file"
  ln -sfn "$file" "$enabled"
  if ! nginx -t >/dev/null 2>&1; then
    nginx -t || true
    rm -f "$enabled"
    die "nginx config test failed; our site was disabled again, nothing else changed."
  fi
  systemctl reload nginx
}
CERT="/etc/letsencrypt/live/$DOMAIN/fullchain.pem"
if [[ "$TLS" == "none" ]]; then
  render_site http-only.conf
  ok "HTTP only (test mode)"
else
  # HTTP site for the challenge unless our HTTPS site already runs (an old certificate alone is not enough).
  [[ -f "$CERT" && -f "$SITE" ]] || render_site http-acme.conf
  if [[ "$SKIP_DNS" == 0 ]]; then
    token="$(openssl rand -hex 16)"; install -d "$ACME_ROOT/.well-known/acme-challenge"
    echo "$token" > "$ACME_ROOT/.well-known/acme-challenge/xrpl-tools-$token"
    for name in $DOMAIN $EXTRA_DOMAINS; do
      # nginx reload is asynchronous: give the new site a few seconds.
      got=""
      for _ in 1 2 3 4 5 6; do
        got="$(curl -s -m 10 "http://$name/.well-known/acme-challenge/xrpl-tools-$token" || true)"
        [[ "$got" == "$token" ]] && break
        sleep 3
      done
      [[ "$got" == "$token" ]] || { rm -f "$ACME_ROOT/.well-known/acme-challenge/xrpl-tools-$token"; \
        die "http://$name does not reach this server. Point its DNS A record here (no proxy) and run again, or use --skip-dns-check."; }
    done
    rm -f "$ACME_ROOT/.well-known/acme-challenge/xrpl-tools-$token"
    ok "DNS: $DOMAIN${EXTRA_DOMAINS:+ $EXTRA_DOMAINS} reach this server"
  fi
  cert_args=(certonly --webroot -w "$ACME_ROOT" --cert-name "$DOMAIN" -d "$DOMAIN")
  for d in $EXTRA_DOMAINS; do cert_args+=(-d "$d"); done
  [[ -n "$EMAIL" ]] && cert_args+=(--email "$EMAIL")
  cert_args+=(--agree-tos --no-eff-email --non-interactive --keep-until-expiring --expand
              --deploy-hook "systemctl reload nginx")
  [[ "$STAGING" == 1 ]] && cert_args+=(--staging)
  certbot "${cert_args[@]}" >/dev/null || die "Let's Encrypt failed (see /var/log/letsencrypt/letsencrypt.log)."
  render_site https.conf
  ok "HTTPS with Let's Encrypt$([[ $STAGING == 1 ]] && echo ' (staging)'), renews automatically"
fi
[[ "$CLOUDFLARE" == 1 ]] && ok "Behind Cloudflare: visitor addresses from CF-Connecting-IP (Cloudflare's ranges only)"
[[ "$CLOUDFLARE" != 1 && -f "$CF_SNIPPET" ]] && { rm -f "$CF_SNIPPET"; ok "Cloudflare address rule removed"; }

# Previous domain (after a move): the app answers it (301 to the new address, passkeys, wallet move).
if [[ -n "$PREVIOUS_DOMAIN" && "$OLD_SITE" == "app" ]]; then
  step "Keeping $PREVIOUS_DOMAIN (previous address) pointing to this site"
  if [[ "$TLS" == "none" ]]; then
    render_site http-only.conf "$OLD_SITE_FILE" "$PREVIOUS_DOMAIN" "$PREVIOUS_DOMAIN"
  else
    if [[ ! -f "/etc/letsencrypt/live/$PREVIOUS_DOMAIN/fullchain.pem" ]]; then
      render_site http-acme.conf "$OLD_SITE_FILE" "$PREVIOUS_DOMAIN" "$PREVIOUS_DOMAIN"
      old_args=(certonly --webroot -w "$ACME_ROOT" --cert-name "$PREVIOUS_DOMAIN" -d "$PREVIOUS_DOMAIN" --agree-tos --no-eff-email
                --non-interactive --keep-until-expiring --deploy-hook "systemctl reload nginx")
      [[ -n "$EMAIL" ]] && old_args+=(--email "$EMAIL")
      [[ "$STAGING" == 1 ]] && old_args+=(--staging)
      certbot "${old_args[@]}" >/dev/null || die "Let's Encrypt failed for $PREVIOUS_DOMAIN (see /var/log/letsencrypt/letsencrypt.log)."
    fi
    render_site https.conf "$OLD_SITE_FILE" "$PREVIOUS_DOMAIN" "$PREVIOUS_DOMAIN"
  fi
  ok "$PREVIOUS_DOMAIN sends every page to $PUBLIC_URL (301) and keeps passkeys and the wallet move"
elif [[ -n "$PREVIOUS_DOMAIN" ]]; then
  ok "$PREVIOUS_DOMAIN is served by your own nginx site (--old-site own); the installer leaves it alone"
fi
# The previous domain was given up: remove its site if the installer wrote it (never a site of your own).
if [[ -n "$OLD_PREVIOUS" && "$OLD_PREVIOUS" != "$PREVIOUS_DOMAIN" && "$OLD_PREVIOUS" != "$DOMAIN" ]]; then
  f="/etc/nginx/sites-available/$SLUG-$OLD_PREVIOUS.conf"
  if [[ -f "$f" ]] && head -1 "$f" | grep -q '^# XRPL TOOLS'; then
    rm -f "/etc/nginx/sites-enabled/$SLUG-$OLD_PREVIOUS.conf" "$f"
    nginx -t >/dev/null 2>&1 && systemctl reload nginx
    ok "$OLD_PREVIOUS is no longer served by this site"
  fi
fi
fi

# --- firewall --------------------------------------------------------------------------------------
if [[ "$FIREWALL" == 1 ]]; then
  step "Firewall"
  if ufw status 2>/dev/null | grep -q "Status: active"; then
    ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
    ok "ufw is active: allowed 80 and 443 (other rules unchanged)"
  else
    ssh_ports="$(sshd -T 2>/dev/null | awk '/^port / {print $2}' | sort -u)"; ssh_ports="${ssh_ports:-22}"
    for p in $ssh_ports; do ufw allow "$p/tcp" >/dev/null; done
    ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
    ufw --force enable >/dev/null
    ok "ufw enabled: SSH ($ssh_ports), 80, 443"
  fi
fi

# --- CLI, saved config, old releases ---------------------------------------------------------------
# New file + rename: a running `xrpl-tools update` keeps reading its old copy.
sed "s/^INSTANCE=\"\"$/INSTANCE=\"$INSTANCE\"/" "$REL/deploy/bin/xrpl-tools" > "$CLI.new.$$"
chmod 0755 "$CLI.new.$$" && mv -f "$CLI.new.$$" "$CLI"
write_conf
# Root updater (R-403): carries out update requests from the admin panel and auto-update. Started only
# now, because it runs the command installed just above.
systemctl enable --now "$SVC-updater.timer" >/dev/null 2>&1 || warn "updater timer did not start: systemctl status $SVC-updater.timer"

# --- Coding Agent sandbox ---------------------------------------------------------------------------
# The module is off until an admin activates it; check now that its sandbox works on this server.
sandbox_ok() {
  runuser -u "$AGENT_USER" -- bwrap --unshare-all --die-with-parent --ro-bind /usr /usr --symlink usr/bin /bin \
    --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev /usr/bin/true >/dev/null 2>&1
}
if sandbox_ok; then
  ok "Coding Agent sandbox works (module off until an admin activates it)"
elif [[ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null)" == 1 && -d /etc/apparmor.d ]]; then
  install -m 0644 "$REL/deploy/apparmor/xrpl-tools-bwrap" /etc/apparmor.d/xrpl-tools-bwrap
  apparmor_parser -r /etc/apparmor.d/xrpl-tools-bwrap >/dev/null 2>&1 || true
  if sandbox_ok; then ok "Coding Agent sandbox works (AppArmor rule for bubblewrap added)"
  else warn "Coding Agent sandbox does not work on this server; the module will report it."; fi
else
  warn "Coding Agent sandbox does not work on this server; the module will report it."
fi
# A running agent service gets the new release's code.
if systemctl is-active --quiet "$SVC-agent"; then
  (umask 022; bash "$REL/deploy/agent/install-tools.sh" "$BASE/agent-tools") >/dev/null 2>&1 \
    || warn "Coding Agent: the new agent versions could not be downloaded; the module keeps the old one. Deactivate and activate it to try again."
  systemctl restart "$SVC-agent" && ok "$SVC-agent restarted"
fi
# Keep the current, the previous and one more release.
mapfile -t old < <(ls -1dt "$BASE"/releases/*/ 2>/dev/null | sed 's#/$##' | grep -vxF -e "$CURRENT_RELEASE" -e "$PREV_RELEASE" | tail -n +2)
for d in "${old[@]}"; do rm -rf "$d"; done

# --- setup code ------------------------------------------------------------------------------------
step "Done"
info "Site:     $PUBLIC_URL"
[[ -n "$PREVIOUS_DOMAIN" ]] && info "Moved from: $PREVIOUS_URL (every page answers 301 to $PUBLIC_URL)"
info "Version:  $VERSION"
info "Manage:   $SLUG status | logs | update | backup | doctor | setup-code"
# Inside an if condition a non-zero exit does not fire the ERR trap (exit 2 = setup closed).
if code_out="$(cd "$BASE/current" && as_app "$NODE" scripts/setup-code.js --plain 2>&1)"; then rc=0; else rc=$?; fi
if [[ $rc -eq 0 ]]; then
  progress "done" ",\"url\":$(json_str "$PUBLIC_URL"),\"version\":$(json_str "$VERSION"),\"local\":$([[ $LOCAL == 1 ]] && echo true || echo false),\"setup_code\":$(json_str "$code_out")"
  [[ "$LOCAL" == 1 ]] && info "Open it in a browser on this computer. Other devices can't reach it (personal install)."
  if [[ "$FRESH" == 1 ]]; then
    printf '\n    %sOpen %s/setup and enter this one-time setup code:%s\n\n        %s%s%s\n\n' "$B" "$PUBLIC_URL" "$N" "$B" "$code_out" "$N"
    info "It is valid for 7 days and works once. Lost it? Run: sudo $SLUG setup-code"
    if [[ "$CHECKIN" == 1 ]]; then
      printf '\n'
      info "Once a day this install tells the module hub its address, version and active modules."
      info "Never wallets, users or payments. You can switch it off in the setup. Details: $PUBLIC_URL/help/check-in"
    fi
  else
    printf '\n    %sSetup is still open. New one-time code for %s/setup:%s %s%s%s\n' "$B" "$PUBLIC_URL" "$N" "$B" "$code_out" "$N"
  fi
elif [[ $rc -eq 2 ]]; then
  progress "done" ",\"url\":$(json_str "$PUBLIC_URL"),\"version\":$(json_str "$VERSION"),\"local\":$([[ $LOCAL == 1 ]] && echo true || echo false),\"admin_exists\":true"
  ok "An admin exists: log in at $PUBLIC_URL/admin"
else
  progress "done" ",\"url\":$(json_str "$PUBLIC_URL"),\"version\":$(json_str "$VERSION"),\"local\":$([[ $LOCAL == 1 ]] && echo true || echo false)"
  warn "Could not create a setup code: $code_out"
fi
if [[ "$HUB" == 1 ]]; then
  if hub_key="$(cd "$BASE/current" && as_app "$NODE" scripts/registry-pubkey.js --plain 2>&1)"; then
    info "Registry hub public key (installations trust this): $hub_key"
  else
    warn "Could not read the hub key: $hub_key"
  fi
fi
trap - ERR
