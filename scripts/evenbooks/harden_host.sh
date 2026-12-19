#!/usr/bin/env bash
# Harden a fresh Ubuntu 22.04+/Debian 12+ VPS for Evenbooks. Run as root; safe to run again.
#
#   sudo bash harden_host.sh --user deploy --pubkey-file /root/owner.pub [--ssh-port 22] [--swap 2G]
#                            [--install-docker] [--disable-root-login] [--skip-packages] [--dry-run]
#
# Does, in this order (each step checks first, so a re-run changes nothing):
#   1. packages: ufw fail2ban unattended-upgrades age rclone git python3 (and Docker with --install-docker)
#   2. a non-root sudo user (passwordless sudo: it has no password) with your public key in authorized_keys
#   3. VERIFIES the key is installed with correct permissions, and only then switches SSH to key-only
#      (PasswordAuthentication no). The new sshd config is checked with `sshd -t` before the reload and removed again
#      if the check fails. Root login by key stays allowed unless you pass --disable-root-login, so a mistake in the
#      new user cannot lock you out; test `ssh <user>@host` from a second terminal first, then re-run with the flag.
#   4. firewall: deny all inbound, allow outbound, allow only SSH (rate limited). Docker publishes ports by writing its
#      own iptables rules, which ufw does not filter. That is safe here because docker-compose.tunnel.yml publishes
#      no port at all; do not add `ports:` to any service.
#   5. unattended security upgrades (reboots at 04:30 only when a kernel update needs it), fail2ban for sshd,
#      a swap file, and json-file log rotation as Docker's default.
#
# --dry-run prints what it would change and writes nothing. --skip-packages and --skip-system exist for testing in
# a container (no apt, no firewall, no systemd, no swap).
set -euo pipefail

USER_NAME="" PUBKEY="" PUBKEY_FILE="" SSH_PORT=22 SWAP_SIZE=2G
INSTALL_DOCKER=0 DISABLE_ROOT=0 SKIP_PACKAGES=0 SKIP_SYSTEM=0 DRY=0

die() { echo "ERROR: $*" >&2; exit 1; }
say() { echo "==> $*"; }
run() { if [ "$DRY" = 1 ]; then echo "[dry-run] $*"; else "$@"; fi; }

while [ $# -gt 0 ]; do
  case "$1" in
    --user) USER_NAME="$2"; shift 2 ;;
    --pubkey) PUBKEY="$2"; shift 2 ;;
    --pubkey-file) PUBKEY_FILE="$2"; shift 2 ;;
    --ssh-port) SSH_PORT="$2"; shift 2 ;;
    --swap) SWAP_SIZE="$2"; shift 2 ;;
    --install-docker) INSTALL_DOCKER=1; shift ;;
    --disable-root-login) DISABLE_ROOT=1; shift ;;
    --skip-packages) SKIP_PACKAGES=1; shift ;;
    --skip-system) SKIP_SYSTEM=1; shift ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) sed -n 2,26p "$0"; exit 0 ;;
    *) die "unknown option $1" ;;
  esac
done

[ "$(id -u)" = 0 ] || die "run as root (sudo)"
[[ "$USER_NAME" =~ ^[a-z_][a-z0-9_-]{0,30}$ ]] || die "--user NAME is required (lowercase letters, digits, - _)"
[ "$USER_NAME" != root ] || die "--user must not be root"
[[ "$SSH_PORT" =~ ^[0-9]+$ ]] || die "--ssh-port must be a number"
if [ -n "$PUBKEY_FILE" ]; then [ -r "$PUBKEY_FILE" ] || die "cannot read $PUBKEY_FILE"; PUBKEY="$(head -n1 "$PUBKEY_FILE")"; fi
[ -n "$PUBKEY" ] || die "give your SSH PUBLIC key with --pubkey-file FILE or --pubkey 'ssh-ed25519 AAAA...'"
case "$PUBKEY" in ssh-ed25519\ *|ssh-rsa\ *|ecdsa-sha2-*\ *|sk-ssh-ed25519@openssh.com\ *) ;; *) die "that does not look like a public key (a private key must never be pasted here)" ;; esac
# Validate the key with ssh-keygen when available.
if command -v ssh-keygen >/dev/null 2>&1; then
  tmpk="$(mktemp)"; printf '%s\n' "$PUBKEY" > "$tmpk"
  ssh-keygen -l -f "$tmpk" >/dev/null 2>&1 || { rm -f "$tmpk"; die "ssh-keygen rejects that public key"; }
  rm -f "$tmpk"
fi
KEY_BLOB="$(printf '%s' "$PUBKEY" | awk '{print $2}')"

