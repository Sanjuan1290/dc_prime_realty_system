import { REVIEW_ACTIONS } from '../config/reviewActions.js';
import { REVIEW_PRIORITIES } from '../config/reviewPriorities.js';

export const reviewActionOptions = Object.entries(REVIEW_ACTIONS)
  .map(([key, { label }]) => ({ key, label }))
  .sort((left, right) => left.label.localeCompare(right.label));

const text = value => String(value ?? '').trim().slice(0, 200);
const date = value => {
  const candidate = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return null;
  const parsed = new Date(`${candidate}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === candidate ? candidate : null;
};
const submittedAtBoundary = (day, nextDay, sourceZone) => {
  const midnight = new Date(`${day}T00:00:00Z`);
  const shiftHours = (nextDay ? 24 : 0) - (sourceZone === 'Asia/Manila' ? 0 : 8);
  midnight.setUTCHours(shiftHours);
  return midnight.toISOString().slice(0, 19).replace('T', ' ');
};

export function reviewQueueFilters(query, { approval = false, statusColumn, searchApprovalReason = false } = {}) {
  const alias = approval ? 'p' : 'r';
  const status = [...new Set(text(query.status).split(',').map(item => item.trim()).filter(Boolean))];
  const actionKey = text(query.actionKey);
  const department = text(query.department);
  const project = text(query.project);
  const submittedBy = text(query.submittedBy);
  const reviewer = text(query.reviewer);
  const dateFrom = date(query.dateFrom);
  const dateTo = date(query.dateTo);
  const search = text(query.search);
  const priority = REVIEW_PRIORITIES.includes(query.priority) ? query.priority : null;
  const params = [];
  let sql = '';
  const add = (clause, ...values) => { sql += ` AND ${clause}`; params.push(...values); };
  if (status.length) add(`${statusColumn || alias + '.status'} IN (${status.map(() => '?').join(',')})`, ...status);
  if (actionKey) add(`${alias}.action_key=?`, actionKey);
  if (department) add(`${alias}.department=?`, department);
  if (project) add(`EXISTS(SELECT 1 FROM lot_projects fp WHERE fp.lot_project_id=${alias}.lot_project_id AND (fp.lot_project_name LIKE ? OR CAST(fp.lot_project_id AS CHAR)=?))`, `%${project}%`, project);
  const submitter = approval ? 'p.requested_by_user_id' : 'r.initiated_by_user_id';
  const reviewerIds = approval ? 'p.reviewed_by_head_user_id' : 'r.claimed_by_user_id,r.head_reviewed_by_user_id,r.auditor_reviewed_by_user_id';
  const caseAssignee = approval ? '' : ' OR EXISTS(SELECT 1 FROM audit_cases fr WHERE fr.operational_review_id=r.operational_review_id AND fr.assigned_responder_user_id=fu.id)';
  const nameMatches = "CONCAT_WS(' ',fu.first_name,fu.middle_name,fu.last_name) LIKE ? OR CAST(fu.id AS CHAR)=?";
  if (submittedBy) add(`EXISTS(SELECT 1 FROM users fu WHERE fu.id=${submitter} AND (${nameMatches}))`, `%${submittedBy}%`, submittedBy);
  if (reviewer) add(`EXISTS(SELECT 1 FROM users fu WHERE (fu.id IN (${reviewerIds})${caseAssignee}) AND (${nameMatches}))`, `%${reviewer}%`, reviewer);
  if (dateFrom) add(`${alias}.created_at>=?`, submittedAtBoundary(dateFrom, false, query.dateTimeSource));
  if (dateTo) add(`${alias}.created_at<?`, submittedAtBoundary(dateTo, true, query.dateTimeSource));
  if (search) {
    const keyword = `%${search}%`;
    const shared = [
      `${alias}.entity_label LIKE ?`, `${alias}.entity_id LIKE ?`,
      `EXISTS(SELECT 1 FROM lot_projects sp WHERE sp.lot_project_id=${alias}.lot_project_id AND sp.lot_project_name LIKE ?)`,
      `EXISTS(SELECT 1 FROM users su WHERE su.id=${submitter} AND CONCAT_WS(' ',su.first_name,su.middle_name,su.last_name) LIKE ?)`,
    ];
    const specific = approval ? [
      'p.request_number LIKE ?', ...(searchApprovalReason ? ['p.reason LIKE ?'] : []),
    ] : [
      'r.review_number LIKE ?',
      'EXISTS(SELECT 1 FROM audit_cases sc WHERE sc.operational_review_id=r.operational_review_id AND sc.case_number LIKE ?)',
      "COALESCE(JSON_UNQUOTE(JSON_EXTRACT(r.after_snapshot_json,'$.buyerName')),'') LIKE ?",
      "COALESCE(JSON_UNQUOTE(JSON_EXTRACT(r.after_snapshot_json,'$.buyerFullName')),'') LIKE ?",
      "COALESCE(JSON_UNQUOTE(JSON_EXTRACT(r.after_snapshot_json,'$.unitCode')),'') LIKE ?",
      "COALESCE(JSON_UNQUOTE(JSON_EXTRACT(r.after_snapshot_json,'$.unitId')),'') LIKE ?",
      "(r.entity_type='lot_project_listing_combination' AND JSON_UNQUOTE(JSON_EXTRACT(r.after_snapshot_json,'$.unitIds')) LIKE ?)",
      "COALESCE(JSON_UNQUOTE(JSON_EXTRACT(r.after_snapshot_json,'$.referenceId')),'') LIKE ?",
      "COALESCE(JSON_UNQUOTE(JSON_EXTRACT(r.after_snapshot_json,'$.receiptReference')),'') LIKE ?",
      "EXISTS(SELECT 1 FROM lot_project_listing_bulk_batches b INNER JOIN lot_project_listing_bulk_rows br ON br.batch_id=b.batch_id WHERE b.operational_review_id=r.operational_review_id AND JSON_UNQUOTE(JSON_EXTRACT(br.after_snapshot_json,'$.unitCode')) LIKE ?)",
    ];
    const conditions = [...shared, ...specific];
    add(`(${conditions.join(' OR ')})`, ...conditions.map(() => keyword));
  }
  return { sql, params, priority };
}

export const priorityCountColumns = alias =>
  REVIEW_PRIORITIES.map(priority => `COALESCE(SUM(${alias}.priority='${priority}'),0) AS ${priority}_count`).join(', ');

export const priorityCountsFrom = (row = {}) =>
  Object.fromEntries(REVIEW_PRIORITIES.map(priority => [priority, Number(row[`${priority}_count`] || 0)]));

export const priorityRank = alias => `CASE ${alias}.priority WHEN 'high' THEN 3 WHEN 'normal' THEN 2 ELSE 1 END`;

export const priorityOrder = alias => `${priorityRank(alias)} DESC,${alias}.created_at ASC`;

export const reviewSubmissionOrder = (sort, alias, idColumn) => {
  if (sort === 'newest') return `${alias}.created_at DESC,${alias}.${idColumn} DESC`;
  if (sort === 'oldest') return `${alias}.created_at ASC,${alias}.${idColumn} ASC`;
  return `${priorityOrder(alias)},${alias}.${idColumn} ASC`;
};
