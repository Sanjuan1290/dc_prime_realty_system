import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  calculateCancellationSettlement,
  normalizeCancellationRefundType,
} from '../controllers/Lot_Projects/Listings/Listings.controller.js';
import { settleCancellationCommissionStages } from '../services/lotProjectAccount.service.js';
import { getAccountPaymentProgress } from '../controllers/Lot_Projects/Dashboard/accountReportLedger.js';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dirname, '..', '..', '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('cancellation settlement calculates refund and discontinued amounts from verified collections', () => {
  assert.equal(normalizeCancellationRefundType('PARTIAL_REFUND'), 'partial_refund');

  const partial = calculateCancellationSettlement({
    cashCollected: 500000,
    body: {
      cancellationRefundType: 'partial_refund',
      refundAmount: 250000,
      refundDate: '2026-07-19',
      refundReference: 'REF-250K',
    },
  });
  assert.equal(partial.refundAmount, 250000);
  assert.equal(partial.discontinuedAmount, 250000);
  assert.equal(partial.legacyCancellationType, 'discontinued');

  const full = calculateCancellationSettlement({
    cashCollected: 500000,
    body: { cancellationRefundType: 'full_refund', refundAmount: 1, refundDate: '2026-07-19' },
  });
  assert.equal(full.refundAmount, 500000);
  assert.equal(full.discontinuedAmount, 0);
  assert.equal(full.legacyCancellationType, 'refunded');
  assert.equal(full.refundDate, '2026-07-19');
  assert.equal(full.refundReference, null);

  const none = calculateCancellationSettlement({
    cashCollected: 500000,
    body: { cancellationRefundType: 'no_refund', refundAmount: 500000 },
  });
  assert.equal(none.refundAmount, 0);
  assert.equal(none.discontinuedAmount, 500000);
  assert.equal(none.refundDate, null);
});

test('positive refund settlements require a real, non-future payment date', () => {
  const settle = refundDate => calculateCancellationSettlement({
    cashCollected: 359738,
    body: { cancellationRefundType: 'partial_refund', refundAmount: 150000, refundDate },
  });
  assert.equal(settle('2026-07-19').refundAmount, 150000);
  for (const missingOrInvalid of [undefined, '', '2026-02-30', '2026-07-19T15:00:00']) {
    assert.throws(() => settle(missingOrInvalid), /actual refund payment date/);
  }
  assert.throws(() => settle('2099-01-01'), /cannot be in the future/);
});

for (const [layout, accountId] of [['single', 71], ['combined', 72]]) {
  for (const [refundType, expectedRetained] of [['no_refund', 500000], ['partial_refund', 350000], ['full_refund', 0]]) {
    test(`${layout} ${refundType} preserves paid and held earnings while forfeiting unreached stages`, async () => {
      const progress = getAccountPaymentProgress({ lot_project_listing_tcp: 1000000 },
        [{ paid_on: '2026-07-19', cash: 500000, interest: 40000, penalty: 10000 }], '2026-07-19');
      assert.equal(progress.paymentPercent, 45);
      const settlement = calculateCancellationSettlement({
        cashCollected: progress.verifiedCash,
        body: { cancellationRefundType: refundType, refundAmount: 150000, refundDate: '2026-07-19' },
      });
      assert.equal(settlement.discontinuedAmount, expectedRetained);
      const stages = new Map([
        [1, { release_stage: '1st Release', release_trigger_percent: 20, release_status: 'Released' }],
        [2, { release_stage: '2nd Release', release_trigger_percent: 40, release_status: 'Eligible' }],
        [3, { release_stage: '3rd Release', release_trigger_percent: 45, release_status: 'On Hold' }],
        [4, { release_stage: '4th Release', release_trigger_percent: 50, release_status: 'Eligible' }],
        [5, { release_stage: 'Retention', release_trigger_percent: 100, release_status: 'On Hold' }],
      ]);
      const connection = { async query(sql, params) {
        if (sql.includes('information_schema.TABLES')) return [[{ total: 1 }]];
        if (sql.includes('SELECT lot_project_commission_id, commission_base_amount')) {
          assert.equal(params[2], accountId);
          return [[{ lot_project_commission_id: 10, commission_base_amount: 1000000 }]];
        }
        if (sql.includes('SELECT *')) return [[...stages].map(([id, row]) => ({ lot_project_commission_release_id: id, ...row }))];
        if (sql.includes('UPDATE lot_project_commission_releases')) {
          const [next, , , id, previous] = params;
          assert.equal(stages.get(id).release_status, previous);
          stages.get(id).release_status = next;
          return [{ affectedRows: 1 }];
        }
        if (sql.includes('AS earned_count')) return [[{ released_amount: 10000, earned_unreleased_amount: 20000, earned_count: 2 }]];
        if (sql.includes('UPDATE lot_project_commissions')) return [{ affectedRows: 1 }];
        assert.fail('Unexpected settlement query');
      } };
      await settleCancellationCommissionStages(connection, {
        accountId, listingId: 3, clientProfileId: 4, retainedAmount: settlement.discontinuedAmount,
        paymentPercent: progress.paymentPercent,
      });
      assert.deepEqual([...stages.values()].map(row => row.release_status),
        ['Released', 'Earned on Cancellation', 'On Hold', 'Forfeited on Cancellation', 'Forfeited on Cancellation']);
    });
  }
}

