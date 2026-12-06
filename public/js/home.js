// Home page: for now, shows whether the server and database are healthy.

const statusEl = document.getElementById('status');

async function checkHealth() {
  try {
    const res = await fetch('/health', { cache: 'no-store' });
    const body = await res.json();
    if (res.ok && body.ok) {
      statusEl.textContent = `Server OK · database schema v${body.schemaVersion}`;
      statusEl.className = 'status status--ok';
    } else {
      statusEl.textContent = 'Server is up, but the database is not responding.';
      statusEl.className = 'status status--bad';
    }
  } catch {
    statusEl.textContent = 'Cannot reach the server.';
    statusEl.className = 'status status--bad';
  }
}

checkHealth();
