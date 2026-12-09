// A read-only project audit feed. Buyer collections and outgoing commission payouts
// remain different financial directions; never total these categories together.
export const PROJECT_AUDIT_CATEGORIES = Object.freeze(['buyer_payment', 'seller_commission', 'company_profit']);

export const resolveAuditCategory = (value) => PROJECT_AUDIT_CATEGORIES.includes(value) ? value : 'all';

const toNumber = (value) => Number(value || 0);
const dateOnly = (value) => {
  if (!value) return '-';
  if (typeof value === 'string') return value.slice(0, 10);
  if (value instanceof Date && !Number.isNaN(value.valueOf())) return value.toISOString().slice(0, 10);
  return '-';
};
const titleCase = (value = '') => String(value || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b\w/g, (char) => char.toUpperCase());

const PAYMENT_METHOD_LABELS = Object.freeze({
  cash: 'Cash',
  bank: 'Bank Transfer',
  'bank transfer': 'Bank Transfer',
  'online transfer': 'Online Transfer',
  'online payment': 'Online Payment',
  check: 'Check',
  cheque: 'Check',
  gcash: 'GCash',
  maya: 'Maya',
  other: 'Other',
});

export const formatPaymentAuditMethod = (value) => {
  const saved = typeof value === 'string' ? value.trim() : '';
  if (!saved || /^(?:-|null|not recorded)$/i.test(saved)) return 'Not recorded';
  const key = saved.toLowerCase().replace(/[_-]/g, ' ').replace(/\s+/g, ' ');
  return Object.hasOwn(PAYMENT_METHOD_LABELS, key) ? PAYMENT_METHOD_LABELS[key] : saved;
};

const readEvidence = (value) => {
  if (value && typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return null; }
};

const placeholders = (ids) => ids.map(() => '?').join(', ');

export const resolveSellerReleaseAuditMethods = async (connection, releases, projectId, tableExists) => {
  const releasesById = new Map(releases.map((row) => [String(row.release_id), row]));
  const methodCandidates = new Map(releases.map((row) => [String(row.release_id), new Set()]));
  const collect = (entries) => {
    for (const entry of entries) {
      const evidence = readEvidence(entry.evidence);
      const releaseId = String(evidence?.releaseId || '');
      const release = releasesById.get(releaseId);
      if (!release || String(release.commission_id) !== String(entry.entity_id)) continue;
      if (evidence.projectId != null && String(evidence.projectId) !== String(projectId)) continue;
      if (release.receipt_id != null && evidence.receiptId != null && String(release.receipt_id) !== String(evidence.receiptId)) continue;
      const method = formatPaymentAuditMethod(evidence.paymentMethod);
      if (method !== 'Not recorded') methodCandidates.get(releaseId).add(method);
    }
  };
  const commissionIds = [...new Set(releases.filter((row) => row.commission_id != null).map((row) => String(row.commission_id)))];
  if (!commissionIds.length) return new Map();

  const releaseIds = [...releasesById.keys()];
  const releaseIdsIn = (field, ids) => `JSON_UNQUOTE(JSON_EXTRACT(${field}, '$.releaseId')) IN (${placeholders(ids)})`;
  const readAuditRows = async (archived, ids, commissions) => {
    const table = archived ? 'audit_logs_archive' : 'audit_logs';
    if (!(await tableExists(connection, table))) return;
    const [rows] = await connection.query(
      `SELECT entity_id, metadata_json AS evidence FROM ${table}
       WHERE module='Commissions' AND action='release' AND entity_type='lot_project_commission'
         AND entity_id IN (${placeholders(commissions)}) AND ${releaseIdsIn('metadata_json', ids)}`,
      [...commissions, ...ids],
    );
    collect(rows);
  };

  await readAuditRows(false, releaseIds, commissionIds);
  if (await tableExists(connection, 'operational_reviews')) {
    const [rows] = await connection.query(
      `SELECT entity_id, after_snapshot_json AS evidence FROM operational_reviews
       WHERE lot_project_id=? AND action_key='commission.release' AND entity_type='lot_project_commission'
         AND entity_id IN (${placeholders(commissionIds)})
         AND ${releaseIdsIn('after_snapshot_json', releaseIds)}`,
      [projectId, ...commissionIds, ...releaseIds],
    );
    collect(rows);
  }
  const unresolved = releases.filter((row) => row.commission_id != null && methodCandidates.get(String(row.release_id)).size === 0);
  if (unresolved.length) {
    await readAuditRows(true, unresolved.map((row) => String(row.release_id)), [...new Set(unresolved.map((row) => String(row.commission_id)))]);
  }
  return new Map([...methodCandidates].filter(([, methods]) => methods.size === 1)
    .map(([releaseId, methods]) => [releaseId, methods.values().next().value]));
};

