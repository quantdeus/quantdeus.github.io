'use strict';
const fs = require('fs');
const path = require('path');
const DEFAULT_SCORECARD = path.join(process.cwd(), 'coordination', 'economics', 'scorecard.json');

function nonNegativeNumber(value) {
  if (value === null || value === undefined || value === '' ||
      (typeof value !== 'number' && typeof value !== 'string')) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}
function nonNegativeInteger(value) {
  const number = nonNegativeNumber(value);
  return number !== null && Number.isInteger(number) ? number : null;
}
function round(value) {
  return value === null || value === undefined ? null : Math.round((value + Number.EPSILON) * 100) / 100;
}
function percentage(numerator, denominator) {
  if (numerator === null || denominator === null || denominator <= 0) return null;
  return round((numerator / denominator) * 100);
}
function ratio(numerator, denominator) {
  if (numerator === null || denominator === null || denominator <= 0) return null;
  return round(numerator / denominator);
}
function validPeriod(period) {
  return typeof period === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
}

function calculateFinancialRow(row) {
  const grossRevenue = nonNegativeNumber(row.gross_revenue);
  const refunds = nonNegativeNumber(row.refunds);
  const directCosts = nonNegativeNumber(row.direct_costs);
  const operatingExpenses = nonNegativeNumber(row.operating_expenses);
  const marketingSpend = nonNegativeNumber(row.marketing_spend);
  const paidOrders = nonNegativeInteger(row.paid_orders);
  const newPaidCustomers = nonNegativeInteger(row.new_paid_customers);
  const attributedGrossRevenue = nonNegativeNumber(row.attributed_gross_revenue);
  const attributedRefunds = nonNegativeNumber(row.attributed_refunds);
  const attributedNewPaidCustomers = nonNegativeInteger(row.attributed_new_paid_customers);
  const communityGrossRevenue = nonNegativeNumber(row.community_attributed_gross_revenue);
  const communityRefunds = nonNegativeNumber(row.community_attributed_refunds);
  const communityMarketingSpend = nonNegativeNumber(row.community_marketing_spend);
  const communityPaidCustomers = nonNegativeInteger(row.community_paid_customers);
  const netRevenue = grossRevenue !== null && refunds !== null ? round(grossRevenue - refunds) : null;
  const grossProfit = netRevenue !== null && directCosts !== null ? round(netRevenue - directCosts) : null;
  const operatingProfit = grossProfit !== null && operatingExpenses !== null ? round(grossProfit - operatingExpenses) : null;
  const attributedNetRevenue = attributedGrossRevenue !== null && attributedRefunds !== null
    ? round(attributedGrossRevenue - attributedRefunds) : null;
  const communityNetRevenue = communityGrossRevenue !== null && communityRefunds !== null
    ? round(communityGrossRevenue - communityRefunds) : null;

  return {
    period: row.period || null,
    currency: typeof row.currency === 'string' && /^[A-Z]{3}$/i.test(row.currency) ? row.currency.toUpperCase() : 'UNKNOWN',
    gross_revenue: grossRevenue, refunds, net_revenue: netRevenue,
    direct_costs: directCosts, gross_profit: grossProfit,
    operating_expenses: operatingExpenses, operating_profit: operatingProfit,
    gross_margin_pct: percentage(grossProfit, netRevenue),
    operating_margin_pct: percentage(operatingProfit, netRevenue),
    paid_orders: paidOrders, new_paid_customers: newPaidCustomers,
    average_net_revenue_per_order: ratio(netRevenue, paidOrders),
    marketing_spend: marketingSpend,
    attributed_gross_revenue: attributedGrossRevenue,
    attributed_refunds: attributedRefunds,
    attributed_net_revenue: attributedNetRevenue,
    attributed_new_paid_customers: attributedNewPaidCustomers,
    marketing_roas: ratio(attributedNetRevenue, marketingSpend),
    customer_acquisition_cost: ratio(marketingSpend, attributedNewPaidCustomers),
    community_attributed_gross_revenue: communityGrossRevenue,
    community_attributed_refunds: communityRefunds,
    community_attributed_net_revenue: communityNetRevenue,
    community_marketing_spend: communityMarketingSpend,
    community_paid_customers: communityPaidCustomers,
    community_marketing_roas: ratio(communityNetRevenue, communityMarketingSpend),
    community_customer_acquisition_cost: ratio(communityMarketingSpend, communityPaidCustomers),
    evidence: Array.isArray(row.evidence) ? row.evidence.filter(x => typeof x === 'string') : []
  };
}

