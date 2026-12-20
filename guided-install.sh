#!/usr/bin/env bash
# XRPL TOOLS guided installer for macOS and Linux (Sprint 7). Runs in Terminal, asks a few questions, and
# installs XRPL TOOLS:
#   - on your own server (Ubuntu 22.04 / 24.04, a domain pointing to it), over SSH, or
#   - on this computer only (Ubuntu 22.04 / 24.04, no domain, nothing reachable from the network).
#
#   curl -fsSL <address of this file> | bash
#
# It installs exactly one release: the version and the SHA-256 of its install.sh are written into this file
# when the release is built, and install.sh is checked against it before anything runs. Passwords are typed
# into ssh and sudo themselves; this script never sees or stores them.
#
# Without questions (all optional; asked when missing):
#   XT_MODE=server|local  XT_HOST  XT_SSH_USER (root)  XT_SSH_PORT (22)  XT_DOMAIN  XT_EMAIL  XT_PORT (5890, local)
#   XT_CHECKIN=yes|no  XT_OPEN=yes|no (open the browser at the end)
# For tests only: XT_INSTALL_SH=/path/install.sh (local file, not checked), XT_INSTALL_ARGS, XT_SSH_ARGS.
set -euo pipefail

XT_VERSION="@VERSION@"
XT_INSTALL_SHA256="@INSTALL_SHA256@"
XT_RAW="https://raw.githubusercontent.com/goldbrand77/xrpl-tools-pro"
LOG_REMOTE="/var/log/xrpl-tools-install.log"
PROGRESS_REMOTE="/var/log/xrpl-tools-install.jsonl"
UNIT="xrpl-tools-install"

# --- output and questions ---------------------------------------------------------------------------
if [[ -t 1 ]]; then B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; D=$'\033[2m'; N=$'\033[0m'; else B=""; G=""; Y=""; R=""; D=""; N=""; fi
say()  { printf '%s\n' "$*"; }
title() { printf '\n%s%s%s\n' "$B" "$*" "$N"; }
ok()   { printf '  %s✔%s %s\n' "$G" "$N" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*"; }
die()  { printf '\n%s✘ %s%s\n' "$R" "$*" "$N" >&2; exit 1; }
WORK=""
cleanup() {
  [[ -n "${CM:-}" ]] && ssh -o ControlPath="$CM" -p "$XT_SSH_PORT" -O exit "$XT_SSH_USER@$XT_HOST" >/dev/null 2>&1 || true
  [[ -n "$WORK" ]] && rm -rf "$WORK"
  return 0
}
trap cleanup EXIT

# Braces: a bare `exec 3</dev/tty 2>/dev/null` would send all later stderr (every error message) to /dev/null.
{ exec 3</dev/tty; } 2>/dev/null || exec 3<&0
ask() { # ask VAR "Question" [default]
  local var="$1" q="$2" def="${3:-}" ans=""
  eval "ans=\"\${$var:-}\""
  if [[ -z "$ans" ]]; then
    if [[ -n "$def" ]]; then printf '  %s [%s]: ' "$q" "$def"; else printf '  %s: ' "$q"; fi
    IFS= read -r ans <&3 || die "No answer (run this in Terminal)."
    ans="${ans:-$def}"
  fi
  eval "$var=\$ans"
}
yes_no() { # yes_no VAR "Question" y|n
  local v
  ask "$1" "$2 (y/n)" "$3"
  eval "v=\$$1"
  case "$v" in [Yy]*) eval "$1=yes" ;; [Nn]*) eval "$1=no" ;; *) eval "$1="; yes_no "$1" "$2" "$3" ;; esac
}
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
json_field() { # json_field NAME LINE → value of a string or true/false field of our own progress lines
  printf '%s' "$2" | sed -n -e "s/.*\"$1\":\"\\([^\"]*\\)\".*/\\1/p" -e "s/.*\"$1\":true.*/true/p" -e "s/.*\"$1\":false.*/false/p" | head -1
}
json_message() { # the "message" of a failed line: always the last field, may hold escaped quotes
  printf '%s' "$1" | sed -n 's/.*"message":"\(.*\)"}$/\1/p' | sed -e 's/\\"/"/g' -e 's/\\\\/\\/g' | head -1
}
open_url() {
  [[ "${XT_OPEN:-yes}" == yes ]] || return 0
  if [[ "$(uname -s)" == Darwin ]]; then open "$1" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null && [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]]; then xdg-open "$1" >/dev/null 2>&1 || true
  fi
}

