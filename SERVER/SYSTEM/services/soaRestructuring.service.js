import {
  columnExists, getExistingSoaScheduleRows, getListingLookupWhere, getListingPenaltySnapshots,
  getLatestActiveScheduleGenerationPredicate, getStoredRowDiscountAmount, getStoredScheduleType, todayDateOnly,
} from '../controllers/Lot_Projects/_shared/lotProject.shared.js';
import { formatCombinationUnitLabel, loadAccountCombination } from '../controllers/Lot_Projects/_shared/listingCombinations.js';
import { writeAuditLog } from '../controllers/System/auditLogs.controller.js';
import { buildReviewPayloadHash, createOperationalReview } from './operationalReview.service.js';
import { syncCommissionProgressForListing } from './commissionProgress.service.js';
import { createInternalNotifications } from './internalNotification.service.js';
import { buildRestructuringPlan, normalizeRestructuringProposal } from './soaRestructuringPlan.service.js';

export const SOA_RESTRUCTURING_ACTION = 'soa.restructure';
export const SOA_RESTRUCTURING_ENTITY = 'lot_project_account';
export const soaConflict = (message, code = 'SOA_RESTRUCTURING_CONFLICT') =>
  Object.assign(new Error(message), { statusCode: 409, code });
export const parseSoaJson = (value) => typeof value === 'string' ? JSON.parse(value) : value;

export async function hasFinalizedSoaContract(connection, account) {
  const [[approved]] = await connection.query(
    `SELECT d.document_id FROM lot_project_client_documents c JOIN documents d ON d.document_id=c.document_id
     WHERE c.lot_project_client_profile_id=? AND c.lot_project_id=? AND c.lot_project_listing_id=?
       AND c.lot_project_client_document_status='Approved'
       AND (LOWER(d.document_name) LIKE '%contract to sell%' OR LOWER(d.document_name) LIKE '%contract of sale%'
         OR LOWER(d.document_name) LIKE '%deed of absolute sale%' OR UPPER(d.document_code) IN ('CTS','DOS','DOAS'))
     LIMIT 1`, [account.lot_project_client_profile_id, account.lot_project_id, account.lot_project_listing_id],
  );
  return Boolean(approved);
}

export async function loadRestructuringAccount(connection, project, lookupValue, { accountId = 0, lock = false } = {}) {
  const lookup = getListingLookupWhere(lookupValue);
  const [[account]] = await connection.query(
    `SELECT l.*, cp.*, a.lot_project_account_id, a.account_reference, a.account_status
     FROM lot_project_listings l
     JOIN lot_project_accounts a ON a.lot_project_id=l.lot_project_id
       AND a.lot_project_listing_id=l.lot_project_listing_id
       AND ${accountId ? 'a.lot_project_account_id=?' : 'a.lot_project_account_id=l.current_account_id'}
     JOIN lot_project_client_profiles cp ON cp.lot_project_client_profile_id=a.lot_project_client_profile_id
       AND cp.lot_project_id=a.lot_project_id AND cp.lot_project_listing_id=a.lot_project_listing_id
     WHERE l.lot_project_id=? AND ${lookup.sql} LIMIT 1 ${lock ? 'FOR UPDATE' : ''}`,
    [...(accountId ? [accountId] : []), project.lot_project_id, ...lookup.params],
  );
  if (!account) throw Object.assign(new Error('Buyer account not found on this listing.'), { statusCode: 404 });
  return account;
}

