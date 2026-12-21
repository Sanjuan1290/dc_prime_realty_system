import { isOwnerAdministrator } from '../config/permissions.js';
import crypto from 'node:crypto';
import { DEPARTMENT_HEAD_ROLE, DEPARTMENT_STAFF_ROLES, getRoleDepartment, PERMISSIONS } from '../config/permissions.js';
import { createInternalNotifications, notifyAuditors, notifyDepartmentHeads, settleReviewNotifications } from './internalNotification.service.js';
import { assertRegisteredReviewAction, getReviewActionLabel } from '../config/reviewActions.js';
import { capturePaymentSchedule } from './paymentReviewSchedule.service.js';
import { writeAuditLog } from '../controllers/System/auditLogs.controller.js';
import { automaticReviewPriority, highestReviewPriority, reviewRevisionPriority } from '../config/reviewPriorities.js';

// Operational reviews and Audit Cases are evidence/review queues, not record locks.
// Access controls and protected pre-approvals still apply to the underlying action.
// Keep this exported constant for compatibility with callers and existing tests.
export const REVIEW_LOCKING_STATUSES = Object.freeze([]);

const jsonValue = (value) => value == null ? null : JSON.stringify(value);
export { requiresDistinctReview } from './reviewActionPolicy.js';
const reviewNumber = (id) => `REV-${String(id).padStart(8, '0')}`;

export const appendReviewEvent = async (connection, {
  reviewId, eventType, actor = null, fromStatus = null, toStatus = null, message = null, metadata = null,
}) => {
  await connection.query(
    `INSERT INTO operational_review_events (operational_review_id,event_type,from_status,to_status,actor_user_id,actor_role,message,metadata_json)
     VALUES (?,?,?,?,?,?,?,?)`,
    [reviewId, eventType, fromStatus, toStatus, actor?.id || null, actor?.role || null, message, jsonValue(metadata)]
  );
  // Every stage change is recorded through this event. Settle action
  // notifications that belong to the previous stage so other accounts stop
  // seeing work that was already done or is no longer assigned to them.
  if (toStatus || fromStatus) {
    try { await settleReviewNotifications(connection, reviewId); } catch { /* notifications are best-effort */ }
  }
};

// approval_type records HOW a review reached the Auditor. Older databases
// without the column (before migration batch6) keep working without it.
let approvalTypeColumnPromise = null;
const hasApprovalTypeColumn = async (connection) => {
  if (!approvalTypeColumnPromise) {
    approvalTypeColumnPromise = connection.query(
      `SELECT 1 FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operational_reviews' AND COLUMN_NAME = 'approval_type' LIMIT 1`
    ).then(([rows]) => rows.length > 0).catch(() => false);
  }
  const exists = await approvalTypeColumnPromise;
  if (!exists) approvalTypeColumnPromise = null; // re-check after the migration is applied
  return exists;
};

export const REVIEW_APPROVAL_TYPES = Object.freeze({
  STAFF_ENTRY: 'staff_entry',
  HEAD_SELF: 'head_self',
  HEAD_PREAPPROVED: 'head_preapproved',
  HEAD_CORRECTED: 'head_corrected',
  EMERGENCY_SUPER_ADMIN: 'emergency_super_admin',
  DIRECT_AUDIT: 'direct_audit',
});


const notifyInitiatorReviewState = async (connection, {
  actor,
  reviewId,
  link = '/portal/review-center',
  title,
  message,
}) => {
  if (!Number(actor?.id || 0)) return [];
  return createInternalNotifications(connection, {
    userIds: [actor.id],
    type: 'post_action_review_status',
    title,
    message,
    reviewId,
    link,
  });
};

/**
 * Audit Case evidence stays visible even if someone edits the record while a
 * case is open. Do not change the case state, reviewer assignments or routing.
 * Review events retain the editor, timestamp, and before/after snapshots; the
 * normal business controller also records the change in system Audit Logs.
 */
