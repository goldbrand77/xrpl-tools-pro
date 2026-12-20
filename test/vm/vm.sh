#!/usr/bin/env bash
# Throwaway Ubuntu VMs for installer tests (IN-003). Needs: qemu-system-x86_64, qemu-img, genisoimage, KVM.
#
#   test/vm/vm.sh fetch noble|jammy                           download the cloud image (checked against SHA256SUMS)
#   test/vm/vm.sh up NAME noble|jammy [SSH_PORT HTTP_PORT]   start a fresh VM (cloud image + overlay)
#   test/vm/vm.sh ssh NAME [command…]                         run a command as root
#   test/vm/vm.sh push NAME                                   copy this checkout to /root/src
#   test/vm/vm.sh reboot NAME                                 reboot and wait for SSH
#   test/vm/vm.sh down NAME                                   stop and delete the VM
#
# Images: .dev/vm/<release>.img (official Ubuntu cloud images, SHA-256 checked when downloaded).
# Ports are bound to 127.0.0.1 only. HTTP port forwards to the VM's port 80.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
VMDIR="$ROOT/.dev/vm"
KEY="$VMDIR/id_ed25519"
cmd="${1:-}"; name="${2:-}"
[[ -n "$cmd" && -n "$name" ]] || { sed -n '2,11p' "$0"; exit 1; }

if [[ "$cmd" == fetch ]]; then
  rel="$name"; [[ "$rel" == noble || "$rel" == jammy ]] || { echo "fetch noble|jammy" >&2; exit 1; }
  mkdir -p "$VMDIR"
  [[ -f "$VMDIR/$rel.img" ]] && { echo "$VMDIR/$rel.img present"; exit 0; }
  url="https://cloud-images.ubuntu.com/$rel/current"; file="$rel-server-cloudimg-amd64.img"
  curl -fsSL "$url/SHA256SUMS" -o "$VMDIR/$rel.SHA256SUMS"
  curl -fsSL "$url/$file" -o "$VMDIR/$rel.img.part"
  want="$(awk -v f="*$file" '$2 == f || $2 == substr(f, 2) {print $1}' "$VMDIR/$rel.SHA256SUMS")"
  got="$(sha256sum "$VMDIR/$rel.img.part" | cut -d' ' -f1)"
  [[ -n "$want" && "$want" == "$got" ]] || { rm -f "$VMDIR/$rel.img.part"; echo "checksum mismatch for $file" >&2; exit 1; }
  mv "$VMDIR/$rel.img.part" "$VMDIR/$rel.img"; echo "$VMDIR/$rel.img (sha256 ok)"; exit 0
fi
D="$VMDIR/$name"

[[ -f "$KEY" ]] || ssh-keygen -q -t ed25519 -N "" -C xrpl-tools-vm -f "$KEY"
SSH_OPTS=(-i "$KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=5)
port() { cat "$D/ssh_port"; }
vssh() { ssh "${SSH_OPTS[@]}" -p "$(port)" ubuntu@127.0.0.1 "$@"; }
wait_ssh() {
  for _ in $(seq 1 120); do vssh true 2>/dev/null && return 0; sleep 2; done
  echo "VM $name: no SSH after 240 s (console log: $D/console.log)" >&2; return 1
}

case "$cmd" in
  up)
    rel="${3:-noble}"; sshp="${4:-2222}"; httpp="${5:-18080}"
    [[ -f "$VMDIR/$rel.img" ]] || { echo "missing $VMDIR/$rel.img" >&2; exit 1; }
    [[ -d "$D" ]] && "$0" down "$name" >/dev/null 2>&1 || true
    mkdir -p "$D"; echo "$sshp" > "$D/ssh_port"; echo "$httpp" > "$D/http_port"
    qemu-img create -q -f qcow2 -F qcow2 -b "$VMDIR/$rel.img" "$D/disk.qcow2" 12G
    cat > "$D/user-data" <<EOF
#cloud-config
hostname: $name
users:
  - name: ubuntu
    sudo: ALL=(ALL) NOPASSWD:ALL
    shell: /bin/bash
    ssh_authorized_keys:
      - $(cat "$KEY.pub")
package_update: false
EOF
    printf 'instance-id: %s-%s\nlocal-hostname: %s\n' "$name" "$(date +%s)" "$name" > "$D/meta-data"
    genisoimage -quiet -output "$D/seed.iso" -volid cidata -joliet -rock "$D/user-data" "$D/meta-data"
    qemu-system-x86_64 -enable-kvm -cpu host -m 2048 -smp 2 \
      -drive "file=$D/disk.qcow2,if=virtio" -drive "file=$D/seed.iso,if=virtio,media=cdrom" \
      -nic "user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:$sshp-:22,hostfwd=tcp:127.0.0.1:$httpp-:80" \
      -display none -serial "file:$D/console.log" -daemonize -pidfile "$D/qemu.pid"
    wait_ssh
    vssh 'cloud-init status --wait >/dev/null 2>&1 || true; . /etc/os-release; echo "$PRETTY_NAME up"'
    ;;
  ssh) shift 2; line="$(printf '%q ' "$@")"; vssh "sudo bash -c $(printf '%q' "$line")" ;;
  push)
    tar -C "$ROOT" --exclude=./node_modules --exclude=./desktop/node_modules --exclude=./desktop/dist --exclude=./.git --exclude=./.env --exclude=./.dev --exclude=./coverage -czf - . \
      | vssh 'sudo rm -rf /root/src && sudo mkdir -p /root/src && sudo tar -C /root/src --no-same-owner -xzf -'
    echo "pushed $(cd "$ROOT" && git rev-parse --short HEAD)$(cd "$ROOT" && git diff --quiet || echo '+dirty') to $name:/root/src"
    ;;
  reboot) vssh 'sudo systemctl reboot' || true; sleep 8; wait_ssh; echo "$name back after reboot" ;;
  down)
    [[ -f "$D/qemu.pid" ]] && kill "$(cat "$D/qemu.pid")" 2>/dev/null || true
    sleep 1; rm -rf "$D"; echo "$name removed"
    ;;
  *) sed -n '2,10p' "$0"; exit 1 ;;
esac
