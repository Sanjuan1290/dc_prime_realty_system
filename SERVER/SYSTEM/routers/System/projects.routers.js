import express from 'express';
import { createListingCombination, previewListingCombination, uncombineListings } from '../../controllers/Lot_Projects/Listings/ListingCombinations.controller.js';
import {
  getNetworkProfitSignedCopy, createNetworkProfitSignedUploadSignature,
  saveNetworkProfitSignedCopy, getNetworkProfitSignedContent, getNetworkProfitSignedAccessStatus,
} from '../../controllers/Lot_Projects/Commissions/NetworkCompanyProfitFiles.controller.js';

import { getCommissionReleaseReceipt } from '../../controllers/Lot_Projects/Commissions/CommissionReleaseReceipt.controller.js';
import { previewHistoricalInHouseMilestone, releaseAllInHouseMilestone } from '../../controllers/Lot_Projects/Commissions/InHouseBulkRelease.controller.js';
import { unholdAllInHouseMilestone } from '../../controllers/Lot_Projects/Commissions/InHouseBulkUnhold.controller.js';
import { getNetworkCompanyProfit, releaseNetworkCompanyProfit } from '../../controllers/Lot_Projects/Commissions/NetworkCompanyProfit.controller.js';
import {
  authenticateUser,
  requireCurrentPassword,
  requirePermission,
  requireExactRole,
  requireProjectPermission,
  requireProjectAccessBySlug,
} from '../../middleware/auth.middleware.js';
import { PERMISSIONS, roleHasPermission } from '../../config/permissions.js';
import { cancellationPermissionForAction } from '../../services/cancellationVerification.service.js';
import {
  applySoaRestructuring, listSoaRestructuringHistory, listSoaRestructuringRequests,
  previewSoaRestructuring, requestSoaRestructuring, sendSoaRestructuringCode,
} from '../../controllers/Lot_Projects/ListingProfile/SoaRestructuring.controller.js';

import {
  getSystemDashboardSummary,
  getLotProjects,
  getLotProjectOptions,
  getLotProjectDocumentCompliance,
  getLotProjectBySlug,
  createLotProject,
  preflightLotProjectUpdate,
  updateLotProject,
  toggleLotProjectStatus,
  deleteLotProject,
} from '../../controllers/System/projects.controller.js';

