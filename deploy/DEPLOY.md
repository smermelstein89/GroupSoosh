# Deploying GroupSoosh on Proxmox (Milestone 1)

This takes about 20 minutes. You end up with GroupSoosh running in its own container, reachable from any phone at a `trycloudflare.com` address.

## 1. Create the container

| Setting | Value |
| --- | --- |
| Template | Debian 13 standard (Debian 12 also works) |
| Hostname | `groupsoosh` |
| Unprivileged | Yes |
| Features | **nesting = on** (needed by systemd sandboxing) |
| Cores | 1 |
| Memory | 1024 MB (the app uses about 100 MB; the rest is headroom for `npm` installs) |
| Swap | 512 MB |
| Disk | 8 GB |
| Network | `vmbr0`, DHCP (or a static IP if you prefer) |
| Start at boot | Yes |
| Firewall | No inbound ports needed; the tunnel connects outward |

Or from the Proxmox host shell. Check the exact template name first with `pveam update && pveam available | grep debian`, and use a free container ID in place of 120:

```bash
pveam download local debian-13-standard_<version>_amd64.tar.zst
pct create 120 local:vztmpl/debian-13-standard_<version>_amd64.tar.zst \
  --hostname groupsoosh --unprivileged 1 --features nesting=1 \
  --cores 1 --memory 1024 --swap 512 --rootfs local-lvm:8 \
  --net0 name=eth0,bridge=vmbr0,ip=dhcp --onboot 1 --start 1
```

Add the container to your Proxmox backup job. The database lives inside it at `/var/lib/groupsoosh/`.

## 2. Bootstrap the container

Open the container's console in Proxmox (or run `pct enter 120` on the host) and log in as root.

The repo is private, so copy `deploy/bootstrap.sh` over by hand. Open it on GitHub, click **Raw**, copy everything, then:

```bash
nano /root/bootstrap.sh      # paste (Ctrl+Shift+V in the web console), then Ctrl+O, Enter, Ctrl+X
bash /root/bootstrap.sh
```

It installs Node.js 24, cloudflared, git and build tools, turns on automatic security updates, creates the `groupsoosh` user, and ends by printing a **deploy key**.

## 3. Add the deploy key to GitHub

In your repo, go to **Settings → Deploy keys → Add deploy key**. Paste the key the script printed and leave **Allow write access unchecked**. The server can then read this one repo and nothing else.

## 4. Clone and install

In the container, as root (replace `<you>` with your GitHub username):

```bash
runuser -u groupsoosh -- env HOME=/home/groupsoosh \
  git clone git@github.com:<you>/groupsoosh.git /opt/groupsoosh
bash /opt/groupsoosh/deploy/install.sh
```

`install.sh` writes `/etc/groupsoosh/env`, installs dependencies, runs the tests, starts both services, and prints the tunnel address with a QR code.

## 5. Check Milestone 1 is done

- [ ] Scan the QR code with your phone **on cellular, Wi-Fi off**. The page shows **Server OK · database schema v1**.
- [ ] The address starts with `https://` and the browser shows it as secure.
- [ ] Reboot the container (`reboot`). Both services come back on their own: run `/opt/groupsoosh/deploy/tunnel-url.sh` and open the **new** address.
- [ ] Push any small change (e.g. edit the tagline), run `deploy/deploy.sh`, and see the change on your phone at the **same** address.

## Everyday commands (as root in the container)

| Task | Command |
| --- | --- |
| Deploy the latest `main` | `/opt/groupsoosh/deploy/deploy.sh` |
| Show the current tunnel address and QR | `/opt/groupsoosh/deploy/tunnel-url.sh` |
| App status | `systemctl status groupsoosh` |
| App logs (live) | `journalctl -u groupsoosh -f` |
| Restart the app (address unchanged) | `systemctl restart groupsoosh` |
| New tunnel address | `systemctl restart cloudflared-quick` |
| Look inside the database | `sqlite3 /var/lib/groupsoosh/groupsoosh.db` |

## How the pieces fit

| Thing | Where |
| --- | --- |
| Code | `/opt/groupsoosh` (owned by `groupsoosh`; updated only by `deploy.sh`) |
| Settings | `/etc/groupsoosh/env` (never overwritten by scripts) |
| Database | `/var/lib/groupsoosh/groupsoosh.db` (the only place the running app can write) |
| App service | `groupsoosh.service`, listening on `127.0.0.1:3000` only |
| Tunnel service | `cloudflared-quick.service`, forwarding the public address to port 3000 |

## Good to know

- **The tunnel address changes whenever the tunnel restarts**: after a reboot, a crash, or `systemctl restart cloudflared-quick`. Deploying never restarts the tunnel. Moving to your own domain (Milestone 7) ends this.
- **Deploys are safe to retry.** If tests fail, the old version keeps running, and the script prints the exact rollback command.
- **Rolling back past a database migration** doesn't work by code alone: older code refuses to start on a newer database, which protects your data. You restore a backup instead. Backup and restore scripts come in M7.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `groupsoosh.service` fails with `226/NAMESPACE` | Turn on nesting: Proxmox → container → Options → Features → Nesting, then restart the container |
| `git clone` says `Permission denied (publickey)` | The deploy key isn't on the repo yet, or was added to your account instead of the repo |
| `npm ci` errors about `better-sqlite3` building | Re-run `bootstrap.sh` (it installs the build tools), then `install.sh` |
| New address shows a Cloudflare error page | Wait a minute: new Quick Tunnel addresses take a moment to go live |
| Health check failed | `journalctl -u groupsoosh -n 50` shows why |

## Home network address and admin page

The app can also be reached on the home network through Caddy, and has an
admin page there to switch the public tunnel on and off.

On the container, `/etc/groupsoosh/env`:

```
HOST=0.0.0.0                                   # Caddy connects over the network
TRUST_PROXY=loopback, 192.168.38.199           # cloudflared and Caddy
HOME_URL=https://groupsoosh.home.smmtech.win   # shown on Share and Admin
ADMIN_PEERS=192.168.38.199                     # only Caddy may open /admin
```

- `/etc/nftables.conf` lets port 3000 accept only localhost and Caddy.
- `polkitd` plus `deploy/50-groupsoosh-tunnel.rules` (installed by `deploy.sh`)
  let the app start, stop and restart `cloudflared-quick.service` only.
- cloudflared's metrics are pinned to `127.0.0.1:20241`; the app reads the
  current public address from `/quicktunnel` there.
- Requests through the tunnel come from 127.0.0.1, so `/admin` is a 404 on
  the public address. Never put 127.0.0.1 in `ADMIN_PEERS`.
- Caddy asks for a password on `/admin*` and `/api/admin*`. Set or change it
  on the Caddy container with `/root/groupsoosh-admin-password.sh`.

## Host passcode and rate limits

- On the public address, creating an outing needs the host passcode. Set it on
  the admin page (home network). Until it's set, creating is closed there;
  on the home network it always works. Guests only ever need the room code.
- Rate limits are on by default (`RATE_LIMITS=off` turns them off; don't).
  Limited: room-code guesses (8 wrong per 15 min per IP), wrong passcodes
  (5 per 15 min), bad host/rejoin links (8 per 15 min), new outings (4 per
  hour), joins, submits (15 per minute per person) and menu edits.
- `OPEN_CREATE=true` lets anyone create outings without the passcode. It's for
  tests only; never set it on the server.
