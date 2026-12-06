#!/usr/bin/env bash
# First-time install, run as root after the repo is cloned into /opt/groupsoosh.
# Safe to re-run: it never overwrites /etc/groupsoosh/env or the database.

set -euo pipefail
source "$(dirname "$(readlink -f "$0")")/lib.sh"

main() {
  require_root

  if [ ! -f "$APP_DIR/package.json" ]; then
    echo "No app found in $APP_DIR. Clone the repo there first (see deploy/DEPLOY.md)." >&2
    exit 1
  fi

  echo "==> Writing $ENV_FILE (only if missing)"
  if [ ! -f "$ENV_FILE" ]; then
    cat > "$ENV_FILE" <<'EOF'
NODE_ENV=production
PORT=3000
HOST=127.0.0.1
DB_PATH=/var/lib/groupsoosh/groupsoosh.db
# Leave BASE_URL unset while on a Quick Tunnel. Set it when you move to your own domain:
# BASE_URL=https://groupsoosh.example.com
EOF
    chown root:"$APP_USER" "$ENV_FILE"
    chmod 0640 "$ENV_FILE"
  fi

  install_deps
  run_tests

  echo "==> Installing and starting services"
  install_units
  systemctl enable --now groupsoosh.service
  wait_for_health
  systemctl enable --now cloudflared-quick.service

  "$APP_DIR/deploy/tunnel-url.sh"
}

main "$@"