import {
  getSystemReports,
  getSystemPerformanceSellerRoster,
  auditSystemReportExport,
} from '../../controllers/System/reports.controller.js';
import {
  getLotProjectDashboard,
  getLotProjectPriceList,
  auditLotProjectPriceListPrint,
} from '../../controllers/Lot_Projects/Dashboard/Dashboard.controller.js';
import { getSalesAnalytics } from '../../controllers/Lot_Projects/Dashboard/SalesAnalytics.controller.js';
import {
  getLotProjectListings,
  createLotProjectListing,
  updateLotProjectListing,
  requestLotProjectCancellationActionCode,
  deleteLotProjectListing,
} from '../../controllers/Lot_Projects/Listings/Listings.controller.js';
import { getBulkListingExport, auditBulkListingExport, validateBulkListingEdit, applyBulkListingEdit, getBulkListingHistory } from '../../controllers/Lot_Projects/Listings/ListingBulk.controller.js';
import {
  validateLotProjectListingImport,
  importLotProjectListings,
  getLotProjectListingImports,
  getLotProjectListingImportBatch,
  revertLotProjectListingImport,
} from '../../controllers/Lot_Projects/Listings/ListingImports.controller.js';
import {
  getLotProjectListingProfile,
  requestLotProjectListingCommissionAdjustmentCode,
  adjustLotProjectListingCommission,
  holdLotProjectListing,
  unholdLotProjectListing,
} from '../../controllers/Lot_Projects/ListingProfile/ListingProfile.controller.js';
import { getAssignedSellerChangeOptions, previewAssignedSellerChange, requestAssignedSellerChange, confirmAssignedSellerChange } from '../../controllers/Lot_Projects/ListingProfile/AssignedSellerChange.controller.js';
import { adjustUnitCompanyProfit } from '../../controllers/Lot_Projects/ListingProfile/UnitCompanyProfit.controller.js';
import { updateLotProjectClientProfile } from '../../controllers/Lot_Projects/ListingProfile/ClientProfile.controller.js';
import { reserveLotProjectListing } from '../../controllers/Lot_Projects/ListingProfile/ReserveListing.controller.js';
import {
  getReservationCorrectionOptions,
  previewReservationCorrection,
  requestControlledReservationCorrectionCode,
  correctReservationUnit,
} from '../../controllers/Lot_Projects/ListingProfile/ReservationCorrection.controller.js';
import {
  createBuyerFormLink,
  getBuyerFormState,
  rejectBuyerFormSubmission,
  revokeBuyerFormLink,
} from '../../controllers/Lot_Projects/BuyerForms/BuyerForms.controller.js';
import {
  updateLotProjectListingDocumentRequirements,
  createLotProjectDocumentUploadSignature,
  uploadLotProjectListingDocument,
  getLotProjectDocumentFileAccessUrl,
  getLotProjectDocumentFileContent,
  approveLotProjectListingDocument,
  requestLotProjectListingDocumentResubmission,
  clearLotProjectListingDocument,
} from '../../controllers/Lot_Projects/ListingProfile/Documents.controller.js';
import {
  getLotProjectListingPaymentPreflight,
  previewLotProjectListingPayment,
  createLotProjectListingPayment,
  requestLotProjectPaymentCorrectionCode,
  updateLotProjectListingPayment,
  deleteLotProjectListingPayment,
  updateLotProjectListingSoaTerms,
  waiveSeparateLegalMiscFee,
  restoreSeparateLegalMiscFeeFromAuditCase,
  grantPaymentSchedulePenaltyExtension,
  updatePaymentSchedulePenaltyExtension,
  correctPaymentSchedulePenalty,
  waivePaymentSchedulePenalty,
  restorePaymentSchedulePenaltyWaiver,
} from '../../controllers/Lot_Projects/ListingProfile/PaymentsSOA.controller.js';
import { getLotProjectPaymentLogs } from '../../controllers/Lot_Projects/PaymentLogs/PaymentLogs.controller.js';
import {
  getLotProjectPaymentProofs,
  createLotProjectPaymentProofUploadSignature,
  saveLotProjectPaymentProofs,
  getLotProjectPaymentProofAccessUrl,
  getLotProjectPaymentProofContent,
  deleteLotProjectPaymentProof,
} from '../../controllers/Lot_Projects/ListingProfile/PaymentProofs.controller.js';
import {
  getLotProjectCommissions,
  updateLotProjectCommission,
} from '../../controllers/Lot_Projects/Commissions/Commissions.controller.js';
import {
  getLotProjectPaymentAcknowledgementSignedCopy,
  createLotProjectPaymentAcknowledgementSignedCopyUploadSignature,
  saveLotProjectPaymentAcknowledgementSignedCopy,
  getLotProjectPaymentAcknowledgementSignedCopyAccessUrl,
  getLotProjectPaymentAcknowledgementSignedCopyContent,
} from '../../controllers/Lot_Projects/ListingProfile/SignedAcknowledgement.controller.js';
import {
  getReservationAgents,
  getReservationCommissionPreviewController,
} from '../../controllers/Lot_Projects/Commissions/CommissionConfiguration.controller.js';
import {
  getLotProjectSettings,
  requestLotProjectSettingsCode,
  updateLotProjectSettings,
} from '../../controllers/Lot_Projects/Settings/Settings.controller.js';
import {
  getLotProjectListingAccountHistory,
  getLotProjectAccountPurgePreview,
  requestLotProjectAccountPurgeCode,
  purgeLotProjectAccount,
} from '../../controllers/Lot_Projects/Accounts/Accounts.controller.js';

const router = express.Router();

const requirePaymentCorrectionPermission = (req, res, next) => {
  const action = String(req.body?.action || '').trim().toLowerCase();
  const permission = action === 'edit'
    ? PERMISSIONS.LOT_PAYMENTS_EDIT
    : action === 'void'
      ? PERMISSIONS.LOT_PAYMENT_DELETE
      : null;
  if (!permission || !roleHasPermission(req.authUser, permission)) {
    return res.status(403).json({ success: false, message: 'You do not have permission for this payment correction action.' });
  }
  return next();
};

