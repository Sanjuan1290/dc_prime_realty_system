import { db } from '../../../db/connect.js';
import { isOwnerAdministrator, PERMISSIONS, roleHasPermission } from '../../../config/permissions.js';
import { runTransactionWithRetry } from '../../../utils/transactionRetry.js';
import { getProjectBySlug } from '../_shared/lotProject.shared.js';
import { writeAuditLog } from '../../System/auditLogs.controller.js';
import { sendEmail } from '../../../services/email.service.js';
import { createInternalNotifications } from '../../../services/internalNotification.service.js';
import { canAccessProject } from '../../../services/projectAccess.service.js';
import {
  approveProtectedChange, consumeProtectedChange, createProtectedChangeRequest, getProtectedChangeForUpdate,
} from '../../../services/protectedChange.service.js';
import {
  createSensitiveActionVerification, getSensitiveActionRequestIp, maskSensitiveActionEmail,
  SENSITIVE_ACTION_CODE_EXPIRY_MINUTES, verifyAndConsumeSensitiveAction,
} from '../../../services/sensitiveActionVerification.service.js';
import {
  applyRestructuringSchedule, buildAccountRestructuringPreview, loadRestructuringAccount, parseSoaJson,
  SOA_RESTRUCTURING_ACTION as actionKey, SOA_RESTRUCTURING_ENTITY as entityType, soaConflict,
} from '../../../services/soaRestructuring.service.js';

const deny = (message) => Object.assign(new Error(message), { statusCode: 403 });
const requirePermission = (actor, key) => {
  if (!roleHasPermission(actor, key)) throw deny('You do not have permission for this SOA Restructuring action.');
};
const responseError = (res, error) => {
  if (!error.statusCode || error.statusCode >= 500) {
    console.error('[SOA restructuring]', { code: error.code, message: error.sqlMessage || error.message });
  }
  return res.status(error.statusCode || 500).json({
    message: error.statusCode ? error.message : 'SOA Restructuring could not be completed.', code: error.code,
  });
};

const withAccount = (permission, operation) => async (req, res) => {
  try {
    const actor = req.authUser;
    requirePermission(actor, permission);
    const project = await getProjectBySlug(String(req.params.projectSlug || '').trim());
    if (!project) return res.status(404).json({ message: 'Lot project not found.' });
    if (!(await canAccessProject(actor, project.lot_project_id))) throw deny('This account is outside your project scope.');
    const result = await runTransactionWithRetry(db, async (connection) => {
      const account = await loadRestructuringAccount(connection, project, req.params.listingId, {
        accountId: permission === PERMISSIONS.SOA_RESTRUCTURING_HISTORY ? req.query?.accountId : 0,
        lock: req.method !== 'GET',
      });
      return operation(connection, { req, project, account, actor });
    }, { label: 'SOA Restructuring' });
    if (result.verificationEmail) {
      const { to, code, verificationId, requestNumber } = result.verificationEmail;
      try {
        await sendEmail({
          to, subject: `Authorize SOA Restructuring · ${requestNumber}`,
          text: `Your verification code is ${code}. It expires in ${SENSITIVE_ACTION_CODE_EXPIRY_MINUTES} minutes. Use it only for SOA Restructuring request ${requestNumber}.`,
          idempotencyKey: `soa-restructuring-${verificationId}`,
        });
      } catch (error) {
        await db.query("UPDATE destructive_action_verifications SET status='cancelled' WHERE destructive_action_verification_id=? AND status='pending'", [verificationId]);
        console.error('[SOA restructuring email]', error);
        return res.status(502).json({ message: 'The verification email could not be sent. Request a new code.' });
      }
    }
    return res.status(result.statusCode || 200).json({ data: result.data, message: result.message });
  } catch (error) {
    return responseError(res, error);
  }
};

function assertFresh(preview, token) {
  if (preview.payload.token !== token) {
    throw soaConflict('The account or proposal changed after preview. Review a fresh schedule and submit it again.', 'SOA_PREVIEW_STALE');
  }
}

async function rebuildApprovedPreview(connection, project, account, payload) {
  try {
    const preview = await buildAccountRestructuringPreview(connection, project, account, payload.proposal);
    assertFresh(preview, payload.token);
    return preview;
  } catch (error) {
    if ([400, 409].includes(error.statusCode)) {
      throw soaConflict('The approved proposal or account changed. Submit a fresh restructuring preview.', 'SOA_PREVIEW_STALE');
    }
    throw error;
  }
}

export const previewSoaRestructuring = withAccount(PERMISSIONS.SOA_RESTRUCTURING_REQUEST, async (connection, { req, project, account, actor }) => {
  const { payload } = await buildAccountRestructuringPreview(connection, project, account, req.body);
  return { data: { ...payload, requiresHead: !isOwnerAdministrator(actor) || payload.review.hasOverdue } };
});

