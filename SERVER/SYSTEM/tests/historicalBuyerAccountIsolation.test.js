import test from 'node:test';
import assert from 'node:assert/strict';
import { PERMISSIONS, roleHasPermission } from '../config/permissions.js';
import { RECOMMENDED_ROLE_PERMISSIONS } from '../config/recommendedRolePermissions.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dirname, '..', '..', '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('recommended role defaults allow history for internal operations and retain editable permissions', () => {
  const history = PERMISSIONS.LOT_ACCOUNT_HISTORY_VIEW;
  for (const role of ['super_admin', 'system_admin', 'auditor', 'sales_staff', 'sales_head',
    'accounting_staff', 'accounting_head', 'operations_staff', 'operations_head']) {
    assert.equal(roleHasPermission({ role, permissions: RECOMMENDED_ROLE_PERMISSIONS[role] }, history), true, role);
  }
  for (const role of ['marketing_staff', 'marketing_head', 'sales_agent', 'external_group']) {
    assert.equal(roleHasPermission({ role, permissions: RECOMMENDED_ROLE_PERMISSIONS[role] }, history), false, role);
  }
  assert.equal(roleHasPermission({ role: 'marketing_staff', permissions: [history] }, history), true);
  assert.equal(roleHasPermission({ role: 'sales_staff', permissions: [] }, history), false);
});

test('buyer account history opens an account-specific listing route', () => {
  const app = read('CLIENT/SYSTEM/src/App.jsx');
  const history = read('CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/AccountHistory/AccountHistoryPanel.jsx');

  assert.match(app, /path="listings\/:listingId\/accounts\/:accountId"/);
  assert.match(history, /navigate\(account\.isCurrent \? basePath : `\$\{basePath\}\/accounts\/\$\{account\.id\}`\)/);
  assert.match(history, /role="link"/);
  assert.match(history, /event\.stopPropagation\(\)/);
  assert.match(history, /View Full Account/);
});

test('historical profile validates project, listing, and account together', () => {
  const router = read('SERVER/SYSTEM/routers/System/projects.routers.js');
  const controller = read('SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/ListingProfile.controller.js');

  assert.match(router, /listings\/:listingId\/accounts\/:accountId[^\n]*getLotProjectListingProfile/);
  assert.match(controller, /current_account\.lot_project_account_id = \?/);
  assert.match(controller, /current_account\.lot_project_listing_id = l\.lot_project_listing_id/);
  assert.match(controller, /current_account\.lot_project_id = l\.lot_project_id/);
  assert.match(controller, /Buyer account not found for this listing/);
});