const requireCommissionActionPermission = (req, res, next) => {
  const action = String(req.body?.action || '').trim().toLowerCase();
  const permission = ['release', 'release_stage', 'set_agent_receipt_status'].includes(action)
    ? PERMISSIONS.LOT_COMMISSIONS_RELEASE
    : ['hold', 'hold_stage'].includes(action)
      ? PERMISSIONS.LOT_COMMISSIONS_HOLD
      : ['unhold', 'unhold_stage'].includes(action)
        ? PERMISSIONS.LOT_COMMISSIONS_UNHOLD
        : null;
  if (!permission || !roleHasPermission(req.authUser, permission)) {
    return res.status(403).json({ success: false, message: 'You do not have permission for this commission action.' });
  }
  return next();
};

const requireListingUpdatePermission = (req, res, next) => {
  const action = String(req.body?.statusTransitionAction || '').trim().toLowerCase();
  const permission = cancellationPermissionForAction(action) || PERMISSIONS.LOT_LISTINGS_EDIT;
  if (!roleHasPermission(req.authUser, permission)) {
    return res.status(403).json({ success: false, message: action ? 'You do not have permission for this cancellation action.' : 'You do not have permission to edit this listing.' });
  }
  return next();
};

const requireCancellationActionPermission = (req, res, next) => {
  const action = String(req.body?.statusTransitionAction || '').trim().toLowerCase();
  const permission = cancellationPermissionForAction(action);
  if (!permission || !roleHasPermission(req.authUser, permission)) {
    return res.status(403).json({ success: false, message: 'You do not have permission for this cancellation action.' });
  }
  return next();
};

router.use(authenticateUser);
router.param('projectSlug', requireProjectAccessBySlug);

