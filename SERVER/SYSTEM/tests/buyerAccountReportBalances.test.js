import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAccountReportLedger, loadProjectCommissionBalances } from '../controllers/Lot_Projects/Dashboard/accountReportLedger.js';
import { companyProfitStageStatus, countPendingBulkRecipients, isCompanyProfitSourcePayable } from '../services/inHouseBulkReleasePolicy.js';
import { buyerAccountListingPath } from '../../../CLIENT/SYSTEM/src/utils/buyerAccountLinks.js';

test('collectibles carry forward by buyer account while cash and refunds follow their transaction dates', () => {
  const terms = { soa_downpayment_terms: 2, soa_downpayment_percentage: 20, soa_dp_discount_percentage: 10 };
  const accounts = [
    { ...terms, account_id: 10, current_account_id: 11, account_status: 'cancelled',
      lot_project_listing_tcp: 100000, reservation_date: '2026-01-03', cancellation_date: '2026-03-06',
      cash_collected_at_cancellation: 18000, refund_amount: 4000, refund_date: '2026-04-07' },
    { ...terms, account_id: 11, current_account_id: 11, account_status: 'active',
      lot_project_listing_tcp: 150000, reservation_date: '2026-03-15' },
  ];
  const payments = [
    { account_id: 10, paid_on: '2026-01-05', payment_count: 1, cash: 9000, downpayment: 9000 },
    { account_id: 10, paid_on: '2026-02-05', payment_count: 1, cash: 9000, downpayment: 9000 },
    { account_id: 11, paid_on: '2026-03-18', payment_count: 1, cash: 13500, downpayment: 13500 },
    { account_id: 11, paid_on: '2026-04-20', payment_count: 1, cash: 13500, downpayment: 13500 },
  ];
  const cutoffs = [
    { period: '2026-02', date: '2026-02-28' }, { period: '2026-03', date: '2026-03-31' },
    { period: '2026-04', date: '2026-04-30' },
  ];
  const today = '2026-05-05';
  const report = buildAccountReportLedger(accounts, payments, { from: '2026-02-01', to: '2026-04-30', groupBy: 'month' }, cutoffs, today);
  assert.deepEqual(report.balanceRows.map(row => row.outstandingValue), [80000, 135000, 120000]);
  assert.equal(report.net, 120000);
  assert.equal(report.gross, 123000);
  assert.equal(report.currentDiscount, 3000);
  assert.equal(report.refunds, 4000);
  assert.deepEqual(report.collectionRows.map(row => row.collected_amount), [9000, 13500, 13500]);
  assert.equal(report.history.get('10').cash, 18000);
  assert.equal(report.history.get('10').progress, 20);
  const narrow = buildAccountReportLedger(accounts, payments, { from: '2026-02-01', to: '2026-02-28', groupBy: 'month' }, [cutoffs[0]], today);
  assert.equal(narrow.net, report.net);
  assert.equal(narrow.refunds, 0);
  assert.deepEqual(narrow.balanceRows[0], report.balanceRows[0]);
});

test('current balances handle no payments, reservation-only cash, overdue partials, advances, and interest-bearing terms', () => {
  const accounts = [
    { account_id: 20, current_account_id: 20, account_status: 'active', lot_project_listing_tcp: 80000,
      reservation_date: '2026-01-01', soa_downpayment_terms: 1, soa_downpayment_percentage: 0 },
    { account_id: 21, current_account_id: 21, account_status: 'active', lot_project_listing_tcp: 50000,
      reservation_date: '2026-01-01', soa_reservation_fee: 10000, soa_downpayment_terms: 1, soa_downpayment_percentage: 0 },
    { account_id: 22, current_account_id: 22, account_status: 'active', lot_project_listing_tcp: 120000,
      reservation_date: '2026-01-01', overdue_schedule_count: 2, soa_downpayment_terms: 1, soa_downpayment_percentage: 0 },
    { account_id: 23, current_account_id: 23, account_status: 'active', lot_project_listing_tcp: 30000,
      reservation_date: '2026-01-01', soa_downpayment_terms: 1, soa_downpayment_percentage: 0 },
    { account_id: 24, current_account_id: 24, account_status: 'active', lot_project_listing_tcp: 200000,
      reservation_date: '2026-01-01', annual_interest_rate: 12, soa_downpayment_terms: 1, soa_downpayment_percentage: 0 },
  ];
  const payments = [
    { account_id: 21, paid_on: '2026-02-01', payment_count: 1, cash: 10000, downpayment: 0 },
    { account_id: 22, paid_on: '2026-03-01', payment_count: 1, cash: 20000, downpayment: 20000 },
    { account_id: 23, paid_on: '2026-04-01', payment_count: 1, cash: 50000, downpayment: 50000 },
    { account_id: 24, paid_on: '2026-04-15', payment_count: 1, cash: 20000, downpayment: 20000 },
  ];
  const report = buildAccountReportLedger(accounts, payments,
    { from: '2026-02-01', to: '2026-04-30', groupBy: 'month' },
    [{ period: '2026-04', date: '2026-04-30' }], '2026-05-01');
  assert.equal(report.gross, 400000);
  assert.equal(report.net, 400000);
  assert.equal(report.collectionRows.reduce((sum, row) => sum + row.collected_amount, 0), 100000);
  const shorterRange = buildAccountReportLedger(accounts, payments,
    { from: '2026-04-01', to: '2026-04-30', groupBy: 'month' }, [], '2026-05-01');
  assert.equal(shorterRange.net, report.net);
  assert.equal(shorterRange.collectionRows.reduce((sum, row) => sum + row.collected_amount, 0), 70000);
});

