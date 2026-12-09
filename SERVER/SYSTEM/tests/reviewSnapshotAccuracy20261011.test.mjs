import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { enrichLegacyListingReviewSnapshots } from '../services/legacyListingReviewSnapshot.service.js';
import {
  approvalProposalSnapshots, formatSnapshotValue, isTechnicalReviewField, reviewComparisonSnapshots,
  savedSnapshotChangeSummary, snapshotFieldLabel, snapshotNumericType,
} from '../../../CLIENT/SYSTEM/src/utils/reviewSnapshotFormat.js';
import { REVIEW_ACTIONS } from '../config/reviewActions.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const src = (p) => readFileSync(resolve(root, p), 'utf8');
const listings = src('SERVER/SYSTEM/controllers/Lot_Projects/Listings/Listings.controller.js');
const imports = src('SERVER/SYSTEM/controllers/Lot_Projects/Listings/ListingImports.controller.js');
const center = src('CLIENT/SYSTEM/src/pages/System/ReviewCenter.jsx');
const diff = src('CLIENT/SYSTEM/src/components/Shared/ReviewSnapshotDiff.jsx');
const workflow = src('SERVER/SYSTEM/controllers/System/workflow.controller.js');
const pricingKeys = [
  'installmentPricePerSqm','cashPricePerSqm','netSellingPrice','legalMiscRate',
  'legalMiscAmount','tcp','reservationFee','annualInterestRate',
];
const snap = (obj) => ({ unitCode: 'LA-1806', status: 'available', lotType: 'corner', lotAreaSqm: 300, ...obj });
const savedBefore = snap({ installmentPricePerSqm: 2600, cashPricePerSqm: 2300, netSellingPrice: 780000, legalMiscRate: 10, legalMiscAmount: 78000, tcp: 858000, reservationFee: 50000, annualInterestRate: 0 });
const savedAfter = snap({ ...savedBefore, installmentPricePerSqm: 2660, netSellingPrice: 798000, legalMiscAmount: 79800, tcp: 877800 });
const oldReview = (o = {}) => ({
  action_key: 'listing.edit', revision: 1, entity_id: '1806', initiated_by_user_id: 77,
  created_at: '2026-10-11 02:10:00',
  before_snapshot_json: snap({}), after_snapshot_json: snap({}),
  ...o,
});
const auditConnection = (rows) => {
  const calls = [];
  return {
    calls,
    async query(sql, args) { calls.push({sql,args}); return [rows]; },
  };
};

test("Both listing edit paths capture actual saved prices and relationships", ()=>{const helper=src('SERVER/SYSTEM/services/listingReviewValues.service.js'),capture=src('SERVER/SYSTEM/services/listingReviewSnapshot.service.js');for(const key of pricingKeys)assert.ok(helper.includes(key),key);for(const value of ['captureListingReviewSnapshot(connection,existingListing.lot_project_listing_id)','...originalListingReviewSnapshot','...savedListingReviewSnapshot'])assert.ok(listings.includes(value),value);assert.ok(capture.includes('lot_project_listing_cadastral_lots'));assert.ok(capture.includes('lot_project_listing_documents'))});

test('listing create, delete and governed listing review include financial values', () => {
  const create = listings.slice(listings.indexOf("actionKey: 'listing.create'"),listings.indexOf('    await connection.commit();',listings.indexOf("actionKey: 'listing.create'")));
  const deletion = listings.slice(listings.indexOf('const deleteReview = await createOperationalReview'),listings.indexOf('    await connection.commit();',listings.indexOf('const deleteReview = await createOperationalReview')));
  assert.match(create, /listingReviewFinancialsAfterEdit/);
  assert.match(deletion, /storedListingReviewFinancials/);
  const governed = listings.slice(listings.indexOf('const governedBeforeSnapshot ='), listings.indexOf('    let inventoryReview ='));
  assert.match(governed,/storedListingReviewFinancials/);
  assert.match(governed,/isProtectedListing \? storedListingReviewFinancials/);
});

