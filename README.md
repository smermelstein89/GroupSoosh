# GroupSoosh

**Everyone orders. One combined tab.**

A mobile-first web app for group restaurant orders. Everyone orders from their own phone, and the host gets one combined, restaurant-ready order sheet.

The plan, decisions and project log live in the GroupSoosh MVP Plan & Project Handoff doc.

## Status

- Milestone 0 (skeleton): server, database with the full initial schema, health check, tests.
- Milestone 1 (online): Proxmox container setup, systemd services, Cloudflare Quick Tunnel, deploy script. See [deploy/DEPLOY.md](deploy/DEPLOY.md).
- Milestone 2 (outings and joining): create an outing, room code, host link, Join screen, identity cookies, rejoin links, Share screen with QR.
- Home network and admin: the app is also on the home network through Caddy; `/admin` (home network only, password in Caddy) turns the public tunnel on and off and manages saved restaurants. The Share screen offers both the public and the home links.
- Milestone 3 (menus): paste-in menu import (spreadsheet copy, CSV, or one item per line), saved restaurant menus, menu snapshot into each outing, host menu editor (fix, add, reorder, sold out), Order screen with category tabs and search.
- Security (ahead of M7): creating outings on the public address needs the host passcode (set on /admin; stored as a salted scrypt hash; phones remember it for 30 days; open on the home network). Strict per-IP rate limits on room-code guesses, wrong passcodes, bad links, creating outings, and per-person submits.
- Milestone 4 (ordering): + / − on the Order screen, a private draft kept on the phone, Submit replaces the previous submission in one transaction, My order with an "unsubmitted changes" notice, submitted status on the host dashboard.
- Milestone 5 (host view): the combined sheet on the host dashboard, as Totals (tap a row to see who ordered it) or By person (item column pinned, people scroll sideways), with items nobody ordered hidden unless asked for. Everyone at the table can see the same sheet at `/o/:id/table` (submitted orders only). Polling sends `?since=<version>` and gets 304 when nothing changed: the host every 4 s, everyone else every 15 s. The host can add someone without a phone and order for them, and change anyone's order at `/o/:id/host/order/:participantId`; that person sees "The host changed your order" until they submit again. Migration 003 adds `orders.edited_by_host_at`.
- Milestone 6 (lock, rounds, print): the host locks the round (nobody, the host included, can change an order; a submit gets 409 and the phone shows a Locked banner), unlocks it, or starts the next round, which begins empty. Earlier rounds stay readable on the host dashboard, the Table page (`?round=<number>` on the sheet API) and My order. Late arrivals can join while a round is locked and order once the next one starts. `/o/:id/host/print?round=<number>` prints the By person grid; 30 items fit on one page. No migration: the schema had rounds from the start. No limits on rounds or total quantity (owner's decision).

## Requirements

- Node.js 22.9 or newer. Node 24 LTS is recommended.
- On Linux, `better-sqlite3` normally downloads a prebuilt binary. If `npm install` tries to compile instead and fails, install build tools first: `sudo apt install -y build-essential python3`.

## Run locally

```bash
git clone <your repo URL> groupsoosh
cd groupsoosh
npm install
cp .env.example .env     # optional; the defaults work
npm test                 # should report 112 passing tests
npm run dev              # restarts on file changes
```

Open http://127.0.0.1:3000 and create an outing. To try joining, open the invite link in a private window (each window is one "phone").

The database is created at `./data/groupsoosh.db` on first start. Delete the `data/` folder to start fresh.

## Project layout

```
deploy/              Server setup and updates (see deploy/DEPLOY.md)
  bootstrap.sh       One-time container setup: Node, cloudflared, user, deploy key
  install.sh         First install: env file, deps, tests, services
  deploy.sh          Update to latest main: deps, tests, restart, health check
  tunnel-url.sh      Print the current Quick Tunnel address and a QR code
  *.service          systemd units for the app and the tunnel
migrations/          Numbered SQL files, applied in order at startup
  001_init.sql       Full MVP schema
public/              Static files served as-is (no build step)
  index.html         Home: join by room code, create, "My outings"
  new.html           Create outing
  join.html          Join (/j/:roomCode)
  order.html         Order (/o/:id); the menu arrives in M3
  mine.html          My order (/o/:id/mine): rejoin or host link
  host.html          Host dashboard (/o/:id/host)
  print.html         Print sheet (/o/:id/host/print)
  share.html         Share (/o/:id/host/share): room code, invite link, QR
  css/app.css
  js/lib.js          DOM helper (textContent only), API client, "My outings" storage
  js/draft.js        The private draft order in localStorage
  js/*.js            One script per page
src/
  server.js          Entry point: config, database, HTTP server, clean shutdown
  app.js             Express app (pages, routes, static files, error handling)
  config.js          Environment variables with defaults
  validate.js        Input validation for every field the API accepts
  tokens.js          Room codes, secret tokens and their SHA-256 hashes
  cookies.js         Identity cookies (one participant and one host cookie per outing)
  menu-import.js     Paste-in menu parser (tab-separated, CSV, one item per line)
  tunnel.js          Quick Tunnel status and start/stop via systemctl
  rate-limit.js      Per-IP and per-person rate limits; real client IP behind the tunnel
  services/host-access.js  Host passcode and the "remembered phone" cookie
  services/outings.js  Create, join, rejoin, participants (business rules, transactions)
  services/menus.js    Saved menus, snapshot into an outing, edits to the outing's copy
  services/orders.js   Submitting an order (transactional replace), the combined sheet, lock and rounds
  routes/outings.js    API routes, host and rejoin links, cookie-to-identity middleware
  routes/menus.js      Menu preview, outing menu, host menu editing
  routes/admin.js      /admin: tunnel on/off, saved restaurants (home network only)
  db/index.js        Opens SQLite with WAL and foreign keys, runs migrations
  db/migrate.js      Migration runner (tracks PRAGMA user_version)
test/
  helpers/           Test-only helpers: in-memory database, test server, cookie-jar client
  health.test.js     HTTP checks: health, home page, 404s, bad JSON
  schema.test.js     Proves the database enforces the integrity rules
  outings.test.js    M2: creating, joining, rejoin and host links, host-only access
  admin.test.js      Admin access rules, tunnel control, Share links
  menus.test.js      M3: import of the real 121-item menu, snapshot, editing, access
  security.test.js   Host passcode and rate limits
  rounds.test.js     M6: lock, unlock, next round, late arrivals, stale tabs, host-only access
  orders.test.js     M4: submit and replace, quantity limits, ownership, other outings' items, sold out
  fixtures/          The AYCE Sushi menu columns (no people's names or orders)
```

## Database migrations

- Migrations are `migrations/NNN_description.sql`, numbered with no gaps.
- At startup, the app applies any migration newer than the database's `PRAGMA user_version`. Each migration runs in one transaction with its version bump, so a failure leaves the database untouched.
- **Never edit a migration after it has run anywhere.** To change the schema, add the next numbered file.
- If the database is newer than the code (e.g. you rolled back a deploy), the app refuses to start rather than risk damaging data.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `127.0.0.1` | Listen address. Keep it on localhost; cloudflared connects locally |
| `DB_PATH` | `./data/groupsoosh.db` | SQLite file location |
| `BASE_URL` | unset | Public address for invite links and QR codes. Leave unset on a Quick Tunnel |
| `TRUST_PROXY` | `loopback` | Which proxy hops to trust for client IPs |
| `NODE_ENV` | `development` | `production` turns on static-file caching and `Secure` cookies |
| `COOKIE_SECURE` | `true` in production, else `false` | Force the `Secure` flag on identity cookies on or off |
