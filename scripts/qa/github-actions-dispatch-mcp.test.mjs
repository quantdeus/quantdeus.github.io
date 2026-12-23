import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { githubActionsDispatchMcpSource } from '../../vercel-dispatcher/lib/github-actions-dispatch-mcp-source.js';

const source = githubActionsDispatchMcpSource();
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quantdeus-actions-mcp-'));
const serverPath = path.join(tempDir, 'server.cjs');

try {
  fs.writeFileSync(serverPath, source, { mode: 0o600 });
  const syntax = spawnSync(process.execPath, ['--check', serverPath], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr || 'generated MCP server syntax failed');

  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'dispatch_github_workflow', arguments: { workflow: 'not-allowed.yml', reason: 'This is a sufficiently detailed reason for the negative test.' } } }
  ];
  const denied = spawnSync(process.execPath, [serverPath], {
    input: requests.map(request => JSON.stringify(request)).join('\n') + '\n',
    encoding: 'utf8',
    env: { ...process.env, QUANTDEUS_GITHUB_DISPATCH_TOKEN: 'test-token', QUANTDEUS_GITHUB_READ_TOKEN: 'test-read-token' }
  });
  assert.equal(denied.status, 0, denied.stderr || 'MCP server did not exit cleanly');
  const replies = denied.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(replies.length, 3, 'expected initialize, tools/list and tools/call replies');
  assert.equal(replies[0].result.serverInfo.name, 'quantdeus-github-actions-dispatch');
  const tool = replies[1].result.tools.find(item => item.name === 'dispatch_github_workflow');
  assert.ok(tool, 'dispatch tool must be registered');
  assert.deepEqual(tool.inputSchema.properties.workflow.enum, [
    'agent-role-cron.yml',
    'qa-self-heal.yml',
    'octet-squad.yml',
    'contributor-onboarding.yml',
    'seven-priority-cycle.yml'
  ]);
  assert.equal(replies[2].result.isError, true);
  assert.match(replies[2].result.content[0].text, /workflow_not_allowlisted/);
  console.log('GitHub Actions dispatch MCP contract OK: syntax, tool discovery, allowlist and deny path.');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