const actorName = (row) => [row.first_name, row.middle_name, row.last_name].filter(Boolean).join(' ').trim() || row.email || 'Not recorded';
const timeValue = (value) => {
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(String(value || '').replace(' ', 'T'));
  return Number.isFinite(parsed) ? parsed : 0;
};

export const mapSellerReleaseAuditRow = (row, projectName, displayDate) => {
  const name = row.commission_role === 'external_group'
    ? row.seller_group_name_snapshot || row.seller_display_name_snapshot || row.seller_name || 'External Network'
    : row.seller_display_name_snapshot || row.seller_name || 'Unknown seller';
  const date = dateOnly(row.actual_release_date);
  const historical = row.release_entry_mode === 'historical';
  return {
    id: `seller-release-${row.release_id}`,
    category: 'seller_commission', direction: 'outgoing',
    action: 'released', actionLabel: 'Released',
    actionAt: row.action_at, actionAtText: row.recorded_at ? displayDate(row.action_at) : `${dateOnly(row.actual_release_date)} (release date)`,
    project: projectName, accountReference: row.account_reference || '-',
    accountStatus: row.account_status || '-', unit: row.unit || '-',
    buyer: row.buyer || 'No buyer name', payee: name,
    amount: toNumber(row.net_release_amount),
    paymentType: `${row.release_stage} · ${titleCase(row.commission_role)}`,
    paymentMethod: formatPaymentAuditMethod(row.payment_method),
    referenceId: row.receipt_reference || `Release #${row.release_id}`,
    encodedBy: row.archived ? 'Not retained in archive' : actorName(row),
    actionDescription: `${row.archived ? 'Archived cancellation settlement · ' : ''}${historical ? 'Historical ' : ''}seller commission released to ${name}. Actual release: ${date}. ${row.receipt_reference ? `Proof of Income reference: ${row.receipt_reference}.` : 'No linked Proof of Income receipt reference.'}`,
    releaseId: row.release_id,
  };
};

export const mapCompanyProfitAuditRow = (row, projectName, displayDate) => {
  const name = row.payee_name || row.payee_name_snapshot || row.network_name_snapshot || 'Network payee';
  return {
    id: `company-profit-${row.release_id}`,
    category: 'company_profit', direction: 'outgoing',
    action: 'released', actionLabel: 'Released',
    actionAt: row.action_at, actionAtText: row.recorded_at ? displayDate(row.action_at) : `${dateOnly(row.actual_release_date)} (release date)`,
    project: projectName, accountReference: row.account_reference || '-',
    accountStatus: row.account_status || '-', unit: row.unit || '-',
    buyer: row.buyer || 'No buyer name', payee: name,
    amount: toNumber(row.release_amount),
    paymentType: row.release_stage,
    paymentMethod: formatPaymentAuditMethod(row.payment_method),
    referenceId: row.payment_reference || `Release #${row.release_id}`,
    encodedBy: actorName(row),
    actionDescription: `In-House Network Company Profit payout to ${name} (${row.network_name_snapshot || 'Network'}). Actual release: ${dateOnly(row.actual_release_date)}.`,
    releaseId: row.release_id,
  };
};

export const combineProjectPaymentAudit = (buyerPayments = [], sellerReleases = [], companyReleases = [], limit = 300) => {
  const entries = [...buyerPayments, ...sellerReleases, ...companyReleases]
    .sort((a, b) => timeValue(b.actionAt) - timeValue(a.actionAt) || String(b.id).localeCompare(String(a.id)))
    .slice(0, limit);
  const stats = entries.reduce((summary, item) => {
    summary.total += 1;
    summary[item.action] = (summary[item.action] || 0) + 1;
    if (item.category === 'buyer_payment') summary.buyerPaymentLogs += 1;
    if (item.category === 'seller_commission') summary.sellerReleases += 1;
    if (item.category === 'company_profit') summary.companyProfitReleases += 1;
    return summary;
  }, { total: 0, created: 0, updated: 0, deleted: 0, released: 0, buyerPaymentLogs: 0, sellerReleases: 0, companyProfitReleases: 0 });
  return { entries, stats };
};


