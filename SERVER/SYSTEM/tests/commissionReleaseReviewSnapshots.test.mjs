import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildCompanyProfitReleaseSnapshots, buildSellerCommissionReleaseSnapshots, getCommissionReleaseAuditEvidence,
} from '../services/commissionReleaseReviewSnapshot.service.js';
import { formatSnapshotValue, snapshotFieldLabel } from '../../../CLIENT/SYSTEM/src/utils/reviewSnapshotFormat.js';
import { getSavedReviewRevisions } from '../../../CLIENT/SYSTEM/src/utils/reviewRevisionHistory.js';

const release = {
  lot_project_commission_id: 120001, lot_project_commission_release_id: 120004,
  lot_project_listing_id: 60064, lot_project_listing_unit_id: 'LA-1806',
  lot_project_account_id: 120001, commission_rate: '4.0000', commission_base_amount: '780000.00',
  gross_commission_amount: '31200.00', release_stage: '4th Release', release_percent: '15.00',
  gross_release_amount: '4680.00', deduction_amount: '50.00', net_release_amount: '4630.00',
  release_status: 'Eligible',
};
const receipt = {
  referenceNumber: '001234567890', receiptDate: '2026-11-25',
  bankName: 'Example Bank', accountNumber: '0011226789', witnessName: 'Witness',
};
const releaseDate = '2026-11-24';

test('review values distinguish IDs, references, private accounts, amounts, dates, and missing evidence', () => {
  for (const [key, label, id] of [
    ['commissionId', 'Commission Record ID', 120001],
    ['releaseId', 'Release Record ID', '120004'],
    ['receiptId', 'Receipt Record ID', 60013],
    ['lot_project_commission_receipt_id', 'Receipt Record ID', '60013'],
  ]) {
    assert.equal(snapshotFieldLabel(key), label);
    assert.equal(formatSnapshotValue(key, id), `ID #${id}`);
  }
  assert.equal(formatSnapshotValue('listingId', '60064'), 'ID #60064');
  assert.equal(formatSnapshotValue('receiptReference', receipt.referenceNumber), receipt.referenceNumber);
  assert.equal(formatSnapshotValue('referenceId', '12345678901234567890'), '12345678901234567890');
  assert.equal(formatSnapshotValue('paymentReference', 'REF_0001'), 'REF_0001');
  assert.equal(formatSnapshotValue('buyer_contact_number', '09171234567'), '09171234567');
  assert.equal(formatSnapshotValue('bankAccountNo', receipt.accountNumber), '••••6789');
  assert.equal(formatSnapshotValue('accountNumber', '1234'), '••••');
  assert.equal(formatSnapshotValue('accountNumber', 'Not applicable'), 'Not Applicable');
  assert.equal(formatSnapshotValue('actualReleaseAmount', '4630.00'), '₱4,630.00');
  assert.equal(formatSnapshotValue('receiptTotal', 0), '₱0.00');
  assert.equal(formatSnapshotValue('commissionRate', '4.0000'), '4%');
  assert.equal(formatSnapshotValue('paymentMethod', 'bank_transfer'), 'Bank Transfer');
  assert.equal(formatSnapshotValue('paymentMethod', 'GCash'), 'GCash');
  assert.equal(formatSnapshotValue('receiptDate', releaseDate), 'Nov 24, 2026');
  assert.equal(formatSnapshotValue('total', 1200), '1,200');
  assert.equal(formatSnapshotValue('receiptTotal', undefined), 'Not captured in original review snapshot');
  assert.equal(formatSnapshotValue('receiptTotal', null), 'Not Set');
});

test('seller release snapshots distinguish gross commission, deductions, net payout, and receipt values', () => {
  const { beforeSnapshot, afterSnapshot } = buildSellerCommissionReleaseSnapshots({
    release, sellerName: 'Seller', actualReleaseDate: releaseDate, releasedByUserId: 19,
    releaseEntryMode: 'historical', receipt, receiptId: 60013, paymentMethod: 'bank_transfer',
  });
  assert.equal(beforeSnapshot.status, 'Eligible');
  assert.equal(beforeSnapshot.actualReleaseAmount, null);
  assert.equal(beforeSnapshot.receiptId, null);
  assert.equal(afterSnapshot.status, 'Released');
  assert.equal(afterSnapshot.grossCommissionAmount, 31200);
  assert.equal(afterSnapshot.grossReleaseAmount, 4680);
  assert.equal(afterSnapshot.deductionAmount, 50);
  assert.equal(afterSnapshot.actualReleaseAmount, 4630);
  assert.equal(afterSnapshot.receiptTotal, 4630);
  assert.equal(afterSnapshot.receiptId, 60013);
  assert.equal(afterSnapshot.receiptReference, receipt.referenceNumber);
  assert.equal(afterSnapshot.actualReleaseDate, releaseDate);
  assert.equal(afterSnapshot.receiptDate, receipt.receiptDate);
  assert.equal(afterSnapshot.releaseEntryMode, 'historical');
  assert.equal(afterSnapshot.bankAccountNumber, '••••6789');
  assert.equal(JSON.stringify(afterSnapshot).includes(receipt.accountNumber), false);
});