# --- this computer ------------------------------------------------------------------------------------
OS="$(uname -s)"; ARCH="$(uname -m)"; LOCAL_OK=0; OS_NAME="$OS"
if [[ "$OS" == Linux && -r /etc/os-release ]]; then
  OS_NAME="$(. /etc/os-release && echo "${PRETTY_NAME:-Linux}")"
  osid="$(. /etc/os-release && echo "${ID:-}-${VERSION_ID:-}")"
  [[ ( "$osid" == ubuntu-22.04 || "$osid" == ubuntu-24.04 ) && "$ARCH" == x86_64 ]] && LOCAL_OK=1
elif [[ "$OS" == Darwin ]]; then
  OS_NAME="macOS $(sw_vers -productVersion 2>/dev/null || true)"
fi
command -v curl >/dev/null || die "curl is missing on this computer."

printf '\n%sXRPL TOOLS installer%s  %s\n' "$B" "$N" "$XT_VERSION"
say "Sets up your own XRPL TOOLS site. Your keys stay in your wallet; nothing here asks for a seed."
say "${D}Running on $OS_NAME.$N"

# --- the release ------------------------------------------------------------------------------------
WORK="$(mktemp -d "${TMPDIR:-/tmp}/xrpl-tools.XXXXXX")"
INSTALL_SH="$WORK/install.sh"
if [[ -n "${XT_INSTALL_SH:-}" ]]; then
  cp "$XT_INSTALL_SH" "$INSTALL_SH"
  warn "Test mode: using $XT_INSTALL_SH without a checksum."
else
  [[ "$XT_VERSION" =~ ^v[0-9] && "$XT_INSTALL_SHA256" =~ ^[0-9a-f]{64}$ ]] || die "This copy of the installer was not built by a release. Download it again from the Get this App page."
  curl -fsSL "$XT_RAW/$XT_VERSION/install.sh" -o "$INSTALL_SH" || die "Could not download XRPL TOOLS $XT_VERSION. Check the internet connection."
  [[ "$(sha256 "$INSTALL_SH")" == "$XT_INSTALL_SHA256" ]] || die "The downloaded install.sh does not match this release. Nothing was changed."
  ok "XRPL TOOLS $XT_VERSION downloaded and checked"
fi
INSTALL_SUM="$(sha256 "$INSTALL_SH")"

# --- where ------------------------------------------------------------------------------------------
if [[ -z "${XT_MODE:-}" ]]; then
  title "Where should XRPL TOOLS run?"
  say "  1) On my server: a site for your community, with your domain (needs an Ubuntu server)"
  if [[ "$LOCAL_OK" == 1 ]]; then
    say "  2) On this computer only: just for you, no domain, nobody else can open it"
  else
    say "  ${D}2) On this computer only: available on Ubuntu 22.04 / 24.04 computers$N"
  fi
  choice=""; ask choice "Choose 1 or 2" "1"
  case "$choice" in 1) XT_MODE=server ;; 2) [[ "$LOCAL_OK" == 1 ]] || die "This computer runs $OS_NAME. Choose 1, or run this on an Ubuntu computer."; XT_MODE=local ;; *) die "Please choose 1 or 2." ;; esac
fi
[[ "$XT_MODE" == server || "$XT_MODE" == local ]] || die "XT_MODE must be server or local."

checkin_question() {
  title "Daily check-in"
  say "  Once a day your site tells the XRPL TOOLS module hub its address, version and active modules,"
  say "  so it can offer modules and updates. Never wallets, users or payments. You can switch it off later."
  yes_no XT_CHECKIN "Send the daily check-in?" y
}

