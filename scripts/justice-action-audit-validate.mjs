#!/usr/bin/env node
/**
 * Разрешительный валидатор аудита автономных действий Justice v2.
 * Без внешних зависимостей: проверяет обязательные поля, согласованность
 * human_approval и блокирует привилегированные категории без статуса approved.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PRIVILEGED_CATEGORIES = new Set([
  'production_publication',
  'deployment',
  'spending',
  'secrets_access',
  'irreversible_change',
  'sensitive_outreach',
  'third_party_commitment'
]);

const REQUIRED_FIELDS = [
  'schema_version',
  'agent',
  'goal',
  'evidence',
  'affected_surface',
  'privacy',
  'reversibility',
  'cost',
  'human_approval',
  'result',
  'timestamp'
];

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function stringArray(value, { minItems = 0 } = {}) {
  return (
    Array.isArray(value) &&
    value.length >= minItems &&
    value.every((item) => nonEmptyString(item)) &&
    new Set(value).size === value.length
  );
}

function validTimestamp(value) {
  if (!nonEmptyString(value)) return false;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value)) return false;
  return !Number.isNaN(Date.parse(value));
}

export function validateJusticeActionAudit(record) {
  const errors = [];
  if (!isRecord(record)) {
    return ['record_must_be_object'];
  }

  for (const field of REQUIRED_FIELDS) {
    if (!(field in record)) errors.push(`missing_required_field:${field}`);
  }

  if (record.schema_version !== '2.0.0') {
    errors.push('unsupported_schema_version:expected_2.0.0');
  }

  if (!nonEmptyString(record.agent) || !/^[a-z0-9][a-z0-9_-]*$/.test(record.agent) || record.agent.length > 64) {
    errors.push('invalid_agent');
  }

  if (!nonEmptyString(record.goal) || record.goal.length < 3 || record.goal.length > 500) {
    errors.push('invalid_goal');
  }

  if (!stringArray(record.evidence, { minItems: 1 })) {
    errors.push('invalid_evidence:expected_nonempty_unique_string_array');
  }

  if (!stringArray(record.affected_surface, { minItems: 1 })) {
    errors.push('invalid_affected_surface:expected_nonempty_unique_string_array');
  }

  if (!validTimestamp(record.timestamp)) {
    errors.push('invalid_timestamp:expected_iso8601_date_time');
  }

  if (!isRecord(record.privacy) || !['none', 'public_only', 'personal_data_minimized', 'secret_access_without_exposure'].includes(record.privacy.classification)) {
    errors.push('invalid_privacy_classification');
  } else if (record.privacy.notes !== undefined && typeof record.privacy.notes !== 'string') {
    errors.push('invalid_privacy_notes');
  }

  if (!['high', 'medium', 'low', 'none'].includes(record.reversibility)) {
    errors.push('invalid_reversibility');
  }

  const cost = record.cost;
  if (!isRecord(cost) || !['none', 'credits', 'money', 'compute'].includes(cost.currency) || typeof cost.amount !== 'number' || !Number.isFinite(cost.amount) || cost.amount < 0) {
    errors.push('invalid_cost');
  } else {
    if (cost.currency === 'none' && cost.amount !== 0) {
      errors.push('invalid_cost:none_currency_must_have_zero_amount');
    }
    if (cost.amount > 0 && cost.currency === 'none') {
      errors.push('privileged_action_requires_human_approval:spending');
    }
  }

  const approval = record.human_approval;
  if (!isRecord(approval)) {
    errors.push('invalid_human_approval');
  } else {
    const { required, status, approver, reference, privileged_categories: categories } = approval;
    if (typeof required !== 'boolean') {
      errors.push('invalid_human_approval_required');
    }

    if (!Array.isArray(categories) || categories.some((item) => !PRIVILEGED_CATEGORIES.has(item)) || new Set(categories).size !== categories.length) {
      errors.push('invalid_privileged_categories');
    } else if (categories.length > 0 && required !== true) {
      errors.push('privileged_categories_require_human_approval:true');
    }

    if (required === true) {
      if (status !== 'approved') errors.push('privileged_action_requires_human_approval:status_must_be_approved');
      if (!nonEmptyString(approver)) errors.push('invalid_human_approval_approver:required_when_approved');
      if (!nonEmptyString(reference)) errors.push('invalid_human_approval_reference:required_when_approved');
    }

    if (required === false) {
      if (status !== 'not_required') errors.push('invalid_human_approval_status:expected_not_required');
      if (approver !== null) errors.push('invalid_human_approval_approver:expected_null_when_not_required');
      if (reference !== null) errors.push('invalid_human_approval_reference:expected_null_when_not_required');
      if (Array.isArray(categories) && categories.length > 0) {
        errors.push('privileged_categories_require_human_approval:true');
      }
    }

    if (!['not_required', 'pending', 'approved', 'rejected'].includes(status)) {
      errors.push('invalid_human_approval_status');
    }
  }

  // Независимые привилегированные гейты: даже самосогласованная запись отклоняется,
  // если фактические признаки действия требуют одобрения, а его нет.
  const impliesApproval = [];
  if (Array.isArray(record.evidence) === false) impliesApproval.push('missing_evidence');
  if (isRecord(record.privacy) && record.privacy.classification === 'secret_access_without_exposure') {
    impliesApproval.push('secrets_access');
  }
  if (typeof cost?.amount === 'number' && cost.amount > 0) {
    impliesApproval.push('spending');
  }
  if (record.reversibility === 'none') {
    impliesApproval.push('irreversible_change');
  }
  if (isRecord(approval) && Array.isArray(approval.privileged_categories)) {
    impliesApproval.push(...approval.privileged_categories);
  }

  const uniqueImplied = [...new Set(impliesApproval)];
  if (uniqueImplied.length > 0 && (!isRecord(approval) || approval.required !== true || approval.status !== 'approved')) {
    for (const category of uniqueImplied) {
      if (!errors.some((error) => error.includes(category) || error.includes('privileged'))) {
        errors.push(`privileged_action_requires_human_approval:${category}`);
      }
    }
  }

  const result = record.result;
  if (!isRecord(result) || !['planned', 'started', 'completed', 'blocked', 'failed', 'not_measured'].includes(result.status)) {
    errors.push('invalid_result_status');
  } else if (result.status === 'completed') {
    if (!nonEmptyString(result.verified_outcome)) {
      errors.push('invalid_result_verified_outcome:required_when_completed');
    }
    if (!stringArray(result.artifact_refs, { minItems: 1 })) {
      errors.push('invalid_result_artifact_refs:required_when_completed');
    }
  }

  return [...new Set(errors)];
}

export function assertJusticeActionAudit(record) {
  const errors = validateJusticeActionAudit(record);
  if (errors.length > 0) {
    throw new Error(`Invalid Justice action audit: ${errors.join(', ')}`);
  }
  return true;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.error('Usage: node scripts/justice-action-audit-validate.mjs <audit-record.json>');
    process.exit(2);
  }
  try {
    const record = JSON.parse(readFileSync(resolve(inputPath), 'utf8'));
    const errors = validateJusticeActionAudit(record);
    if (errors.length > 0) {
      console.error(JSON.stringify({ ok: false, errors }, null, 2));
      process.exit(1);
    }
    console.log(JSON.stringify({ ok: true, agent: record.agent, schema_version: record.schema_version }, null, 2));
  } catch (error) {
    console.error(JSON.stringify({ ok: false, errors: [String(error?.message || error)] }, null, 2));
    process.exit(1);
  }
}