router.get('/dashboard-summary', requirePermission(PERMISSIONS.SYSTEM_DASHBOARD_VIEW), getSystemDashboardSummary);
router.get('/reports', requirePermission(PERMISSIONS.SYSTEM_REPORTS_VIEW), getSystemReports);
router.get('/reports/sales-analytics', requirePermission(PERMISSIONS.SYSTEM_REPORTS_VIEW), getSalesAnalytics);
router.get('/reports/seller-roster', requirePermission(PERMISSIONS.SYSTEM_REPORTS_VIEW), getSystemPerformanceSellerRoster);
router.post('/reports/export-audit', requirePermission(PERMISSIONS.SYSTEM_REPORTS_EXPORT), auditSystemReportExport);
router.get('/lot-projects', requirePermission(PERMISSIONS.SYSTEM_PROJECTS_VIEW), getLotProjects);
router.get('/lot-projects/options', requirePermission(PERMISSIONS.LOT_PROJECT_VIEW), getLotProjectOptions);
router.get('/lot-projects/document-compliance', requirePermission(PERMISSIONS.SYSTEM_PROJECTS_VIEW), getLotProjectDocumentCompliance);
router.get('/lot-projects/:projectSlug/dashboard', requirePermission(PERMISSIONS.LOT_DASHBOARD_VIEW), getLotProjectDashboard);
router.get('/lot-projects/:projectSlug/sales-analytics', requirePermission(PERMISSIONS.LOT_REPORTS_VIEW), getSalesAnalytics);
router.get('/lot-projects/:projectSlug/price-list', requirePermission(PERMISSIONS.SYSTEM_PROJECTS_PRINT_PRICE_LIST), getLotProjectPriceList);
router.post('/lot-projects/:projectSlug/price-list/print-audit', requirePermission(PERMISSIONS.SYSTEM_PROJECTS_PRINT_PRICE_LIST), auditLotProjectPriceListPrint);
router.get('/lot-projects/:projectSlug/listings', requirePermission(PERMISSIONS.LOT_LISTINGS_VIEW), getLotProjectListings);
router.post('/lot-projects/:projectSlug/combinations/preview', requirePermission(PERMISSIONS.LOT_LISTINGS_EDIT), previewListingCombination);
router.post('/lot-projects/:projectSlug/combinations', requirePermission(PERMISSIONS.LOT_LISTINGS_EDIT), createListingCombination);
router.post('/lot-projects/:projectSlug/combinations/:combinationId/uncombine', requirePermission(PERMISSIONS.LOT_LISTINGS_EDIT), uncombineListings);
router.get('/lot-projects/:projectSlug/listing-bulk/export', requirePermission(PERMISSIONS.LOT_LISTINGS_VIEW), getBulkListingExport);
router.post('/lot-projects/:projectSlug/listing-bulk/export-audit', requirePermission(PERMISSIONS.LOT_LISTINGS_VIEW), auditBulkListingExport);
router.get('/lot-projects/:projectSlug/listing-bulk/history', requirePermission(PERMISSIONS.LOT_LISTINGS_EDIT), getBulkListingHistory);
router.post('/lot-projects/:projectSlug/listing-bulk/validate', requirePermission(PERMISSIONS.LOT_LISTINGS_EDIT), validateBulkListingEdit);
router.post('/lot-projects/:projectSlug/listing-bulk/apply', requirePermission(PERMISSIONS.LOT_LISTINGS_EDIT), applyBulkListingEdit);
router.get('/lot-projects/:projectSlug/payment-logs', requirePermission(PERMISSIONS.LOT_PAYMENT_LOGS_VIEW), getLotProjectPaymentLogs);
router.get('/lot-projects/:projectSlug/commissions', requirePermission(PERMISSIONS.LOT_COMMISSIONS_VIEW), getLotProjectCommissions);
router.get('/lot-projects/:projectSlug/network-company-profit', requirePermission(PERMISSIONS.LOT_COMMISSIONS_VIEW), getNetworkCompanyProfit);
router.post('/lot-projects/:projectSlug/network-company-profit/:profitId/releases/:releaseId', requirePermission(PERMISSIONS.LOT_COMMISSIONS_RELEASE), releaseNetworkCompanyProfit);
router.post('/lot-projects/:projectSlug/network-company-profit/:profitId/release-all', requirePermission(PERMISSIONS.LOT_COMMISSIONS_RELEASE), releaseAllInHouseMilestone);
router.post('/lot-projects/:projectSlug/commission-accounts/:accountId/networks/:networkId/release-all', requirePermission(PERMISSIONS.LOT_COMMISSIONS_RELEASE), releaseAllInHouseMilestone);
router.get('/lot-projects/:projectSlug/network-company-profit/:profitId/release-all', requirePermission(PERMISSIONS.LOT_COMMISSIONS_RELEASE), previewHistoricalInHouseMilestone);
router.get('/lot-projects/:projectSlug/commission-accounts/:accountId/networks/:networkId/release-all', requirePermission(PERMISSIONS.LOT_COMMISSIONS_RELEASE), previewHistoricalInHouseMilestone);
router.post('/lot-projects/:projectSlug/network-company-profit/:profitId/unhold-all', requirePermission(PERMISSIONS.LOT_COMMISSIONS_UNHOLD), unholdAllInHouseMilestone);
router.get('/lot-projects/:projectSlug/network-company-profit/:profitId/releases/:releaseId/signed-copy', requirePermission(PERMISSIONS.LOT_COMMISSIONS_VIEW), getNetworkProfitSignedCopy);
router.post('/lot-projects/:projectSlug/network-company-profit/:profitId/releases/:releaseId/signed-copy/upload-signature', requirePermission(PERMISSIONS.LOT_COMMISSIONS_RELEASE), createNetworkProfitSignedUploadSignature);
router.post('/lot-projects/:projectSlug/network-company-profit/:profitId/releases/:releaseId/signed-copy', requirePermission(PERMISSIONS.LOT_COMMISSIONS_RELEASE), saveNetworkProfitSignedCopy);
router.get('/lot-projects/:projectSlug/network-company-profit/:profitId/releases/:releaseId/signed-copy/content', requirePermission(PERMISSIONS.LOT_COMMISSIONS_VIEW), getNetworkProfitSignedContent);
router.get('/lot-projects/:projectSlug/network-company-profit/:profitId/releases/:releaseId/signed-copy/access-url', requirePermission(PERMISSIONS.LOT_COMMISSIONS_VIEW), getNetworkProfitSignedAccessStatus);

