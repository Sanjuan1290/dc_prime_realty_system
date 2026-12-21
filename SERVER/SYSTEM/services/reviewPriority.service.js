import { DEPARTMENT_HEAD_ROLE, DEPARTMENT_STAFF_ROLES, getRoleDepartment, PERMISSIONS, roleHasPermission } from '../config/permissions.js';
import { REVIEW_PRIORITIES } from '../config/reviewPriorities.js';

export function priorityActionsFor(actor, priority, { approval = false } = {}) {
  const head = Boolean(actor?.role && DEPARTMENT_HEAD_ROLE[getRoleDepartment(actor)] === actor.role);
  const auditor = actor?.role === 'auditor' && roleHasPermission(actor, PERMISSIONS.WORKFLOW_AUDIT_REVIEW);
  const headCanRaise = head && roleHasPermission(actor, approval
    ? PERMISSIONS.WORKFLOW_DEPARTMENT_APPROVE_PROTECTED_CHANGE : PERMISSIONS.WORKFLOW_DEPARTMENT_REVIEW);
  const currentRank = REVIEW_PRIORITIES.indexOf(priority);
  const canLower = auditor || actor?.role === 'super_admin';
  return REVIEW_PRIORITIES.filter((_, rank) =>
    (rank > currentRank && (headCanRaise || auditor)) || (rank < currentRank && canLower));
}

export function protectedRequestAccess(actor) {
  const department = getRoleDepartment(actor);
  if (actor?.role && DEPARTMENT_HEAD_ROLE[department] === actor.role) {
    const canInspectRestructuring = roleHasPermission(actor, PERMISSIONS.SOA_RESTRUCTURING_APPROVE) ||
      roleHasPermission(actor, PERMISSIONS.SOA_RESTRUCTURING_HISTORY);
    return {
      sql: `p.department=? AND (p.lot_project_id IS NULL OR COALESCE(?,0)=1 OR EXISTS (SELECT 1 FROM user_project_access upa WHERE upa.user_id=? AND upa.lot_project_id=p.lot_project_id))${canInspectRestructuring ? '' : " AND (p.action_key<>'soa.restructure' OR p.requested_by_user_id=?)"}`,
      params: [department, Number(actor.all_projects_access || actor.admin_all_projects || 0), actor.id,
        ...(canInspectRestructuring ? [] : [actor.id])],
      decisionQueue: true,
    };
  }
  if (DEPARTMENT_STAFF_ROLES.includes(actor?.role)) return { sql: 'p.requested_by_user_id=?', params: [actor.id], decisionQueue: false };
  if (actor?.role === 'super_admin') {
    return { sql: '1=1', params: [], decisionQueue: false };
  }
  if (actor?.role === 'auditor' && roleHasPermission(actor, PERMISSIONS.WORKFLOW_AUDIT_REVIEW)) {
    const viewRestructuring = roleHasPermission(actor, PERMISSIONS.SOA_RESTRUCTURING_HISTORY);
    return { sql: viewRestructuring ? '1=1' : "p.action_key<>'soa.restructure'", params: [], decisionQueue: false };
  }
  return { sql: '1=0', params: [], decisionQueue: false };
}

const invalid = (statusCode, code, message) => Object.assign(new Error(message), { statusCode, code });

export function validatePriorityChange(actor, current, input = {}, options) {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 1000) throw invalid(400, 'PRIORITY_REASON_REQUIRED', 'Enter a reason of up to 1,000 characters.');
  if (!REVIEW_PRIORITIES.includes(input.priority) || !REVIEW_PRIORITIES.includes(input.expectedPriority)) {
    throw invalid(400, 'INVALID_REVIEW_PRIORITY', 'Choose a valid priority.');
  }
  const allowed = priorityActionsFor(actor, input.expectedPriority, options);
  if (!allowed.length || (input.priority !== input.expectedPriority && !allowed.includes(input.priority))) {
    throw invalid(403, 'PRIORITY_CHANGE_FORBIDDEN', 'You do not have permission to make this priority change.');
  }
  if (current !== input.expectedPriority) throw invalid(409, 'PRIORITY_CHANGED', 'Priority changed. Refresh the record before trying again.');
  if (current === input.priority) throw invalid(409, 'PRIORITY_UNCHANGED', 'The selected priority is already in effect.');
  return { reason, priority: input.priority };
}