export const requestSoaRestructuring = withAccount(PERMISSIONS.SOA_RESTRUCTURING_REQUEST, async (connection, { req, project, account, actor }) => {
  const preview = await buildAccountRestructuringPreview(connection, project, account, req.body?.proposal);
  assertFresh(preview, req.body?.token);
  const requiresHead = !isOwnerAdministrator(actor) || preview.payload.review.hasOverdue;
  const request = await createProtectedChangeRequest(connection, {
    actor, actionKey, department: 'accounting', projectId: project.lot_project_id,
    entityType, entityId: account.lot_project_account_id, entityLabel: preview.label,
    payload: preview.payload, reason: preview.payload.proposal.reason,
    requireIndependentHead: true, exclusiveEntityRequest: true, ownerDirect: !requiresHead,
  });
  if (!request.reused) {
    await writeAuditLog(connection, req, { actor, action: 'create', module: 'Payments', entityType,
      entityId: String(account.lot_project_account_id), entityLabel: preview.label, title: 'Requested SOA Restructuring',
      metadata: { request, requiresHead, before: preview.payload.review.before, after: preview.payload.review.after,
        proposal: preview.payload.proposal } });
  }
  return { data: request, message: request.status === 'pending' ? 'Sent to the Accounting Head for APR approval.' : 'Ready for administrator email authorization.' };
});

const checkRequest = (row, account) => {
  if (!row || row.action_key !== actionKey || row.entity_type !== entityType ||
    Number(row.lot_project_id) !== Number(account.lot_project_id) ||
    String(row.entity_id) !== String(account.lot_project_account_id)) {
    throw Object.assign(new Error('Restructuring request not found for this account.'), { statusCode: 404 });
  }
};

export async function decideSoaRestructuringApr(connection, { requestId, actor, decision, note }) {
  const [[request]] = await connection.query(
    'SELECT * FROM protected_change_requests WHERE protected_change_request_id=? LIMIT 1', [requestId],
  );
  if (request?.action_key !== actionKey) return null;
  requirePermission(actor, PERMISSIONS.SOA_RESTRUCTURING_APPROVE);
  if (Number(actor.id) === Number(request.requested_by_user_id)) throw deny('An independent Accounting Head must review this request.');
  if (!(await canAccessProject(actor, request.lot_project_id, connection))) throw deny('This request is outside your project scope.');
  const [[project]] = await connection.query('SELECT * FROM lot_projects WHERE lot_project_id=?', [request.lot_project_id]);
  if (!project) throw soaConflict('The request project is unavailable.');
  const payload = parseSoaJson(request.request_payload_json);
  if (decision === 'approve' && request.status === 'pending') {
    const account = await loadRestructuringAccount(connection, project, payload.review.account.listingId, { lock: true });
    checkRequest(request, account);
    await rebuildApprovedPreview(connection, project, account, payload);
  }
  const row = await approveProtectedChange(connection, { requestId, actor, decision, approve: decision === 'approve', note });
  if (row.status === 'approved') {
    const [admins] = await connection.query(
      "SELECT id FROM users WHERE role IN ('super_admin','system_admin') AND status='active' AND COALESCE(can_login,1)=1",
    );
    await createInternalNotifications(connection, {
      userIds: admins.map(({ id }) => id), type: 'soa_restructuring_authorization_required',
      title: `SOA Restructuring authorized by Accounting · ${row.request_number}`,
      message: 'Open the buyer account to review the approved schedule and complete email verification.',
      link: `/portal/lot-projects/${encodeURIComponent(project.lot_project_slug)}/listings/${payload.review.account.listingId}?tab=payments&workflowAction=soa_restructuring`,
    });
  }
  return row;
}

async function loadApprovedRequest(connection, account, requestId) {
  if (!Number.isSafeInteger(Number(requestId)) || Number(requestId) <= 0) throw soaConflict('Select an approved restructuring request.');
  const approval = await getProtectedChangeForUpdate(connection, requestId);
  checkRequest(approval, account);
  const [[expiry]] = await connection.query('SELECT expires_at<=NOW() AS expired FROM protected_change_requests WHERE protected_change_request_id=?', [requestId]);
  if (approval.status !== 'approved' || Number(expiry.expired)) throw soaConflict('A current approved request is required.');
  const payload = parseSoaJson(approval.request_payload_json);
  if (payload.review.hasOverdue && !approval.reviewed_by_head_user_id) throw soaConflict('The overdue arrangement requires independent Accounting Head approval.');
  return { approval, payload };
}

const verificationScope = (actor, account, approval, preview) => ({
  userId: actor.id, actionType: actionKey, entityType, entityId: account.lot_project_account_id,
  payload: { requestId: Number(approval.protected_change_request_id), token: preview.payload.token },
});