# ---------------------------------------------------------------- 1. packages
if [ "$SKIP_PACKAGES" = 0 ]; then
  say "packages"
  export DEBIAN_FRONTEND=noninteractive
  run apt-get update -qq
  run apt-get install -y -qq ufw fail2ban unattended-upgrades age rclone git python3 ca-certificates curl openssh-server sudo
  if [ "$INSTALL_DOCKER" = 1 ] && ! command -v docker >/dev/null 2>&1; then
    say "installing Docker Engine (get.docker.com convenience script)"
    run sh -c 'curl -fsSL https://get.docker.com | sh'
  fi
fi

# ---------------------------------------------------------------- 2. user and key
if ! id "$USER_NAME" >/dev/null 2>&1; then
  say "creating user $USER_NAME"
  run adduser --disabled-password --gecos "" "$USER_NAME"
else
  say "user $USER_NAME exists"
fi
for g in sudo docker; do
  if getent group "$g" >/dev/null 2>&1 && ! id -nG "$USER_NAME" 2>/dev/null | tr ' ' '\n' | grep -qx "$g"; then
    run usermod -aG "$g" "$USER_NAME"
  fi
done
SUDOERS=/etc/sudoers.d/90-evenbooks-$USER_NAME
if [ ! -f "$SUDOERS" ]; then
  say "passwordless sudo for $USER_NAME (the account has no password; SSH key is the credential)"
  if [ "$DRY" = 0 ]; then
    printf '%s ALL=(ALL) NOPASSWD:ALL\n' "$USER_NAME" > "$SUDOERS.tmp"
    chmod 440 "$SUDOERS.tmp"
    visudo -cf "$SUDOERS.tmp" >/dev/null || { rm -f "$SUDOERS.tmp"; die "sudoers check failed"; }
    mv "$SUDOERS.tmp" "$SUDOERS"
  fi
fi
HOME_DIR="$(getent passwd "$USER_NAME" | cut -d: -f6 || true)"; HOME_DIR="${HOME_DIR:-/home/$USER_NAME}"
AK="$HOME_DIR/.ssh/authorized_keys"
if [ "$DRY" = 0 ]; then
  install -d -m 700 -o "$USER_NAME" -g "$USER_NAME" "$HOME_DIR/.ssh"
  touch "$AK"
  grep -qF "$KEY_BLOB" "$AK" || { printf '%s\n' "$PUBKEY" >> "$AK"; say "added your key to $AK"; }
  chown "$USER_NAME:$USER_NAME" "$AK"; chmod 600 "$AK"
fi

# ---------------------------------------------------------------- 3. verify key, then SSH key-only
if [ "$DRY" = 0 ]; then
  grep -qF "$KEY_BLOB" "$AK" || die "your key is not in $AK; NOT touching sshd"
  [ "$(stat -c %a "$AK")" = 600 ] && [ "$(stat -c %U "$AK")" = "$USER_NAME" ] || die "$AK has the wrong owner/mode; NOT touching sshd"
  [ "$(stat -c %a "$HOME_DIR/.ssh")" = 700 ] || die "$HOME_DIR/.ssh must be mode 700; NOT touching sshd"
  # Home must not be group/world writable or sshd's StrictModes ignores the key.
  [ -z "$(find "$HOME_DIR" -maxdepth 0 -perm /022)" ] || die "$HOME_DIR is group/world writable; sshd would ignore the key. NOT touching sshd"
fi
say "SSH: key-only"
SSHD_DIR=/etc/ssh/sshd_config.d
DROPIN="$SSHD_DIR/10-evenbooks.conf"
ROOT_LOGIN=prohibit-password; [ "$DISABLE_ROOT" = 1 ] && ROOT_LOGIN=no
WANT="# Managed by harden_host.sh
Port $SSH_PORT
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
PermitRootLogin $ROOT_LOGIN
PermitEmptyPasswords no
X11Forwarding no
MaxAuthTries 4"
if [ "$DRY" = 1 ]; then
  echo "[dry-run] would write $DROPIN:"; printf '%s\n' "$WANT" | sed 's/^/    /'