const recordChangeDuringOpenAuditCase = async (connection, {
  actor, actionKey, entityType, entityId, beforeSnapshot, afterSnapshot,
}) => {
  const [rows] = await connection.query(
    `SELECT c.audit_case_id, c.case_number, r.operational_review_id
     FROM audit_cases c
     INNER JOIN operational_reviews r ON r.operational_review_id=c.operational_review_id
     WHERE r.entity_type=? AND r.entity_id=?
       AND c.status IN ('awaiting_head_response','under_auditor_review',
         'pending_system_admin_correction','pending_auditor_recheck')`,
    [entityType, String(entityId)]
  );
  for (const auditCase of rows) {
    await appendReviewEvent(connection, {
      reviewId: auditCase.operational_review_id,
      eventType: 'record_changed_during_audit_case',
      actor,
      message: `${getReviewActionLabel(actionKey)} was saved while ${auditCase.case_number || 'an Audit Case'} was active. Check the newer values and Audit Logs before resolving the finding.`,
      metadata: { auditCaseId: auditCase.audit_case_id, actionKey, beforeSnapshot, afterSnapshot },
    });
  }
};

/**
 * If the same user changes the same record again before its routine review is
 * finished, keep one Review number and move its snapshot forward instead of
 * creating a pile of stale Reviews.
 *
 * - Staff/System Admin change before Head check: stay pending Head check.
 * - Staff/System Admin change after Head check but before audit: reopen Head check.
 * - Department Head/Super Admin change before audit: keep the same audit queue.
 *
 * The original before-snapshot stays untouched. Every refresh is appended to the
 * immutable event history so reviewers can see how the record evolved.
 */
