import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateJusticeActionAudit } from '../justice-action-audit-validate.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const valid = JSON.parse(readFileSync(resolve(root, 'coordination/pillars/justice-action-audit.valid-example.json'), 'utf8'));
const invalid = JSON.parse(readFileSync(resolve(root, 'coordination/pillars/justice-action-audit.invalid-example.json'), 'utf8'));

test('valid example passes the Justice audit validator', () => {
  assert.deepEqual(validateJusticeActionAudit(valid), []);
});

test('intentionally invalid example is rejected for approval and evidence gates', () => {
  const errors = validateJusticeActionAudit(invalid);
  assert.ok(errors.includes('invalid_evidence:expected_nonempty_unique_string_array'));
  assert.ok(errors.some((error) => error.includes('privileged_categories_require_human_approval')));
  assert.ok(errors.some((error) => error.includes('spending')));
  assert.ok(errors.some((error) => error.includes('secrets_access')));
  assert.ok(errors.some((error) => error.includes('irreversible_change')));
});

test('privileged categories require explicit approved human approval', () => {
  const record = structuredClone(valid);
  record.human_approval = {
    required: true,
    status: 'pending',
    approver: null,
    reference: null,
    privileged_categories: ['production_publication']
  };
  const errors = validateJusticeActionAudit(record);
  assert.ok(errors.some((error) => error.includes('status_must_be_approved')));
  assert.ok(errors.some((error) => error.includes('production_publication')));
});

test('approved privileged record passes when approver and reference are present', () => {
  const record = structuredClone(valid);
  record.cost = { currency: 'credits', amount: 1 };
  record.human_approval = {
    required: true,
    status: 'approved',
    approver: 'quantdeus-owner',
    reference: 'https://github.com/quantdeus/quantdeus.github.io/issues/124#issuecomment-example',
    privileged_categories: ['spending']
  };
  assert.deepEqual(validateJusticeActionAudit(record), []);
});

test('completed result requires verified outcome and artifact references', () => {
  const record = structuredClone(valid);
  record.result.verified_outcome = null;
  record.result.artifact_refs = [];
  const errors = validateJusticeActionAudit(record);
  assert.ok(errors.includes('invalid_result_verified_outcome:required_when_completed'));
  assert.ok(errors.includes('invalid_result_artifact_refs:required_when_completed'));
});
