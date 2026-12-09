import { DEPARTMENT_HEAD_ROLE, PERMISSIONS, roleHasPermission } from '../config/permissions.js';
import {
  buildReviewPayloadHash, canActorSeeReview, confirmDepartmentHeadReview, getOperationalReviewForUpdate,
} from './operationalReview.service.js';

const policies = {
  'listing.create': ['listing.edit', 'listing.protected_edit'],
  'listing.edit': ['listing.edit', 'listing.protected_edit'],
  'listing.protected_edit': ['listing.protected_edit'],
  'listing.documents.update': ['listing.documents.update'],
  'buyer_profile.edit': ['buyer_profile.edit'],
  'payment.create': ['payment.edit'],
  'payment.edit': ['payment.edit'],
  'payment_proof.verify': ['payment_proof.verify'],
  'signed_receipt.upload': ['signed_receipt.upload'],
  'reservation.controlled_correction': ['reservation.controlled_correction', 'reservation.correct_unit'],
  'reservation.correct_unit': ['reservation.controlled_correction', 'reservation.correct_unit'],
  'project.settings.update': ['project.settings.update'],
  'network.create': ['network.edit'],
  'network.edit': ['network.edit'],
  'network.status': ['network.status', 'network.edit'],
  'network.rates.update': ['network.rates.update'],
  'seller.create': ['seller.edit'],
  'seller.edit': ['seller.edit'],
  'seller.status': ['seller.edit'],
};

const tables = {
  lot_project_listing: ['lot_project_listings', 'lot_project_listing_id'],
  lot_project_client_profile: ['lot_project_client_profiles', 'lot_project_client_profile_id'],
  lot_project_payment: ['lot_project_payments', 'lot_project_payment_id'],
  lot_project_payment_proof: ['lot_project_payments', 'lot_project_payment_id'],
  lot_project_signed_receipt: ['lot_project_payments', 'lot_project_payment_id'],
  lot_project_reservation: ['lot_project_accounts', 'lot_project_account_id'],
  lot_project_settings: ['lot_project_settings', 'lot_project_id'],
  seller_group: ['seller_groups', 'seller_group_id'],
  seller_group_project_rates: ['seller_group_lot_project_rates', 'seller_group_id'],
  accredited_seller: ['accredited_sellers', 'accredited_seller_id'],
};

const positiveId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
const fail = (statusCode, code, message) => Object.assign(new Error(message), { statusCode, code });
const sorted = value => {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
  }
  return value;
};
const businessFields = row => Object.fromEntries(Object.entries(row)
  .filter(([key]) => !/(^|_)(updated_at|updated_by|updated_by_user_id)$/.test(key)));
const asObject = value => typeof value === 'string' ? JSON.parse(value) : value;

async function recordVersion(connection, review, lock = false) {
  const type = review.entity_type;
  const [table, key] = tables[type];
  const [entity, rateProject] = String(review.entity_id).split(':');
  const entityId = positiveId(entity);
  const projectId = positiveId(review.lot_project_id);
  const isRates = type === 'seller_group_project_rates';
  const singleProjectRates = isRates && Boolean(rateProject);
  if (!entityId || (isRates && positiveId(rateProject) !== projectId)) return null;
  const select = async (name, where, args) => {
    const [rows] = await connection.query(`SELECT * FROM ${name} WHERE ${where}${lock ? ' FOR UPDATE' : ''}`, args);
    return rows;
  };
  const primary = await select(table, singleProjectRates ? `${key}=? AND lot_project_id=?` : `${key}=?`,
    singleProjectRates ? [entityId, projectId] : [entityId]);
  if (!primary.length || ((!isRates || singleProjectRates) && primary.length !== 1)
      || (projectId && Object.hasOwn(primary[0], 'lot_project_id')
      && positiveId(primary[0].lot_project_id) !== projectId)) return null;
  const related = [];
  if (type === 'lot_project_listing') {
    related.push(await select('lot_project_listing_documents', 'lot_project_listing_id=?', [entityId]));
    related.push(await select('lot_project_listing_cadastral_lots', 'lot_project_listing_id=?', [entityId]));
  } else if (type === 'lot_project_payment_proof') {
    related.push(await select('lot_project_payment_proofs', 'lot_project_payment_id=?', [entityId]));
  } else if (type === 'lot_project_signed_receipt') {
    related.push(await select('lot_project_payment_acknowledgement_files', 'lot_project_payment_id=?', [entityId]));
  } else if (type === 'seller_group' && primary[0].seller_group_external_account_user_id) {
    related.push(await select('users', 'id=?', [primary[0].seller_group_external_account_user_id]));
  } else if (type === 'accredited_seller') {
    related.push(await select('users', 'id=?', [primary[0].user_id]));
  }
  return buildReviewPayloadHash([primary, ...related].map(rows =>
    rows.map(row => JSON.stringify(sorted(businessFields(row)))).sort()));
}