export const createOperationalReview = async (connection, {
  actor, actionKey, department, projectId = null, entityType, entityId, entityLabel = null,
  beforeSnapshot = null, afterSnapshot = null, link = '/portal/review-center', headPreApprovedByUserId = null,
  headEdit = null, approvalPriority = null,
}) => {
  if (!actor?.id) throw Object.assign(new Error('Authenticated actor is required to create a review.'), { statusCode: 400 });
  const expectedHeadRole = DEPARTMENT_HEAD_ROLE[department];
  if (!expectedHeadRole) throw Object.assign(new Error('Review department is invalid.'), { statusCode: 400 });
  const reviewAction = assertRegisteredReviewAction(actionKey, department);
  if (entityType === 'lot_project_payment') {
    beforeSnapshot = await capturePaymentSchedule(connection, beforeSnapshot, projectId);
    afterSnapshot = await capturePaymentSchedule(connection, afterSnapshot, projectId);
  }

  if (headEdit?.matches({ actionKey, department, projectId, entityType, entityId })) {
    const result = await headEdit.save({ actionKey, beforeSnapshot, afterSnapshot, approvalPriority });
    await recordChangeDuringOpenAuditCase(connection, { actor, actionKey, entityType, entityId, beforeSnapshot, afterSnapshot });
    return result;
  }

  const isEmergency = isOwnerAdministrator(actor);
  const isDepartmentHead = actor.role === expectedHeadRole;
  const preApprovedHeadId = isEmergency && !reviewAction.honorLinkedHeadApproval ? 0 : Number(headPreApprovedByUserId || 0);

  // One completed individual operation creates one individual review. Explicit
  // returned/case corrections use their existing review and append a version.
  // Super Admin direct entries skip Department Head self-review and go straight
  // to independent audit. The persisted approval_type value is retained for
  // backward compatibility with existing Audit Case responder logic.
  const approvalType = isEmergency && !preApprovedHeadId
    ? REVIEW_APPROVAL_TYPES.EMERGENCY_SUPER_ADMIN
    : isDepartmentHead
      ? REVIEW_APPROVAL_TYPES.HEAD_SELF
      : preApprovedHeadId > 0
        ? REVIEW_APPROVAL_TYPES.HEAD_PREAPPROVED
        : reviewAction.directAudit ? REVIEW_APPROVAL_TYPES.DIRECT_AUDIT : REVIEW_APPROVAL_TYPES.STAFF_ENTRY;
  const initialStatus = approvalType === REVIEW_APPROVAL_TYPES.STAFF_ENTRY ? 'pending_head_review' : 'pending_auditor_review';
  const headReviewerId = [REVIEW_APPROVAL_TYPES.HEAD_SELF, REVIEW_APPROVAL_TYPES.HEAD_PREAPPROVED].includes(approvalType)
    ? (preApprovedHeadId || actor.id)
    : null;

  const withType = await hasApprovalTypeColumn(connection);
  const automaticPriority = automaticReviewPriority(actionKey, beforeSnapshot, afterSnapshot);
  const priority = highestReviewPriority(automaticPriority, approvalPriority);
  const [result] = await connection.query(
    `INSERT INTO operational_reviews (action_key,department,lot_project_id,entity_type,entity_id,entity_label,initiated_by_user_id,initiated_by_role,before_snapshot_json,after_snapshot_json,status,head_reviewed_by_user_id,head_reviewed_at,automatic_priority,priority${withType ? ',approval_type' : ''})
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?${withType ? ',?' : ''})`,
    [actionKey, department, projectId || null, entityType, String(entityId), entityLabel, actor.id, actor.role, jsonValue(beforeSnapshot), jsonValue(afterSnapshot), initialStatus,
      headReviewerId, headReviewerId ? new Date() : null, automaticPriority, priority, ...(withType ? [approvalType] : [])]
  );
  const reviewId = Number(result.insertId);
  const number = reviewNumber(reviewId);
  await connection.query('UPDATE operational_reviews SET review_number = ? WHERE operational_review_id = ?', [number, reviewId]);
  await appendReviewEvent(connection, {
    reviewId, eventType: 'created', actor, toStatus: initialStatus,
    message: `${getReviewActionLabel(actionKey)} saved and queued for review.`,
    metadata: { approvalType, automaticPriority, priority, ...(approvalPriority ? { approvalPriority } : {}) },
  });

  if (initialStatus === 'pending_auditor_review') {
    const message = {
      [REVIEW_APPROVAL_TYPES.EMERGENCY_SUPER_ADMIN]: `${number} was entered directly by Super Admin. The operation is already complete and is queued for independent audit.`,
      [REVIEW_APPROVAL_TYPES.HEAD_PREAPPROVED]: `${number} was completed after Department Head approval and is queued for independent audit.`,
      [REVIEW_APPROVAL_TYPES.HEAD_SELF]: `${number} was completed by the ${expectedHeadRole.replaceAll('_',' ')} and is queued for independent audit.`,
      [REVIEW_APPROVAL_TYPES.DIRECT_AUDIT]: `${number} was completed and is queued for independent audit.`,
    }[approvalType];
    await notifyAuditors(connection, { reviewId, title: `Post-action audit queued · ${entityLabel || entityType}`, message,
      permissionKey: actionKey === 'soa.restructure' ? PERMISSIONS.SOA_RESTRUCTURING_AUDIT : undefined });
  } else {
    const recipients = await notifyDepartmentHeads(connection, { department, projectId, reviewId, title: `Post-action department check queued · ${entityLabel || entityType}`, message: `${number} is already completed and is waiting for the ${department} Head's post-action check.` });
    if (!recipients.length) {
      const [adminRows] = await connection.query("SELECT id FROM users WHERE role='system_admin' AND status='active'");
      await createInternalNotifications(connection, { userIds: adminRows.map((row) => row.id), type: 'review_has_no_head', title: `No ${department} Head available`, message: `${number} has no eligible Head for this project. Assign Head coverage.`, reviewId, link });
    }
  }

  await notifyInitiatorReviewState(connection, {
    actor,
    reviewId,
    link,
    title: initialStatus === 'pending_head_review'
      ? 'Saved successfully · Head check queued'
      : 'Saved successfully · Auditor check queued',
    message: initialStatus === 'pending_head_review'
      ? `${number} is a post-action review. Your change is already active; the ${department} Head will check it in the background.`
      : `${number} is a post-action review. Your change is already active and is queued for independent Auditor verification.`,
  });

  await recordChangeDuringOpenAuditCase(connection, { actor, actionKey, entityType, entityId, beforeSnapshot, afterSnapshot });
  return { reviewId, reviewNumber: number, status: initialStatus, approvalType, priority, automaticPriority };
};

export const getOperationalReviewForUpdate = async (connection, reviewId) => {
  const [rows] = await connection.query('SELECT * FROM operational_reviews WHERE operational_review_id = ? LIMIT 1 FOR UPDATE', [Number(reviewId)]);
  return rows[0] || null;
};

