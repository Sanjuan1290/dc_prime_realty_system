import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getListingClassificationInput, resolveListingClassification } from '../../../CLIENT/SYSTEM/src/utils/listingClassification.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const listingController = read('../controllers/Lot_Projects/Listings/Listings.controller.js');
const documentsController = read('../controllers/Lot_Projects/ListingProfile/Documents.controller.js');
const listingProfile = read('../../../CLIENT/SYSTEM/src/pages/Lot_Projects/ListingProfile.jsx');
const unitStatus = read('../../../CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/UnitStatus/UnitStatus.jsx');
const editModal = read('../../../CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/UnitStatus/EditUnitStatusModal.jsx');

test('held listings use inventory review and lock pricing and document requirements', () => {
  assert.match(listingController, /\['available', 'hold'\]\.includes\(currentListingStatus\)/);
  assert.match(listingProfile, /\['available', 'hold'\]\.includes\(listingInventoryStatus\)/);
  assert.match(listingController, /inventoryFieldsLocked = currentListingStatus !== 'available'/);
});

// 2026-10-05 (plan item 18): reserved/sold edits moved from Super Admin only to
// Operations Head (direct) / Operations Staff (Head approval) / Super Admin (emergency).
test('protected listing edits are governed by Operations Head approval on the server', () => {
  assert.doesNotMatch(listingController, /PROTECTED_LISTING_EDIT_REQUIRES_SUPER_ADMIN/);
  assert.match(listingController, /governedActionKey = 'listing\.protected_edit'/);
  assert.match(listingController, /authorizeGovernedAction\(connection/);
  assert.match(listingController, /HEAD_APPROVAL_PENDING|headApprovalPendingResponse/);
});

test('protected listing financial fields are rejected and never written by generic edit', () => {
  assert.match(listingController, /PROTECTED_LISTING_CONTRACT_FIELDS_LOCKED/);
  assert.match(listingController, /const updateInventoryPricing = !inventoryFieldsLocked &&/);
  assert.match(listingController, /lot_project_listing_installment_price_per_sqm = \?/);
  assert.match(listingController, /lot_project_listing_cash_price_per_sqm = \?/);
  assert.match(listingController, /lot_project_listing_reservation_fee = \?/);
  assert.match(listingController, /const annualInterestChanged = hasAnnualInterestRate/);
  assert.match(listingController, /protectedContractFieldChanges\.push\('Annual Interest Rate'\)/);
});

test('protected Unit ID correction keeps current account and reservation history identity aligned', () => {
  assert.match(listingController, /UPDATE lot_project_accounts[\s\S]*SET unit_id_snapshot = \?/);
  assert.match(listingController, /UPDATE lot_project_reservation_history[\s\S]*SET unit_id_snapshot = \?/);
});

test('listing document requirements lock after reservation on both routes', () => {
  assert.match(documentsController, /PROTECTED_LISTING_DOCUMENT_REQUIREMENTS_LOCKED/);
  assert.match(documentsController, /\['available', 'hold'\]\.includes\(listingStatus\)/);
  assert.match(listingController, /Listing document requirements are locked after this listing has been reserved/);
});

test('frontend exposes protected edit to Operations and Super Admin and locks contract inputs', () => {
  assert.match(listingProfile, /canEditProtectedListing = isSuperAdmin \|\| \['operations_head', 'operations_staff'\]\.includes\(user\?\.role\)/);
  assert.match(listingProfile, /canEditListing = Boolean\(!readOnly && canEditListingPermission && \(listingIsFreelyEditableInventory \|\| canEditProtectedListing\)\)/);
  assert.match(unitStatus, /disabled=\{isSaving \|\| !canEditListing\}/);
  assert.match(listingProfile, /canEditListing=\{canEditListing && \(!combination \|\| combination\.canEditMembers\)\}/);
  assert.match(editModal, /const inventoryFieldsLocked = currentStatus !== 'available'/);
  assert.match(editModal, /disabled=\{inventoryFieldsLocked\}/);
  assert.match(editModal, /<Field label="Status"[\s\S]*?disabled/);
});

test('classification in Edit Listing prefills standard and custom values and can be cleared', () => {
  assert.deepEqual(getListingClassificationInput('Residential'), { choice: 'Residential', customValue: '' });
  assert.deepEqual(getListingClassificationInput('Mixed Use'), { choice: 'Other', customValue: 'Mixed Use' });
  assert.equal(resolveListingClassification(getListingClassificationInput('Mixed Use')), 'Mixed Use');
  assert.equal(resolveListingClassification({ choice: 'Other', customValue: '  ' }), null);
  assert.equal(resolveListingClassification({ choice: 'Other', customValue: 'other' }), null);
  assert.equal(resolveListingClassification(getListingClassificationInput(null)), '');
  assert.match(editModal, /<ListingClassificationField value=\{classificationInput\}/);
  assert.match(editModal, /classification !== savedClassification \? \{ classification \} : \{\}/);
});

test('classification changes are included in protected approval and leave classification-only pricing intact', () => {
  assert.match(listingController, /buildProtectedListingEditPayload\(req\.body, existingListing, classificationChanged \? classification : undefined\)/);
  assert.match(listingController, /if \(isCancellationAction && classificationChanged\)/);
  assert.match(listingController, /updateInventoryPricing = !inventoryFieldsLocked && \(!classificationChanged \|\| pricingChanges\.length > 0\)/);
});