function calculateCommunityRow(row) {
  const membersStart = nonNegativeInteger(row.members_start);
  const newMembers = nonNegativeInteger(row.new_members);
  const membersEnd = nonNegativeInteger(row.members_end);
  const activeMembers = nonNegativeInteger(row.active_members);
  const eligibleCohort = nonNegativeInteger(row.eligible_cohort_members);
  const retainedCohort = nonNegativeInteger(row.retained_cohort_members);
  const newMembersWhoContributed = nonNegativeInteger(row.new_members_who_contributed);
  const activeContributors = nonNegativeInteger(row.active_contributors);
  const qualifiedLeads = nonNegativeInteger(row.qualified_leads);
  const paidCustomers = nonNegativeInteger(row.paid_customers_from_community);
  const referrals = nonNegativeInteger(row.referrals);
  const netMemberGrowth = membersStart !== null && membersEnd !== null ? membersEnd - membersStart : null;
  return {
    period: row.period || null,
    members_start: membersStart, new_members: newMembers, members_end: membersEnd,
    net_member_growth: netMemberGrowth,
    member_growth_pct: percentage(netMemberGrowth, membersStart),
    active_members: activeMembers,
    active_member_rate_pct: percentage(activeMembers, membersEnd),
    eligible_cohort_members: eligibleCohort, retained_cohort_members: retainedCohort,
    cohort_retention_pct: percentage(retainedCohort, eligibleCohort),
    new_members_who_contributed: newMembersWhoContributed,
    new_member_contribution_activation_pct: percentage(newMembersWhoContributed, newMembers),
    active_contributors: activeContributors,
    active_contributor_rate_pct: percentage(activeContributors, activeMembers),
    qualified_leads: qualifiedLeads, paid_customers_from_community: paidCustomers,
    community_paid_conversion_pct: percentage(paidCustomers, qualifiedLeads),
    referrals,
    referrals_per_100_active_members: activeMembers !== null && activeMembers > 0 && referrals !== null
      ? round((referrals / activeMembers) * 100) : null,
    evidence: Array.isArray(row.evidence) ? row.evidence.filter(x => typeof x === 'string') : []
  };
}

function aggregateCurrencyRows(rows) {
  const keys = [
    'gross_revenue','refunds','net_revenue','direct_costs','gross_profit',
    'operating_expenses','operating_profit','marketing_spend','attributed_gross_revenue',
    'attributed_refunds','attributed_net_revenue','attributed_new_paid_customers',
    'paid_orders','community_attributed_net_revenue','community_marketing_spend',
    'community_paid_customers'
  ];
  const currencies = [...new Set(rows.filter(row => /^[A-Z]{3}$/.test(row.currency)).map(row => row.currency))].sort();
  return currencies.map(currency => {
    const group = rows.filter(row => row.currency === currency);
    const totals = {};
    for (const key of keys) {
      totals[key] = group.length > 0 && group.every(row => row[key] !== null)
        ? round(group.reduce((sum, row) => sum + row[key], 0)) : null;
    }
    totals.marketing_roas = ratio(totals.attributed_net_revenue, totals.marketing_spend);
    totals.customer_acquisition_cost = ratio(totals.marketing_spend, totals.attributed_new_paid_customers);
    totals.average_net_revenue_per_order = ratio(totals.net_revenue, totals.paid_orders);
    totals.gross_margin_pct = percentage(totals.gross_profit, totals.net_revenue);
    totals.operating_margin_pct = percentage(totals.operating_profit, totals.net_revenue);
    return { currency, periods: group.length, totals };
  });
}

function buildReport(input) {
  const scorecard = input || JSON.parse(fs.readFileSync(DEFAULT_SCORECARD, 'utf8'));
  const financialInput = Array.isArray(scorecard.financial_periods) ? scorecard.financial_periods : [];
  const communityInput = Array.isArray(scorecard.community_periods) ? scorecard.community_periods : [];
  const warnings = [];
  const seenFinance = new Set();
  for (const row of financialInput) {
    if (!validPeriod(row.period)) warnings.push('Invalid financial period: ' + String(row.period));
    if (!/^[A-Z]{3}$/i.test(String(row.currency || ''))) warnings.push('Missing/invalid currency for financial period: ' + String(row.period));
    const key = String(row.period) + '|' + String(row.currency || '').toUpperCase();
    if (seenFinance.has(key)) warnings.push('Duplicate financial period/currency: ' + key);
    seenFinance.add(key);
  }
  const seenCommunity = new Set();
  for (const row of communityInput) {
    if (!validPeriod(row.period)) warnings.push('Invalid community period: ' + String(row.period));
    if (seenCommunity.has(row.period)) warnings.push('Duplicate community period: ' + String(row.period));
    seenCommunity.add(row.period);
  }
  const financialPeriods = financialInput.map(calculateFinancialRow)
    .sort((a,b) => String(b.period).localeCompare(String(a.period)));
  const communityPeriods = communityInput.map(calculateCommunityRow)
    .sort((a,b) => String(b.period).localeCompare(String(a.period)));
  const latestFinancial = financialPeriods[0] || null;
  const latestCommunity = communityPeriods[0] || null;
  const incompleteFinance = financialPeriods.length === 0 || financialPeriods.some(row =>
    row.net_revenue === null || row.gross_profit === null || row.operating_profit === null
  );
  const incompleteCommunity = communityPeriods.length === 0 || communityPeriods.some(row =>
    row.members_end === null || row.active_members === null
  );
  return {
    schema_version: 1,
    status: !financialPeriods.length && !communityPeriods.length
      ? 'NO_DATA' : (warnings.length || incompleteFinance || incompleteCommunity ? 'PARTIAL' : 'READY'),
    currency_policy: 'Amounts are grouped by currency; different currencies are never added together.',
    unknown_policy: 'null means unknown or unverified; zero means a confirmed zero.',
    financial_periods: financialPeriods,
    financial_by_currency: aggregateCurrencyRows(financialPeriods),
    latest_financial: latestFinancial,
    community_periods: communityPeriods,
    latest_community: latestCommunity,
    data_quality: {
      financial_period_count: financialPeriods.length,
      community_period_count: communityPeriods.length,
      warnings
    }
  };
}

if (require.main === module) {
  try {
    console.log(JSON.stringify(buildReport(), null, 2));
  } catch (error) {
    console.error('Economics report failed: ' + error.message);
    process.exitCode = 1;
  }
}
module.exports = { buildReport, calculateFinancialRow, calculateCommunityRow, aggregateCurrencyRows };
