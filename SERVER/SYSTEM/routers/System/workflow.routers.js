import express from 'express';
import { authenticateUser, requirePermission } from '../../middleware/auth.middleware.js';
import { PERMISSIONS } from '../../config/permissions.js';
import { listCombinationActivity } from '../../controllers/Lot_Projects/Listings/ListingCombinations.controller.js';
import {returnCorrectedAuditCase} from '../../controllers/System/workflow.controller.js';
import {getBulkReviewRows,getBulkReviewRowDetails,reviewBulkRows,getBulkApprovalRows} from '../../controllers/System/bulkReview.controller.js';
import {
  listOperationalReviews,getReviewCenterSummary,getOperationalReview,getOperationalReviewProofContent,getOperationalReviewRecordPreview,getOperationalReviewSignedReceiptContent,claimOperationalReview,confirmHeadReview,returnReviewForCorrection,resubmitManualReviewCorrection,auditorVerifyReview,listInternalNotifications,markInternalNotificationRead,markAllInternalNotificationsRead,openAuditCase,respondToAuditCase,reassignAuditCaseResponder,resolveAuditCase,resolveAuditCaseByAdmin,getAuditCase,listProtectedChangeRequests,reviewProtectedChangeRequest,
} from '../../controllers/System/workflow.controller.js';
import { changeOperationalReviewPriority, changeProtectedRequestPriority, listProtectedRequestPriorityHistory } from '../../controllers/System/workflow.controller.js';

const router=express.Router();
const REVIEW_CENTER_ROLES = new Set([
  'super_admin','system_admin','auditor',
  'marketing_head','sales_head','accounting_head','operations_head',
  'marketing_staff','sales_staff','accounting_staff','operations_staff',
]);
const requireReviewCenterRole = (req,res,next) => {
  if (!REVIEW_CENTER_ROLES.has(String(req.authUser?.role || ''))) {
    return res.status(403).json({ message: 'Review Center is available only to Department Staff/Heads, Auditor, System Admin and Super Admin.' });
  }
  return next();
};

router.use(authenticateUser);
router.get('/listing-combination-activity',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),listCombinationActivity);
router.get('/reviews',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),listOperationalReviews);
router.get('/summary',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),getReviewCenterSummary);
router.get('/reviews/:id',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),getOperationalReview);
router.patch('/reviews/:id/priority',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),changeOperationalReviewPriority);
router.get('/reviews/:id/bulk-rows',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),getBulkReviewRows);
router.get('/reviews/:id/bulk-rows/:rowId',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),getBulkReviewRowDetails);
router.post('/reviews/:id/bulk-rows/decision',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_AUDIT_REVIEW),reviewBulkRows);
router.get('/reviews/:id/proofs/:proofId/content',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),getOperationalReviewProofContent);
router.get('/reviews/:id/record-preview',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),getOperationalReviewRecordPreview);
router.get('/reviews/:id/signed-receipts/:fileId/content',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),getOperationalReviewSignedReceiptContent);
router.post('/reviews/:id/claim',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_DEPARTMENT_REVIEW),claimOperationalReview);
router.post('/reviews/:id/head-confirm',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_DEPARTMENT_REVIEW),confirmHeadReview);
router.post('/reviews/:id/return',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_DEPARTMENT_RETURN_FOR_CORRECTION),returnReviewForCorrection);
router.post('/reviews/:id/resubmit-manual',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),resubmitManualReviewCorrection);
router.post('/reviews/:id/auditor-verify',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_AUDIT_REVIEW),auditorVerifyReview);
router.post('/reviews/:id/correction-return',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_AUDIT_CORRECTION_VERIFY),returnCorrectedAuditCase);
router.post('/reviews/:id/audit-case',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_AUDIT_CASE_CREATE),openAuditCase);
router.post('/audit-cases/:caseId/resolve-with-notes',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_SYSTEM_CORRECTION_APPLY),resolveAuditCaseByAdmin);
router.get('/audit-cases/:caseId',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),getAuditCase);
router.post('/audit-cases/:caseId/head-response',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_DEPARTMENT_CASE_RESPOND),respondToAuditCase);
router.post('/audit-cases/:caseId/reassign-responder',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),reassignAuditCaseResponder);
router.post('/audit-cases/:caseId/resolve',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_AUDIT_CASE_RESOLVE),resolveAuditCase);
router.get('/protected-changes',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),listProtectedChangeRequests);
router.get('/protected-changes/:requestId/priority-history',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),listProtectedRequestPriorityHistory);
router.patch('/protected-changes/:requestId/priority',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),changeProtectedRequestPriority);
router.get('/protected-changes/:requestId/bulk-rows',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),getBulkApprovalRows);
router.post('/protected-changes/:requestId/review',requireReviewCenterRole,requirePermission(PERMISSIONS.WORKFLOW_DEPARTMENT_APPROVE_PROTECTED_CHANGE),reviewProtectedChangeRequest);
router.get('/notifications',requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),listInternalNotifications);
router.patch('/notifications/read-all',requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),markAllInternalNotificationsRead);
router.patch('/notifications/:id/read',requirePermission(PERMISSIONS.WORKFLOW_REVIEW_CENTER_VIEW),markInternalNotificationRead);
export default router;




