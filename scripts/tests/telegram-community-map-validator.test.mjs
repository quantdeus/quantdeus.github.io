import assert from 'node:assert/strict';
import { canonicalTelegramUrl, parseCsv, REQUIRED_COLUMNS, validateMap } from '../telegram-community-map-validator.mjs';

const header = REQUIRED_COLUMNS.join(',');
function baseRow(overrides = {}) {
  const values = {
    record_id: 'QD500-001', name: 'Пример сообщества', public_url: 'https://t.me/example_community',
    community_type: 'supergroup', topic_cluster: 'science', language: 'ru',
    audience_need: 'Обсуждение проверяемых исследований', observed_activity: 'unknown',
    public_rules_url: 'https://t.me/example_community/rules', promotion_rules_summary: 'unknown',
    permission_basis: 'unknown', eligible_formats: '', useful_quantdeus_asset: '',
    primary_cta: '', relevance_score: '3', audience_fit_score: '3', activity_score: '0',
    language_fit_score: '5', confidence: 'low', status: 'research',
    source_url: 'https://t.me/example_community', last_checked_utc: '2026-12-14T22:00:00Z',
    reviewer: 'archivist', notes: '',
  };
  return REQUIRED_COLUMNS.map((column) => overrides[column] ?? values[column] ?? '').join(',');
}
const csv = (...rows) => [header, ...rows].join('\n') + '\n';

// Пустой реестр — валиден до поступления кандидатов Unity.
assert.equal(validateMap(header + '\n').errors.length, 0);
assert.equal(validateMap(header + '\n').rows, 0);

// Корректная исследовательская запись проходит без ошибок.
const ok = validateMap(csv(baseRow()));
assert.deepEqual(ok.errors, []);
assert.equal(ok.summary.unique_candidates, 1);
assert.equal(ok.summary.verified_links, 1);

// Дубли по каноническому URL (t.me/telegram.me, регистр, слэш) отклоняются.
const dup = validateMap(csv(baseRow(), baseRow({
  record_id: 'QD500-002', public_url: 'https://telegram.me/EXAMPLE_community/',
})));
assert.ok(dup.errors.some((e) => e.includes('дубль канонического URL')));

// Статус eligible без правил и обоснования отклоняется.
const badEligible = validateMap(csv(baseRow({ status: 'eligible' })));
assert.ok(badEligible.errors.some((e) => e.includes('требует public_rules_url')));
assert.ok(badEligible.errors.some((e) => e.includes('permission_basis = public_rules')));

// Канонизация: алиасы хоста и регистра приводятся к одной форме.
assert.equal(canonicalTelegramUrl('https://telegram.me/Foo/'), 'https://t.me/foo');
assert.equal(canonicalTelegramUrl('https://t.me/foo'), 'https://t.me/foo');

// CSV с кавычками и запятыми внутри полей разбирается корректно.
const quoted = parseCsv(header + '\n' + baseRow({ notes: '"текст, с запятой"' }));
assert.equal(quoted.rows[0].notes, 'текст, с запятой');

// Дата проверки обязана быть UTC ISO-8601.
const badDate = validateMap(csv(baseRow({ last_checked_utc: '2026-12-14' })));
assert.ok(badDate.errors.some((e) => e.includes('last_checked_utc')));

console.log('telegram-community-map-validator: все проверки пройдены');