finish() { # finish URL CODE ADMIN_EXISTS LOCAL
  title "Done"
  ok "Your site: $1"
  if [[ "$3" == true ]]; then
    say "  An admin exists already. Log in at $1/admin"
    open_url "$1/admin"
  elif [[ -n "$2" ]]; then
    say "  Next: open $1/setup, enter the one-time code and connect your wallet. You become the admin."
    printf '\n      %s%s%s\n\n' "$B" "$2" "$N"
    say "  ${D}The code works once and for 7 days.$N"
    open_url "$1/setup#code=$2"
  fi
  [[ "$4" == true ]] && say "  It runs on this computer only. Manage it with: sudo xrpl-tools status | doctor | backup | update"
  return 0
}

# --- on this computer ---------------------------------------------------------------------------------
if [[ "$XT_MODE" == local ]]; then
  [[ "$LOCAL_OK" == 1 ]] || die "On this computer only works on Ubuntu 22.04 / 24.04 (x86_64)."
  ask XT_PORT "Port on this computer" "5890"
  [[ "$XT_PORT" =~ ^[0-9]+$ && "$XT_PORT" -ge 1024 && "$XT_PORT" -le 65535 ]] || die "The port must be a number from 1024 to 65535."
  checkin_question
  title "Installing on this computer"
  say "  Your site will be http://localhost:$XT_PORT. It installs MySQL and Redis if they are missing."
  say "  ${D}sudo asks for your computer password once.$N"
  sudo -v || die "Installing needs administrator rights (sudo)."
  args=(--local --port "$XT_PORT" --progress-file "$WORK/progress.jsonl" --yes)
  [[ "$XT_CHECKIN" == yes ]] || args+=(--no-checkin)
  # A new install gets exactly this release; a rerun over an existing install keeps its (maybe newer) version.
  [[ -n "${XT_INSTALL_SH:-}" || -f /etc/xrpl-tools/install.conf ]] || args+=(--version "$XT_VERSION")
  # shellcheck disable=SC2086
  sudo bash "$INSTALL_SH" "${args[@]}" ${XT_INSTALL_ARGS:-} || die "The install stopped (see above). It is safe to run this again."
  last="$(sudo tail -n 1 "$WORK/progress.jsonl")"
  sudo rm -f "$WORK/progress.jsonl"
  [[ "$(json_field event "$last")" == done ]] || die "The install did not finish (see above)."
  finish "$(json_field url "$last")" "$(json_field setup_code "$last")" "$(json_field admin_exists "$last")" true
  exit 0
fi

# --- on a server ----------------------------------------------------------------------------------------
title "Your server"
say "  You need an Ubuntu 24.04 or 22.04 server (2 GB RAM is enough), its IP address and its root password"
say "  or SSH key. Your provider sends them when you order the server."
ask XT_HOST "Server IP address or host name"
XT_HOST="$(lower "$XT_HOST")"
[[ "$XT_HOST" =~ ^[a-z0-9.:-]+$ ]] || die "That is not an IP address or host name."
ask XT_SSH_USER "User" "root"
[[ "$XT_SSH_USER" =~ ^[a-z_][a-z0-9_.-]*$ ]] || die "That is not a user name."
ask XT_SSH_PORT "SSH port" "22"
[[ "$XT_SSH_PORT" =~ ^[0-9]+$ ]] || die "The SSH port must be a number."

CM="/tmp/xt-$$-%C"
# shellcheck disable=SC2206
SSH=(ssh -o ControlMaster=auto -o ControlPath="$CM" -o ControlPersist=900 -o ServerAliveInterval=15 -o ConnectTimeout=15 -p "$XT_SSH_PORT" ${XT_SSH_ARGS:-} "$XT_SSH_USER@$XT_HOST")
say ""
say "  Connecting. The first time, ssh shows the server's fingerprint and asks if you trust it:"
say "  type ${B}yes${N}. Then it asks for the server password (typing shows nothing, that is normal)."
"${SSH[@]}" true || die "Could not log in to $XT_SSH_USER@$XT_HOST. Check the address, user and password."
ok "connected to $XT_HOST"

