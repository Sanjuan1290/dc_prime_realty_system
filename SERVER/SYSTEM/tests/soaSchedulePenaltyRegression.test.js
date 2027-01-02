import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dirname, '..', '..', '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('SOA live queries keep only the newest active schedule generation', () => {
  const shared = read('SERVER/SYSTEM/controllers/Lot_Projects/_shared/lotProject.shared.js');
  const payments = read('SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/PaymentsSOA.controller.js');

  assert.match(shared, /getLatestActiveScheduleGenerationPredicate/);
  assert.match(shared, /MAX\(latest_schedule\.created_at\)/);
  assert.match(shared, /recomputeListingScheduleBalances[\s\S]*getLatestActiveScheduleGenerationPredicate\('s'\)/);
  assert.match(payments, /SET schedule_status = 'Cancelled'[\s\S]*INSERT INTO lot_project_payment_schedules/);
});

test('reservation dates allow delayed encoding while preserving Manila date rules', () => {
  const modal = read('CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/ReserveListingModal/ReserveListingModal.jsx');
  const paymentTerms = read('CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/ReserveListingModal/ReservePaymentTermsModal.jsx');
  const reserveController = read('SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/ReserveListing.controller.js');
  const paymentController = read('SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/PaymentsSOA.controller.js');

  assert.match(modal, /timeZone: 'Asia\/Manila'/);
  assert.match(paymentTerms, /Import an existing client account/);
  assert.match(paymentTerms, /max=\{startingDateMaximum\}/);
  assert.doesNotMatch(paymentTerms, /min=\{startingDateMinimum\}/);
  assert.match(paymentTerms, /min=\{firstDueMinimum\}/);
  assert.match(paymentTerms, /Backdate Reason/);
  assert.match(reserveController, /Starting Date cannot be after today/);
  assert.match(reserveController, /Backdate Reason is required when Starting Date is before today/);
  assert.match(reserveController, /First Due Date cannot be before the Starting Date/);
  assert.doesNotMatch(reserveController, /Historical First Due Date cannot be after today/);
  assert.doesNotMatch(paymentController, /Historical First Due Date cannot be after today/);
});

test('paid and outstanding penalties remain available separately in SOA and dashboards', () => {
  const shared = read('SERVER/SYSTEM/controllers/Lot_Projects/_shared/lotProject.shared.js');
  const dashboard = read('SERVER/SYSTEM/controllers/Lot_Projects/Dashboard/Dashboard.controller.js');
  const soa = read('CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/PaymentsSOA/Payments_SOA.jsx');
  const systemReports = read('CLIENT/SYSTEM/src/pages/System/Reports.jsx');
  const lotDashboard = read('CLIENT/SYSTEM/src/pages/Lot_Projects/Reports.jsx');
  const snapshot = read('CLIENT/SYSTEM/src/components/Reports/BusinessSnapshot.jsx');

  assert.match(shared, /event\.kind === 'payment'[\s\S]*addCalendarDays\(event\.date, 1\)/);
  assert.match(dashboard, /GREATEST\(s\.paid_penalty_amount, 0\) \+ GREATEST\(s\.penalty_amount - s\.paid_penalty_amount, 0\)/);
  assert.match(soa, /Paid \{money\(row\.paidPenaltyAmount\)\}/);
  assert.match(soa, /Outstanding \{money\(row\.outstandingPenaltyAmount\)\}/);

  // Dashboard UI intentionally separates the two figures instead of showing a combined formula.
  assert.match(snapshot, /Penalty Summary/);
  assert.match(snapshot, /Paid Penalties/);
  assert.match(snapshot, /Outstanding Penalties/);
  assert.match(systemReports, /<PenaltySummaryCard/);
  assert.match(systemReports, /summary\.penaltyPaid/);
  assert.match(systemReports, /summary\.penaltyOutstanding/);

  assert.match(lotDashboard, /<PenaltySummaryCard/);
  assert.match(lotDashboard, /stats\.totalPenaltyPaid/);
  assert.match(lotDashboard, /stats\.totalPenaltyOutstanding/);
});



