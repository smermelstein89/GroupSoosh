# Shared helpers for install.sh and deploy.sh. Not meant to be run directly.

APP_USER=groupsoosh
APP_HOME=/home/$APP_USER
APP_DIR=/opt/groupsoosh
ENV_FILE=/etc/groupsoosh/env

require_root() {
  if [ "$(id -u)" -ne 0 ]; then
    echo "Run this as root." >&2
    exit 1
  fi
}

# Run a command as the app user, with the app user's HOME (for npm cache and SSH key).
as_app() {
  runuser -u "$APP_USER" -- env HOME="$APP_HOME" "$@"
}

app_port() {
  local port
  port=$(grep -E '^PORT=' "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '[:space:]')
  echo "${port:-3000}"
}

install_deps() {
  echo "==> Installing dependencies"
  cd "$APP_DIR"
  if [ -f package-lock.json ]; then
    as_app npm ci --omit=dev --no-audit --no-fund
  else
    echo "    WARNING: no package-lock.json in the repo. Commit yours for repeatable installs."
    as_app npm install --omit=dev --no-audit --no-fund --no-save --no-package-lock
  fi
}

run_tests() {
  echo "==> Running tests"
  cd "$APP_DIR"
  as_app npm test
}

install_units() {
  install -m 0644 "$APP_DIR/deploy/groupsoosh.service" /etc/systemd/system/groupsoosh.service
  install -m 0644 "$APP_DIR/deploy/cloudflared-quick.service" /etc/systemd/system/cloudflared-quick.service
  # Admin page: the app may start/stop/restart the tunnel unit (needs polkitd).
  if [ -d /etc/polkit-1/rules.d ]; then
    install -m 0644 "$APP_DIR/deploy/50-groupsoosh-tunnel.rules" /etc/polkit-1/rules.d/50-groupsoosh-tunnel.rules
  else
    echo "    NOTE: polkitd not installed; the admin page can't switch the tunnel (apt-get install polkitd)."
  fi
  systemctl daemon-reload
}

wait_for_health() {
  local url="http://127.0.0.1:$(app_port)/health"
  for _ in $(seq 1 30); do
    if curl -fsS "$url" >/dev/null 2>&1; then
      echo "==> Health check OK: $(curl -fsS "$url")"
      return 0
    fi
    sleep 0.5
  done
  echo "==> Health check FAILED at $url. Last log lines:" >&2
  journalctl -u groupsoosh -n 40 --no-pager >&2
  return 1
}