remote() { "${SSH[@]}" "$@"; }
info="$(remote 'bash -s' <<'EOF'
. /etc/os-release 2>/dev/null
echo "os=${ID:-}-${VERSION_ID:-}"
echo "name=${PRETTY_NAME:-unknown}"
echo "arch=$(uname -m)"
echo "mem=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
echo "disk=$(df -Pm / | awk 'NR==2 {print $4}')"
echo "root=$([ "$(id -u)" = 0 ] && echo 1 || echo 0)"
echo "sudo=$(sudo -n true 2>/dev/null && echo 1 || echo 0)"
echo "installed=$( { [ -f /etc/xrpl-tools/install.conf ] || sudo -n test -f /etc/xrpl-tools/install.conf; } 2>/dev/null && echo 1 || echo 0)"
echo "running=$(systemctl is-active xrpl-tools-install 2>/dev/null || true)"
EOF
)" || die "Could not read the server's details."
val() { printf '%s\n' "$info" | sed -n "s/^$1=//p" | head -1; }
case "$(val os)" in ubuntu-22.04|ubuntu-24.04) ok "$(val name)" ;; *) die "The server runs $(val name). XRPL TOOLS needs Ubuntu 24.04 or 22.04." ;; esac
[[ "$(val arch)" == x86_64 ]] || die "The server is $(val arch). XRPL TOOLS needs x86_64 (Intel or AMD)."
(( $(val disk) >= 3000 )) || die "The server has only $(val disk) MB free disk. At least 3 GB are needed."
(( $(val mem) >= 900 )) || warn "The server has only $(val mem) MB RAM; 2 GB are recommended."
ok "$(val mem) MB RAM, $(val disk) MB free disk"
SUDO=""
if [[ "$(val root)" != 1 ]]; then
  [[ "$(val sudo)" == 1 ]] || die "$XT_SSH_USER can't use sudo without a password. Log in as root instead."
  SUDO="sudo"
fi

if [[ "$(val running)" == active || "$(val running)" == activating ]]; then
  warn "An install is already running on this server: following it."