test('partial refund rejects zero, full, and overpayment values', () => {
  assert.throws(
    () => calculateCancellationSettlement({ cashCollected: 500000, body: { cancellationRefundType: 'partial_refund', refundAmount: 0 } }),
    /greater than zero/i
  );
  assert.throws(
    () => calculateCancellationSettlement({ cashCollected: 500000, body: { cancellationRefundType: 'partial_refund', refundAmount: 500000 } }),
    /less than verified payments/i
  );
  assert.throws(
    () => calculateCancellationSettlement({ cashCollected: 500000, body: { cancellationRefundType: 'partial_refund', refundAmount: 500001 } }),
    /cannot exceed verified payments/i
  );
});

test('migration stores settlement amounts and immutable cancelled-sale archives', () => {
  const migration = read('SERVER/SYSTEM/migrations/20260719_cancellation_settlement_financial_archive.sql');
  assert.match(migration, /ADD COLUMN refund_amount DECIMAL\(14,2\)/i);
  assert.match(migration, /ADD COLUMN discontinued_amount DECIMAL\(14,2\)/i);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS lot_project_cancelled_sale_archives/i);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS lot_project_archived_commission_releases/i);
  assert.match(migration, /UNIQUE KEY uq_archived_commission_source_release/i);
});

test('Change to Available retains buyer, payment, document, and commission rows', () => {
  const controller = read('SERVER/SYSTEM/controllers/Lot_Projects/Listings/Listings.controller.js');
  const accountService = read('SERVER/SYSTEM/services/lotProjectAccount.service.js');

  assert.match(controller, /recordsRetained: true/);
  assert.match(controller, /closeCancelledAccountAndReleaseListing/);
  assert.doesNotMatch(
    controller.slice(controller.indexOf('const clearListingSaleDataForAvailable'), controller.indexOf('const syncListingInterestToUnlockedSoa')),
    /DELETE FROM lot_project_(payments|payment_schedules|client_documents|client_profiles|commissions)/i
  );
  assert.match(accountService, /SET current_account_id = NULL/);
  assert.match(accountService, /lot_project_client_profile_status = 'cancelled'/);
});

test('cancelled commission settlement preserves released stages and earns reached milestones', () => {
  const accountService = read('SERVER/SYSTEM/services/lotProjectAccount.service.js');
  assert.match(accountService, /if \(release\.release_status === 'Released' \|\| release\.release_status === 'Cancelled'\) continue/);
  assert.match(accountService, /Earned on Cancellation/);
  assert.match(accountService, /Forfeited on Cancellation/);
  assert.match(accountService, /release_trigger_percent/);
});

test('Lot Project Business Snapshot exposes refunded and discontinued totals', () => {
  const dashboardController = read('SERVER/SYSTEM/controllers/Lot_Projects/Dashboard/Dashboard.controller.js');
  const dashboardPage = read('CLIENT/SYSTEM/src/pages/Lot_Projects/Reports.jsx');

  assert.match(dashboardController, /AS totalRefundedAmount/i);
  assert.match(dashboardController, /AS totalDiscontinuedAmount/i);
  assert.match(dashboardController, /totalRefundedAmount: accountLedger\?\.refunds \?\? toNumber/i);
  assert.match(dashboardController, /totalDiscontinuedAmount: toNumber/i);
  assert.match(dashboardPage, /label: 'Refunded Amount'/i);
  assert.match(dashboardPage, /label: 'Discontinued Amount'/i);
});

test('seller income and receipt reports include archived released commissions', () => {
  const accreditedController = read('SERVER/SYSTEM/controllers/System/accredited.controller.js');
  assert.match(accreditedController, /FROM lot_project_archived_commission_releases archived/i);
  assert.match(accreditedController, /UNION ALL/i);
  assert.match(accreditedController, /isArchived/i);
});



