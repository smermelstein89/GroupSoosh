#!/usr/bin/env bash
# Prints the current Quick Tunnel address, plus a QR code to scan with your phone.
# The address changes every time the cloudflared-quick service restarts.

set -euo pipefail

url=""
for _ in $(seq 1 30); do
  url=$(journalctl -u cloudflared-quick -n 300 --no-pager -o cat 2>/dev/null \
    | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -1 || true)
  [ -n "$url" ] && break
  sleep 1
done

if [ -z "$url" ]; then
  echo "No tunnel address found yet. Check: systemctl status cloudflared-quick" >&2
  exit 1
fi

echo
echo "GroupSoosh is reachable at:"
echo "  $url"
echo "(A brand-new address can take up to a minute to start working.)"
echo
if command -v qrencode >/dev/null 2>&1; then
  qrencode -t ansiutf8 "$url"
fi
