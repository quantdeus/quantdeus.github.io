#!/usr/bin/env node
// Проверка реестра QD-500 по методике координации.
// Читает только локальный CSV-файл. Сеть или Telegram не запрашиваются.
// Использование: node scripts/telegram-community-map-validator.mjs [путь]
import fs from 'node:fs';

export const REQUIRED_COLUMNS = [
  'record_id', 'name', 'public_url', 'community_type', 'topic_cluster', 'language',
  'audience_need', 'observed_activity', 'public_rules_url', 'promotion_rules_summary',
  'permission_basis', 'eligible_formats', 'useful_quantdeus_asset', 'primary_cta',
  'relevance_score', 'audience_fit_score', 'activity_score', 'language_fit_score',
  'confidence', 'status', 'source_url', 'last_checked_utc', 'reviewer', 'notes',
];

const COMMUNITY_TYPES = new Set(['group', 'supergroup', 'channel', 'discussion_group', 'unknown']);
const PERMISSION_BASES = new Set(['public_rules', 'admin_permission', 'opt_in', 'none', 'unknown']);
const STATUSES = new Set(['research', 'eligible', 'admin_permission_needed', 'not_contactable', 'unknown']);
const CONFIDENCE = new Set(['high', 'medium', 'low', 'unknown']);
const SCORE_FIELDS = ['relevance_score', 'audience_fit_score', 'activity_score', 'language_fit_score'];
const URL_FIELDS = ['public_url', 'public_rules_url', 'source_url'];
const PRIVATE_MARKERS = ['@gmail', 'mail.ru', 'yandex.ru', 'bk.ru', 'proton.me'];

function splitCsvLine(line) {
  const cells = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') { current += '"'; i += 1; }
      else inQuotes = !inQuotes;
    } else if (char === ',' && !inQuotes) {
      cells.push(current);
      current = '';
    } else current += char;
  }
  if (inQuotes) throw new Error('Незакрытая кавычка в строке CSV');
  cells.push(current);
  return cells.map((cell) => cell.trim());
}

export function parseCsv(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length === 0) throw new Error('CSV пустой');
  const header = splitCsvLine(lines[0]);
  const rows = lines.slice(1).map((line, index) => {
    const cells = splitCsvLine(line);
    if (cells.length !== header.length) {
      throw new Error(`Строка ${index + 2}: столбцов ${cells.length}, ожидалось ${header.length}`);
    }
    return Object.fromEntries(header.map((name, i) => [name, cells[i]]));
  });
  return { header, rows };
}

export function canonicalTelegramUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 't.me' && host !== 'telegram.me' && host !== 'telegram.org') return url.toString();
    const path = url.pathname.replace(/\/+$/, '').toLowerCase();
    const scheme = host === 'telegram.org' ? 'https' : 'https';
    const canonicalHost = host === 'telegram.me' ? 't.me' : host;
    return `${scheme}://${canonicalHost}${path}`;
  } catch {
    return raw.toLowerCase();
  }
}

function isHttpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && Boolean(url.hostname);
  } catch { return false; }
}

