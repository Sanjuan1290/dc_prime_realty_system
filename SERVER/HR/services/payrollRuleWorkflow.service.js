import { writeAuditLog } from '../controllers/System/auditLogs.controller.js';

export const ruleError = (message, code = 'INVALID_PAYROLL_RULE', statusCode = 400) =>
  Object.assign(new Error(message), { code, statusCode });

export const validRuleDate = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1000-01-01') return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

export const payrollRuleListTimestamps = `UNIX_TIMESTAMP(v.created_at) AS created_epoch,
  UNIX_TIMESTAMP(v.reviewed_at) AS reviewed_epoch,UNIX_TIMESTAMP(v.approved_at) AS approved_epoch`;

export async function auditPayrollSetting(connection, req, entityType, id, action, metadata) {
  await writeAuditLog(connection, req, {
    action: `payroll.${action}`, module: 'Payroll', entityType, entityId: String(id),
    title: { rule_created: 'Payroll rule submitted', rule_reviewed: 'Payroll rule verified',
      rule_approved: 'Payroll rule approved', policy_assigned: 'Employee payroll policies assigned' }[action],
    metadata,
  });
}

const workflowTables = {
  legacy: { table: 'employee_payroll_rule_versions', category: 'rule_type', entity: 'payroll_rule' },
  policy: { table: 'hr_payroll_policy_versions', category: 'category', entity: 'payroll_policy_version' },
};

export async function transitionPayrollRule(connection, req, id, scope, action) {
  const { table, category, entity } = workflowTables[scope];
  const [[version]] = await connection.execute(`
    SELECT id, ${category} AS category, effective_from, created_by, reviewed_by, approved_by
    FROM ${table} WHERE id=? FOR UPDATE`, [id]);
  if (!version) throw ruleError('Payroll rule version was not found.', 'PAYROLL_RULE_NOT_FOUND', 404);
  const actor = Number(req.authUser.id);
  if (actor === Number(version.created_by)) {
    throw ruleError('A different user must verify and approve the submitted rule.', 'PAYROLL_RULE_INDEPENDENT_ACTOR', 403);
  }
  const details = { category: version.category, effectiveFrom: version.effective_from };
  if (action === 'review') {
    if (version.reviewed_by || version.approved_by) {
      throw ruleError('This version has already been reviewed or approved.', 'PAYROLL_RULE_ALREADY_REVIEWED', 409);
    }
    const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
    if (req.body?.verified !== true || note.length < 8 || note.length > 1000) {
      throw ruleError('Confirm the applicable source, effective dates and rule values. Add a verification note.');
    }
    await connection.execute(`UPDATE ${table} SET reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP,review_note=? WHERE id=?`, [actor, note, id]);
    await auditPayrollSetting(connection, req, entity, id, 'rule_reviewed', { ...details, note });
  } else {
    if (version.approved_by) return { id };
    if (!version.reviewed_by) {
      throw ruleError('The rule needs a completed source verification before approval.', 'PAYROLL_RULE_REVIEW_REQUIRED', 409);
    }
    await connection.execute(`UPDATE ${table} SET approved_by=?,approved_at=CURRENT_TIMESTAMP WHERE id=?`, [actor, id]);
    await auditPayrollSetting(connection, req, entity, id, 'rule_approved', { ...details, reviewerId: version.reviewed_by });
  }
  return { id };
}