test('historical profile reads every child record by account id', () => {
  const controller = read('SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/ListingProfile.controller.js');
  const shared = read('SERVER/SYSTEM/controllers/Lot_Projects/_shared/lotProject.shared.js');
  const accounts = read('SERVER/SYSTEM/controllers/Lot_Projects/Accounts/Accounts.controller.js');

  assert.match(controller, /payment_summary\.lot_project_account_id = current_account\.lot_project_account_id/);
  assert.match(controller, /schedule_summary\.lot_project_account_id = current_account\.lot_project_account_id/);
  assert.match(controller, /commission\.lot_project_account_id = current_account\.lot_project_account_id/);
  assert.match(controller, /cancellation_history\.lot_project_reservation_history_id = current_account\.lot_project_reservation_history_id/);
  assert.match(controller, /getListingDocuments\([\s\S]*selectedAccountId/);
  assert.match(controller, /getListingPayments\([\s\S]*selectedAccountId/);
  assert.match(controller, /getListingSoaRows\([\s\S]*accountId: selectedAccountId/);
  assert.match(controller, /loadListingCommissionSnapshot\([\s\S]*accountId: selectedAccountId/);

  assert.match(shared, /cd\.lot_project_account_id = \?/);
  assert.match(shared, /p\.lot_project_account_id = \?/);
  assert.match(shared, /s\.lot_project_account_id = \?/);
  assert.match(shared, /latest_schedule\.lot_project_account_id <=> \$\{safeAlias\}\.lot_project_account_id/);
  assert.match(accounts, /payment\.lot_project_account_id = account\.lot_project_account_id/);
  assert.match(accounts, /document_row\.lot_project_account_id = account\.lot_project_account_id/);
  assert.match(accounts, /commission\.lot_project_account_id = account\.lot_project_account_id/);
});

test('current account routes stay editable while older accounts stay protected', () => {
  const controller = read('SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/ListingProfile.controller.js');
  const profile = read('CLIENT/SYSTEM/src/pages/Lot_Projects/ListingProfile.jsx');
  const unit = read('CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/UnitStatus/UnitStatus.jsx');
  const client = read('CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/ClientProfile/ClientProfile.jsx');
  const payments = read('CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/PaymentsSOA/Payments_SOA.jsx');
  const documents = read('CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/Documents/Documents.jsx');

  assert.match(controller, /const readOnly = isAccountRoute && historicalAccount/);
  assert.match(controller, /if \(historicalAccount && !canViewAccountHistory\)/);
  assert.match(controller, /\['cancelled', 'deletion_pending'\]\.includes\(row\.account_status\)/);
  assert.match(profile, /const historicalAccount = Boolean\(profile\.readOnly\)/);
  assert.match(profile, /const readOnly = reviewView \|\| historicalAccount/);
  assert.doesNotMatch(profile, /Read-only historical account/);
  assert.doesNotMatch(profile, /This page is locked to/);
  assert.match(profile, /!readOnly && canReservePermission && showReserveModal/);
  assert.match(profile, /!readOnly && canUpdateBuyerDocuments && showBuyerFormLinkModal/);
  assert.match(unit, /!readOnly && canAdjustCommission/);
  assert.match(client, /!readOnly && \(listing\?\.canEditBuyerProfile/);
  assert.match(payments, /!readOnly \? \([\s\S]*Edit SOA Terms/);
  assert.match(payments, /!readOnly && \(canCreate \|\| canEdit\) && showPaymentModal/);
  assert.match(payments, /!readOnly && penaltyReliefRow/);
  assert.match(documents, /!readOnly && canManage && uploadDoc/);
  assert.match(profile, /if \(readOnly \|\| \(account && !account\.isCurrent\)\)/);
  assert.match(profile, /view and print the retained files for this read-only account/);
});

test('historical print payloads use a separate token so accounts cannot overwrite each other', () => {
  const printouts = read('CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/Printouts/Printouts.jsx');
  const utilities = read('CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/Printouts/printUtils.jsx');

  assert.match(printouts, /lot_project_print_payload:\$\{printKey\}/);
  assert.match(printouts, /printKey=\$\{encodeURIComponent\(printKey\)\}/);
  assert.match(printouts, /account,/);
  assert.match(utilities, /new URLSearchParams\(window\.location\.search\)\.get\('printKey'\)/);
  assert.match(utilities, /lot_project_print_payload:\$\{printKey\}/);
});

test('historical SOA keeps the selected account final schedule generation read-only', () => {
  const shared = read('SERVER/SYSTEM/controllers/Lot_Projects/_shared/lotProject.shared.js');

  assert.match(shared, /\{ includeCancelled = false \} = \{\}/);
  assert.match(shared, /\{ includeCancelled: readOnly \}/);
  assert.match(shared, /const visibleScheduleRows = readOnly/);
  assert.match(shared, /if \(readOnly && !extraPrincipalRows\.length\) \{[\s\S]*totalDue: getScheduleTotalDue\(row\)/);
  assert.match(shared, /preserveStatuses: readOnly/);
  assert.match(shared, /if \(!readOnly && !extraPrincipalRows\.length && existingScheduleRows\.length/);
});