else
  if [[ "$(val installed)" == 1 ]]; then
    domain_now="$(remote "$SUDO sed -n 's/^DOMAIN=//p' /etc/xrpl-tools/install.conf")"
    title "XRPL TOOLS is already installed here ($domain_now)"
    say "  Running the installer again repairs it and keeps all data and settings."
    yes_no again "Repair the install of $domain_now?" y
    [[ "$again" == yes ]] || die "Stopped. Nothing changed."
    args=(--yes)
  else
    title "Your domain"
    say "  The address of your site, for example tools.example.com. It must point to this server."
    ask XT_DOMAIN "Domain"
    XT_DOMAIN="$(lower "$XT_DOMAIN")"
    XT_DOMAIN="${XT_DOMAIN#http://}"; XT_DOMAIN="${XT_DOMAIN#https://}"; XT_DOMAIN="${XT_DOMAIN%%/*}"
    [[ "$XT_DOMAIN" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ || "$XT_DOMAIN" == localhost ]] || die "That is not a domain: $XT_DOMAIN"
    say "  For the HTTPS certificate (Let's Encrypt sends expiry notices there, nothing else)."
    ask XT_EMAIL "E-mail address"
    [[ "$XT_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || die "That is not an e-mail address."

    # DNS: the domain must point to the server, or the certificate can't be issued.
    # A name that doesn't resolve yet is normal here (getent exits 2): never let that end the script.
    resolve() { { if [[ "$OS" == Darwin ]]; then dscacheutil -q host -a name "$1" 2>/dev/null | awk '/^ip_address:/ {print $2; exit}'; else getent ahostsv4 "$1" 2>/dev/null | awk 'NR==1 {print $1}'; fi; } || true; }
    if [[ "$XT_HOST" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then server_ip="$XT_HOST"; else server_ip="$(resolve "$XT_HOST")"; fi
    while :; do
      got="$(resolve "$XT_DOMAIN")"
      [[ -n "$got" && "$got" == "$server_ip" ]] && { ok "$XT_DOMAIN points to this server ($server_ip)"; break; }
      title "Point $XT_DOMAIN to your server"
      say "  At your domain provider, create this DNS record (no proxy):"
      say "      Type ${B}A${N}   Name ${B}$XT_DOMAIN${N} (some panels want only the first part)   Value ${B}$server_ip${N}"
      [[ -n "$got" ]] && say "  ${D}Now it points to $got.$N"
      say "  Checking again every 15 seconds. Press Enter to check now, or type s and Enter to go on anyway."
      ans=""; IFS= read -r -t 15 ans <&3 || true
      [[ "$ans" == s || "$ans" == S ]] && { warn "Going on without the DNS check; the certificate step will fail if the domain is wrong."; break; }
    done
    checkin_question
    args=(--domain "$XT_DOMAIN" --email "$XT_EMAIL" --yes)
    [[ "$XT_CHECKIN" == yes ]] || args+=(--no-checkin)
    # Exactly this release (install.sh alone takes its built-in default, for a release candidate the final tag).
    # A repair passes no version, so it never downgrades a newer install.
    [[ -n "${XT_INSTALL_SH:-}" ]] || args+=(--version "$XT_VERSION")
  fi

  title "Installing on $XT_HOST"
  say "  This takes 5 to 10 minutes. If the connection drops, the install goes on; run this again to follow it."
  remote "cat > /tmp/xrpl-tools-install.sh" < "$INSTALL_SH" || die "Could not copy the installer to the server."
  [[ "$(remote "sha256sum /tmp/xrpl-tools-install.sh | cut -d' ' -f1")" == "$INSTALL_SUM" ]] || die "The installer arrived damaged on the server. Run this again."
  # shellcheck disable=SC2086
  quoted="$(printf '%q ' "${args[@]}" ${XT_INSTALL_ARGS:-})"
  remote "$SUDO rm -f $LOG_REMOTE $PROGRESS_REMOTE; $SUDO systemd-run --unit=$UNIT --collect --quiet -p StandardOutput=file:$LOG_REMOTE -p StandardError=file:$LOG_REMOTE bash /tmp/xrpl-tools-install.sh $quoted --progress-file $PROGRESS_REMOTE" \
    || die "Could not start the install on the server."
fi

# Follow the log until the install ends. A lost connection is retried; the install itself goes on.
LC_ALL=C
off=1; fails=0
while :; do
  if chunk="$(remote "$SUDO tail -c +$off $LOG_REMOTE 2>/dev/null; echo x")"; then
    chunk="${chunk%x}"; printf '%s' "$chunk" | sed 's/^/  /'; off=$((off + ${#chunk})); fails=0
  else
    fails=$((fails + 1)); (( fails > 40 )) && die "The connection to the server is lost. The install may still be running: run this again to follow it."
    warn "Connection lost, trying again…"; sleep 5; continue
  fi
  state="$(remote "systemctl is-active $UNIT 2>/dev/null || true")" || state="active"
  [[ "$state" == active || "$state" == activating ]] || break
  sleep 2
done
chunk="$(remote "$SUDO tail -c +$off $LOG_REMOTE 2>/dev/null; echo x")" && printf '%s' "${chunk%x}" | sed 's/^/  /'
last="$(remote "$SUDO tail -n 1 $PROGRESS_REMOTE 2>/dev/null")" || last=""
remote "$SUDO rm -f /tmp/xrpl-tools-install.sh $PROGRESS_REMOTE" >/dev/null 2>&1 || true
[[ "$(json_field event "$last")" == done ]] || die "The install stopped: $(json_message "$last") Fix the cause and run this again: it is safe to repeat. Full log on the server: $LOG_REMOTE"
finish "$(json_field url "$last")" "$(json_field setup_code "$last")" "$(json_field admin_exists "$last")" false
say "  Manage it on the server: ssh $XT_SSH_USER@$XT_HOST, then ${B}xrpl-tools status${N} (doctor, backup, update)."