test('cash received includes interest and penalties while only principal reduces the lot balance', () => {
  const date = '2026-04-01';
  const [account] = [{ account_id: 1, current_account_id: 1, account_status: 'active',
    lot_project_listing_tcp: 530000, reservation_date: '2026-01-01' }];
  const [payment] = [{ account_id: 1, paid_on: date, payment_count: 1,
    cash: 10127.12, interest: 100, penalty: 38.24 }];
  const report = buildAccountReportLedger([account], [payment], { from: date, to: date, groupBy: 'day' },
    [{ period: date, date }], date);
  assert.equal(report.net, 520011.12);
  assert.equal(report.balanceRows[0].outstandingValue, 520011.12);
  assert.equal(report.collectionRows[0].collected_amount, 10127.12);
  assert.equal(report.collectionRows[0].principal_amount, 9988.88);
});

test('commission balances reconcile live stages and deduplicate legacy archive snapshots', async () => {
  const live = { lot_project_commission_id: 1, gross_commission_amount: 100000, released_commission_amount: 20000 };
  const archived = { lot_project_commission_id: 2, gross_commission_amount: 10000 };
  const stage = (id, status, net) => ({
    lot_project_commission_id: id, lot_project_commission_release_id: id * 100000 + net + (status === 'Forfeited on Cancellation' ? 1 : 0),
    release_status: status, net_release_amount: net,
  });
  const liveStages = [
    stage(1, 'Released', 20000), stage(1, 'Earned on Cancellation', 10000), stage(1, 'Forfeited on Cancellation', 70000),
  ];
  const connection = { async query(sql) {
    if (sql.includes('information_schema.TABLES')) return [[{ total: 1 }]];
    if (sql.includes('commission_snapshot')) return [[{ commission_snapshot: JSON.stringify([live, archived]),
      commission_release_snapshot: JSON.stringify([...liveStages, stage(2, 'Released', 5000), stage(2, 'Forfeited on Cancellation', 5000)]) }]];
    if (sql.includes('JOIN lot_project_commissions')) return [liveStages];
    return [[live]];
  } };
  const report = await loadProjectCommissionBalances(connection, 5, { hasReleases: true });
  assert.equal(report.totalCommission, 110000);
  assert.equal(report.releasedCommission, 25000);
  assert.equal(report.forfeitedCommission, 75000);
  assert.equal(report.earnedOnCancellation, 10000);
  assert.equal(report.netRemainingCommission, 10000);
});

test('approved cancellation stages stay payable, forfeited stages skip release, and old links target the account', () => {
  assert.equal(companyProfitStageStatus('Released', 'cancelled', 'Forfeited on Cancellation'), 'Released');
  assert.equal(companyProfitStageStatus('Pending', 'cancelled', 'Earned on Cancellation'), 'Earned on Cancellation');
  assert.equal(companyProfitStageStatus('Pending', 'cancelled', 'Forfeited on Cancellation'), 'Forfeited on Cancellation');
  assert.equal(companyProfitStageStatus('Pending', 'cancelled', 'Pending'), 'Cancellation Review');
  assert.equal(isCompanyProfitSourcePayable('cancelled', 'Eligible'), false);
  assert.equal(countPendingBulkRecipients('Earned on Cancellation', ['Released', 'Earned on Cancellation', 'Forfeited on Cancellation']), 2);
  assert.equal(buyerAccountListingPath('qa-project', 5), '/portal/lot-projects/qa-project/listings/5?tab=unit');
  assert.equal(buyerAccountListingPath('qa-project', 5, 10), '/portal/lot-projects/qa-project/listings/5/accounts/10?tab=unit');
});