router.get('/lot-projects/:projectSlug/reservation-agents', requirePermission(PERMISSIONS.LOT_RESERVATIONS_CREATE), getReservationAgents);
router.get('/lot-projects/:projectSlug/commission-preview', requirePermission(PERMISSIONS.LOT_RESERVATIONS_CREATE), getReservationCommissionPreviewController);
router.get('/lot-projects/:projectSlug/commissions/:commissionId/releases/:releaseId/receipt', requirePermission(PERMISSIONS.LOT_COMMISSIONS_VIEW), getCommissionReleaseReceipt);
router.patch('/lot-projects/:projectSlug/commissions/:commissionId', requireCommissionActionPermission, updateLotProjectCommission);
router.get('/lot-projects/:projectSlug/settings', requirePermission(PERMISSIONS.LOT_SETTINGS_VIEW), getLotProjectSettings);
router.post('/lot-projects/:projectSlug/settings/code', requirePermission(PERMISSIONS.LOT_SETTINGS_MANAGE), requestLotProjectSettingsCode);
router.put('/lot-projects/:projectSlug/settings', requirePermission(PERMISSIONS.LOT_SETTINGS_MANAGE), updateLotProjectSettings);
router.get('/lot-projects/:projectSlug/listings/:listingId', requirePermission(PERMISSIONS.LOT_LISTING_PROFILE_VIEW), getLotProjectListingProfile);
router.get('/lot-projects/:projectSlug/listings/:listingId/accounts', requirePermission(PERMISSIONS.LOT_ACCOUNT_HISTORY_VIEW), getLotProjectListingAccountHistory);
router.get('/lot-projects/:projectSlug/listings/:listingId/accounts/:accountId', requirePermission(PERMISSIONS.LOT_LISTING_PROFILE_VIEW), getLotProjectListingProfile);
router.get('/lot-projects/:projectSlug/accounts/:accountId/purge-preview', requirePermission(PERMISSIONS.LOT_ACCOUNT_HISTORY_VIEW), requireExactRole('super_admin', 'system_admin'), getLotProjectAccountPurgePreview);
router.post('/lot-projects/:projectSlug/accounts/:accountId/purge-code', requirePermission(PERMISSIONS.LOT_ACCOUNT_HISTORY_VIEW), requireExactRole('super_admin', 'system_admin'), requireCurrentPassword({ field: 'password', label: 'Your password' }), requestLotProjectAccountPurgeCode);
router.post('/lot-projects/:projectSlug/accounts/:accountId/purge', requirePermission(PERMISSIONS.LOT_ACCOUNT_HISTORY_VIEW), requireExactRole('super_admin', 'system_admin'), purgeLotProjectAccount);
router.get('/lot-projects/:projectSlug/document-files/:fileId/access-url', requirePermission(PERMISSIONS.LOT_BUYER_DOCUMENTS_VIEW), getLotProjectDocumentFileAccessUrl);
router.get('/lot-projects/:projectSlug/document-files/:fileId/content', requirePermission(PERMISSIONS.LOT_BUYER_DOCUMENTS_VIEW), getLotProjectDocumentFileContent);
router.post(
  '/lot-projects/:projectSlug/listings/:listingId/commission-adjustment-code',
  requirePermission(PERMISSIONS.LOT_COMMISSIONS_ADJUST),
  requestLotProjectListingCommissionAdjustmentCode
);
router.post(
  '/lot-projects/:projectSlug/listings/:listingId/adjust-commission',
  requirePermission(PERMISSIONS.LOT_COMMISSIONS_ADJUST),
  adjustLotProjectListingCommission
);
// Phase 7: dedicated buyer-account-scoped seller change. Never share the rate-edit endpoint.
router.get('/lot-projects/:projectSlug/listings/:listingId/change-seller/options', requirePermission(PERMISSIONS.LOT_ASSIGNED_SELLER_EDIT), getAssignedSellerChangeOptions);
router.post('/lot-projects/:projectSlug/listings/:listingId/change-seller/preview', requirePermission(PERMISSIONS.LOT_ASSIGNED_SELLER_EDIT), previewAssignedSellerChange);
router.post('/lot-projects/:projectSlug/listings/:listingId/change-seller/request', requirePermission(PERMISSIONS.LOT_ASSIGNED_SELLER_EDIT), requestAssignedSellerChange);
router.post('/lot-projects/:projectSlug/listings/:listingId/change-seller/confirm', requirePermission(PERMISSIONS.LOT_ASSIGNED_SELLER_EDIT), confirmAssignedSellerChange);
router.post('/lot-projects/:projectSlug/listings/:listingId/adjust-company-profit/:action', requirePermission(PERMISSIONS.LOT_COMMISSIONS_ADJUST), adjustUnitCompanyProfit);
router.get('/lot-projects/:projectSlug', requirePermission(PERMISSIONS.LOT_PROJECT_VIEW), getLotProjectBySlug);

