#!/usr/bin/env node
'use strict';

/**
 * Install/refresh the core QuantDeus GitHub dispatch jobs on the OpenClaw Gateway.
 * Run on the Gateway host from a fresh checkout after the PR is merged.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'coordination', 'openclaw-dispatch-schedule.json'), 'utf8'));
const prefix = 'QuantDeus GitHub dispatch / ';
function run(args) {
  const result = spawnSync('openclaw', args, {
    cwd: ROOT,
    env: process.env,
    encoding: 'utf8',
    maxBuffer: 2 * 1024 * 1024
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error('openclaw ' + args.join(' ') + ' failed: ' + String(result.stderr || result.stdout || '').slice(0, 1600));
  }
  return String(result.stdout || '');
}
function rows(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.jobs)) return value.jobs;
  if (Array.isArray(value?.result)) return value.result;
  if (Array.isArray(value?.result?.jobs)) return value.result.jobs;
  return [];
}
function listJobs() {
  return rows(JSON.parse(run(['automations', 'list', '--all', '--json'])));
}
function idOf(job) {
  return String(job?.id || job?.jobId || job?.job_id || '').trim();
}
function main() {
  if (manifest.scheduler !== 'openclaw-gateway' || manifest.repository !== 'quantdeus/quantdeus.github.io') {
    throw new Error('Unexpected dispatch manifest identity');
  }
  const jobs = manifest.jobs || [];
  if (!jobs.length || new Set(jobs.map(x => x.id)).size !== jobs.length) throw new Error('Dispatch manifest job ids are empty or duplicated');

  const prior = listJobs().filter(job => {
    const name = String(job?.name || '').trim();
    return jobs.some(entry => name === entry.name);
  });
  for (const job of prior) {
    const id = idOf(job);
    if (!id) throw new Error('Managed OpenClaw automation has no id; refusing blind replacement');
    run(['automations', 'remove', id, '--json']);
  }

  for (const job of jobs) {
    const command = [
      'node',
      path.join(ROOT, 'scripts', 'openclaw-github-dispatch.js'),
      '--job',
      job.id
    ];
    run([
      'automations', 'create', job.cron,
      '--name', job.name,
      '--tz', 'UTC',
      '--command-argv', JSON.stringify(command),
      '--command-cwd', ROOT,
      '--timeout-seconds', '75',
      '--no-deliver'
    ]);
  }

  const installed = listJobs();
  const missing = jobs.filter(entry => !installed.some(job => String(job?.name || '').trim() === entry.name));
  if (missing.length) throw new Error('OpenClaw scheduler verification failed; missing: ' + missing.map(x => x.id).join(', '));
  console.log(JSON.stringify({
    ok: true,
    scheduler: 'openclaw-gateway',
    repository: manifest.repository,
    timezone: manifest.timezone,
    installed_jobs: jobs.length,
    job_names: jobs.map(x => x.name),
    credential_env_required: 'QUANTDEUS_GITHUB_TOKEN',
    note: 'GitHub Actions workflow_dispatch acceptance is separate from workflow completion.'
  }, null, 2));
}
main();
