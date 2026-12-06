// Deletes finished n8n executions older than 24 hours (or --all) ONLY for BrokerAssistant workflows,
// using sequential requests (450ms pause) to protect the 1 GB RAM Oracle server and other hosted projects.

import fs from 'node:fs';
import path from 'node:path';

const PROJECT_WORKFLOW_IDS = [
  'AefZbdeglMfzi9J4', // W2 - WA Group Join Listener
  'HwP9pERkNAfWEyao', // W1 - Referral Attribution (Sub-Workflow)
  'UFHjIWReMImeA52J', // W3 - Expire Stale QR Scans
  'TzQyX086u5cEVDjU', // WhatsApp Mass Six Tenet
  'dOYny9oFueBnRDuR', // WhatsApp Mass Landlord
];

const MAX_AGE_MS = process.argv.includes('--all') ? 0 : 24 * 60 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadEnv() {
  const env = { ...process.env };
  const envPath = path.resolve('.env.local');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const idx = line.indexOf('=');
      const k = line.slice(0, idx).trim();
      if (!env[k]) env[k] = line.slice(idx + 1).trim();
    }
  }
  return env;
}

const env = loadEnv();
const BASE = (env.N8N_API_URL || 'https://n8n.kostiv-mea.com').replace(/\/+$/, '');
const KEY = env.N8N_API_KEY;

if (!KEY) {
  console.error('Missing N8N_API_KEY in environment or .env.local');
  process.exit(1);
}

async function n8nReq(method, endpoint) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(`${BASE}${endpoint}`, {
      method,
      headers: { 'X-N8N-API-KEY': KEY, Accept: 'application/json' },
    });
    const txt = await res.text();
    if (res.status === 404) return null;
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      await sleep(8000);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} on ${method} ${endpoint}: ${txt.slice(0, 200)}`);
    return txt ? JSON.parse(txt) : null;
  }
  return null;
}

async function main() {
  const cutoff = Date.now() - MAX_AGE_MS;
  let totalDeleted = 0;

  for (const wfId of PROJECT_WORKFLOW_IDS) {
    let cursor = null;
    const toDelete = [];

    while (true) {
      const q = `/api/v1/executions?workflowId=${encodeURIComponent(wfId)}&limit=50${
        cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
      }`;
      const page = await n8nReq('GET', q);
      const items = page?.data || [];
      for (const ex of items) {
        const finished = ex.finished !== false && ex.status !== 'running';
        const startedMs = Date.parse(ex.startedAt || ex.stoppedAt || '');
        if (finished && Number.isFinite(startedMs) && startedMs <= cutoff) {
          toDelete.push(ex.id);
        }
      }
      if (!page?.nextCursor || items.length === 0) break;
      cursor = page.nextCursor;
    }

    for (const id of toDelete) {
      await n8nReq('DELETE', `/api/v1/executions/${id}`);
      totalDeleted += 1;
      await sleep(450);
    }
    console.log(`[prune-n8n] workflow=${wfId} deleted=${toDelete.length}`);
  }

  console.log(`[prune-n8n] complete totalDeleted=${totalDeleted}`);
}

main().catch((err) => {
  console.error('[prune-n8n] error:', err);
  process.exit(1);
});