export const sendSoaRestructuringCode = withAccount(PERMISSIONS.SOA_RESTRUCTURING_AUTHORIZE, async (connection, { req, project, account, actor }) => {
  const { approval, payload } = await loadApprovedRequest(connection, account, req.body?.requestId);
  const preview = await rebuildApprovedPreview(connection, project, account, payload);
  const [[identity]] = await connection.query("SELECT email FROM users WHERE id=? AND status='active'", [actor.id]);
  const email = String(identity?.email || '').trim();
  if (!email.includes('@')) throw soaConflict('The administrator account needs a valid email address.');
  const { verificationId, code } = await createSensitiveActionVerification(connection, {
    ...verificationScope(actor, account, approval, preview), reason: payload.proposal.reason, requestIp: getSensitiveActionRequestIp(req),
  });
  return {
    data: { verificationId, maskedEmail: maskSensitiveActionEmail(email), expiresInMinutes: SENSITIVE_ACTION_CODE_EXPIRY_MINUTES },
    message: 'Verification code sent.',
    verificationEmail: { to: email, code, verificationId, requestNumber: approval.request_number },
  };
});

export const applySoaRestructuring = withAccount(PERMISSIONS.SOA_RESTRUCTURING_APPLY, async (connection, { req, project, account, actor }) => {
  requirePermission(actor, PERMISSIONS.SOA_RESTRUCTURING_AUTHORIZE);
  const { requestId, verificationId, code } = req.body || {};
  if (!Number.isSafeInteger(Number(verificationId)) || Number(verificationId) <= 0 || !/^\d{6}$/.test(String(code))) {
    return { statusCode: 400, message: 'Enter the six-digit administrator verification code.' };
  }
  const { approval, payload } = await loadApprovedRequest(connection, account, requestId);
  const preview = await rebuildApprovedPreview(connection, project, account, payload);
  const verified = await verifyAndConsumeSensitiveAction(connection, {
    ...verificationScope(actor, account, approval, preview), verificationId, code,
  });
  // Persist failed verification attempts while leaving all financial data untouched.
  if (!verified.ok) return { statusCode: verified.statusCode, message: verified.message };
  await consumeProtectedChange(connection, {
    requestId, actor, actionKey, entityType, entityId: account.lot_project_account_id,
    payload: preview.payload, allowOwnerHandoff: true,
  });
  const data = await applyRestructuringSchedule(connection, { req, actor, account, preview, approval, verificationId: Number(verificationId) });
  return { data, message: 'SOA restructured and queued for Auditor review.' };
});

const readRequest = (row) => ({
  requestId: Number(row.protected_change_request_id), requestNumber: row.request_number, status: row.effective_status,
  requestedAt: row.created_at, expiresAt: row.expires_at, headNote: row.head_note,
  approvedPreview: parseSoaJson(row.request_payload_json),
});

export const listSoaRestructuringRequests = withAccount(PERMISSIONS.SOA_RESTRUCTURING_REQUEST, async (connection, { account, actor }) => {
  const administrator = isOwnerAdministrator(actor);
  const [rows] = await connection.query(
    `SELECT p.*, CASE WHEN p.status IN ('pending','approved') AND expires_at<=NOW() THEN 'expired' ELSE p.status END AS effective_status
     FROM protected_change_requests p WHERE action_key=? AND entity_type=? AND entity_id=? AND lot_project_id=?
       ${administrator ? '' : 'AND requested_by_user_id=?'}
     ORDER BY (p.status IN ('pending','approved') AND p.expires_at>NOW()) DESC, protected_change_request_id DESC LIMIT 20`,
    [actionKey, entityType, String(account.lot_project_account_id), account.lot_project_id, ...(administrator ? [] : [actor.id])],
  );
  return { data: rows.map(readRequest) };
});

export const listSoaRestructuringHistory = withAccount(PERMISSIONS.SOA_RESTRUCTURING_HISTORY, async (connection, { account, req }) => {
  const beforeVersion = Number(req.query?.beforeVersion) || 4294967296;
  if (!Number.isSafeInteger(beforeVersion) || beforeVersion < 1) return { statusCode: 400, message: 'Invalid history cursor.' };
  const [rows] = await connection.query(
    `SELECT version, operational_review_id, applied_by_user_id, applied_at, before_snapshot_json, after_snapshot_json
     FROM lot_project_soa_restructurings WHERE lot_project_account_id=? AND version<? ORDER BY version DESC LIMIT 20`,
    [account.lot_project_account_id, beforeVersion],
  );
  return { data: rows.map((row) => {
    const { schedule, lastPaymentId, ...after } = parseSoaJson(row.after_snapshot_json);
    return { version: row.version, reviewId: row.operational_review_id, appliedBy: row.applied_by_user_id,
      appliedAt: row.applied_at, before: parseSoaJson(row.before_snapshot_json).summary, ...after };
  }) };
});
