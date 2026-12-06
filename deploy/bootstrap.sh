#!/usr/bin/env bash
# GroupSoosh container bootstrap.
# Run once, as root, inside a fresh Debian 12 or 13 LXC container.
# Safe to re-run: every step checks whether it is already done.
#
# Installs: Node.js 24 LTS, cloudflared, git, build tools, qrencode, sqlite3,
# automatic security updates. Creates the 'groupsoosh' user, /opt/groupsoosh,
# and a read-only GitHub deploy key.

set -euo pipefail

APP_USER=groupsoosh
APP_HOME=/home/$APP_USER
APP_DIR=/opt/groupsoosh

main() {
  if [ "$(id -u)" -ne 0 ]; then
    echo "Run this as root." >&2
    exit 1
  fi

  export DEBIAN_FRONTEND=noninteractive

  echo "==> Updating the system"
  apt-get update
  apt-get -y upgrade
  apt-get -y install ca-certificates curl gnupg git openssh-client \
    build-essential python3 sqlite3 qrencode unattended-upgrades polkitd

  echo "==> Turning on automatic security updates"
  cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF

  echo "==> Installing Node.js 24 LTS"
  if ! node --version 2>/dev/null | grep -q '^v24\.'; then
    curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/nodesource_setup.sh
    bash /tmp/nodesource_setup.sh
    apt-get -y install nodejs
  fi
  echo "    node $(node --version), npm $(npm --version)"

  echo "==> Installing cloudflared"
  if ! command -v cloudflared >/dev/null 2>&1; then
    mkdir -p --mode=0755 /usr/share/keyrings
    curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg
    echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' \
      > /etc/apt/sources.list.d/cloudflared.list
    apt-get update
    apt-get -y install cloudflared
  fi
  echo "    $(cloudflared --version | head -1)"

  echo "==> Creating the app user and folders"
  if ! id "$APP_USER" >/dev/null 2>&1; then
    useradd --system --create-home --home-dir "$APP_HOME" --shell /bin/bash "$APP_USER"
  fi
  install -d -o "$APP_USER" -g "$APP_USER" -m 0755 "$APP_DIR"
  install -d -o root -g root -m 0755 /etc/groupsoosh

  echo "==> Creating the GitHub deploy key"
  local key="$APP_HOME/.ssh/id_ed25519"
  if [ ! -f "$key" ]; then
    install -d -o "$APP_USER" -g "$APP_USER" -m 0700 "$APP_HOME/.ssh"
    runuser -u "$APP_USER" -- ssh-keygen -t ed25519 -N '' -q \
      -C "groupsoosh-deploy@$(hostname)" -f "$key"
    ssh-keyscan -t ed25519 github.com 2>/dev/null >> "$APP_HOME/.ssh/known_hosts"
    chown "$APP_USER:$APP_USER" "$APP_HOME/.ssh/known_hosts"
  fi

  cat <<EOF

============================================================
 Bootstrap done. Next:

 1. Add this key to GitHub as a READ-ONLY deploy key:
    your repo -> Settings -> Deploy keys -> Add deploy key
    (leave "Allow write access" unchecked)

$(cat "$key.pub")

 2. Then run, replacing <you> with your GitHub username:

    runuser -u $APP_USER -- env HOME=$APP_HOME \\
      git clone git@github.com:<you>/groupsoosh.git $APP_DIR
    bash $APP_DIR/deploy/install.sh
============================================================
EOF
}

main "$@"