export async function buildAccountRestructuringPreview(connection, project, account, input) {
  if (!(await columnExists(connection, 'lot_project_client_profiles', 'soa_restructuring_version'))) {
    throw Object.assign(new Error('The SOA Restructuring database migration is required.'), { statusCode: 503 });
  }
  if (account.account_status !== 'active' || account.lot_project_listing_status !== 'sold' ||
      account.lot_project_listing_sold_substatus === 'fully_paid' ||
      Number(account.current_account_id) !== Number(account.lot_project_account_id)) {
    throw soaConflict('Only the current active installment account can be restructured.');
  }
  const projectId = account.lot_project_id;
  const listingId = account.lot_project_listing_id;
  const profileId = account.lot_project_client_profile_id;
  const accountId = account.lot_project_account_id;
  const version = Number(account.soa_restructuring_version);
  const [[prior]] = version ? await connection.query(
    'SELECT after_snapshot_json FROM lot_project_soa_restructurings WHERE lot_project_account_id=? AND version=?',
    [accountId, version],
  ) : [[]];
  if (version && !prior) throw soaConflict('The current SOA revision is incomplete.');
  const previous = parseSoaJson(prior?.after_snapshot_json);
  const combination = await loadAccountCombination(connection, projectId, accountId);
  if (combination && combination.primaryListingId !== Number(listingId)) {
    throw soaConflict('Open the primary listing of the combined buyer account.');
  }
  const [schedules] = await connection.query(
    `SELECT s.* FROM lot_project_payment_schedules s
     WHERE s.lot_project_id=? AND s.lot_project_listing_id=? AND s.lot_project_client_profile_id=?
       AND s.lot_project_account_id=? AND ${getLatestActiveScheduleGenerationPredicate('s')}
     ORDER BY s.due_date,s.lot_project_payment_schedule_id FOR UPDATE`,
    [projectId, listingId, profileId, accountId],
  );
  if (!schedules.length) throw soaConflict('The buyer account has no saved installment schedule.');
  const [payments] = await connection.query(
    `SELECT lot_project_payment_id, lot_project_payment_schedule_id, lot_project_payment_type,
       lot_project_payment_status, lot_project_payment_amount, lot_project_payment_date,
       lot_project_payment_reference_id, lot_project_payment_updated_at
     FROM lot_project_payments WHERE lot_project_client_profile_id=?
       AND lot_project_id=? AND lot_project_listing_id=? AND lot_project_account_id=?
     ORDER BY lot_project_payment_id FOR UPDATE`,
    [profileId, projectId, listingId, accountId],
  );
  const [allocations] = await connection.query(
    `SELECT x.* FROM lot_project_payment_allocations x
     JOIN lot_project_payments p ON p.lot_project_payment_id=x.lot_project_payment_id
     WHERE p.lot_project_account_id=? ORDER BY x.lot_project_payment_allocation_id FOR UPDATE`, [accountId],
  );
  const [reliefs] = await connection.query(
    `SELECT penalty_relief_id, lot_project_payment_schedule_id, status, updated_at
     FROM lot_project_penalty_reliefs WHERE lot_project_client_profile_id=? AND lot_project_id=?
       AND lot_project_listing_id=? AND lot_project_payment_schedule_id IN (?)
     ORDER BY penalty_relief_id FOR UPDATE`,
    [profileId, projectId, listingId, schedules.map((row) => Number(row.lot_project_payment_schedule_id))],
  );
  const proposal = normalizeRestructuringProposal(input);
  const today = todayDateOnly();
  const penalties = await getListingPenaltySnapshots(connection, projectId, listingId, account, schedules, today);
  const plan = buildRestructuringPlan({ profile: account, schedules, payments, allocations,
    reliefScheduleIds: reliefs.map((row) => Number(row.lot_project_payment_schedule_id)), penalties, proposal, today,
    previousSummary: previous?.summary });
  const unitCode = combination ? formatCombinationUnitLabel(combination, project.lot_project_location_code) : account.lot_project_listing_unit_id;
  const label = `${account.account_reference} · ${unitCode}`;
  const review = {
    account: { accountId: Number(accountId), reference: account.account_reference, listingId: Number(listingId),
      project: project.lot_project_name, unit: unitCode, buyer: account.buyer_full_name },
    ...plan,
  };
  // Cache timestamps can change without a financial change. Bind the request to
  // the schedule, cash, reliefs and prospective terms instead.
  const token = buildReviewPayloadHash({
    proposal, review, version, combinationId: combination?.id, payments, allocations, reliefs,
    schedule: schedules.map(({ updated_at, penalty_calculated_through, ...row }) => row),
    penalties: [...penalties].map(([id, snapshot]) => [id, snapshot.penaltyAmount,
      snapshot.outstandingPenaltyAmount, snapshot.waivedPenaltyAmount, snapshot.reliefs]),
  });
  return { payload: { proposal, review, token }, label, schedules, payments, version };
}

