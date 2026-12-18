import test from 'node:test';
import assert from 'node:assert/strict';
import {openRouterBridge} from '../lib/openrouter-free-bridge.js';

const claims = {
  repository: 'quantdeus/quantdeus.github.io',
  ref:'refs/heads/main',
  workflow_ref:'quantdeus/quantdeus.github.io/.github/workflows/agent-role-cron.yml@refs/heads/main',
  event_name:'workflow_dispatch'
};
const key = 'sk-or-v1-test-secret-safe-value';

test('legacy signed lane defaults to the free router', () => {
  assert.deepEqual(openRouterBridge({headers:{
    'x-quantdeus-openrouter-only':'true',
    'x-quantdeus-openrouter-key':key
  }},claims), {enabled:true,key,mode:'free',model:'openrouter/free'});
});

test('manual research role may explicitly select OpenRouter Auto Router', () => {
  assert.deepEqual(openRouterBridge({headers:{
    'x-quantdeus-openrouter-only':'true',
    'x-quantdeus-openrouter-mode':'auto',
    'x-quantdeus-openrouter-key':key
  }},claims), {enabled:true,key,mode:'auto',model:'openrouter/auto'});
});

test('Auto Router is rejected for scheduled or unrelated workflows', () => {
  const headers={
    'x-quantdeus-openrouter-only':'true',
    'x-quantdeus-openrouter-mode':'auto',
    'x-quantdeus-openrouter-key':key
  };
  assert.throws(()=>openRouterBridge({headers},{...claims,event_name:'schedule'}),/manual_agent_role_dispatch/);
  assert.throws(()=>openRouterBridge({headers},{...claims,workflow_ref:'quantdeus/quantdeus.github.io/.github/workflows/news-manifest-cycle.yml@refs/heads/main'}),/manual_agent_role_dispatch/);
});

test('no opt-in means no credential admitted', () => {
  assert.deepEqual(openRouterBridge({headers:{}},claims), {enabled:false,key:'',mode:'none'});
  assert.throws(()=>openRouterBridge({headers:{'x-quantdeus-openrouter-key':key}},claims),/unexpected_credential/);
  assert.throws(()=>openRouterBridge({headers:{'x-quantdeus-openrouter-mode':'auto'}},claims),/unexpected_credential/);
});

test('wrong ref, workflow, source and absent key fail closed', () => {
  const headers={'x-quantdeus-openrouter-only':'true','x-quantdeus-openrouter-key':key};
  assert.throws(()=>openRouterBridge({headers},{...claims,ref:'refs/pull/3/merge'}),/requires_main/);
  assert.throws(()=>openRouterBridge({headers},{...claims,workflow_ref:'some-untrusted.yml'}),/requires_main/);
  assert.throws(()=>openRouterBridge({headers},claims,{vercelInternal:true}),/requires_main/);
  assert.throws(()=>openRouterBridge({headers:{'x-quantdeus-openrouter-only':'true'}},claims),/key_missing/);
  assert.throws(()=>openRouterBridge({headers:{...headers,'x-quantdeus-openrouter-mode':'nope'}},claims),/mode_invalid/);
});