router.post('/lot-projects', requirePermission(PERMISSIONS.SYSTEM_PROJECTS_CREATE), createLotProject);
router.post('/lot-projects/:id/edit-preflight', requireProjectPermission(PERMISSIONS.SYSTEM_PROJECTS_EDIT, { projectIdParam: 'id' }), preflightLotProjectUpdate);
router.put('/lot-projects/:id', requireProjectPermission(PERMISSIONS.SYSTEM_PROJECTS_EDIT, { projectIdParam: 'id' }), updateLotProject);
router.patch('/lot-projects/:id/status', requireProjectPermission(PERMISSIONS.SYSTEM_PROJECTS_EDIT, { projectIdParam: 'id' }), toggleLotProjectStatus);
router.delete('/lot-projects/:id', requireProjectPermission(PERMISSIONS.SYSTEM_PROJECTS_DELETE, { projectIdParam: 'id' }), deleteLotProject);

router.post('/lot-projects/:projectSlug/listing-imports/validate', requirePermission(PERMISSIONS.LOT_LISTINGS_IMPORT), validateLotProjectListingImport);
router.post('/lot-projects/:projectSlug/listing-imports', requirePermission(PERMISSIONS.LOT_LISTINGS_IMPORT), importLotProjectListings);
router.get('/lot-projects/:projectSlug/listing-imports', requirePermission(PERMISSIONS.LOT_LISTINGS_IMPORT), getLotProjectListingImports);
router.get('/lot-projects/:projectSlug/listing-imports/:batchId', requirePermission(PERMISSIONS.LOT_LISTINGS_IMPORT), getLotProjectListingImportBatch);
router.post('/lot-projects/:projectSlug/listing-imports/:batchId/revert', requirePermission(PERMISSIONS.LOT_LISTINGS_IMPORT_UNDO), revertLotProjectListingImport);