export function validateMap(text) {
  const errors = [];
  const warnings = [];
  let parsed;
  try { parsed = parseCsv(text); } catch (error) { return { errors: [error.message], warnings, rows: 0, summary: null }; }
  const { header, rows } = parsed;

  for (const column of REQUIRED_COLUMNS) {
    if (!header.includes(column)) errors.push(`Отсутствует столбец: ${column}`);
  }
  for (const column of header) {
    if (!REQUIRED_COLUMNS.includes(column)) warnings.push(`Неизвестный столбец: ${column}`);
  }

  const ids = new Set();
  const urls = new Map();
  const byStatus = {};
  const byCluster = {};
  let verifiedLinks = 0;

  rows.forEach((row, index) => {
    const line = index + 2;
    const fail = (message) => errors.push(`Строка ${line}: ${message}`);
    const warn = (message) => warnings.push(`Строка ${line}: ${message}`);

    if (!row.record_id) fail('пустой record_id');
    else if (ids.has(row.record_id)) fail(`дубль record_id: ${row.record_id}`);
    else ids.add(row.record_id);

    if (!row.name) fail('пустое название');
    if (!row.public_url) fail('пустой public_url');
    else if (!isHttpsUrl(row.public_url)) fail('public_url должен быть полным HTTPS-адресом');
    else {
      verifiedLinks += 1;
      const canonical = canonicalTelegramUrl(row.public_url);
      if (urls.has(canonical)) fail(`дубль канонического URL: ${canonical} (строка ${urls.get(canonical)})`);
      else urls.set(canonical, line);
    }

    if (row.community_type && !COMMUNITY_TYPES.has(row.community_type)) fail(`недопустимый community_type: ${row.community_type}`);
    if (!row.community_type) warn('пустой community_type — укажите unknown до проверки');
    if (!row.topic_cluster) warn('пустой topic_cluster');
    if (!row.language) fail('пустой language');
    if (!row.audience_need) warn('пустая audience_need — не выводите её без источника');

    for (const field of URL_FIELDS) {
      const value = row[field];
      if (value && !isHttpsUrl(value)) fail(`${field} должен быть полным HTTPS-адресом`);
      if (value && PRIVATE_MARKERS.some((marker) => value.toLowerCase().includes(marker))) {
        fail(`${field} похож на личный адрес — запрещён методикой`);
      }
    }

    if (row.permission_basis && !PERMISSION_BASES.has(row.permission_basis)) fail(`недопустимый permission_basis: ${row.permission_basis}`);
    if (row.status && !STATUSES.has(row.status)) fail(`недопустимый статус: ${row.status}`);
    if (!row.status) fail('пустой статус');
    else byStatus[row.status] = (byStatus[row.status] || 0) + 1;
    if (row.topic_cluster) byCluster[row.topic_cluster] = (byCluster[row.topic_cluster] || 0) + 1;

    if (row.status === 'eligible') {
      if (!row.public_rules_url) fail('статус eligible требует public_rules_url');
      if (row.permission_basis !== 'public_rules' && row.permission_basis !== 'opt_in') {
        fail('статус eligible требует permission_basis = public_rules или opt_in');
      }
      if (!row.promotion_rules_summary) fail('статус eligible требует promotion_rules_summary');
      if (!row.eligible_formats) fail('статус eligible требует eligible_formats');
    }
    if (row.status === 'admin_permission_needed' && row.permission_basis !== 'admin_permission') {
      fail('статус admin_permission_needed требует permission_basis = admin_permission');
    }
    if (row.status === 'not_contactable' && row.permission_basis !== 'none') {
      fail('статус not_contactable требует permission_basis = none');
    }
    if (row.status === 'research' || row.status === 'unknown') {
      if (row.permission_basis === 'public_rules' || row.permission_basis === 'opt_in') {
        warn('permission_basis выглядит проверенным при статусе research/unknown — перепроверьте');
      }
    }
    if (row.permission_basis === 'unknown' && (row.status === 'eligible' || row.status === 'admin_permission_needed')) {
      fail('статус нельзя повышать при permission_basis = unknown');
    }

    for (const field of SCORE_FIELDS) {
      const value = row[field];
      if (value === '') continue;
      const number = Number(value);
      if (!Number.isFinite(number) || number < 0 || number > 5) fail(`${field} должен быть числом от 0 до 5`);
    }
    if (row.confidence && !CONFIDENCE.has(row.confidence)) fail(`недопустимая уверенность: ${row.confidence}`);

    if (!row.source_url) fail('пустой source_url');
    if (!row.last_checked_utc) fail('пустой last_checked_utc');
    else if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(row.last_checked_utc)) {
      fail('last_checked_utc должен иметь формат YYYY-MM-DDTHH:MM:SSZ');
    }
    if (!row.reviewer) warn('пустой reviewer — нужна независимая проверка роли Archivist');

    const joined = Object.values(row).join(' ').toLowerCase();
    if (PRIVATE_MARKERS.some((marker) => joined.includes(marker))) fail('найден признак личного адреса в строке');
  });

  return {
    errors,
    warnings,
    rows: rows.length,
    summary: {
      unique_candidates: urls.size,
      verified_links: verifiedLinks,
      duplicates_removed: Math.max(0, rows.length - urls.size),
      permission_categories: byStatus,
      topic_clusters: byCluster,
    },
  };
}

function main() {
  const path = process.argv[2] || 'coordination/growth/telegram-community-map.csv';
  const text = fs.readFileSync(path, 'utf8');
  const result = validateMap(text);
  const report = { файл: path, строк_данных: result.rows, ...result.summary, ошибки: result.errors, предупреждения: result.warnings };
  console.log(JSON.stringify(report, null, 2));
  if (result.errors.length > 0) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
