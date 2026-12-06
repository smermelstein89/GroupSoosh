/**
 * Controls the Cloudflare Quick Tunnel (cloudflared-quick.service) and reads its
 * current public address.
 *
 * - State and start/stop/restart go through systemctl. The app runs as the
 *   unprivileged 'groupsoosh' user; a polkit rule (deploy/50-groupsoosh-tunnel.rules)
 *   lets that user start, stop and restart this one unit and nothing else.
 * - The public address comes from cloudflared's own metrics server
 *   (GET /quicktunnel on 127.0.0.1), so the app needs no access to system logs.
 */

import { execFile } from 'node:child_process';

const ACTIONS = new Set(['start', 'stop', 'restart']);

function run(file, args, { timeout }) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
    });
  });
}

export function createTunnelControl({ unit, metricsUrl, exec = run, fetchImpl = fetch }) {
  async function state() {
    // `is-active` prints the state and needs no privileges.
    const { stdout } = await exec('systemctl', ['is-active', unit], { timeout: 5000 });
    return stdout.trim() || 'unknown';
  }

  async function publicUrl() {
    try {
      const res = await fetchImpl(new URL('/quicktunnel', metricsUrl), { signal: AbortSignal.timeout(1500) });
      if (!res.ok) return null;
      const { hostname } = await res.json();
      return typeof hostname === 'string' && /^[a-z0-9-]+\.trycloudflare\.com$/.test(hostname)
        ? `https://${hostname}`
        : null;
    } catch {
      return null; // Tunnel off, starting, or metrics not reachable.
    }
  }

  return {
    async status() {
      const s = await state();
      return { state: s, publicUrl: s === 'active' ? await publicUrl() : null };
    },

    /** start | stop | restart. Throws with systemctl's message if it was refused. */
    async control(action) {
      if (!ACTIONS.has(action)) throw new Error(`Unknown tunnel action: ${action}`);
      const { code, stderr } = await exec('systemctl', ['--no-ask-password', action, unit], { timeout: 20000 });
      if (code !== 0) {
        const err = new Error(stderr.trim() || `systemctl ${action} failed (exit ${code})`);
        err.status = 502;
        throw err;
      }
    },
  };
}

/** For tests and local development: an in-memory tunnel. */
export function createFakeTunnel({ url = 'https://fake-tunnel-name.trycloudflare.com', active = true } = {}) {
  let isActive = active;
  const calls = [];
  return {
    calls,
    async status() {
      return { state: isActive ? 'active' : 'inactive', publicUrl: isActive ? url : null };
    },
    async control(action) {
      if (!ACTIONS.has(action)) throw new Error(`Unknown tunnel action: ${action}`);
      calls.push(action);
      isActive = action !== 'stop';
    },
  };
}

export const TUNNEL_ACTIONS = ACTIONS;