test('inventory review includes actual cadastral and document requirement changes', () => {
  assert.match(listings, /reviewCadastralDiff = \{/);
  assert.match(listings, /reviewDocumentsDiff = \{/);
  assert.match(listings, /reviewCadastralDiff\.before/);
  assert.match(listings, /reviewCadastralDiff\.after/);
  assert.match(listings, /reviewDocumentsDiff\.before/);
  assert.match(listings, /reviewDocumentsDiff\.after/);
});

test('bulk listing imports and reversals retain per-unit saved prices in reviews', () => {
  assert.match(imports, /listings: imported/);
  assert.match(imports, /removedUnits: removed/);
  assert.match(imports, /installmentPricePerSqm: row\.normalized\.installmentPricePerSqm/);
  assert.match(imports, /cashPricePerSqm: row\.normalized\.cashPricePerSqm/);
  assert.match(imports, /netSellingPrice: inserted\.pricing\.netSellingPrice/);
  assert.match(diff, /Show details for \{shown\.length\} records/);
});

test('price, count, percent and document values show correct readable values across ALL review roles', () => {
  assert.equal(snapshotNumericType('installmentPricePerSqm'), 'currency');
  assert.equal(formatSnapshotValue('installmentPricePerSqm', 2600), '₱2,600.00');
  assert.equal(formatSnapshotValue('installmentPricePerSqm', 2660), '₱2,660.00');
  assert.equal(formatSnapshotValue('netSellingPrice', 798000), '₱798,000.00');
  assert.equal(formatSnapshotValue('cashPricePerSqm', 2300), '₱2,300.00');
  assert.equal(formatSnapshotValue('annualInterestRate', 0), '0%');
  assert.equal(formatSnapshotValue('importedRows', 63), '63');
  assert.equal(formatSnapshotValue('isRequired', 1), 'Yes');
  assert.equal(formatSnapshotValue('isRequired', 0), 'No');
  assert.equal(formatSnapshotValue('documentId', 5, {lookups:{document:{5:'Proof of Income'}}}), 'Proof of Income');
});

test('payment bank account details are masked rather than exposed in read-only review snapshots', () => {
  assert.equal(formatSnapshotValue('accountNumber','1234567890123456'), '••••3456');
  assert.equal(formatSnapshotValue('bankAccountNumber','1234567890'), '••••7890');
  assert.equal(formatSnapshotValue('account_number','12345678'), '••••5678');
});

test('relational field labels match the people and records reviewers see', () => {
  const lookups = {user:{19:'Current name'},listing:{21:'Current unit'},seller:{19:'Seller record'},document:{5:'Proof of Income'}};
  assert.equal(snapshotFieldLabel('releasedByUserId'), 'Released By');
  assert.equal(snapshotFieldLabel('released_by_user_id'), 'Released By');
  assert.equal(snapshotFieldLabel('reviewed_by_user_id'), 'Reviewed By');
  assert.equal(snapshotFieldLabel('assignedAccreditedSellerId'), 'Assigned Seller');
  assert.equal(snapshotFieldLabel('document_id'), 'Document');
  assert.equal(snapshotFieldLabel('scheduleId'), 'Related SOA Entry');
  assert.equal(formatSnapshotValue('releasedByUserId', 19, { lookups, snapshot:{releasedByName:'Saved name'} }), 'Saved name');
  assert.equal(formatSnapshotValue('releasedByUserId', 19, { lookups }), 'Current name');
  assert.equal(formatSnapshotValue('releasedByUserId', 19), 'User #19');
  assert.equal(formatSnapshotValue('releasedByUserId', 0), 'Not Set');
  assert.equal(formatSnapshotValue('source_listing_id', 21, { lookups, snapshot:{sourceUnitId:'Historical unit'} }), 'Historical unit');
  assert.equal(formatSnapshotValue('receiptId', 60013, { lookups }), 'ID #60013');
  assert.equal(formatSnapshotValue('assignedAccreditedSellerId', 19, { lookups }), 'Seller record');
});

test('settlement, releases, buyer profiles, and configuration preserve saved value types', () => {
  for (const key of ['principalOutstanding','collectibleInterest','collectiblePenalties','interestAdjustment','totalPayable','monthlyIncome','secondBuyerMonthlyIncome','released','netRemaining']) {
    assert.equal(formatSnapshotValue(key,'2500'), '₱2,500.00', key);
  }
  assert.equal(formatSnapshotValue('receiptTotal',0), '₱0.00');
  assert.equal(formatSnapshotValue('receiptTotal',undefined), 'Not captured in original review snapshot');
  assert.equal(formatSnapshotValue('monthlyTerms','24'), '24');
  assert.equal(formatSnapshotValue('annualInterestRate','9.25'), '9.25%');
  assert.equal(formatSnapshotValue('isRequired',0), 'No');
  assert.equal(formatSnapshotValue('paymentEntryEmailNotificationEnabled',1), 'Yes');
  assert.equal(formatSnapshotValue('releaseEntryMode','live'), 'Live Entry');
  assert.equal(formatSnapshotValue('paymentMethod','online_transfer'), 'Online Transfer');
  assert.equal(formatSnapshotValue('description','proof_of_income'), 'proof_of_income');
  assert.equal(formatSnapshotValue('filename','proof_of_income'), 'proof_of_income');
  assert.equal(formatSnapshotValue('paymentReference','001_123456'), '001_123456');
});

test('comparison removes redundant unit fields and excludes storage metadata and numeric representation changes', () => {
  const sameUnit = {listingId:100,unitId:'LA-1806',unitCode:'LA-1806'};
  assert.deepEqual(reviewComparisonSnapshots(sameUnit,{...sameUnit,status:'Released'}),[
    {unitCode:'LA-1806'}, {unitCode:'LA-1806',status:'Released'},
  ]);
  assert.equal(sameUnit.listingId, 100);
  assert.equal(reviewComparisonSnapshots(sameUnit,{...sameUnit,listingId:101})[1].listingId, 101);
  assert.deepEqual(savedSnapshotChangeSummary(
    {amount:'4600.00',isRequired:'1',referenceId:'001',rows:[{grossCommission:'300.00',storageKey:'a'}]},
    {amount:4600,isRequired:true,referenceId:'1',rows:[{grossCommission:300,storageKey:'b'}]},
    isTechnicalReviewField,
  ), {changedFields:1,unavailableFields:0,complete:true});
});

test('APR proposals show saved business values and never manufacture a baseline', () => {
  assert.deepEqual(approvalProposalSnapshots({actorId:19,action:'payment.edit',reason:'Check amount',
    paymentId:60013,proposed:{amount:4680,method:'cash'},
  },'Check amount'), {before:null,after:{paymentId:60013,amount:4680,method:'cash'}});
  assert.deepEqual(approvalProposalSnapshots({actorId:19,action:'settings',settings:{releaseDayOne:12}}),
    {before:null,after:{releaseDayOne:12}});
  assert.deepEqual(approvalProposalSnapshots({before:{amount:0},after:{amount:25},reason:'Saved note'},'Updated note'),
    {before:{amount:0},after:{amount:25,proposalReason:'Saved note'}});
});

test('older single-revision listing review recovers exact prices only from uniquely matching historical audit data', async () => {
  const c = auditConnection([{metadata_json: JSON.stringify({before:savedBefore,after:savedAfter})}]);
  const review = oldReview();
  const restored = await enrichLegacyListingReviewSnapshots(c,review);
  assert.equal(restored.snapshotRecoveredFromAuditLog,true);
  assert.equal(restored.before_snapshot_json.installmentPricePerSqm,2600);
  assert.equal(restored.after_snapshot_json.installmentPricePerSqm,2660);
  assert.equal(restored.after_snapshot_json.netSellingPrice,798000);
  assert.equal(review.before_snapshot_json.installmentPricePerSqm,undefined);
  assert.equal(c.calls.length,1);
  assert.match(c.calls[0].sql,/module='Listings' AND action='update'/);
  assert.match(c.calls[0].sql,/entity_type='lot_project_listing'/);
  assert.match(c.calls[0].sql,/actor_user_id=\?/);
  assert.doesNotMatch(c.calls[0].sql,/^\s*(?:UPDATE|INSERT|DELETE)\b/i);
  assert.deepEqual(c.calls[0].args,['1806',77,'2026-10-11 02:10:00','2026-10-11 02:10:00']);
});

test('legacy recovery refuses ambiguous, mismatched, and revised events rather than guessing', async () => {
  const rows=[{metadata_json:JSON.stringify({before:savedBefore,after:savedAfter})}];
  for (const sourceRows of [[],rows.concat(rows),[{metadata_json:JSON.stringify({before:snap({...savedBefore,unitCode:'LA-9999'}),after:savedAfter})}]]) {
    const c = auditConnection(sourceRows);
    const review = oldReview();
    assert.equal(await enrichLegacyListingReviewSnapshots(c,review),review);
  }
  const c=auditConnection(rows);
  const revised=oldReview({revision:2});
  assert.equal(await enrichLegacyListingReviewSnapshots(c,revised),revised);
  assert.equal(c.calls.length,0);
});

test('all registered review features keep a read-only before-after view with truthful missing data messaging', () => {
  assert.ok(Object.keys(REVIEW_ACTIONS).length >= 30);
  for(const [key,def] of Object.entries(REVIEW_ACTIONS)) {
    assert.ok(def.entityType && def.department && def.label,`registered action ${key}`);
  }
  assert.match(center, /<ReviewFormComparison/);
  assert.match(src('CLIENT/SYSTEM/src/components/Shared/ReviewFormComparison.jsx'),/SNAPSHOT_NOT_CAPTURED/);
  assert.match(center, /snapshotRecoveredFromAuditLog/);
  assert.match(workflow, /enrichLegacyListingReviewSnapshots\(db, review\)/);
  assert.match(diff, /This does not prove the record was unchanged/);
  assert.doesNotMatch(diff, /The saved values before and after this action are the same/);
  assert.match(workflow, /await load\('document'/);
});


test('Marketing Network Edit never invents rate changes; the separate rates review carries both snapshots', () => {
  const source = src('SERVER/SYSTEM/controllers/System/sellerGroup.controller.js');
  const block = source.slice(source.indexOf('let networkReview = null;'), source.indexOf('let rateReview = null;',source.indexOf('let networkReview = null;')));
  assert.match(block, /beforeSnapshot: beforeNetwork/);
  assert.match(block, /afterSnapshot: afterNetwork/);
  assert.doesNotMatch(block, /afterSnapshot: \{ \.\.\.afterNetwork, rates:/);
  const ratesBlock = source.slice(source.indexOf('let rateReview = null;', source.indexOf('let networkReview = null;')));
  assert.match(ratesBlock, /beforeSnapshot: beforeRates/);
  assert.match(ratesBlock, /afterSnapshot: afterRates/);
});


test('old baseline can be recovered when a later revision already contains trustworthy new after-price values', async () => {
  const review = oldReview({revision:2, after_snapshot_json: snap({...savedAfter,installmentPricePerSqm:2700, netSellingPrice:810000})});
  const restored = await enrichLegacyListingReviewSnapshots(auditConnection([{metadata_json: JSON.stringify({before:savedBefore,after:savedAfter})}]), review);
  assert.equal(restored.snapshotRecoveredFromAuditLog, true);
  assert.equal(restored.before_snapshot_json.installmentPricePerSqm,2600);
  assert.equal(restored.after_snapshot_json.installmentPricePerSqm,2700);
  assert.equal(restored.after_snapshot_json.netSellingPrice,810000);
});


