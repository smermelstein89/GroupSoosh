import { loadConfig } from './config.js';
import { openDatabase } from './db/index.js';
import { createApp } from './app.js';

const config = loadConfig();
const db = openDatabase(config.dbPath);
const app = createApp({ db, config });

const server = app.listen(config.port, config.host, () => {
  const schemaVersion = db.pragma('user_version', { simple: true });
  console.log(`GroupSoosh listening on http://${config.host}:${config.port}`);
  console.log(`Database: ${config.dbPath} (schema v${schemaVersion})`);
});

server.on('error', (err) => {
  console.error('Server failed to start:', err.message);
  db.close();
  process.exit(1);
});

// systemd sends SIGTERM on restart. Finish in-flight requests, then close the DB cleanly.
function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