const canHeadEdit = async (connection, actor, review) => Boolean(
  review && Object.hasOwn(policies, review.action_key) && Object.hasOwn(tables, review.entity_type)
  && actor?.role === DEPARTMENT_HEAD_ROLE[review.department]
  && Number(actor.id) !== Number(review.initiated_by_user_id)
  && roleHasPermission(actor, PERMISSIONS.WORKFLOW_DEPARTMENT_REVIEW)
  && await canActorSeeReview(connection, actor, review)
);

export async function getHeadReviewEditContext(connection, actor, review) {
  if (review.status !== 'pending_head_review' || !(await canHeadEdit(connection, actor, review))) return null;
  const version = await recordVersion(connection, review);
  return version ? { reviewId: Number(review.operational_review_id), revision: Number(review.revision || 1), version } : null;
}

// Supported editors keep their normal permissions, record validation and APR rules.
// A linked edit holds the exact review and business record in that save transaction.
export async function prepareHeadReviewEdit(connection, req) {
  req.headEdit = null;
  const context = req.body?.headReviewEdit;
  if (context === undefined) return null;
  const reviewId = positiveId(context?.reviewId);
  const revision = positiveId(context?.revision);
  if (!reviewId || !revision || !/^[a-f0-9]{64}$/.test(context?.version || '')) {
    throw fail(400, 'INVALID_HEAD_REVIEW_EDIT', 'Reopen the review before editing its record.');
  }
  const review = await getOperationalReviewForUpdate(connection, reviewId);
  if (!(await canHeadEdit(connection, req.authUser, review))) {
    throw fail(403, 'HEAD_REVIEW_EDIT_FORBIDDEN', 'You do not have access to edit this review.');
  }
  const requestHash = buildReviewPayloadHash(sorted([req.method, req.originalUrl, req.body]));
  if (review.status !== 'pending_head_review' || revision !== Number(review.revision || 1)) {
    const [events] = await connection.query(
      `SELECT metadata_json FROM operational_review_events
       WHERE operational_review_id=? AND event_type='head_edited_and_confirmed' AND actor_user_id=?
         AND JSON_UNQUOTE(JSON_EXTRACT(metadata_json,'$.requestHash'))=? LIMIT 1`,
      [reviewId, req.authUser.id, requestHash]
    );
    if (!events.length) throw fail(409, 'HEAD_REVIEW_CHANGED', 'The review changed. Reopen it before saving.');
    const event = asObject(events[0].metadata_json);
    return { success: true, alreadyApplied: true, message: 'Saved and submitted to the Auditor.',
      review: { reviewId, reviewNumber: review.review_number, revision: event.reviewRevision, status: 'pending_auditor_review' } };
  }
  const beforeVersion = await recordVersion(connection, review, true);
  if (!beforeVersion || beforeVersion !== context.version) {
    throw fail(409, 'HEAD_REVIEW_RECORD_CHANGED', 'The record changed. Reopen the review to refresh it before saving.');
  }
  req.headEdit = {
    entityType: review.entity_type,
    entityId: review.entity_id,
    projectId: positiveId(review.lot_project_id),
    completed: false,
    matches: ({ actionKey, department, projectId, entityType, entityId }) =>
      review.department === department && Number(review.lot_project_id || 0) === Number(projectId || 0)
      && review.entity_type === entityType && String(review.entity_id) === String(entityId)
      && policies[review.action_key].includes(actionKey),
    async save(edit) {
      if (this.completed) throw fail(409, 'HEAD_REVIEW_CHANGED', 'This review already has a correction in this save.');
      const afterVersion = await recordVersion(connection, review);
      if (!afterVersion || beforeVersion === afterVersion) {
        throw fail(409, 'HEAD_REVIEW_NO_CHANGE', 'No record fields changed. The review is still awaiting Head review.');
      }
      const result = await confirmDepartmentHeadReview(connection, {
        req, review, note: 'The Head edited the record and submitted this review to the Auditor.',
        edit: { ...edit, requestHash, changedFields: changedFields(edit.beforeSnapshot, edit.afterSnapshot) },
      });
      this.completed = true;
      return result;
    },
  };
  return null;
}

function changedFields(before = {}, after = {}) {
  return [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])].filter(key =>
    JSON.stringify(sorted(before?.[key])) !== JSON.stringify(sorted(after?.[key])));
}

export async function beginHeadReviewTransaction(connection, req, res) {
  await connection.beginTransaction();
  const replay = await prepareHeadReviewEdit(connection, req);
  if (!replay) return true;
  await connection.commit();
  res.json(replay);
  return false;
}

export function assertHeadReviewEditCompleted(req) {
  if (req.headEdit && !req.headEdit.completed) {
    throw fail(409, 'HEAD_REVIEW_TARGET_MISMATCH', 'This save did not update the record for the selected review.');
  }
}

export async function commitHeadReviewTransaction(connection, req) {
  assertHeadReviewEditCompleted(req);
  await connection.commit();
}