router.post('/lot-projects/:projectSlug/listings', requirePermission(PERMISSIONS.LOT_LISTINGS_CREATE), createLotProjectListing);
router.post('/lot-projects/:projectSlug/listings/:listingId/cancellation-code', requireCancellationActionPermission, requireCurrentPassword({ field: 'password', label: 'Current account password' }), requestLotProjectCancellationActionCode);
router.put('/lot-projects/:projectSlug/listings/:listingId', requireListingUpdatePermission, updateLotProjectListing);
router.delete('/lot-projects/:projectSlug/listings/:listingId', requirePermission(PERMISSIONS.LOT_LISTINGS_DELETE), deleteLotProjectListing);
router.put('/lot-projects/:projectSlug/listings/:listingId/client-profile', requirePermission(PERMISSIONS.LOT_BUYER_PROFILE_EDIT), updateLotProjectClientProfile);
router.post('/lot-projects/:projectSlug/listings/:listingId/reserve', requirePermission(PERMISSIONS.LOT_RESERVATIONS_CREATE), reserveLotProjectListing);
router.get('/lot-projects/:projectSlug/listings/:listingId/reservation-correction', requirePermission(PERMISSIONS.LOT_RESERVATION_CORRECT), getReservationCorrectionOptions);
router.post('/lot-projects/:projectSlug/listings/:listingId/reservation-correction/preview', requirePermission(PERMISSIONS.LOT_RESERVATION_CORRECT), previewReservationCorrection);
router.post('/lot-projects/:projectSlug/listings/:listingId/reservation-correction/code', requirePermission(PERMISSIONS.LOT_RESERVATION_CORRECT), requestControlledReservationCorrectionCode);
router.post('/lot-projects/:projectSlug/listings/:listingId/reservation-correction', requirePermission(PERMISSIONS.LOT_RESERVATION_CORRECT), correctReservationUnit);
router.get('/lot-projects/:projectSlug/listings/:listingId/buyer-form', requirePermission(PERMISSIONS.LOT_BUYER_DOCUMENTS_VIEW), getBuyerFormState);
router.post('/lot-projects/:projectSlug/listings/:listingId/buyer-form-links', requirePermission(PERMISSIONS.LOT_BUYER_DOCUMENTS_UPDATE), createBuyerFormLink);
router.post('/lot-projects/:projectSlug/listings/:listingId/buyer-form-links/:linkId/revoke', requirePermission(PERMISSIONS.LOT_BUYER_DOCUMENTS_UPDATE), revokeBuyerFormLink);
router.post('/lot-projects/:projectSlug/listings/:listingId/buyer-form-submissions/:submissionId/reject', requirePermission(PERMISSIONS.LOT_BUYER_DOCUMENTS_UPDATE), rejectBuyerFormSubmission);
router.patch('/lot-projects/:projectSlug/listings/:listingId/hold', requirePermission(PERMISSIONS.LOT_LISTINGS_EDIT), holdLotProjectListing);
router.patch('/lot-projects/:projectSlug/listings/:listingId/unhold', requirePermission(PERMISSIONS.LOT_LISTINGS_EDIT), unholdLotProjectListing);
router.put('/lot-projects/:projectSlug/listings/:listingId/document-requirements', requirePermission(PERMISSIONS.LOT_BUYER_DOCUMENTS_UPDATE), updateLotProjectListingDocumentRequirements);
router.post('/lot-projects/:projectSlug/listings/:listingId/documents/:documentId/upload-signature', requirePermission(PERMISSIONS.LOT_BUYER_DOCUMENTS_UPDATE), createLotProjectDocumentUploadSignature);
router.put('/lot-projects/:projectSlug/listings/:listingId/documents/:documentId/upload', requirePermission(PERMISSIONS.LOT_BUYER_DOCUMENTS_UPDATE), uploadLotProjectListingDocument);
router.patch('/lot-projects/:projectSlug/listings/:listingId/documents/:documentId/approve', requirePermission(PERMISSIONS.LOT_BUYER_DOCUMENTS_UPDATE), approveLotProjectListingDocument);
router.patch('/lot-projects/:projectSlug/listings/:listingId/documents/:documentId/resubmission', requirePermission(PERMISSIONS.LOT_BUYER_DOCUMENTS_UPDATE), requestLotProjectListingDocumentResubmission);
router.patch('/lot-projects/:projectSlug/listings/:listingId/documents/:documentId/clear', requirePermission(PERMISSIONS.LOT_BUYER_DOCUMENTS_UPDATE), clearLotProjectListingDocument);
router.put('/lot-projects/:projectSlug/listings/:listingId/soa-terms', requirePermission(PERMISSIONS.LOT_PAYMENTS_EDIT), updateLotProjectListingSoaTerms);
const soaRestructuringPath = '/lot-projects/:projectSlug/listings/:listingId/soa-restructuring';
router.get(soaRestructuringPath, requirePermission(PERMISSIONS.SOA_RESTRUCTURING_REQUEST), listSoaRestructuringRequests);
router.get(`${soaRestructuringPath}/history`, requirePermission(PERMISSIONS.SOA_RESTRUCTURING_HISTORY), listSoaRestructuringHistory);
router.post(`${soaRestructuringPath}/preview`, requirePermission(PERMISSIONS.SOA_RESTRUCTURING_REQUEST), previewSoaRestructuring);
router.post(soaRestructuringPath, requirePermission(PERMISSIONS.SOA_RESTRUCTURING_REQUEST), requestSoaRestructuring);
router.post(`${soaRestructuringPath}/code`, requirePermission(PERMISSIONS.SOA_RESTRUCTURING_AUTHORIZE), sendSoaRestructuringCode);
router.post(`${soaRestructuringPath}/apply`, requirePermission(PERMISSIONS.SOA_RESTRUCTURING_APPLY), applySoaRestructuring);
router.post('/lot-projects/:projectSlug/listings/:listingId/payments/preflight', requirePermission(PERMISSIONS.LOT_PAYMENTS_CREATE), getLotProjectListingPaymentPreflight);
router.post('/lot-projects/:projectSlug/listings/:listingId/payments/preview', requirePermission(PERMISSIONS.LOT_PAYMENTS_CREATE), previewLotProjectListingPayment);
router.post('/lot-projects/:projectSlug/listings/:listingId/payments', requirePermission(PERMISSIONS.LOT_PAYMENTS_CREATE), createLotProjectListingPayment);
router.post('/lot-projects/:projectSlug/listings/:listingId/payments/:paymentId/correction-code', requirePaymentCorrectionPermission, requestLotProjectPaymentCorrectionCode);
router.put('/lot-projects/:projectSlug/listings/:listingId/payments/:paymentId', requirePermission(PERMISSIONS.LOT_PAYMENTS_EDIT), updateLotProjectListingPayment);
router.post('/lot-projects/:projectSlug/listings/:listingId/payments/:paymentId/delete', requirePermission(PERMISSIONS.LOT_PAYMENT_DELETE), deleteLotProjectListingPayment);
router.get('/lot-projects/:projectSlug/listings/:listingId/payments/:paymentId/proofs', requirePermission(PERMISSIONS.LOT_PAYMENTS_VIEW), getLotProjectPaymentProofs);
router.post('/lot-projects/:projectSlug/listings/:listingId/payments/:paymentId/proofs/upload-signature', requirePermission(PERMISSIONS.LOT_PAYMENTS_EDIT), createLotProjectPaymentProofUploadSignature);
router.post('/lot-projects/:projectSlug/listings/:listingId/payments/:paymentId/proofs', requirePermission(PERMISSIONS.LOT_PAYMENTS_EDIT), saveLotProjectPaymentProofs);
router.get('/lot-projects/:projectSlug/listings/:listingId/payments/:paymentId/proofs/:proofId/access-url', requirePermission(PERMISSIONS.LOT_PAYMENTS_VIEW), getLotProjectPaymentProofAccessUrl);
router.get('/lot-projects/:projectSlug/listings/:listingId/payments/:paymentId/proofs/:proofId/content', requirePermission(PERMISSIONS.LOT_PAYMENTS_VIEW), getLotProjectPaymentProofContent);
router.post('/lot-projects/:projectSlug/listings/:listingId/payments/:paymentId/proofs/:proofId/delete', requirePermission(PERMISSIONS.LOT_PAYMENT_DELETE), deleteLotProjectPaymentProof);
router.get('/lot-projects/:projectSlug/listings/:listingId/payments/:paymentId/acknowledgement-signed-copy', requirePermission(PERMISSIONS.LOT_PAYMENTS_VIEW), getLotProjectPaymentAcknowledgementSignedCopy);
router.post('/lot-projects/:projectSlug/listings/:listingId/payments/:paymentId/acknowledgement-signed-copy/upload-signature', requirePermission(PERMISSIONS.LOT_PAYMENTS_EDIT), createLotProjectPaymentAcknowledgementSignedCopyUploadSignature);
router.post('/lot-projects/:projectSlug/listings/:listingId/payments/:paymentId/acknowledgement-signed-copy', requirePermission(PERMISSIONS.LOT_PAYMENTS_EDIT), saveLotProjectPaymentAcknowledgementSignedCopy);
router.get('/lot-projects/:projectSlug/listings/:listingId/payments/:paymentId/acknowledgement-signed-copy/access-url', requirePermission(PERMISSIONS.LOT_PAYMENTS_VIEW), getLotProjectPaymentAcknowledgementSignedCopyAccessUrl);
router.get('/lot-projects/:projectSlug/listings/:listingId/payments/:paymentId/acknowledgement-signed-copy/content', requirePermission(PERMISSIONS.LOT_PAYMENTS_VIEW), getLotProjectPaymentAcknowledgementSignedCopyContent);
router.post('/lot-projects/:projectSlug/listings/:listingId/payment-schedules/:scheduleId/lmf-waiver', requirePermission(PERMISSIONS.LOT_PENALTY_CORRECT), waiveSeparateLegalMiscFee);
router.post('/lot-projects/:projectSlug/listings/:listingId/payment-schedules/:scheduleId/lmf-restore', requirePermission(PERMISSIONS.LOT_PENALTY_CORRECT), restoreSeparateLegalMiscFeeFromAuditCase);
router.post('/lot-projects/:projectSlug/listings/:listingId/payment-schedules/:scheduleId/penalty-extension', requirePermission(PERMISSIONS.LOT_PENALTY_CORRECT), grantPaymentSchedulePenaltyExtension);
router.put('/lot-projects/:projectSlug/listings/:listingId/payment-schedules/:scheduleId/penalty-extension/:reliefId', requirePermission(PERMISSIONS.LOT_PENALTY_CORRECT), updatePaymentSchedulePenaltyExtension);
router.post('/lot-projects/:projectSlug/listings/:listingId/payment-schedules/:scheduleId/penalty-correction', requirePermission(PERMISSIONS.LOT_PENALTY_CORRECT), correctPaymentSchedulePenalty);
router.post('/lot-projects/:projectSlug/listings/:listingId/payment-schedules/:scheduleId/penalty-waiver', requirePermission(PERMISSIONS.LOT_PENALTY_CORRECT), waivePaymentSchedulePenalty);
router.post('/lot-projects/:projectSlug/listings/:listingId/penalty-reliefs/:reliefId/restore', requirePermission(PERMISSIONS.LOT_PENALTY_CORRECT), restorePaymentSchedulePenaltyWaiver);

export default router;






