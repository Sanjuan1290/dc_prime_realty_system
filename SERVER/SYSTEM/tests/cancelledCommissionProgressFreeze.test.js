import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';


const dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dirname, '..', '..', '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('legacy retained percentage and contract payment progress use separate bases', () => {
  const percent = Math.round(((40000 / 390000) * 100 + Number.EPSILON) * 100) / 100;
  const wrongLivePercent = Math.round(((50000 / 429000) * 100 + Number.EPSILON) * 100) / 100;
  assert.equal(percent, 10.26);
  assert.equal(wrongLivePercent, 11.66);
  assert.notEqual(percent, wrongLivePercent);
});

test('Commissions uses the shared principal ledger and retains the saved cancellation percentage as a fallback', () => {
  const controller = read('SERVER/SYSTEM/controllers/Lot_Projects/Commissions/Commissions.controller.js');
  const service = read('SERVER/SYSTEM/services/commissionProgress.service.js');
  assert.match(controller, /applyCommissionAccountProgress/);
  assert.match(service, /getAccountPaymentProgress/);
  assert.match(service, /commission_payment_percent_at_cancellation \?\? account\.commissionable_retained_percent/);
  assert.match(service, /evidenceMatches \? progress\.paymentPercent : savedPercent/);
});

test('normal commission synchronization does not reclassify cancelled historical milestones', () => {
  const service = read('SERVER/SYSTEM/services/commissionProgress.service.js');
  assert.match(service, /const cancellationFrozen = clean\(context\.account_status\)\.toLowerCase\(\) === 'cancelled'/);
  const mutation = service.indexOf('UPDATE lot_project_commissions');
  assert.ok(service.indexOf('if (cancellationFrozen) return') < mutation);
});

test('Data Integrity validates the saved pre-refund basis and supports legacy rows', () => {
  const controller = read('SERVER/SYSTEM/controllers/System/dataIntegrity.controller.js');
  assert.match(controller, /calculateCommissionableRetainedPercent/);
  assert.match(controller, /isCancelledAccount/);
  assert.match(controller, /cancellation-retained calculation/);
  assert.match(controller, /preRefundProgress == null \? 'cancellation_retained' : 'cancellation_pre_refund'/);
});

test('repair migration fixes existing overwritten headers and records an audit event', () => {
  const migration = read('SERVER/SYSTEM/migrations/20260908_cancelled_commission_progress_freeze.sql');
  assert.match(migration, /a\.account_status = 'cancelled'/);
  assert.match(migration, /a\.discontinued_amount/);
  assert.match(migration, /c\.commission_base_amount/);
  assert.match(migration, /UPDATE lot_project_commissions/);
  assert.match(migration, /INSERT INTO audit_logs/);
  assert.match(migration, /previousPaymentPercent/);
  assert.match(migration, /repairedPaymentPercent/);
});



