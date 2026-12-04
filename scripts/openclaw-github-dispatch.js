#!/usr/bin/env node
'use strict';

/**
 * OpenClaw Gateway command job -> GitHub Actions workflow_dispatch.
 * Fixed repository/workflow allowlist; no shell interpolation; no automatic POST retries.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const REPO = 'quantdeus/quantdeus.github.io';
const SCHEDULE_PATH = path.join(ROOT, 'coordination', 'openclaw-dispatch-schedule.json');
const CRON_MAP_PATH = path.join(ROOT, 'coordination', 'agent-cron-map.json');
const STATE_DIR = path.join(os.homedir(), '.openclaw', 'quantdeus-dispatch');
const LEDGER_PATH = path.join(STATE_DIR, 'ledger.json');
const LOCK_DIR = path.join(STATE_DIR, 'locks');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function writeLedger(value) {
  const temp = LEDGER_PATH + '.tmp-' + process.pid;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temp, LEDGER_PATH);
}
function parseArgs(argv) {
  const out = { job: '', dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--job' && argv[i + 1]) out.job = argv[++i];
    else if (argv[i] === '--dry-run') out.dryRun = true;
    else throw new Error('Unsupported argument: ' + argv[i]);
  }
  if (!out.job) throw new Error('Usage: openclaw-github-dispatch.js --job <id> [--dry-run]');
  return out;
}
function utcSlot(date) {
  return date.toISOString().slice(0, 16);
}
function resolveInputs(job, now) {
  const inputs = {};
  for (const [key, value] of Object.entries(job.inputs || {})) inputs[key] = String(value);
  if (job.agent_from_cron_map === true) {
    const map = readJson(CRON_MAP_PATH);
    const hour = now.getUTCHours();
    const weekday = now.getUTCDay();
    const due = (map.agents || []).filter(item =>
      item.workflow === job.workflow &&
      Array.isArray(item.utc_hours) &&
      item.utc_hours.includes(hour) &&
      (!Array.isArray(item.utc_days) || item.utc_days.includes(weekday))
    );
    if (due.length === 0) return null;
    if (due.length !== 1) throw new Error('Cron map has ' + due.length + ' agents due in one slot; refusing ambiguous dispatch');
    inputs.agent_id = String(due[0].id);
  }
  return inputs;
}
function loadLedger() {
  try {
    const value = readJson(LEDGER_PATH);
    if (!Array.isArray(value.entries)) return { schema_version: 1, entries: [] };
    return value;
  } catch {
    return { schema_version: 1, entries: [] };
  }
}
function acquireLock(jobId) {
  fs.mkdirSync(LOCK_DIR, { recursive: true, mode: 0o700 });
  const file = path.join(LOCK_DIR, jobId + '.lock');
  try {
    const fd = fs.openSync(file, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() }));
    return () => {
      try { fs.closeSync(fd); } catch {}
      try { fs.unlinkSync(file); } catch {}
    };
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    try {
      const age = Date.now() - fs.statSync(file).mtimeMs;
      if (age > 5 * 60 * 1000) {
        fs.unlinkSync(file);
        return acquireLock(jobId);
      }
    } catch {}
    return null;
  }
}
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const manifest = readJson(SCHEDULE_PATH);
  if (manifest.repository !== REPO || manifest.ref !== 'main' || manifest.scheduler !== 'openclaw-gateway') {
    throw new Error('Dispatch manifest repository/ref/scheduler contract mismatch');
  }
  const job = (manifest.jobs || []).find(item => item.id === args.job);
  if (!job) throw new Error('Job is not in the fixed allowlist: ' + args.job);
  if (!/^[a-z0-9-]+\.yml$/.test(String(job.workflow || ''))) throw new Error('Invalid workflow filename');
  const now = new Date();
  const inputs = resolveInputs(job, now);
  if (inputs === null) {
    console.log(JSON.stringify({ ok: true, action: 'no_due_agent', job: job.id, utc: now.toISOString() }));
    return;
  }
  const payload = { ref: 'main', inputs };
  if (args.dryRun) {
    console.log(JSON.stringify({ ok: true, dry_run: true, repository: REPO, job: job.id, workflow: job.workflow, payload, utc: now.toISOString() }, null, 2));
    return;
  }

  const token = String(process.env.QUANTDEUS_GITHUB_TOKEN || process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '').trim();
  if (!token) throw new Error('QUANTDEUS_GITHUB_TOKEN is required in the OpenClaw Gateway process environment');
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const release = acquireLock(job.id);
  if (!release) {
    console.log(JSON.stringify({ ok: true, action: 'duplicate_suppressed', reason: 'job lock already held', job: job.id }));
    return;
  }

  try {
    const ledger = loadLedger();
    const slot = utcSlot(now);
    const exact = ledger.entries.find(item => item.job_id === job.id && item.slot === slot);
    if (exact) {
      console.log(JSON.stringify({ ok: true, action: 'duplicate_suppressed', previous_status: exact.status, job: job.id, slot }));
      return;
    }
    const recentUnknown = ledger.entries.find(item =>
      item.job_id === job.id &&
      ['pending', 'unknown'].includes(item.status) &&
      Date.now() - Date.parse(item.updated_at || item.started_at || 0) < 15 * 60 * 1000
    );
    if (recentUnknown) {
      console.log(JSON.stringify({ ok: false, action: 'manual_review_required', reason: 'previous dispatch outcome is ambiguous; refusing a duplicate POST for 15 minutes', job: job.id, previous_slot: recentUnknown.slot }));
      process.exitCode = 2;
      return;
    }

    const record = { job_id: job.id, workflow: job.workflow, slot, started_at: now.toISOString(), updated_at: now.toISOString(), status: 'pending' };
    ledger.entries.push(record);
    ledger.entries = ledger.entries.slice(-500);
    writeLedger(ledger);

    const endpoint = 'https://api.github.com/repos/' + REPO + '/actions/workflows/' + encodeURIComponent(job.workflow) + '/dispatches';
    let response;
    let body = '';
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + token,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
          'x-github-api-version': '2022-11-28'
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20000)
      });
      body = (await response.text()).slice(0, 1200);
    } catch (error) {
      record.status = 'unknown';
      record.updated_at = new Date().toISOString();
      record.error = String(error.message || error).slice(0, 300);
      writeLedger(ledger);
      throw new Error('Dispatch outcome unknown after network failure; no automatic retry: ' + record.error);
    }

    if (!response.ok) {
      record.status = response.status >= 500 ? 'unknown' : 'rejected';
      record.updated_at = new Date().toISOString();
      record.http_status = response.status;
      record.retry_after = response.headers.get('retry-after') || null;
      record.error = body.replace(token, '[REDACTED]');
      writeLedger(ledger);
      throw new Error('GitHub workflow_dispatch rejected: HTTP ' + response.status +
        (record.retry_after ? '; Retry-After=' + record.retry_after : '') +
        '; body=' + record.error.replace(/\s+/g, ' ').slice(0, 500));
    }

    record.status = 'accepted';
    record.updated_at = new Date().toISOString();
    record.http_status = response.status;
    writeLedger(ledger);
    console.log(JSON.stringify({
      ok: true,
      action: 'workflow_dispatch_accepted',
      job: job.id,
      workflow: job.workflow,
      inputs,
      http_status: response.status,
      utc: record.updated_at,
      note: 'Acceptance is not workflow completion; inspect the linked Actions run.'
    }));
  } finally {
    release();
  }
}
main().catch(error => {
  console.error('[quantdeus-openclaw-dispatch] ' + String(error.stack || error));
  process.exitCode = 1;
});
