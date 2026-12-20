const numberOrNull = value => {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const maskAccountNumber = value => {
  const digits = String(value ?? '').replace(/\s+/g, '');
  if (!digits) return null;
  return digits.length > 4 ? `••••${digits.slice(-4)}` : '••••';
};

const receiptEvidence = (receipt, paymentMethod) => ({
  receiptDate: receipt?.receiptDate ?? null,
  paymentMethod: paymentMethod ?? null,
  bankName: paymentMethod === 'cash' ? null : receipt?.bankName || null,
  bankAccountNumber: paymentMethod === 'cash' ? null : maskAccountNumber(receipt?.accountNumber),
  witnessName: receipt?.witnessName || null,
});

// These values come from the locked release row and the values written by the
// release transaction. Preserve the distinction between a scheduled and paid amount.
export const buildSellerCommissionReleaseSnapshots = ({
  release, projectSlug, sellerName, actualReleaseDate, releasedByUserId,
  releaseEntryMode, receipt, receiptId, paymentMethod, historicalReleaseNote = null, batchId,
}) => {
  const beforeSnapshot = {
    projectSlug,
    listingId: release.lot_project_listing_id,
    unitId: release.lot_project_listing_unit_id,
    accountId: release.lot_project_account_id,
    buyerName: release.buyer_full_name ?? null,
    sellerName: release.seller_display_name_snapshot || sellerName || null,
    commissionId: release.lot_project_commission_id,
    commissionRole: release.commission_role,
    commissionRate: numberOrNull(release.commission_rate),
    commissionBaseAmount: numberOrNull(release.commission_base_amount),
    grossCommissionAmount: numberOrNull(release.gross_commission_amount),
    releaseId: release.lot_project_commission_release_id,
    releaseStage: release.release_stage,
    releasePercent: numberOrNull(release.release_percent),
    grossReleaseAmount: numberOrNull(release.gross_release_amount),
    deductionAmount: numberOrNull(release.deduction_amount),
    actualReleaseAmount: null,
    status: release.release_status,
    actualReleaseDate: release.actual_release_date ?? null,
    releasedByUserId: release.released_by_user_id ?? null,
    releaseEntryMode: release.release_entry_mode || 'live',
    receiptId: null,
    receiptReference: null,
    receiptTotal: null,
    receiptStatus: null,
    ...receiptEvidence(),
    ...(batchId ? { batchId } : {}),
  };
  const releaseAmount = numberOrNull(release.net_release_amount);
  return {
    beforeSnapshot,
    afterSnapshot: {
      ...beforeSnapshot,
      status: 'Released',
      actualReleaseAmount: releaseAmount,
      actualReleaseDate,
      releasedByUserId,
      releaseEntryMode,
      historicalReleaseNote,
      receiptId: numberOrNull(receiptId),
      receiptReference: receipt.referenceNumber,
      receiptTotal: releaseAmount,
      receiptStatus: 'active',
      ...receiptEvidence(receipt, paymentMethod),
    },
  };
};

export const buildCompanyProfitReleaseSnapshots = ({
  release, profit, projectSlug, date, actorId, paymentMethod, paymentReference, receipt, batchId,
  releaseEntryMode, historicalReleaseNote,
}) => {
  const beforeSnapshot = {
    projectSlug,
    unitCode: profit.unit,
    listingId: profit.lot_project_listing_id,
    accountId: profit.lot_project_account_id,
    network: profit.network_name_snapshot,
    payee: release.payee_name ?? null,
    commissionBaseAmount: numberOrNull(profit.commission_base_snapshot),
    companyProfitRate: numberOrNull(profit.company_profit_rate_snapshot),
    grossProfitAmount: numberOrNull(profit.gross_profit_snapshot),
    releaseId: release.id,
    stage: release.release_stage,
    releasePercent: numberOrNull(release.release_percent),
    grossReleaseAmount: numberOrNull(release.release_amount),
    actualReleaseAmount: null,
    status: release.release_status,
    releaseDate: release.actual_release_date ?? null,
    releasedByUserId: release.released_by_user_id ?? null,
    paymentReference: release.payment_reference ?? null,
    ...receiptEvidence({
      receiptDate: release.receipt_date, bankName: release.bank_name,
      accountNumber: release.account_number, witnessName: release.witness_name,
    }, release.payment_method),
    ...(batchId ? { batchId } : {}),
  };
  return {
    beforeSnapshot,
    afterSnapshot: {
      ...beforeSnapshot,
      status: 'Released',
      payee: profit.payee_name_snapshot,
      actualReleaseAmount: numberOrNull(release.release_amount),
      releaseDate: date,
      releasedByUserId: actorId,
      paymentReference,
      ...(releaseEntryMode ? { releaseEntryMode, historicalReleaseNote } : {}),
      ...receiptEvidence(receipt, paymentMethod),
    },
  };
};

const parseSnapshot = value => {
  if (value && typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return null; }
};

// Return independent, contemporaneous evidence. Never merge it into the
// historical review or read the current release or receipt as a before-image.
export const getCommissionReleaseAuditEvidence = async (connection, review) => {
  if (review.action_key !== 'commission.release' || review.entity_type !== 'lot_project_commission' ||
      Number(review.revision || 1) !== 1 || !review.created_at) return null;
  const after = parseSnapshot(review.after_snapshot_json);
  if (after?.status !== 'Released' || after.actualReleaseAmount != null ||
      !numberOrNull(after.releaseId) || Number(after.commissionId) !== Number(review.entity_id)) return null;
  const [rows] = await connection.query(
    `SELECT metadata_json FROM audit_logs
     WHERE module='Commissions' AND action='release'
       AND entity_type='lot_project_commission' AND entity_id=? AND actor_user_id=?
       AND audit_log_created_at BETWEEN DATE_SUB(?, INTERVAL 30 SECOND) AND DATE_ADD(?, INTERVAL 30 SECOND)
     ORDER BY audit_log_id DESC LIMIT 20`,
    [String(review.entity_id), review.initiated_by_user_id, review.created_at, review.created_at]
  );
  if (rows.length >= 20) return null;
  const matches = rows.map(row => parseSnapshot(row.metadata_json)).filter(evidence =>
    evidence && Number(evidence.releaseId) === Number(after.releaseId) &&
    (!after.receiptId || Number(evidence.receiptId) === Number(after.receiptId)) &&
    (!after.batchId || evidence.batchId === after.batchId) &&
    (!evidence.projectId || Number(evidence.projectId) === Number(review.lot_project_id))
  );
  if (matches.length !== 1) return null;
  const [evidence] = matches;
  const fields = {
    actualReleaseAmount: numberOrNull(evidence.releaseAmount ?? evidence.amount),
    receiptReference: evidence.receiptReference ?? evidence.reference ?? null,
    receiptDate: evidence.receiptDate ?? null,
    paymentMethod: evidence.paymentMethod ?? null,
  };
  return Object.values(fields).some(value => value != null && value !== '') ? fields : null;
};