export async function applyRestructuringSchedule(connection, { req, actor, account, preview, approval, verificationId }) {
  const { schedules, payments, payload: { proposal, review }, version: currentVersion, label } = preview;
  const { before, after, newRows, retainedObligations, replacedIds } = review;
  const version = currentVersion + 1;
  const accountId = account.lot_project_account_id;
  const listingId = account.lot_project_listing_id;
  const profileId = account.lot_project_client_profile_id;
  const projectId = account.lot_project_id;
  const scope = [projectId, listingId, profileId, accountId];
  const generation = schedules[0].created_at;
  const [retired] = await connection.query(
    `UPDATE lot_project_payment_schedules SET schedule_status='Cancelled', soa_replaced_by_version=?
     WHERE lot_project_account_id=? AND amount_paid=0 AND schedule_status IN ('Unpaid','Partial','Overdue')
       AND lot_project_payment_schedule_id IN (?)`,
    [version, accountId, replacedIds],
  );
  if (Number(retired.affectedRows) !== replacedIds.length) throw soaConflict('An installment changed before it could be replaced.');
  // Reuse the account's generation timestamp. Retained schedule IDs and new rows
  // must be visible together to every existing schedule consumer.
  const rows = newRows.map((row) => [
    ...scope, generation, row.dueDate, row.description, after.outstandingPrincipal, after.outstandingPrincipal,
    row.dueAmount, row.interest, row.principalAmount, row.discountAmount, row.dueAmount, version,
  ]);
  await connection.query(
    `INSERT INTO lot_project_payment_schedules
     (lot_project_id,lot_project_listing_id,lot_project_client_profile_id,lot_project_account_id,created_at,
      due_date,description,beginning_balance,ending_balance,due_amount,interest_amount,principal_amount,
      discount_amount,monthly_amortization_amount,soa_created_in_version) VALUES ?`, [rows],
  );
  await connection.query(
    `UPDATE lot_project_client_profiles SET soa_restructuring_version=?,soa_monthly_terms=?,soa_annual_interest_rate=?
     WHERE lot_project_client_profile_id=?`, [version, after.monthlyTotal, after.annualRate, profileId],
  );
  const activeRows = await getExistingSoaScheduleRows(connection, ...scope);
  const previousIds = schedules.filter((row) => !replacedIds.includes(Number(row.lot_project_payment_schedule_id)));
  const activePrincipalInCents = activeRows.filter((row) => getStoredScheduleType(row) !== 'legal_misc').reduce((sum, row) =>
    sum + Math.round((Number(row.principal_amount) - getStoredRowDiscountAmount(row, account) - Number(row.paid_principal_amount)) * 100), 0);
  if (activeRows.length !== previousIds.length + rows.length || activePrincipalInCents !== Math.round(after.outstandingPrincipal * 100)) {
    throw soaConflict('The revised schedule failed to reconcile.');
  }

  const approvalEvidence = {
    requestId: Number(approval.protected_change_request_id), requestNumber: approval.request_number,
    requestedBy: Number(approval.requested_by_user_id), approvedBy: Number(approval.reviewed_by_head_user_id) || null,
    authorizationVerificationId: verificationId, appliedBy: actor.id,
  };
  const changes = { proposal, retainedObligations, newRows, ...approvalEvidence };
  const reviewTask = await createOperationalReview(connection, {
    actor, actionKey: SOA_RESTRUCTURING_ACTION, department: 'accounting', projectId,
    entityType: SOA_RESTRUCTURING_ENTITY, entityId: accountId, entityLabel: label,
    beforeSnapshot: { ...before, account: review.account, version: currentVersion },
    afterSnapshot: { ...after, account: review.account, version, ...changes },
    headPreApprovedByUserId: approvalEvidence.approvedBy,
  });
  await connection.query(
    `INSERT INTO lot_project_soa_restructurings
     (lot_project_account_id,version,protected_change_request_id,authorization_verification_id,operational_review_id,
      applied_by_user_id,before_snapshot_json,after_snapshot_json) VALUES (?,?,?,?,?,?,?,?)`,
    [accountId, version, approvalEvidence.requestId, verificationId, reviewTask.reviewId, actor.id,
      JSON.stringify({ summary: before, schedule: schedules }),
      JSON.stringify({ summary: after, ...changes, schedule: activeRows,
        appliedOn: todayDateOnly(),
        lastPaymentId: payments.reduce((last, payment) => Math.max(last, Number(payment.lot_project_payment_id)), 0) })],
  );
  await syncCommissionProgressForListing(connection, account);
  await writeAuditLog(connection, req, {
    actor, action: 'update', module: 'Payments', entityType: SOA_RESTRUCTURING_ENTITY,
    entityId: String(accountId), entityLabel: label, title: 'Applied SOA Restructuring',
    metadata: { before, after, version, reviewId: reviewTask.reviewId, ...changes },
  });
  if (Number(actor.id) !== approvalEvidence.requestedBy) {
    await createInternalNotifications(connection, {
      userIds: [approvalEvidence.requestedBy], type: 'soa_restructuring_applied',
      title: `SOA Restructuring applied · ${approval.request_number}`,
      message: `Version ${version} is active for ${label}. ${reviewTask.reviewNumber} is queued for Auditor review.`,
      link: `/portal/lot-projects/${encodeURIComponent(req.params.projectSlug)}/listings/${listingId}/accounts/${accountId}?tab=payments`,
      reviewId: reviewTask.reviewId,
    });
  }
  return { version, reviewId: reviewTask.reviewId, reviewNumber: reviewTask.reviewNumber };
}
