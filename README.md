# GroupSoosh

**Everyone orders. One combined tab.**

A mobile-first web app for group restaurant orders. Everyone orders from their own phone, and the host gets one combined, restaurant-ready order sheet.

The plan, decisions and project log live in the GroupSoosh MVP Plan & Project Handoff doc.

## Status

- Milestone 0 (skeleton): server, database with the full initial schema, health check, tests.
- Milestone 1 (online): Proxmox container setup, systemd services, Cloudflare Quick Tunnel, deploy script. See [deploy/DEPLOY.md](deploy/DEPLOY.md).

## Requirements

- Node.js 22.9 or newer. Node 24 LTS is recommended.
- On Linux, `better-sqlite3` normally downloads a prebuilt binary. If `npm install` tries to compile instead and fails, install build tools first: `sudo apt install -y build-essential python3`.

## Run locally

```bash
git clone <your repo URL> groupsoosh
cd groupsoosh
npm install
cp .env.example .env     # optional; the defaults work
npm test                 # should report 19 passing tests
npm run dev              # restarts on file changes
```

Open http://127.0.0.1:3000. The page should say **Server OK · database schema v1**.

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
  index.html
  css/app.css
  js/home.js
src/
  server.js          Entry point: config, database, HTTP server, clean shutdown
  app.js             Express app (routes, static files, error handling)
  config.js          Environment variables with defaults
  db/index.js        Opens SQLite with WAL and foreign keys, runs migrations
  db/migrate.js      Migration runner (tracks PRAGMA user_version)
test/
  helpers/           Test-only helpers: in-memory database, test server, seed data
  health.test.js     HTTP checks: health, home page, 404s, bad JSON
  schema.test.js     Proves the database enforces the integrity rules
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
| `NODE_ENV` | `development` | `production` turns on static-file caching |
