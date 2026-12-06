#!/usr/bin/env bash
# Update GroupSoosh to the latest commit on GitHub, then restart it.
# Run as root:  /opt/groupsoosh/deploy/deploy.sh [branch]   (default: main)
#
# Order: fetch -> fast-forward -> install deps -> run tests -> restart -> health check.
# If tests fail, the running app is NOT restarted and keeps serving the old version.
# The tunnel is never restarted, so the trycloudflare.com URL stays the same.

set -Eeuo pipefail
source "$(dirname "$(readlink -f "$0")")/lib.sh"

# Everything is inside main() so bash reads the whole script before running it.
# (git pull may replace this very file mid-run.)
main() {
  require_root
  local branch="${1:-main}"
  cd "$APP_DIR"

  local before after
  before=$(as_app git rev-parse --short HEAD)

  echo "==> Fetching $branch"
  as_app git fetch --quiet origin "$branch"
  as_app git merge --ff-only --quiet "origin/$branch"
  after=$(as_app git rev-parse --short HEAD)

  if [ "$before" = "$after" ] && [ "${FORCE:-0}" != "1" ]; then
    echo "Already at $after. Nothing to deploy. (FORCE=1 to redeploy anyway.)"
    exit 0
  fi
  echo "    $before -> $after"
  as_app git log --oneline "$before..$after" || true

  trap 'echo; echo "Deploy stopped. The code on disk is at $after; the service may still run $before."; echo "To roll back: runuser -u $APP_USER -- git -C $APP_DIR reset --hard $before && FORCE=1 $APP_DIR/deploy/deploy.sh"' ERR

  install_deps
  run_tests

  echo "==> Restarting"
  install_units
  systemctl restart groupsoosh.service
  wait_for_health

  trap - ERR
  echo "==> Deployed $after"
}

main "$@"