else
  mkdir -p "$SSHD_DIR"
  # The main config must include the drop-in directory, first value wins, and our file sorts first (10-).
  grep -Eqi '^\s*Include\s+/etc/ssh/sshd_config\.d/\*\.conf' /etc/ssh/sshd_config || \
    sed -i '1i Include /etc/ssh/sshd_config.d/*.conf' /etc/ssh/sshd_config
  if [ ! -f "$DROPIN" ] || [ "$(cat "$DROPIN")" != "$WANT" ]; then
    [ -f "$DROPIN" ] && cp -p "$DROPIN" "$DROPIN.bak"
    printf '%s\n' "$WANT" > "$DROPIN"
    mkdir -p /run/sshd
    if ! sshd -t; then
      echo "sshd -t rejected the new config; restoring the previous one" >&2
      if [ -f "$DROPIN.bak" ]; then mv "$DROPIN.bak" "$DROPIN"; else rm -f "$DROPIN"; fi
      die "sshd config invalid; nothing was reloaded"
    fi
    if [ "$SKIP_SYSTEM" = 0 ]; then
      # Ubuntu 24.04 starts sshd from ssh.socket, which listens on port 22 and ignores `Port` in sshd_config.
      # For another port, switch to the plain service. Open the new port first so the session survives.
      if [ "$SSH_PORT" != 22 ] && systemctl is-enabled ssh.socket >/dev/null 2>&1; then
        ufw allow "${SSH_PORT}/tcp" >/dev/null 2>&1 || true
        systemctl disable --now ssh.socket && systemctl enable --now ssh
      fi
      # `reload` fails when ssh.service is idle behind ssh.socket, which would stop this script before the firewall.
      systemctl reload-or-restart ssh 2>/dev/null || systemctl reload-or-restart sshd
    fi
    [ "$SKIP_SYSTEM" = 0 ] && say "sshd reloaded. KEEP THIS SESSION OPEN and test a new one: ssh ${USER_NAME}@<host>"
  fi
  EFFECTIVE="$(sshd -T 2>/dev/null | grep -E '^(passwordauthentication|permitrootlogin) ' | tr '\n' ' ')"
  echo "    effective: $EFFECTIVE"
  case "$EFFECTIVE" in *"passwordauthentication no"*) ;; *) die "sshd still allows passwords (another config wins); check sshd -T" ;; esac
fi

[ "$SKIP_SYSTEM" = 1 ] && { say "skipping firewall, upgrades, fail2ban, swap (--skip-system)"; exit 0; }

# ---------------------------------------------------------------- 4. firewall
say "firewall: deny inbound, allow SSH only"
run ufw --force default deny incoming
run ufw --force default allow outgoing
run ufw limit "${SSH_PORT}/tcp"
ufw status 2>/dev/null | grep -q "Status: active" || run ufw --force enable

# ---------------------------------------------------------------- 5. upgrades, fail2ban, swap, docker logs
say "unattended upgrades"
if [ "$DRY" = 0 ]; then
  printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\nAPT::Periodic::AutocleanInterval "7";\n' > /etc/apt/apt.conf.d/20auto-upgrades
  printf 'Unattended-Upgrade::Automatic-Reboot "true";\nUnattended-Upgrade::Automatic-Reboot-Time "04:30";\nUnattended-Upgrade::Remove-Unused-Dependencies "true";\n' > /etc/apt/apt.conf.d/52evenbooks-unattended
  systemctl enable --now unattended-upgrades >/dev/null 2>&1 || true
fi

say "fail2ban (sshd)"
if [ "$DRY" = 0 ]; then
  mkdir -p /etc/fail2ban/jail.d
  cat > /etc/fail2ban/jail.d/evenbooks.local <<F2B
[sshd]
enabled = true
port = $SSH_PORT
backend = systemd
maxretry = 5
findtime = 10m
bantime = 1h
F2B
  systemctl enable --now fail2ban >/dev/null 2>&1 && systemctl restart fail2ban || true
fi

say "swap ($SWAP_SIZE)"
if [ -z "$(swapon --show --noheadings 2>/dev/null)" ] && [ ! -f /swapfile ]; then
  run fallocate -l "$SWAP_SIZE" /swapfile
  run chmod 600 /swapfile
  run mkswap /swapfile >/dev/null
  run swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || { [ "$DRY" = 1 ] || echo '/swapfile none swap sw 0 0' >> /etc/fstab; }
fi
[ "$DRY" = 1 ] || printf 'vm.swappiness=10\n' > /etc/sysctl.d/90-evenbooks.conf
run sysctl -q -p /etc/sysctl.d/90-evenbooks.conf 2>/dev/null || true

if command -v docker >/dev/null 2>&1 && [ "$DRY" = 0 ]; then
  say "docker default log rotation"
  python3 - <<'PY'
import json, os, subprocess
p = "/etc/docker/daemon.json"
cfg = json.load(open(p)) if os.path.exists(p) else {}
want = {"log-driver": "json-file", "log-opts": {"max-size": "10m", "max-file": "3"}}
if any(cfg.get(k) != v for k, v in want.items()):
    cfg.update(want)
    os.makedirs("/etc/docker", exist_ok=True)
    json.dump(cfg, open(p, "w"), indent=2)
    subprocess.run(["systemctl", "restart", "docker"], check=False)
    print("    daemon.json updated, docker restarted")
PY
fi
say "done. ufw status:"; ufw status verbose 2>/dev/null | sed 's/^/    /' || true