test('cash and Company Profit snapshots use their saved evidence without inventing a receipt row', () => {
  const cashReceipt = { ...receipt, bankName: 'Not applicable (Cash)', accountNumber: 'Not applicable' };
  const { afterSnapshot } = buildSellerCommissionReleaseSnapshots({
    release, actualReleaseDate: releaseDate, releasedByUserId: 19, releaseEntryMode: 'live',
    receipt: cashReceipt, receiptId: 60013, paymentMethod: 'cash', batchId: 'example-batch',
  });
  assert.equal(afterSnapshot.batchId, 'example-batch');
  assert.equal(afterSnapshot.paymentMethod, 'cash');
  assert.equal(afterSnapshot.bankAccountNumber, null);
  assert.equal(afterSnapshot.bankName, null);

  const profit = buildCompanyProfitReleaseSnapshots({
    release: { id: 99, release_status: 'Pending', release_amount: '1560.00', release_stage: '4th Release' },
    profit: { lot_project_account_id: 120001, gross_profit_snapshot: '10400.00', payee_name_snapshot: 'Example Company' },
    date: releaseDate, actorId: 19, paymentMethod: 'cash',
    paymentReference: cashReceipt.referenceNumber, receipt: cashReceipt,
  });
  assert.equal(profit.beforeSnapshot.actualReleaseAmount, null);
  assert.equal(profit.beforeSnapshot.payee, null);
  assert.equal(profit.afterSnapshot.payee, 'Example Company');
  assert.equal(profit.afterSnapshot.grossProfitAmount, 10400);
  assert.equal(profit.afterSnapshot.actualReleaseAmount, 1560);
  assert.equal(profit.afterSnapshot.paymentReference, cashReceipt.referenceNumber);
  assert.equal(profit.afterSnapshot.receiptDate, cashReceipt.receiptDate);
  assert.equal(Object.hasOwn(profit.afterSnapshot, 'receiptId'), false);
  assert.equal(Object.hasOwn(profit.afterSnapshot, 'receiptTotal'), false);
});

const historicalReview = () => ({
  action_key: 'commission.release', entity_type: 'lot_project_commission', entity_id: '120001',
  initiated_by_user_id: 19, lot_project_id: 6, created_at: '2026-11-24 03:50:12', revision: 1,
  before_snapshot_json: { commissionId: 120001, releaseId: 120004, receiptId: null, status: 'Eligible' },
  after_snapshot_json: { commissionId: 120001, releaseId: 120004, receiptId: 60013, batchId: 'example-batch', status: 'Released' },
});
const auditEvidence = {
  releaseId: 120004, receiptId: 60013, batchId: 'example-batch', projectId: 6,
  amount: 4680, reference: 'CASH-EXAMPLE', paymentMethod: 'cash',
};

test('legacy release evidence matches exact IDs and remains separate from saved revisions', async () => {
  const review = historicalReview();
  const original = structuredClone(review);
  const connection = {
    query: async (sql, params) => {
      assert.match(sql, /SELECT metadata_json FROM audit_logs/);
      assert.deepEqual(params, ['120001', 19, review.created_at, review.created_at]);
      return [[
        { metadata_json: JSON.stringify({ ...auditEvidence, receiptId: 60014 }) },
        { metadata_json: { ...auditEvidence, projectId: 8 } },
        { metadata_json: auditEvidence },
      ]];
    },
  };
  assert.deepEqual(await getCommissionReleaseAuditEvidence(connection, review), {
    actualReleaseAmount: 4680, receiptReference: 'CASH-EXAMPLE', receiptDate: null, paymentMethod: 'cash',
  });
  assert.deepEqual(review, original);
  const [version] = getSavedReviewRevisions({ before: review.before_snapshot_json, after: review.after_snapshot_json });
  assert.equal(version.after.actualReleaseAmount, undefined);
  assert.equal(formatSnapshotValue('receiptId', version.after.receiptId), 'ID #60013');
});

test('missing and ambiguous audit sources do not fill historical values', async () => {
  const review = historicalReview();
  const connection = { query: async () => [[{ metadata_json: auditEvidence }, { metadata_json: auditEvidence }]] };
  assert.equal(await getCommissionReleaseAuditEvidence(connection, review), null);
  assert.equal(await getCommissionReleaseAuditEvidence({ query: async () => [[]] }, review), null);
  assert.equal(await getCommissionReleaseAuditEvidence({
    query: async () => assert.fail('complete reviews do not query historical evidence'),
  }, { ...review, after_snapshot_json: { ...review.after_snapshot_json, actualReleaseAmount: 4680 } }), null);
});

test('each release entry point records the snapshot before committing its transaction', () => {
  const controller = name => readFileSync(new URL(
    `../controllers/Lot_Projects/Commissions/${name}.controller.js`, import.meta.url
  ), 'utf8');
  const seller = controller('Commissions');
  const company = controller('NetworkCompanyProfit');
  const batch = controller('InHouseBulkRelease');
  assert.match(seller, /releaseSnapshots = buildSellerCommissionReleaseSnapshots[\s\S]*?createOperationalReview[\s\S]*?\.\.\.\(releaseSnapshots[\s\S]*?connection\.commit/);
  assert.match(seller, /actualReleaseAmount: roundFinancialMoney\(nextReleased - currentReleased\)/);
  assert.match(company, /createOperationalReview[\s\S]*?\.\.\.buildCompanyProfitReleaseSnapshots[\s\S]*?connection\.commit/);
  assert.match(batch, /createOperationalReview[\s\S]*?\.\.\.buildSellerCommissionReleaseSnapshots[\s\S]*?createOperationalReview[\s\S]*?\.\.\.buildCompanyProfitReleaseSnapshots[\s\S]*?connection\.commit/);
});