export const confirmDepartmentHeadReview = async (connection, {
  req, review, note, edit = null,
}) => {
  const actor = req.authUser;
  const reviewId = Number(review.operational_review_id);
  const status = 'pending_auditor_review';
  const approvalType = edit ? REVIEW_APPROVAL_TYPES.HEAD_CORRECTED : 'head_confirmed';
  const changedPriority = edit ? reviewRevisionPriority(review,
    automaticReviewPriority(edit.actionKey, edit.beforeSnapshot, edit.afterSnapshot), edit.approvalPriority) : null;
  const hasApprovalType = Object.hasOwn(review, 'approval_type');
  const revision = Number(review.revision || 1) + (edit ? 1 : 0);
  const [result] = await connection.query(
    `UPDATE operational_reviews
     SET status='pending_auditor_review',claimed_by_user_id=?,claimed_at=NOW(),head_reviewed_by_user_id=?,head_reviewed_at=NOW()
         ${hasApprovalType ? ',approval_type=?' : ''}${edit ? ',revision=?,after_snapshot_json=?' : ''}${changedPriority ? ',priority=?,automatic_priority=?' : ''}
     WHERE operational_review_id=? AND status='pending_head_review'`,
    [actor.id, actor.id, ...(hasApprovalType ? [approvalType] : []),
      ...(edit ? [revision, jsonValue(edit.afterSnapshot)] : []),
      ...(changedPriority ? [changedPriority.priority, changedPriority.automaticPriority] : []), reviewId]
  );
  if (Number(result.affectedRows) !== 1) {
    throw Object.assign(new Error('This review is no longer pending Head confirmation.'), { statusCode: 409 });
  }
  await appendReviewEvent(connection, {
    reviewId, eventType: edit ? 'head_edited_and_confirmed' : 'head_confirmed', actor,
    fromStatus: review.status, toStatus: status, message: note,
    metadata: edit ? {
      requestHash: edit.requestHash,
      ...(changedPriority ? { approvalPriority: edit.approvalPriority, previousPriority: review.priority, ...changedPriority } : {}),
      changedFields: edit.changedFields,
      previousRevision: Number(review.revision || 1), reviewRevision: revision,
      previousActionKey: review.action_key, latestActionKey: edit.actionKey,
      previousBeforeSnapshot: review.before_snapshot_json ?? null,
      previousAfterSnapshot: review.after_snapshot_json ?? null,
      originalBaselinePreserved: true,
      nextBeforeSnapshot: edit.beforeSnapshot, nextAfterSnapshot: edit.afterSnapshot,
    } : null,
  });
  await notifyAuditors(connection, {
    reviewId, title: `Audit review required · ${review.entity_label || review.entity_type}`,
    message: `${review.review_number} was ${edit ? 'edited and confirmed' : 'confirmed'} by the ${review.department} Head.`,
    excludeUserIds: [Number(actor.id), Number(review.initiated_by_user_id)],
  });
  await writeAuditLog(connection, req, {
    action: 'approve', module: 'Review Center', entityType: 'operational_review',
    entityId: String(reviewId), entityLabel: review.review_number,
    title: edit ? 'Department Head saved a correction and confirmed review' : 'Department Head confirmed review',
    description: `${review.review_number} moved to Auditor review.`,
    metadata: { department: review.department, action_key: review.action_key, ...(edit ? { revision, editActionKey: edit.actionKey } : {}) },
  });
  return { reviewId, reviewNumber: review.review_number, status, revision, approvalType };
};

/**
 * Deliberately non-blocking. A Head's returned correction or an active Audit
 * Case must NEVER prevent an otherwise authorized user from editing a record.
 * This compatibility entry point is still called by controllers, so switching
 * off locks here covers their existing update paths without weakening RBAC.
 * Row-level SQL FOR UPDATE locks used for transactional consistency remain.
 */
export const assertEntityNotReviewLocked = async (_connection, _options = {}) => true;

export const getReturnedOperationalReviewForActor = async (connection, {
  actor, actionKey, entityType, entityId, reviewId = null,
}) => {
  if (!actor?.id) return null;
  const params = [];
  const clauses = [
    "status='returned_for_correction'",
    'initiated_by_user_id=?',
    'action_key=?',
    'entity_type=?',
    'entity_id=?',
  ];
  params.push(actor.id, actionKey, entityType, String(entityId));
  if (reviewId) {
    clauses.unshift('operational_review_id=?');
    params.unshift(Number(reviewId));
  }
  const [rows] = await connection.query(
    `SELECT * FROM operational_reviews
     WHERE ${clauses.join(' AND ')}
     ORDER BY operational_review_id DESC LIMIT 1 FOR UPDATE`,
    params
  );
  return rows[0] || null;
};

export const resubmitReturnedOperationalReview = async (connection, {
  review, actor, department, projectId = null, entityLabel = null, beforeSnapshot = null, afterSnapshot = null, message = null,
  approvalPriority = null,
}) => {
  if (!review?.operational_review_id || review.status !== 'returned_for_correction') {
    throw Object.assign(new Error('A returned Operational Review is required for resubmission.'), { statusCode: 409, code: 'RETURNED_REVIEW_REQUIRED' });
  }
  if (!DEPARTMENT_STAFF_ROLES.includes(actor?.role) || Number(actor.id) !== Number(review.initiated_by_user_id)) {
    throw Object.assign(new Error('Only the original Staff member may resubmit this review.'), { statusCode: 403 });
  }
  const changedPriority = reviewRevisionPriority(review,
    automaticReviewPriority(review.action_key, beforeSnapshot, afterSnapshot), approvalPriority);
  await connection.query(
    `UPDATE operational_reviews
     SET status='pending_head_review',
         revision=revision+1,
         after_snapshot_json=?,
         claimed_by_user_id=NULL, claimed_at=NULL,
         head_reviewed_by_user_id=NULL, head_reviewed_at=NULL,
         auditor_reviewed_by_user_id=NULL, auditor_reviewed_at=NULL${changedPriority ? ',priority=?,automatic_priority=?' : ''}
     WHERE operational_review_id=? AND status='returned_for_correction'`,
    [jsonValue(afterSnapshot), ...(changedPriority ? [changedPriority.priority, changedPriority.automaticPriority] : []), review.operational_review_id]
  );
  await appendReviewEvent(connection, {
    reviewId: review.operational_review_id,
    eventType: 'staff_correction_submitted',
    actor,
    fromStatus: 'returned_for_correction',
    toStatus: 'pending_head_review',
    message: message || `${getReviewActionLabel(review.action_key)} corrected and resubmitted for Head review.`,
    metadata: {
      previousBeforeSnapshot: review.before_snapshot_json ?? null,
      previousAfterSnapshot: review.after_snapshot_json ?? null,
      correctedBeforeSnapshot: beforeSnapshot ?? null,
      correctedAfterSnapshot: afterSnapshot ?? null,
        originalBaselinePreserved: true,
      previousActionKey: review.action_key,
      latestActionKey: review.action_key,
      nextBeforeSnapshot: beforeSnapshot,
      nextAfterSnapshot: afterSnapshot,
      previousRevision: Number(review.revision || 1),
      reviewRevision: Number(review.revision || 1) + 1,
      ...(changedPriority ? { approvalPriority, previousPriority: review.priority, ...changedPriority } : {}),
    },
  });
  await notifyDepartmentHeads(connection, {
    department,
    projectId,
    reviewId: review.operational_review_id,
    title: `Corrected record ready for Head review · ${review.review_number}`,
    message: `${entityLabel || review.entity_label || review.entity_type} was corrected by the original staff member. Please review the new values.`,
  });
  return {
    reviewId: Number(review.operational_review_id),
    reviewNumber: review.review_number,
    status: 'pending_head_review',
    resubmitted: true,
  };
};

export const canActorSeeReview = async (connection, actor, review) => {
  if (!actor || !review) return false;
  if (['super_admin','system_admin','auditor'].includes(actor.role)) return true;
  const department = getRoleDepartment(actor);
  if (department !== review.department) return false;
  const expectedHeadRole = DEPARTMENT_HEAD_ROLE[department];
  if (actor.role !== expectedHeadRole && Number(review.initiated_by_user_id || 0) !== Number(actor.id || 0)) return false;
  if (!review.lot_project_id) return true;
  if (Number(actor.all_projects_access || actor.admin_all_projects || 0) === 1) return true;
  const [rows] = await connection.query('SELECT 1 FROM user_project_access WHERE user_id=? AND lot_project_id=? LIMIT 1', [actor.id, review.lot_project_id]);
  return Boolean(rows.length);
};

export const buildReviewPayloadHash = (payload) => crypto.createHash('sha256').update(JSON.stringify(payload ?? null)).digest('hex');






