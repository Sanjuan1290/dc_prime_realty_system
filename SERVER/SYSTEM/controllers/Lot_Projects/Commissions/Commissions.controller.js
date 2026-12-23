import { makeCommissionCashReference } from '../../../services/commissionCashReference.js';
import { applyCombinedCommissionDocumentCounts } from '../../../services/commissionDocumentRequirements.service.js';
import { buildSellerCommissionReleaseSnapshots } from '../../../services/commissionReleaseReviewSnapshot.service.js';
import { validateReleaseReceiptDetails } from '../../../services/releaseReceiptDetails.js';
import { findCombinationAccountIds, loadProjectCombinationUnits } from '../_shared/listingCombinations.js';
import {
  db,
  getErrorMessage,
  tableExists,
  columnExists,
  getProjectBySlug,
  getLatestActiveScheduleGenerationPredicate,
  getAuthenticatedUser,
  getUserFullName,
  lotTypeLabel,
  todayDateOnly,
} from '../_shared/lotProject.shared.js';
import { writeAuditLog } from '../../System/auditLogs.controller.js';
import {
  allocateCommissionReleaseAmounts,
  isCommissionFullyReleased,
  reconcileCommission,
  roundFinancialMoney,
} from '../../../services/commissionReconciliation.service.js';
import { buildAccountContext } from '../../../services/accountContext.service.js';
import { assertEntityNotReviewLocked, createOperationalReview } from '../../../services/operationalReview.service.js';
import { COMMISSION_RELEASE_STAGES } from './commissionHierarchy.service.js';

const COMMISSION_REVIEW_ACTION_BY_MUTATION = Object.freeze({
  release_stage: 'commission.release',
  hold_stage: 'commission.hold',
  unhold_stage: 'commission.unhold',
  release: 'commission.release',
  hold: 'commission.hold',
  unhold: 'commission.unhold',
});

const toNumber = (value) => Number(value || 0);
const titleCase = (value = '') =>
  String(value || '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());

const roleLabel = (value = '') => {
  const labels = {
    division_manager: 'Division Manager',
    sales_director: 'Sales Director',
    unit_manager: 'Unit Manager',
    sales_agent: 'Sales Agent',
    external_group: 'External Network',
  };
  return labels[value] || titleCase(value);
};

const sellerTypeLabel = (value = '') => {
  const labels = {
    main_seller: 'Main Seller',
    hierarchy_seller: 'Hierarchy Seller',
    selling_agent: 'Sales Agent',
  };
  return labels[value] || titleCase(value);
};

const hierarchyLabel = (value = '') => {
  const labels = {
    division_manager: 'Division Manager',
    sales_director: 'Sales Director',
    unit_manager: 'Unit Manager',
    sales_agent: 'Sales Agent',
    external_group: 'External Network',
  };
  return labels[value] || roleLabel(value);
};

const commissionStatusLabel = (status = '') => {
  const labels = {
    Pending: 'Not Eligible',
    Eligible: 'Eligible',
    'Partially Released': 'Partial',
    Released: 'Completed',
    'On Hold': 'On Hold',
    Cancelled: 'Cancelled',
  };
  return labels[status] || status || 'Not Eligible';
};

const getPaymentPercent = (row = {}) => toNumber(row.computed_payment_percent ?? row.payment_percent);

const getRequiredDocumentCountSql = (listingAlias = 'l') => `(
  SELECT COUNT(*)
  FROM lot_project_listing_documents lpd
  WHERE lpd.lot_project_listing_id = ${listingAlias}.lot_project_listing_id
    AND lpd.lot_project_listing_document_status = 'active'
    AND lpd.lot_project_listing_document_is_required = 1
)`;

const getCompletedRequiredDocumentCountSql = (listingAlias = 'l', commissionAlias = 'c') => `(
  SELECT COUNT(*)
  FROM lot_project_listing_documents lpd
  INNER JOIN lot_project_client_documents lcd
    ON lcd.lot_project_listing_id = lpd.lot_project_listing_id
    AND lcd.document_id = lpd.document_id
    AND lcd.lot_project_client_profile_id = ${commissionAlias}.lot_project_client_profile_id
    AND lcd.lot_project_client_document_status IN ('Submitted', 'Approved')
  WHERE lpd.lot_project_listing_id = ${listingAlias}.lot_project_listing_id
    AND lpd.lot_project_listing_document_status = 'active'
    AND lpd.lot_project_listing_document_is_required = 1
)`;

const scheduleSummaryJoin = `
  LEFT JOIN (
    SELECT
      lot_project_client_profile_id,
      COUNT(*) AS schedule_count
    FROM lot_project_payment_schedules schedule_row
    WHERE ${getLatestActiveScheduleGenerationPredicate('schedule_row')}
    GROUP BY lot_project_client_profile_id
  ) schedule_summary ON schedule_summary.lot_project_client_profile_id = c.lot_project_client_profile_id
`;

const effectiveTcpSql = `COALESCE(cp.soa_selected_tcp, l.lot_project_listing_tcp)`;
const effectiveLmfAmountSql = `COALESCE(cp.soa_selected_lmf_amount, cp.soa_legal_misc_fee_amount, l.lot_project_listing_lmf_amount, 0)`;
const principalTcpSql = `
  CASE
    WHEN COALESCE(cp.soa_legal_misc_fee_mode, 'include_in_monthly') = 'separate_soa_row'
      THEN GREATEST(ROUND((${effectiveTcpSql}) - (${effectiveLmfAmountSql}), 2), 0)
    ELSE (${effectiveTcpSql})
  END
`;

const getCancelledCommissionProgressSql = (hasPreRefundProgress) => `
  (
    SELECT ${hasPreRefundProgress
      ? 'COALESCE(cancelled_account.commission_payment_percent_at_cancellation, cancelled_account.commissionable_retained_percent)'
      : 'cancelled_account.commissionable_retained_percent'}
    FROM lot_project_accounts cancelled_account
    WHERE cancelled_account.account_status = 'cancelled'
      AND (
        cancelled_account.lot_project_account_id = c.lot_project_account_id
        OR (
          c.lot_project_account_id IS NULL
          AND cancelled_account.lot_project_client_profile_id = c.lot_project_client_profile_id
        )
      )
    ORDER BY cancelled_account.lot_project_account_id DESC
    LIMIT 1
  )
`;

const getPaymentProgressSql = async (connection) => {
  const hasExactDiscount = await columnExists(connection, 'lot_project_client_profiles', 'soa_dp_discount_amount');
  const hasPreRefundProgress = await columnExists(connection, 'lot_project_accounts', 'commission_payment_percent_at_cancellation');
  const cancelledCommissionProgressSql = getCancelledCommissionProgressSql(hasPreRefundProgress);
  // The DP discount is based on the full DP target before the reservation credit.
  // This mirrors the SOA calculation used by getComputedSoaTerms().
  const downpaymentTargetSql = `
    COALESCE(
      ${hasExactDiscount ? `CASE WHEN cp.soa_downpayment_input_mode = 'amount'
        THEN LEAST(GREATEST(COALESCE(cp.soa_downpayment_amount, 0), 0), (${principalTcpSql})) END` : 'NULL'},
      ROUND((${principalTcpSql}) * (COALESCE(cp.soa_downpayment_percentage, 30) / 100), 2)
    )
  `;

  const downpaymentDiscountTotalSql = `
    COALESCE(
      ${hasExactDiscount ? `LEAST(GREATEST(cp.soa_dp_discount_amount, 0), (${downpaymentTargetSql}))` : 'NULL'},
      ROUND((${downpaymentTargetSql}) * (COALESCE(cp.soa_dp_discount_percentage, 0) / 100), 2)
    )
  `;

  const discountedDownpaymentTargetSql = `
    GREATEST(ROUND((${downpaymentTargetSql}) - (${downpaymentDiscountTotalSql}), 2), 0)
  `;

  const reservationFeeDownpaymentCreditSql = `
    CASE
      WHEN COALESCE(cp.soa_reservation_fee_applied_to_downpayment, 0) = 1
        THEN LEAST(
          COALESCE(cp.soa_reservation_fee, l.lot_project_listing_reservation_fee, 0),
          (${discountedDownpaymentTargetSql})
        )
      ELSE 0
    END
  `;

  const remainingDownpaymentCashSql = `
    GREATEST(ROUND((${discountedDownpaymentTargetSql}) - (${reservationFeeDownpaymentCreditSql}), 2), 0)
  `;

  const earnedDownpaymentDiscountSql = `
    CASE
      WHEN (${downpaymentDiscountTotalSql}) <= 0 THEN 0
      WHEN (${remainingDownpaymentCashSql}) <= 0 THEN (${downpaymentDiscountTotalSql})
      ELSE LEAST(
        (${downpaymentDiscountTotalSql}),
        ROUND(
          (${downpaymentDiscountTotalSql})
          * (COALESCE(payment_summary.downpayment_paid, 0) / NULLIF((${remainingDownpaymentCashSql}), 0)),
          2
        )
      )
    END
  `;

  const paidValueWithDiscountSql = `
    ROUND(COALESCE(payment_summary.total_paid, 0) + (${earnedDownpaymentDiscountSql}), 2)
  `;

  const actualRemainingBalanceSql = `
    CASE
      WHEN COALESCE(l.lot_project_listing_sold_substatus, '') = 'fully_paid' THEN 0
      ELSE GREATEST(ROUND((${effectiveTcpSql}) - (${paidValueWithDiscountSql}), 2), 0)
    END
  `;

  const unpaidScheduledDueSql = actualRemainingBalanceSql;

  const computedPaymentPercentSql = `
    CASE
      WHEN (${cancelledCommissionProgressSql}) IS NOT NULL
        THEN LEAST(100, GREATEST(0, ROUND((${cancelledCommissionProgressSql}), 2)))
      WHEN COALESCE(l.lot_project_listing_sold_substatus, '') = 'fully_paid' THEN 100
      WHEN (${effectiveTcpSql}) <= 0 THEN 0
      ELSE LEAST(100, ROUND(((${paidValueWithDiscountSql}) / NULLIF((${effectiveTcpSql}), 0)) * 100, 2))
    END
  `;

  // Historical releases use payments that existed on or before the selected
  // actual release date. Cancelled accounts are the exception: their milestone
  // eligibility is frozen at cancellation using the original account's payment progress.
  const historicalActualRemainingBalanceSql = `
    GREATEST(ROUND((${effectiveTcpSql}) - (${paidValueWithDiscountSql}), 2), 0)
  `;
  const historicalUnpaidScheduledDueSql = historicalActualRemainingBalanceSql;
  const historicalComputedPaymentPercentSql = `
    CASE
      WHEN (${cancelledCommissionProgressSql}) IS NOT NULL
        THEN LEAST(100, GREATEST(0, ROUND((${cancelledCommissionProgressSql}), 2)))
      WHEN (${effectiveTcpSql}) <= 0 THEN 0
      ELSE LEAST(100, ROUND(((${paidValueWithDiscountSql}) / NULLIF((${effectiveTcpSql}), 0)) * 100, 2))
    END
  `;

  return {
    actualRemainingBalanceSql, unpaidScheduledDueSql, computedPaymentPercentSql, hasPreRefundProgress,
    historicalActualRemainingBalanceSql, historicalUnpaidScheduledDueSql, historicalComputedPaymentPercentSql,
  };
};

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const normalizeIsoDateOnly = (value) => {
  const text = String(value || '').trim();
  if (!ISO_DATE_PATTERN.test(text)) return null;
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) return null;
  return text;
};

const isPaymentComplete = (row = {}) => {
  const percent = getPaymentPercent(row);
  if (row.account_status === 'cancelled') return percent >= 100;
  const remaining = toNumber(row.actual_remaining_balance ?? row.remainingBalance ?? row.remaining_balance);
  const unpaid = toNumber(row.unpaid_scheduled_due ?? row.unpaidScheduledDue);

  return percent >= 100 || (remaining <= 0.009 && unpaid <= 0.009);
};

const areDocumentsComplete = (row = {}) => {
  const required = toNumber(row.required_document_count ?? row.requiredDocumentCount);
  const completed = toNumber(row.completed_required_document_count ?? row.completedRequiredDocumentCount);

  return required <= 0 || completed >= required;
};

const isRetentionReady = (row = {}) => isPaymentComplete(row) && areDocumentsComplete(row);

const normalizeAgentReceiptStatus = (value) =>
  String(value || '').trim().toLowerCase() === 'submitted' ? 'submitted' : 'unsubmitted';

const isExternalCommissionRow = (row = {}) =>
  String(row.commission_role || row.rawRole || '').trim().toLowerCase() === 'external_group'
  || String(row.seller_group_type || row.sellerGroupType || '').trim().toLowerCase() === 'external';

const hasExternalAgentReceiptSchema = async (connection) =>
  (await columnExists(connection, 'lot_project_commission_releases', 'external_agent_receipt_status'))
  && (await columnExists(connection, 'lot_project_commission_releases', 'external_receipt_hold_source_release_id'));

const getBaseReleaseEligibilityStatus = (release = {}, paymentPercent = 0, eligibility = {}) => {
  const current = String(release.release_status || 'Pending');
  if (['Released', 'Cancelled', 'Earned on Cancellation', 'Forfeited on Cancellation'].includes(current)) return current;

  const paidPercent = Number(paymentPercent || 0);
  const triggerPercent = Number(release.release_trigger_percent || 0);
  if (isFinalRelease(release.release_stage)) {
    return Boolean(eligibility.retentionReady) && paidPercent >= triggerPercent ? 'Eligible' : 'On Hold';
  }

  return paidPercent >= triggerPercent ? 'Eligible' : 'Pending';
};

const releaseOrder = {
  '1st Release': 1,
  '2nd Release': 2,
  '3rd Release': 3,
  '4th Release': 4,
  Retention: 5,
};

const isFinalRelease = (stage = '') => String(stage).toLowerCase() === 'retention';

const normalizeReleaseStatus = (release = {}, paymentPercent = 0, eligibility = {}) => {
  const current = String(release.release_status || 'Pending');
  const paidPercent = Number(paymentPercent || 0);
  const triggerPercent = Number(release.release_trigger_percent || 0);
  const finalRelease = isFinalRelease(release.release_stage);
  const retentionReady = Boolean(eligibility.retentionReady);

  if (['Released', 'Cancelled', 'Earned on Cancellation', 'Forfeited on Cancellation'].includes(current)) return current;

  if (current === 'On Hold') return 'On Hold';

  if (finalRelease) {
    if (!retentionReady || paidPercent < triggerPercent) return 'On Hold';
    return current === 'Eligible' ? 'Eligible' : 'On Hold';
  }

  return paidPercent >= triggerPercent ? 'Eligible' : 'Pending';
};

const getReleaseDateWarning = (settings = {}) => {
  const todayIso = todayDateOnly();
  const [year, month, dateOfMonth] = todayIso.split('-').map(Number);
  const today = new Date(Date.UTC(year, month - 1, dateOfMonth));
  const configuredDays = [Number(settings.release_day_one || 7), Number(settings.release_day_two || 22)]
    .filter((item) => item >= 1 && item <= 31)
    .sort((a, b) => a - b);
  const releaseDays = configuredDays.length ? [...new Set(configuredDays)] : [7, 22];
  const isReleaseDate = releaseDays.includes(dateOfMonth);

  let nextDate = today;
  for (let offset = 0; offset <= 370; offset += 1) {
    const candidate = new Date(today);
    candidate.setUTCDate(candidate.getUTCDate() + offset);
    if (releaseDays.includes(candidate.getUTCDate())) {
      nextDate = candidate;
      break;
    }
  }

  const nextReleaseDateISO = nextDate.toISOString().slice(0, 10);
  const nextReleaseDate = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(nextDate);

  return {
    releaseDays,
    isReleaseDate,
    todayDateISO: todayIso,
    nextReleaseDate,
    nextReleaseDateISO,
  };
};

const mapReleaseRow = (row = {}, paymentPercent = 0, releaseDateInfo = {}, commission = row) => {
  const retentionReady = isRetentionReady(commission);
  const cancelled = commission.account_status === 'cancelled';
  const settledHold = row.release_status === 'On Hold' && Boolean(row.cancellation_settled_at);
  const status = cancelled && !settledHold && !['Released','Earned on Cancellation','Forfeited on Cancellation','Cancelled'].includes(row.release_status)
    ? 'Cancellation Review' : normalizeReleaseStatus(row, paymentPercent, { retentionReady });

  return {
    id: row.lot_project_commission_release_id,
    releaseId: row.lot_project_commission_release_id,
    commissionId: row.lot_project_commission_id,
    stage: row.release_stage,
    triggerPercent: toNumber(row.release_trigger_percent),
    releasePercent: toNumber(row.release_percent),
    grossAmount: toNumber(row.gross_release_amount),
    deductionAmount: toNumber(row.deduction_amount),
    netAmount: toNumber(row.net_release_amount),
    status,
    displayStatus: status === 'Eligible' && releaseDateInfo.isReleaseDate === false
      && !buildAccountContext({ account: commission }).isHistoricalEntry
      ? 'Awaiting Release Date' : status,
    awaitingReleaseDate: status === 'Eligible' && releaseDateInfo.isReleaseDate === false
      && !buildAccountContext({ account: commission }).isHistoricalEntry,
    scheduledReleaseDate: row.scheduled_release_date,
    actualReleaseDate: row.actual_release_date,
    cancellationEarningReason: row.cancellation_earning_reason || '',
    releasedByUserId: row.released_by_user_id,
    releaseEntryMode: row.release_entry_mode || 'live',
    releaseRecordedAt: row.release_recorded_at || null,
    historicalReleaseNote: row.historical_release_note || '',
    externalAgentReceiptStatus: row.external_agent_receipt_status || null,
    externalReceiptHoldSourceReleaseId: row.external_receipt_hold_source_release_id
      ? Number(row.external_receipt_hold_source_release_id)
      : null,
    releaseButtonLabel: 'Release',
    isReleaseDate: releaseDateInfo.isReleaseDate,
    canRelease: ['Eligible', 'Earned on Cancellation'].includes(status)
      && (!cancelled || !isFinalRelease(row.release_stage) || retentionReady),
    canHold: !cancelled && !['Released', 'On Hold', 'Cancelled', 'Earned on Cancellation', 'Forfeited on Cancellation'].includes(status),
    canUnhold: status === 'On Hold' && (!cancelled || settledHold)
      && (!isFinalRelease(row.release_stage) || retentionReady),
    retentionReady,
    paymentComplete: isPaymentComplete(commission),
    documentsComplete: areDocumentsComplete(commission),
  };
};

const buildFallbackMilestones = (commission = {}, releaseDateInfo = {}) => {
  const gross = toNumber(commission.gross_commission_amount);
  const paymentPercent = getPaymentPercent(commission);
  const retentionReady = isRetentionReady(commission);
  const grossAmounts = allocateCommissionReleaseAmounts(
    gross,
    COMMISSION_RELEASE_STAGES.map((stage) => stage.percent)
  );

  return COMMISSION_RELEASE_STAGES.map(({ stage, trigger, percent }, index) => {
    const grossAmount = grossAmounts[index];
    const status = isFinalRelease(stage)
      ? 'On Hold'
      : paymentPercent >= trigger
        ? 'Eligible'
        : 'Pending';

    return {
      id: `fallback-${commission.lot_project_commission_id}-${index}`,
      releaseId: null,
      commissionId: commission.lot_project_commission_id,
      stage,
      triggerPercent: trigger,
      releasePercent: percent,
      grossAmount,
      deductionAmount: 0,
      netAmount: grossAmount,
      status,
      scheduledReleaseDate: releaseDateInfo.nextReleaseDateISO,
      actualReleaseDate: null,
      releasedByUserId: null,
      releaseEntryMode: 'live',
      releaseRecordedAt: null,
      historicalReleaseNote: '',
      externalAgentReceiptStatus: null,
      externalReceiptHoldSourceReleaseId: null,
      releaseButtonLabel: 'Release',
      isReleaseDate: releaseDateInfo.isReleaseDate,
      canRelease: status === 'Eligible',
      canHold: !['Released', 'On Hold', 'Cancelled', 'Earned on Cancellation', 'Forfeited on Cancellation'].includes(status),
      canUnhold: status === 'On Hold' && (!isFinalRelease(stage) || retentionReady),
      retentionReady,
      paymentComplete: isPaymentComplete(commission),
      documentsComplete: areDocumentsComplete(commission),
    };
  });
};

const getAggregateStatus = (commission, reconciliation) => {
  const { releases, released } = reconciliation;
  if (commission.commission_status === 'Cancelled') return 'Cancelled';
  if (isCommissionFullyReleased(reconciliation)) return 'Released';
  if (releases.some((release) => release.status === 'On Hold' && !isFinalRelease(release.stage))) return 'On Hold';
  if (releases.some((release) => release.status === 'Earned on Cancellation')) return released > 0 ? 'Partially Released' : 'Eligible';
  if (releases.some((release) => release.status === 'Eligible')) return 'Eligible';
  if (releases.length && releases.every((release) => ['Released', 'Cancelled', 'Forfeited on Cancellation'].includes(release.status))) {
    return released > 0 ? 'Partially Released' : 'Cancelled';
  }
  if (released > 0) return 'Partially Released';
  return 'Pending';
};

const mapCommissionRow = (row = {}, releases = [], releaseDateInfo = {}, packageUnits) => {
  const gross = toNumber(row.gross_commission_amount);
  const reconciliation = reconcileCommission({
    grossCommission: gross,
    releases,
    fallbackReleased: toNumber(row.released_commission_amount),
  });
  const released = reconciliation.released;
  const eligibleToRelease = reconciliation.eligibleUnreleased;
  const cashAdvanceDeduction = reconciliation.deductions;
  const remaining = reconciliation.remaining;
  const status = releases.length ? getAggregateStatus(row, reconciliation) : row.commission_status || 'Pending';

  return {
    id: row.lot_project_commission_id,
    commissionId: row.lot_project_commission_id,
    listingId: row.lot_project_listing_id,
    accountId: row.buyer_account_id || row.lot_project_account_id,
    accountReference: row.account_reference || null,
    accountStatus: row.account_status || null,
    historicalAccount: Boolean(row.buyer_account_id && (String(row.buyer_account_id) !== String(row.current_account_id)
      || ['cancelled', 'deletion_pending'].includes(row.account_status))),
    clientProfileId: row.lot_project_client_profile_id,
    accreditedSellerId: row.accredited_seller_id,
    client: row.buyer_full_name || row.buyer_name_snapshot || 'No buyer name',
    unit: packageUnits?.label || row.lot_project_listing_unit_id || '-',
    combinationReference: packageUnits?.reference || null,
    unitCount: packageUnits?.members.length || 1,
    unitMembers: (packageUnits?.members || [{
      id: row.lot_project_listing_id,
      unitId: row.lot_project_listing_unit_id,
      area: row.lot_project_listing_area_sqm,
      lotType: row.lot_project_listing_unit_type && lotTypeLabel(row.lot_project_listing_unit_type),
      classification: row.lot_project_listing_classification,
    }]).map(({ id, unitId, area, lotType, classification }) => ({
      listingId: Number(id), unitId, area: Number(area) || null, lotType, classification,
    })),
    isHistoricalAccount: buildAccountContext({ account: row }).isHistoricalEntry,
    project: row.lot_project_name || '-',
    seller: row.seller_display_name_snapshot || row.seller_name || getUserFullName(row),
    mainSeller: row.main_seller_name || (row.commission_seller_type === 'selling_agent' || row.commission_seller_type === 'main_seller' ? row.seller_name || getUserFullName(row) : '-'),
    mainSellerRole: roleLabel(row.main_seller_role),
    sellerEmail: row.seller_email || '',
    sellerContactNo: row.seller_contact_no || '',
    sellerGroup: row.seller_group_name_snapshot || row.seller_group_name || '-',
    sellerGroupId: Number(row.current_seller_group_id || 0) || null,
    sellerGroupType: row.seller_group_type || (String(row.commission_role || '').toLowerCase() === 'external_group' ? 'external' : 'in_house'),
    isExternalGroup: isExternalCommissionRow(row),
    reportsUnder: row.reports_under || '-',
    accreditationDate: row.accredited_seller_accreditation_date || '',
    role: roleLabel(row.commission_role),
    rawRole: row.commission_role,
    sellerType: sellerTypeLabel(row.commission_seller_type),
    saleType: titleCase(row.commission_sale_type),
    hierarchyLevel: hierarchyLabel(row.commission_role),
    commissionBase: toNumber(row.commission_base_amount),
    rate: toNumber(row.commission_rate),
    commissionType: row.commission_rate_type === 'direct' || row.commission_seller_type === 'selling_agent' ? 'Direct' : 'Override',
    grossCommission: gross,
    released,
    eligibleToRelease,
    cashAdvanceDeduction,
    netRemaining: remaining,
    tcp: toNumber(row.lot_project_listing_tcp),
    paid: toNumber(row.total_paid),
    paymentPercent: getPaymentPercent(row),
    cancellationPayments: row.account_status === 'cancelled' ? {
      beforeRefund: toNumber(row.cash_collected_at_cancellation),
      refund: toNumber(row.refund_amount),
      afterRefund: toNumber(row.discontinued_amount),
      preRefundPercent: row.commission_payment_percent_at_cancellation == null
        ? null : toNumber(row.commission_payment_percent_at_cancellation),
    } : null,
    remainingBalance: toNumber(row.actual_remaining_balance),
    unpaidScheduledDue: toNumber(row.unpaid_scheduled_due),
    requiredDocumentCount: toNumber(row.required_document_count),
    completedRequiredDocumentCount: toNumber(row.completed_required_document_count),
    documentsComplete: areDocumentsComplete(row),
    paymentComplete: isPaymentComplete(row),
    retentionReady: isRetentionReady(row),
    status,
    statusLabel: commissionStatusLabel(status),
    releaseMilestones: releases,
    releaseDateInfo,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const getProjectReleaseSettings = async (connection, lotProjectId) => {
  if (!(await tableExists(connection, 'lot_project_settings'))) {
    return { release_day_one: 7, release_day_two: 22 };
  }

  const [rows] = await connection.query(
    `
      SELECT release_day_one, release_day_two
      FROM lot_project_settings
      WHERE lot_project_id = ?
      LIMIT 1
    `,
    [lotProjectId]
  );

  return rows[0] || { release_day_one: 7, release_day_two: 22 };
};

const syncReleaseStatuses = async (connection, commissionRows = []) => {
  if (!commissionRows.length) return;

  const hasReleaseTable = await tableExists(connection, 'lot_project_commission_releases');
  const hasExternalReceiptSchema = hasReleaseTable
    ? await hasExternalAgentReceiptSchema(connection)
    : false;

  for (const commission of commissionRows) {
    if (['cancelled', 'pending_cancellation', 'deletion_pending'].includes(commission.account_status)) continue;
    const paymentPercent = getPaymentPercent(commission);

    // Keep the stored percentage aligned with the live contract calculation so
    // older fallbacks, account history, and later actions do not retain stale data.
    await connection.query(
      `
        UPDATE lot_project_commissions
        SET payment_percent = ?
        WHERE lot_project_commission_id = ?
          AND ABS(COALESCE(payment_percent, 0) - ?) > 0.004
      `,
      [paymentPercent, commission.lot_project_commission_id, paymentPercent]
    );

    if (!hasReleaseTable) continue;

    // External Realty uses a sequential assurance rule: once D&C releases a
    // milestone to the External Network, that released milestone starts as
    // "unsubmitted". If the immediately following milestone becomes eligible
    // while the previous receipt is still unsubmitted, only that next milestone
    // is automatically held. Manual holds remain untouched.
    if (hasExternalReceiptSchema && isExternalCommissionRow(commission)) {
      const [releaseRows] = await connection.query(
        `
          SELECT *
          FROM lot_project_commission_releases
          WHERE lot_project_commission_id = ?
          ORDER BY FIELD(release_stage, '1st Release', '2nd Release', '3rd Release', '4th Release', 'Retention')
        `,
        [commission.lot_project_commission_id]
      );

      const retentionReady = isRetentionReady(commission);
      for (let index = 0; index < releaseRows.length; index += 1) {
        const release = releaseRows[index];
        const current = String(release.release_status || 'Pending');
        if (['Released', 'Cancelled', 'Earned on Cancellation', 'Forfeited on Cancellation'].includes(current)) {
          continue;
        }

        const baseStatus = getBaseReleaseEligibilityStatus(release, paymentPercent, { retentionReady });
        const previous = index > 0 ? releaseRows[index - 1] : null;
        const previousReceiptBlocks = Boolean(
          baseStatus === 'Eligible'
          && previous
          && String(previous.release_status || '') === 'Released'
          && normalizeAgentReceiptStatus(previous.external_agent_receipt_status) !== 'submitted'
        );

        const existingReceiptHoldSource = Number(release.external_receipt_hold_source_release_id || 0);
        let nextStatus = baseStatus;
        let nextReceiptHoldSource = null;

        if (previousReceiptBlocks) {
          if (current === 'On Hold' && !existingReceiptHoldSource) {
            // The stage was already manually/default held before the receipt
            // blocker applied. Keep that independent hold so a later receipt
            // submission does not accidentally auto-unhold it.
            nextStatus = 'On Hold';
            nextReceiptHoldSource = null;
          } else {
            nextStatus = 'On Hold';
            nextReceiptHoldSource = Number(previous.lot_project_commission_release_id);
          }
        } else if (current === 'On Hold' && !existingReceiptHoldSource) {
          // Preserve a manual/default hold. Only receipt-created holds are
          // automatically removed after the previous receipt becomes submitted.
          nextStatus = 'On Hold';
          nextReceiptHoldSource = null;
        }

        const currentReceiptHoldSource = existingReceiptHoldSource || null;
        if (nextStatus !== current || nextReceiptHoldSource !== currentReceiptHoldSource) {
          await connection.query(
            `
              UPDATE lot_project_commission_releases
              SET
                release_status = ?,
                external_receipt_hold_source_release_id = ?
              WHERE lot_project_commission_release_id = ?
                AND lot_project_commission_id = ?
            `,
            [
              nextStatus,
              nextReceiptHoldSource,
              release.lot_project_commission_release_id,
              commission.lot_project_commission_id,
            ]
          );
          release.release_status = nextStatus;
          release.external_receipt_hold_source_release_id = nextReceiptHoldSource;
        }
      }
      continue;
    }

    await connection.query(
      `
        UPDATE lot_project_commission_releases
        SET release_status = CASE
          WHEN release_status IN ('Released', 'Cancelled', 'Earned on Cancellation', 'Forfeited on Cancellation') THEN release_status
          WHEN release_status = 'On Hold' THEN release_status
          WHEN release_stage = 'Retention' AND ? = 0 THEN 'On Hold'
          WHEN ? >= release_trigger_percent THEN 'Eligible'
          ELSE 'Pending'
        END
        WHERE lot_project_commission_id = ?
      `,
      [
        isRetentionReady(commission) ? 1 : 0,
        paymentPercent,
        commission.lot_project_commission_id,
      ]
    );
  }
};

const loadReleaseMilestones = async (connection, commissionRows = [], releaseDateInfo = {}) => {
  if (!commissionRows.length) return new Map();

  const releasesByCommission = new Map();
  const commissionIds = commissionRows.map((row) => row.lot_project_commission_id);
  const hasReleaseTable = await tableExists(connection, 'lot_project_commission_releases');

  if (!hasReleaseTable) {
    for (const commission of commissionRows) {
      releasesByCommission.set(
        commission.lot_project_commission_id,
        buildFallbackMilestones(commission, releaseDateInfo)
      );
    }
    return releasesByCommission;
  }

  const placeholders = commissionIds.map(() => '?').join(',');
  const [releaseRows] = await connection.query(
    `
      SELECT *
      FROM lot_project_commission_releases
      WHERE lot_project_commission_id IN (${placeholders})
      ORDER BY FIELD(release_stage, '1st Release', '2nd Release', '3rd Release', '4th Release', 'Retention')
    `,
    commissionIds
  );

  for (const commission of commissionRows) {
    const rows = releaseRows
      .filter((release) => release.lot_project_commission_id === commission.lot_project_commission_id)
      .sort((a, b) => (releaseOrder[a.release_stage] || 99) - (releaseOrder[b.release_stage] || 99));

    releasesByCommission.set(
      commission.lot_project_commission_id,
      rows.length
        ? rows.map((release) => mapReleaseRow(release, getPaymentPercent(commission), releaseDateInfo, commission))
        : buildFallbackMilestones(commission, releaseDateInfo)
    );
  }

  return releasesByCommission;
};

const recomputeCommissionFromReleases = async (connection, commissionId, lotProjectId) => {
  const { actualRemainingBalanceSql, unpaidScheduledDueSql, computedPaymentPercentSql } = await getPaymentProgressSql(connection);
  const [commissionRows] = await connection.query(
    `
      SELECT
        c.*,
        account.account_status,
        account.lot_project_account_id AS buyer_account_id,
        ${effectiveTcpSql} AS lot_project_listing_tcp,
        COALESCE(payment_summary.total_paid, 0) AS total_paid,
        ${actualRemainingBalanceSql} AS actual_remaining_balance,
        ${unpaidScheduledDueSql} AS unpaid_scheduled_due,
        ${getRequiredDocumentCountSql('l')} AS required_document_count,
        ${getCompletedRequiredDocumentCountSql('l', 'c')} AS completed_required_document_count,
        ${computedPaymentPercentSql} AS computed_payment_percent
      FROM lot_project_commissions c
      INNER JOIN lot_project_listings l
        ON l.lot_project_listing_id = c.lot_project_listing_id
      LEFT JOIN lot_project_client_profiles cp
        ON cp.lot_project_client_profile_id = c.lot_project_client_profile_id
      LEFT JOIN lot_project_accounts account ON account.lot_project_client_profile_id = c.lot_project_client_profile_id
        AND account.lot_project_listing_id = c.lot_project_listing_id AND account.lot_project_id = c.lot_project_id
        AND (c.lot_project_account_id IS NULL OR account.lot_project_account_id = c.lot_project_account_id)
      LEFT JOIN (
        SELECT
          lot_project_client_profile_id,
          SUM(lot_project_payment_amount) AS total_paid,
          SUM(CASE WHEN lot_project_payment_type IN ('downpayment', 'down_payment') THEN lot_project_payment_amount ELSE 0 END) AS downpayment_paid
        FROM lot_project_payments
        WHERE lot_project_payment_status = 'Verified'
        GROUP BY lot_project_client_profile_id
      ) payment_summary ON payment_summary.lot_project_client_profile_id = c.lot_project_client_profile_id
      ${scheduleSummaryJoin}
      WHERE c.lot_project_commission_id = ?
        AND c.lot_project_id = ?
      LIMIT 1
    `,
    [commissionId, lotProjectId]
  );

  const commission = commissionRows[0];
  if (!commission) return null;
  await applyCombinedCommissionDocumentCounts(connection, commissionRows);

  const [releaseRows] = await connection.query(
    `
      SELECT *
      FROM lot_project_commission_releases
      WHERE lot_project_commission_id = ?
      ORDER BY FIELD(release_stage, '1st Release', '2nd Release', '3rd Release', '4th Release', 'Retention')
    `,
    [commissionId]
  );

  const settings = await getProjectReleaseSettings(connection, lotProjectId);
  const releaseDateInfo = getReleaseDateWarning(settings);
  const releases = releaseRows.map((release) => mapReleaseRow(release, getPaymentPercent(commission), releaseDateInfo, commission));
  const reconciliation = reconcileCommission({
    grossCommission: toNumber(commission.gross_commission_amount),
    releases,
    fallbackReleased: toNumber(commission.released_commission_amount),
  });
  const { released, remaining } = reconciliation;
  const nextStatus = releases.length ? getAggregateStatus(commission, reconciliation) : commission.commission_status || 'Pending';

  await connection.query(
    `
      UPDATE lot_project_commissions
      SET
        released_commission_amount = ?,
        net_remaining_commission_amount = ?,
        commission_status = ?
      WHERE lot_project_commission_id = ?
        AND lot_project_id = ?
    `,
    [released, remaining, nextStatus, commissionId, lotProjectId]
  );

  return {
    id: commissionId,
    commissionId,
    released,
    netRemaining: remaining,
    status: nextStatus,
    released_commission_amount: released,
    net_remaining_commission_amount: remaining,
    commission_status: nextStatus,
    releaseMilestones: releases,
  };
};

export const getLotProjectCommissions = async (req, res) => {
  const connection = await db.getConnection();

  try {
    const slug = String(req.params.projectSlug || '').trim();
    const search = String(req.query.search || '').trim();
    const status = String(req.query.status || 'all').trim();
    const saleType = String(req.query.saleType || 'all').trim().toLowerCase();
    const project = await getProjectBySlug(slug);

    if (!project) {
      return res.status(404).json({ success: false, message: 'Lot project not found.' });
    }

    if (!(await tableExists(connection, 'lot_project_commissions'))) {
      return res.status(500).json({ success: false, message: 'lot_project_commissions table does not exist.' });
    }

    const { actualRemainingBalanceSql, unpaidScheduledDueSql, computedPaymentPercentSql, hasPreRefundProgress } = await getPaymentProgressSql(connection);
    const settings = await getProjectReleaseSettings(connection, project.lot_project_id);
    const releaseDateInfo = getReleaseDateWarning(settings);
    const where = ['c.lot_project_id = ?'];
    const params = [project.lot_project_id];
    const packageUnitsByAccount = await loadProjectCombinationUnits(
      connection, project.lot_project_id, project.lot_project_location_code
    );
    const hasClassification = await columnExists(connection, 'lot_project_listings', 'lot_project_listing_classification');

    if (status !== 'all') {
      const statusMap = {
        'Not Eligible': 'Pending',
        Partial: 'Partially Released',
        Completed: 'Released',
      };
      where.push('c.commission_status = ?');
      params.push(statusMap[status] || status);
    }

    if (saleType !== 'all') {
      where.push('c.commission_sale_type = ?');
      params.push(saleType === 'direct' ? 'direct' : 'distributed');
    }

    if (search) {
      const packageMatches = findCombinationAccountIds(packageUnitsByAccount, search);
      // Match the account first, then return every commission recipient for the
      // matched unit. This keeps the seller dropdown complete after searching.
      where.push(`(
        l.lot_project_listing_unit_id LIKE ?
        OR cp.buyer_full_name LIKE ?
        OR account.account_reference LIKE ?
        OR account.unit_id_snapshot LIKE ?
        OR EXISTS (
          SELECT 1
          FROM lot_project_commissions searchCommission
          LEFT JOIN accredited_sellers searchSeller
            ON searchSeller.accredited_seller_id = searchCommission.accredited_seller_id
          LEFT JOIN users searchUser
            ON searchUser.id = searchSeller.user_id
          LEFT JOIN seller_groups searchGroup
            ON searchGroup.seller_group_id = searchSeller.seller_group_id
          WHERE searchCommission.lot_project_id = c.lot_project_id
            AND (
              searchCommission.lot_project_account_id = c.lot_project_account_id
              OR (searchCommission.lot_project_account_id IS NULL AND c.lot_project_account_id IS NULL
                AND searchCommission.lot_project_client_profile_id = c.lot_project_client_profile_id
                AND searchCommission.lot_project_listing_id = c.lot_project_listing_id)
            )
            AND (
              COALESCE(
                searchCommission.seller_display_name_snapshot,
                NULLIF(TRIM(CONCAT_WS(' ', searchUser.first_name, searchUser.middle_name, searchUser.last_name)), '')
              ) LIKE ?
              OR searchUser.email LIKE ?
              OR COALESCE(searchCommission.seller_group_name_snapshot, searchGroup.seller_group_name) LIKE ?
              OR searchCommission.commission_role LIKE ?
              OR searchCommission.commission_rate_type LIKE ?
            )
        )
        ${packageMatches.length ? 'OR account.lot_project_account_id IN (?)' : ''}
      )`);
      const keyword = `%${search}%`;
      params.push(keyword, keyword, keyword, keyword, keyword, keyword, keyword, keyword, keyword);
      if (packageMatches.length) params.push(packageMatches);
    }

    const [rows] = await connection.query(
      `
        SELECT
          c.*,
          lp.lot_project_name,
          CASE WHEN account.lot_project_account_id <> l.current_account_id OR account.account_status='cancelled'
            THEN COALESCE(account.unit_id_snapshot, l.lot_project_listing_unit_id)
            ELSE l.lot_project_listing_unit_id END AS lot_project_listing_unit_id,
          l.current_account_id, account.lot_project_account_id AS buyer_account_id,
          account.account_reference, account.account_status, account.buyer_name_snapshot,
          account.cash_collected_at_cancellation, account.refund_amount, account.discontinued_amount,
          ${hasPreRefundProgress ? 'account.commission_payment_percent_at_cancellation' : 'NULL AS commission_payment_percent_at_cancellation'},
          l.lot_project_listing_area_sqm,
          l.lot_project_listing_unit_type,
          ${hasClassification ? 'l.lot_project_listing_classification' : 'NULL AS lot_project_listing_classification'},
          ${effectiveTcpSql} AS lot_project_listing_tcp,
          cp.buyer_full_name,
          COALESCE(cp.soa_is_historical_entry, 0) AS soa_is_historical_entry,
          COALESCE(payment_summary.total_paid, 0) AS total_paid,
          ${actualRemainingBalanceSql} AS actual_remaining_balance,
          ${unpaidScheduledDueSql} AS unpaid_scheduled_due,
          ${getRequiredDocumentCountSql('l')} AS required_document_count,
          ${getCompletedRequiredDocumentCountSql('l', 'c')} AS completed_required_document_count,
          ${computedPaymentPercentSql} AS computed_payment_percent,
          u.first_name,
          u.middle_name,
          u.last_name,
          u.email AS seller_email,
          u.contact_no AS seller_contact_no,
          NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name)), '') AS seller_name,
          mainAcs.accredited_seller_id AS main_seller_accredited_seller_id,
          mainSellerUser.id AS main_seller_user_id,
          mainSellerUser.role AS main_seller_role,
          NULLIF(TRIM(CONCAT_WS(' ', mainSellerUser.first_name, mainSellerUser.middle_name, mainSellerUser.last_name)), '') AS main_seller_name,
          sg.seller_group_name,
          acs.seller_group_id AS current_seller_group_id,
          sg.seller_group_type,
          acs.accredited_seller_accreditation_date,
          NULLIF(TRIM(CONCAT_WS(' ', reports.first_name, reports.middle_name, reports.last_name)), '') AS reports_under
        FROM lot_project_commissions c
        INNER JOIN lot_project_listings l
          ON l.lot_project_listing_id = c.lot_project_listing_id
        INNER JOIN lot_projects lp
          ON lp.lot_project_id = c.lot_project_id
        LEFT JOIN lot_project_client_profiles cp
          ON cp.lot_project_client_profile_id = c.lot_project_client_profile_id
        LEFT JOIN lot_project_accounts account
          ON account.lot_project_client_profile_id = c.lot_project_client_profile_id
          AND account.lot_project_id = c.lot_project_id AND account.lot_project_listing_id = c.lot_project_listing_id
          AND (c.lot_project_account_id IS NULL OR c.lot_project_account_id=account.lot_project_account_id)
        LEFT JOIN accredited_sellers acs
          ON acs.accredited_seller_id = c.accredited_seller_id
        LEFT JOIN users u
          ON u.id = acs.user_id
        LEFT JOIN users reports
          ON reports.id = acs.accredited_seller_reports_under_user_id
        LEFT JOIN accredited_sellers mainAcs
          ON mainAcs.accredited_seller_id = cp.assigned_accredited_seller_id
        LEFT JOIN users mainSellerUser
          ON mainSellerUser.id = mainAcs.user_id
        LEFT JOIN seller_groups sg
          ON sg.seller_group_id = acs.seller_group_id
        LEFT JOIN (
          SELECT
            lot_project_client_profile_id,
            SUM(lot_project_payment_amount) AS total_paid,
            SUM(CASE WHEN lot_project_payment_type IN ('downpayment', 'down_payment') THEN lot_project_payment_amount ELSE 0 END) AS downpayment_paid
          FROM lot_project_payments
          WHERE lot_project_payment_status = 'Verified'
          GROUP BY lot_project_client_profile_id
        ) payment_summary ON payment_summary.lot_project_client_profile_id = c.lot_project_client_profile_id
        ${scheduleSummaryJoin}
        WHERE ${where.join(' AND ')}
        ORDER BY l.lot_project_listing_unit_id ASC, FIELD(c.commission_role, 'division_manager', 'sales_director', 'unit_manager', 'sales_agent'), c.lot_project_commission_id ASC
      `,
      params
    );

    await applyCombinedCommissionDocumentCounts(connection, rows);
    await syncReleaseStatuses(connection, rows);
    const releasesByCommission = await loadReleaseMilestones(connection, rows, releaseDateInfo);
    const records = rows.map(row => mapCommissionRow(row, releasesByCommission.get(row.lot_project_commission_id) || [],
      releaseDateInfo, packageUnitsByAccount.get(String(row.buyer_account_id || row.lot_project_account_id))));
    const stats = records.reduce(
      (summary, item) => {
        summary.total += 1;
        summary.gross += toNumber(item.grossCommission);
        summary.released += toNumber(item.released);
        summary.eligibleToRelease += toNumber(item.eligibleToRelease);
        summary.cashAdvanceDeduction += toNumber(item.cashAdvanceDeduction);
        summary.remaining += toNumber(item.netRemaining);
        if (!summary.byStatus[item.status]) summary.byStatus[item.status] = 0;
        summary.byStatus[item.status] += 1;
        return summary;
      },
      { total: 0, gross: 0, released: 0, eligibleToRelease: 0, cashAdvanceDeduction: 0, remaining: 0, byStatus: {} }
    );

    return res.json({
      success: true,
      data: records,
      stats,
      releaseDateInfo,
      project: {
        id: project.lot_project_id,
        name: project.lot_project_name,
        slug: project.lot_project_slug,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: getErrorMessage(error) });
  } finally {
    connection.release();
  }
};


const loadSellerRelease = async (connection, { releaseId, stage, commissionId, accountId, projectId, historicalDate }) => {
  const progress = await getPaymentProgressSql(connection);
  const actualRemainingBalanceSql = historicalDate ? progress.historicalActualRemainingBalanceSql : progress.actualRemainingBalanceSql;
  const unpaidScheduledDueSql = historicalDate ? progress.historicalUnpaidScheduledDueSql : progress.unpaidScheduledDueSql;
  const computedPaymentPercentSql = historicalDate ? progress.historicalComputedPaymentPercentSql : progress.computedPaymentPercentSql;
  const scopeHistoricalPayments = Boolean(historicalDate && accountId);
  const [rows] = await connection.query(`
          SELECT
            r.*,
            c.lot_project_id,
            c.lot_project_listing_id,
            c.commission_role,
            c.lot_project_account_id,
            c.lot_project_client_profile_id,
            c.accredited_seller_id,
            c.sale_owner_accredited_seller_id,
            c.commission_rate_type,
            c.commission_rate,
            c.commission_base_amount,
            c.gross_commission_amount,
            c.seller_display_name_snapshot,
            c.payment_percent,
            l.lot_project_listing_unit_id,
            account.account_status,
            account.lot_project_account_id AS buyer_account_id,
            cp.buyer_full_name,
            cp.soa_starting_date,
            COALESCE(cp.soa_is_historical_entry, 0) AS soa_is_historical_entry,
            ${actualRemainingBalanceSql} AS actual_remaining_balance,
            ${unpaidScheduledDueSql} AS unpaid_scheduled_due,
            ${getRequiredDocumentCountSql('l')} AS required_document_count,
            ${getCompletedRequiredDocumentCountSql('l', 'c')} AS completed_required_document_count,
            ${computedPaymentPercentSql} AS computed_payment_percent
          FROM lot_project_commission_releases r
          INNER JOIN lot_project_commissions c
            ON c.lot_project_commission_id = r.lot_project_commission_id
          INNER JOIN lot_project_listings l
            ON l.lot_project_listing_id = c.lot_project_listing_id
          LEFT JOIN lot_project_client_profiles cp
            ON cp.lot_project_client_profile_id = c.lot_project_client_profile_id
          LEFT JOIN lot_project_accounts account
            ON account.lot_project_client_profile_id=c.lot_project_client_profile_id
            AND account.lot_project_listing_id=c.lot_project_listing_id
            AND account.lot_project_id=c.lot_project_id
            AND (c.lot_project_account_id IS NULL OR account.lot_project_account_id=c.lot_project_account_id)
          LEFT JOIN (
            SELECT
              lot_project_client_profile_id,
              SUM(lot_project_payment_amount) AS total_paid,
              SUM(CASE WHEN lot_project_payment_type IN ('downpayment', 'down_payment') THEN lot_project_payment_amount ELSE 0 END) AS downpayment_paid
            FROM lot_project_payments
            WHERE lot_project_payment_status = 'Verified'
              ${scopeHistoricalPayments ? 'AND lot_project_account_id = ?' : ''}
              ${historicalDate ? 'AND lot_project_payment_date <= ?' : ''}
            GROUP BY lot_project_client_profile_id
          ) payment_summary ON payment_summary.lot_project_client_profile_id = c.lot_project_client_profile_id
          ${scheduleSummaryJoin}
          WHERE r.lot_project_commission_id = ?
            AND c.lot_project_id = ?
            AND ${releaseId ? 'r.lot_project_commission_release_id = ?' : 'r.release_stage = ? AND c.lot_project_account_id = ?'}
          LIMIT 1
          FOR UPDATE
        `, [...(scopeHistoricalPayments ? [accountId] : []), ...(historicalDate ? [historicalDate] : []), commissionId, projectId,
    ...(releaseId ? [releaseId] : [stage, accountId])]);
  await applyCombinedCommissionDocumentCounts(connection, rows);
  return rows[0] || null;
};

export const loadSellerReleaseForBatch = async (connection, options) => {
  const release = await loadSellerRelease(connection, options);
  if (!release) return null;
  const paymentPercent = getPaymentPercent(release);
  return {
    release,
    paymentPercent,
    paymentComplete: isPaymentComplete(release),
    documentsComplete: areDocumentsComplete(release),
    retentionReady: isRetentionReady(release),
    computedStatus: normalizeReleaseStatus(release, paymentPercent, { retentionReady: isRetentionReady(release) }),
    isHistorical: buildAccountContext({ account: release }).isHistoricalEntry,
  };
};
export const finishBatchSellerRelease = async (connection, release, commissionId, projectId) => {
  await syncReleaseStatuses(connection, [release]);
  return recomputeCommissionFromReleases(connection, commissionId, projectId);
};

export const updateLotProjectCommission = async (req, res) => {
  const connection = await db.getConnection();

  try {
    const slug = String(req.params.projectSlug || '').trim();
    const commissionId = Number(req.params.commissionId || 0);
    const action = String(req.body.action || '').trim().toLowerCase();
    const releaseId = Number(req.body.releaseId || req.body.release_id || 0);
    const requestedReleaseMode = String(req.body.releaseMode || req.body.release_mode || 'live').trim().toLowerCase();
    const requestedActualReleaseDate = String(req.body.actualReleaseDate || req.body.actual_release_date || '').trim();
    const requestedHistoricalNote = String(req.body.historicalNote || req.body.historical_release_note || '').trim();
    const requestedAgentReceiptStatus = String(
      req.body.agentReceiptStatus || req.body.agent_receipt_status || ''
    ).trim().toLowerCase();
    const reviewActionKey = COMMISSION_REVIEW_ACTION_BY_MUTATION[action] || null;
    const project = await getProjectBySlug(slug);

    if (!project) {
      return res.status(404).json({ success: false, message: 'Lot project not found.' });
    }

    if (!commissionId) {
      return res.status(400).json({ success: false, message: 'Commission id is required.' });
    }

    const currentUser = await getAuthenticatedUser(req);
    if (!currentUser) {
      return res.status(401).json({ success: false, message: 'Please login before updating commission.' });
    }


    const isReleaseAction = action === 'release_stage';
    const releasePaymentMethod = String(req.body?.paymentMethod || 'bank_transfer').trim().toLowerCase();
    if (isReleaseAction && !['cash','bank_transfer','check','other'].includes(releasePaymentMethod))
      return res.status(400).json({ success: false, message: 'Select a valid payment method.' });
    const releaseMode = requestedReleaseMode || 'live';
    const isHistoricalRelease = isReleaseAction && releaseMode === 'historical';
    let historicalActualReleaseDate = null;

    if (isReleaseAction && !['live', 'historical'].includes(releaseMode)) {
      return res.status(400).json({ success: false, message: 'Release mode must be live or historical.' });
    }

    if (action === 'set_agent_receipt_status' && !['unsubmitted', 'submitted'].includes(requestedAgentReceiptStatus)) {
      return res.status(400).json({ success: false, message: 'Agent receipt status must be unsubmitted or submitted.' });
    }

    if (isHistoricalRelease) {
      historicalActualReleaseDate = normalizeIsoDateOnly(requestedActualReleaseDate);
      if (!historicalActualReleaseDate) {
        return res.status(400).json({ success: false, message: 'Enter a valid historical actual release date.' });
      }
      if (historicalActualReleaseDate > todayDateOnly()) {
        return res.status(400).json({ success: false, message: 'Historical actual release date cannot be in the future.' });
      }
      if (requestedHistoricalNote.length > 500) {
        return res.status(400).json({ success: false, message: 'Historical release note cannot exceed 500 characters.' });
      }
    }

    // Receipt-backed stage releases require existing schema; never mutate schema during a payout.
    const rawReceipt = req.body?.receiptDetails;
    if (isReleaseAction && (!(await tableExists(connection, 'lot_project_commission_receipts'))
      || !(await tableExists(connection, 'lot_project_commission_receipt_items')))) {
      return res.status(503).json({ success: false, code: 'COMMISSION_RECEIPT_SCHEMA_REQUIRED',
        message: 'Apply the receipt migration before releasing commissions. No money was released.' });
    }
    const hasReleaseTable = await tableExists(connection, 'lot_project_commission_releases');

    if (hasReleaseTable && ['release_stage', 'hold_stage', 'unhold_stage', 'set_agent_receipt_status'].includes(action)) {
      if (!releaseId) {
        return res.status(400).json({ success: false, message: 'Release stage id is required.' });
      }

      await connection.beginTransaction();

      // Serialize every stage mutation through the parent commission row first.
      // This prevents two different release stages from racing while both
      // recompute released/remaining totals on the same commission.
      const [commissionLockRows] = await connection.query(
        `
          SELECT lot_project_commission_id
          FROM lot_project_commissions
          WHERE lot_project_commission_id = ?
            AND lot_project_id = ?
          LIMIT 1
          FOR UPDATE
        `,
        [commissionId, project.lot_project_id]
      );

      if (!commissionLockRows[0]) {
        await connection.rollback();
        return res.status(404).json({ success: false, message: 'Commission record not found.' });
      }

      const release = await loadSellerRelease(connection, {
        releaseId, commissionId, projectId: project.lot_project_id,
        historicalDate: historicalActualReleaseDate,
      });
      if (!release) {
        await connection.rollback();
        return res.status(404).json({ success: false, message: 'Commission release stage not found.' });
      }

      if (reviewActionKey) {
        await assertEntityNotReviewLocked(connection, {
          actor: req.authUser,
          entityType: 'lot_project_commission',
          entityId: commissionId,
        });
      }
      const beforeReviewSnapshot = reviewActionKey ? {
        projectSlug: slug,
        listingId: Number(release.lot_project_listing_id || 0) || null,
        unitId: release.lot_project_listing_unit_id || null,
        buyerName: release.buyer_full_name || null,
        commissionId,
        releaseId,
        releaseStage: release.release_stage,
        status: release.release_status,
        actualReleaseDate: release.actual_release_date || null,
        releasedByUserId: release.released_by_user_id || null,
        releaseEntryMode: release.release_entry_mode || 'live',
      } : null;

      const releaseAccountContext = buildAccountContext({ account: release });
      if (['release_stage', 'hold_stage', 'unhold_stage'].includes(action)) {
        const cancelled = release.account_status === 'cancelled';
        const canActOnCancellation = (isReleaseAction && ['Earned on Cancellation', 'Released'].includes(release.release_status) && !isHistoricalRelease)
          || (action === 'unhold_stage' && release.release_status === 'On Hold' && release.cancellation_settled_at);
        const blocked = ['pending_cancellation', 'deletion_pending'].includes(release.account_status) ||
          (cancelled && !canActOnCancellation);
        if (blocked) {
          await connection.rollback();
          return res.status(409).json({ success: false, message: cancelled
            ? 'Only milestones earned on cancellation can be released on a scheduled release day.'
            : 'Finish the buyer account review before changing this milestone.' });
        }
      }
      if (isHistoricalRelease && !releaseAccountContext.isHistoricalEntry) {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          message: 'Historical commission release is only available for buyer accounts that were explicitly encoded as historical records.',
        });
      }

      const externalCommission = isExternalCommissionRow(release);
      const externalReceiptSchemaAvailable = externalCommission
        ? await hasExternalAgentReceiptSchema(connection)
        : false;

      if (
        externalCommission
        && ['release_stage', 'set_agent_receipt_status'].includes(action)
        && !externalReceiptSchemaAvailable
      ) {
        await connection.rollback();
        return res.status(500).json({
          success: false,
          message: 'External Realty agent receipt tracking needs the latest database migration before this action can be used.',
        });
      }

      if (action === 'set_agent_receipt_status') {
        if (!externalCommission) {
          await connection.rollback();
          return res.status(400).json({
            success: false,
            message: 'Agent receipt status only applies to External Realty commission releases.',
          });
        }
        if (String(release.release_status || '') !== 'Released') {
          await connection.rollback();
          return res.status(400).json({
            success: false,
            message: 'Agent receipt status can only be changed after the commission stage has been released.',
          });
        }

        const [receiptUpdateResult] = await connection.query(
          `
            UPDATE lot_project_commission_releases
            SET external_agent_receipt_status = ?
            WHERE lot_project_commission_release_id = ?
              AND lot_project_commission_id = ?
              AND release_status = 'Released'
          `,
          [requestedAgentReceiptStatus, releaseId, commissionId]
        );

        if (receiptUpdateResult.affectedRows !== 1) {
          throw Object.assign(new Error('Agent receipt status changed while it was being updated. Please retry.'), { statusCode: 409 });
        }

        if (release.account_status === 'cancelled' && requestedAgentReceiptStatus === 'submitted') {
          await connection.query(`UPDATE lot_project_commission_releases
            SET external_receipt_hold_source_release_id = NULL
            WHERE lot_project_commission_id = ? AND external_receipt_hold_source_release_id = ?`,
          [commissionId, releaseId]);
        }

        await syncReleaseStatuses(connection, [release]);
        const data = await recomputeCommissionFromReleases(connection, commissionId, project.lot_project_id);

        await writeAuditLog(connection, req, {
          action: 'update',
          module: 'Commissions',
          entityType: 'lot_project_commission_release',
          entityId: String(releaseId),
          entityLabel: `${release.release_stage} — External Agent Receipt`,
          title: requestedAgentReceiptStatus === 'submitted'
            ? 'Marked external agent receipt submitted'
            : 'Marked external agent receipt unsubmitted',
          description: requestedAgentReceiptStatus === 'submitted'
            ? `Marked the External Realty agent receipt for ${release.release_stage} as Submitted.`
            : `Marked the External Realty agent receipt for ${release.release_stage} as Unsubmitted. The next eligible unreleased milestone will be held until this receipt is submitted.`,
          metadata: {
            commissionId,
            releaseId,
            releaseStage: release.release_stage,
            agentReceiptStatus: requestedAgentReceiptStatus,
          },
        });

        await connection.commit();
        return res.json({
          success: true,
          message: requestedAgentReceiptStatus === 'submitted'
            ? `${release.release_stage} agent receipt marked Submitted.`
            : `${release.release_stage} agent receipt marked Unsubmitted.`,
          data,
        });
      }

      const computedStatus = normalizeReleaseStatus(release, getPaymentPercent(release), { retentionReady: isRetentionReady(release) });
      let nextStatus = computedStatus;
      let message = 'Commission release stage updated successfully.';
      let releasedByUserId = release.released_by_user_id;
      let actualReleaseDate = release.actual_release_date;
      let releaseEntryMode = release.release_entry_mode || 'live';
      let historicalReleaseNote = release.historical_release_note || null;

      // Validate before saving a financial event. Rechecked after the selected release date is established.
      const accountStartingDate = release.soa_starting_date instanceof Date
        ? release.soa_starting_date.toISOString().slice(0, 10)
        : String(release.soa_starting_date || '').slice(0, 10);
      if (isHistoricalRelease && accountStartingDate && historicalActualReleaseDate < accountStartingDate) {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          message: `Historical actual release date cannot be before the buyer account starting date (${accountStartingDate}).`,
        });
      }

      if (action === 'release_stage') {
        // A network retry after a successful commit must not create another
        // financial event or duplicate audit entry. Return the committed state.
        if (computedStatus === 'Released') {
          const data = await recomputeCommissionFromReleases(connection, commissionId, project.lot_project_id);
          await connection.commit();
          return res.json({
            success: true,
            message: `${release.release_stage} was already released.`,
            data,
            alreadyApplied: true,
          });
        }

        if (release.account_status === 'cancelled' && isFinalRelease(release.release_stage) && !isRetentionReady(release)) {
          await connection.rollback();
          return res.status(409).json({ success: false, message: 'Retention requires full payment before refund and completed documents.' });
        }

        if (externalCommission) {
          const currentOrder = releaseOrder[release.release_stage] || 99;
          const previousStage = Object.entries(releaseOrder)
            .find(([, order]) => order === currentOrder - 1)?.[0];

          if (previousStage) {
            const [previousRows] = await connection.query(
              `
                SELECT
                  lot_project_commission_release_id,
                  release_stage,
                  release_status,
                  external_agent_receipt_status
                FROM lot_project_commission_releases
                WHERE lot_project_commission_id = ?
                  AND release_stage = ?
                LIMIT 1
                FOR UPDATE
              `,
              [commissionId, previousStage]
            );
            const previous = previousRows[0];
            if (
              previous
              && String(previous.release_status || '') === 'Released'
              && normalizeAgentReceiptStatus(previous.external_agent_receipt_status) !== 'submitted'
            ) {
              await connection.rollback();
              return res.status(400).json({
                success: false,
                message: `${release.release_stage} is on hold until the ${previous.release_stage} External Realty agent receipt is marked Submitted.`,
              });
            }
          }
        }

        const settings = await getProjectReleaseSettings(connection, project.lot_project_id);
        const releaseDateInfo = getReleaseDateWarning(settings);
        if (!isHistoricalRelease && !releaseDateInfo.isReleaseDate) {
          await connection.rollback();
          return res.status(400).json({ success: false, message: `Live commission releases are only allowed every ${releaseDateInfo.releaseDays.join(' and ')} of the month. Next release date: ${releaseDateInfo.nextReleaseDate}.` });
        }

        if (!['Eligible', 'Earned on Cancellation'].includes(computedStatus)) {
          await connection.rollback();
          return res.status(400).json({ success: false, message: `${release.release_stage} is not eligible for release yet.` });
        }

        nextStatus = 'Released';
        releasedByUserId = currentUser.id;
        releaseEntryMode = isHistoricalRelease ? 'historical' : 'live';
        actualReleaseDate = isHistoricalRelease ? historicalActualReleaseDate : todayDateOnly();
        historicalReleaseNote = isHistoricalRelease ? (requestedHistoricalNote || null) : null;
        // An invalid receipt must reject the release before any payment record is updated.
        validateReleaseReceiptDetails(rawReceipt, actualReleaseDate, todayDateOnly(), releasePaymentMethod);
        message = isHistoricalRelease
          ? `${release.release_stage} historical release recorded successfully.`
          : `${release.release_stage} released successfully.`;
      } else if (action === 'hold_stage') {
        if (computedStatus === 'Released') {
          await connection.rollback();
          return res.status(400).json({ success: false, message: 'Released stages cannot be placed on hold.' });
        }
        nextStatus = 'On Hold';
        message = `${release.release_stage} placed on hold.`;
      } else if (action === 'unhold_stage') {
        if (computedStatus !== 'On Hold') {
          await connection.rollback();
          return res.status(400).json({ success: false, message: 'Only on-hold stages can be unheld.' });
        }

        if (externalCommission && Number(release.external_receipt_hold_source_release_id || 0)) {
          const [blockingRows] = await connection.query(
            `
              SELECT release_stage, release_status, external_agent_receipt_status
              FROM lot_project_commission_releases
              WHERE lot_project_commission_release_id = ?
                AND lot_project_commission_id = ?
              LIMIT 1
              FOR UPDATE
            `,
            [release.external_receipt_hold_source_release_id, commissionId]
          );
          const blocker = blockingRows[0];
          if (
            blocker
            && String(blocker.release_status || '') === 'Released'
            && normalizeAgentReceiptStatus(blocker.external_agent_receipt_status) !== 'submitted'
          ) {
            await connection.rollback();
            return res.status(400).json({
              success: false,
              message: `${release.release_stage} cannot be unheld until the ${blocker.release_stage} External Realty agent receipt is marked Submitted.`,
            });
          }
        }

        if (isFinalRelease(release.release_stage) && !isRetentionReady(release)) {
          await connection.rollback();
          return res.status(400).json({
            success: false,
            message: 'Retention can only be unheld when all required documents are complete and the account is fully paid.',
          });
        }

        const next = getPaymentPercent(release) >= toNumber(release.release_trigger_percent)
          ? release.account_status === 'cancelled' ? 'Earned on Cancellation' : 'Eligible'
          : isFinalRelease(release.release_stage)
            ? 'On Hold'
            : 'Pending';
        nextStatus = next;
        message = `${release.release_stage} hold removed.`;
      }

      const [releaseUpdateResult] = await connection.query(
        `
          UPDATE lot_project_commission_releases
          SET
            release_status = ?,
            actual_release_date = ?,
            released_by_user_id = ?,
            release_entry_mode = ?,
            release_recorded_at = CASE
              WHEN ? = 'release_stage' THEN COALESCE(release_recorded_at, NOW())
              ELSE release_recorded_at
            END,
            historical_release_note = ?
          WHERE lot_project_commission_release_id = ?
            AND release_status = ?
        `,
        [
          nextStatus,
          actualReleaseDate,
          releasedByUserId,
          releaseEntryMode,
          action,
          historicalReleaseNote,
          releaseId,
          release.release_status,
        ]
      );

      if (releaseUpdateResult.affectedRows !== 1) {
        throw Object.assign(new Error('Commission release stage changed while it was being updated. Please retry.'), { statusCode: 409 });
      }

      if (action === 'release_stage' && externalCommission) {
        await connection.query(
          `
            UPDATE lot_project_commission_releases
            SET
              external_agent_receipt_status = 'unsubmitted',
              external_receipt_hold_source_release_id = NULL
            WHERE lot_project_commission_release_id = ?
              AND lot_project_commission_id = ?
              AND release_status = 'Released'
          `,
          [releaseId, commissionId]
        );
      }

      // Re-evaluate all stages immediately so the next eligible External Realty
      // milestone is held/unheld in the same transaction as the receipt/release action.
      await syncReleaseStatuses(connection, [release]);
      const data = await recomputeCommissionFromReleases(connection, commissionId, project.lot_project_id);

      let releaseSnapshots;
      if (action === 'release_stage') {
        const receiptDetails = validateReleaseReceiptDetails(rawReceipt, actualReleaseDate, todayDateOnly(), releasePaymentMethod);
        const [contextRows] = await connection.query(
          `
            SELECT
              c.lot_project_commission_id,
              c.lot_project_listing_id,
              c.accredited_seller_id,
              c.sale_owner_accredited_seller_id,
              c.commission_rate_type,
              c.lot_project_client_profile_id,
              c.lot_project_account_id,
              l.lot_project_listing_unit_id,
              cp.buyer_full_name,
              NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name)), '') AS seller_name
            FROM lot_project_commissions c
            INNER JOIN lot_project_listings l
              ON l.lot_project_listing_id = c.lot_project_listing_id
            LEFT JOIN lot_project_client_profiles cp
              ON cp.lot_project_client_profile_id = c.lot_project_client_profile_id
            LEFT JOIN accredited_sellers acs
              ON acs.accredited_seller_id = c.accredited_seller_id
            LEFT JOIN users u
              ON u.id = acs.user_id
            WHERE c.lot_project_commission_id = ?
              AND c.lot_project_id = ?
            LIMIT 1
          `,
          [commissionId, project.lot_project_id]
        );
        const commissionContext = contextRows[0] || {};
        const sellerName = commissionContext.seller_name || 'Seller';
        const releaseAmount = toNumber(release.net_release_amount);
        const sellerId = String(commissionContext.commission_rate_type || '').toLowerCase() === 'direct'
          ? Number(commissionContext.sale_owner_accredited_seller_id || commissionContext.accredited_seller_id)
          : Number(commissionContext.accredited_seller_id);
        if (!sellerId || !commissionContext.lot_project_client_profile_id || !commissionContext.lot_project_listing_id) {
          throw Object.assign(new Error('Commission receipt could not identify its seller or buyer account. Nothing was released.'), { statusCode: 409 });
        }
        if (releasePaymentMethod === 'cash') receiptDetails.referenceNumber = makeCommissionCashReference({
          date: todayDateOnly(), unitCode: commissionContext.lot_project_listing_unit_id, id: releaseId, kind: 'seller',
        });
        // One receipt per milestone, saved IN the same transaction as the release and its audit.
        const [receiptInsert] = await connection.query(`
          INSERT INTO lot_project_commission_receipts (
            lot_project_id, lot_project_listing_id, lot_project_client_profile_id, lot_project_account_id,
            lot_project_commission_id, accredited_seller_id, bank_name, account_number, receipt_date,
            reference_number, witness_name, total_amount, receipt_status, created_by_user_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`, [
          project.lot_project_id, commissionContext.lot_project_listing_id, commissionContext.lot_project_client_profile_id,
          commissionContext.lot_project_account_id || null, commissionId, sellerId, receiptDetails.bankName,
          receiptDetails.accountNumber, receiptDetails.receiptDate, receiptDetails.referenceNumber,
          receiptDetails.witnessName, releaseAmount, currentUser.id,
        ]);
        await connection.query(`INSERT INTO lot_project_commission_receipt_items (
          lot_project_commission_receipt_id, lot_project_commission_release_id, release_amount
        ) VALUES (?, ?, ?)`, [receiptInsert.insertId, releaseId, releaseAmount]);

        releaseSnapshots = buildSellerCommissionReleaseSnapshots({
          release, projectSlug: slug, sellerName: commissionContext.seller_name,
          actualReleaseDate, releasedByUserId, releaseEntryMode, historicalReleaseNote,
          receipt: receiptDetails, receiptId: receiptInsert.insertId, paymentMethod: releasePaymentMethod,
        });

        await writeAuditLog(connection, req, {
          action: 'release',
          module: 'Commissions',
          entityType: 'lot_project_commission',
          entityId: String(commissionId),
          entityLabel: `${sellerName} — ₱${releaseAmount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          title: isHistoricalRelease ? 'Recorded historical commission release' : 'Released commission',
          description: isHistoricalRelease
            ? `Recorded ${release.release_stage} commission for ${sellerName} as historically released on ${actualReleaseDate}.`
            : `Released ${release.release_stage} commission for ${sellerName}.`,
          metadata: {
            releaseId,
            releaseStage: release.release_stage,
            releaseAmount,
            receiptId: Number(receiptInsert.insertId),
            receiptDate: receiptDetails.receiptDate,
            receiptReference: receiptDetails.referenceNumber,
            paymentMethod: releasePaymentMethod,
            actualReleaseDate,
            releaseMode: releaseEntryMode,
            historicalReleaseNote,
            listingId: commissionContext.lot_project_listing_id || null,
            unitId: commissionContext.lot_project_listing_unit_id || null,
            clientName: commissionContext.buyer_full_name || null,
          },
        });
      }

      let workflow = null;
      if (reviewActionKey) {
        workflow = await createOperationalReview(connection, {
          actor: req.authUser,
          actionKey: reviewActionKey,
          department: 'accounting',
          projectId: project.lot_project_id,
          entityType: 'lot_project_commission',
          entityId: commissionId,
          entityLabel: `${release.lot_project_listing_unit_id || `Commission #${commissionId}`} — ${release.release_stage || 'Commission stage'}`,
          ...(releaseSnapshots || {
            beforeSnapshot: beforeReviewSnapshot,
            afterSnapshot: {
              ...beforeReviewSnapshot,
              status: nextStatus,
              actualReleaseDate: actualReleaseDate || null,
              releasedByUserId: releasedByUserId || null,
              releaseEntryMode,
              historicalReleaseNote: historicalReleaseNote || null,
            },
          }),
        });
      }

      await connection.commit();

      return res.json({ success: true, message, data, review: workflow });
    }

    // Fallback for old actions when the release table is unavailable.
    // Keep the legacy path serialized as well so two releases cannot read the
    // same remaining balance and both apply it.
    const amount = toNumber(req.body.amount);
    await connection.beginTransaction();
    const [rows] = await connection.query(
      `
        SELECT *
        FROM lot_project_commissions
        WHERE lot_project_id = ?
          AND lot_project_commission_id = ?
        LIMIT 1
        FOR UPDATE
      `,
      [project.lot_project_id, commissionId]
    );

    const commission = rows[0];
    if (!commission) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: 'Commission record not found.' });
    }

    if (reviewActionKey) {
      await assertEntityNotReviewLocked(connection, {
        actor: req.authUser,
        entityType: 'lot_project_commission',
        entityId: commissionId,
      });
    }
    const beforeReviewSnapshot = reviewActionKey ? {
      projectSlug: slug,
      listingId: Number(commission.lot_project_listing_id || 0) || null,
      commissionId,
      status: commission.commission_status || null,
      released: toNumber(commission.released_commission_amount),
      netRemaining: toNumber(commission.net_remaining_commission_amount),
      ...(action === 'release' ? {
        accountId: commission.lot_project_account_id,
        commissionRate: toNumber(commission.commission_rate),
        commissionBaseAmount: toNumber(commission.commission_base_amount),
        grossCommissionAmount: toNumber(commission.gross_commission_amount),
        actualReleaseAmount: null,
      } : {}),
    } : null;

    const gross = toNumber(commission.gross_commission_amount);
    const currentReleased = toNumber(commission.released_commission_amount);
    let nextReleased = currentReleased;
    let nextStatus = commission.commission_status;
    let message = 'Commission updated successfully.';

    if (action === 'release') {
      if (amount <= 0) {
        await connection.rollback();
        return res.status(400).json({ success: false, message: 'Release amount must be greater than zero.' });
      }

      const remaining = Math.max(gross - currentReleased, 0);
      if (amount > remaining) {
        await connection.rollback();
        return res.status(400).json({ success: false, message: 'Release amount cannot be greater than the net remaining commission.' });
      }

      nextReleased = Math.min(currentReleased + amount, gross);
      nextStatus = nextReleased >= gross ? 'Released' : 'Partially Released';
      message = 'Commission release saved successfully.';
    } else if (action === 'hold') {
      nextStatus = 'On Hold';
      message = 'Commission placed on hold.';
    } else if (action === 'unhold') {
      nextStatus = toNumber(commission.payment_percent) > 0 ? 'Eligible' : 'Pending';
      message = 'Commission hold removed.';
    } else {
      await connection.rollback();
      return res.status(400).json({ success: false, message: 'Invalid commission action.' });
    }

    const nextRemaining = Math.max(gross - nextReleased, 0);

    await connection.query(
      `
        UPDATE lot_project_commissions
        SET
          released_commission_amount = ?,
          net_remaining_commission_amount = ?,
          commission_status = ?
        WHERE lot_project_commission_id = ?
          AND lot_project_id = ?
      `,
      [nextReleased, nextRemaining, nextStatus, commissionId, project.lot_project_id]
    );

    if (action === 'release') {
      const [contextRows] = await connection.query(
        `
          SELECT
            c.lot_project_listing_id,
            l.lot_project_listing_unit_id,
            cp.buyer_full_name,
            NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name)), '') AS seller_name
          FROM lot_project_commissions c
          INNER JOIN lot_project_listings l
            ON l.lot_project_listing_id = c.lot_project_listing_id
          LEFT JOIN lot_project_client_profiles cp
            ON cp.lot_project_client_profile_id = c.lot_project_client_profile_id
          LEFT JOIN accredited_sellers acs
            ON acs.accredited_seller_id = c.accredited_seller_id
          LEFT JOIN users u
            ON u.id = acs.user_id
          WHERE c.lot_project_commission_id = ?
            AND c.lot_project_id = ?
          LIMIT 1
        `,
        [commissionId, project.lot_project_id]
      );
      const commissionContext = contextRows[0] || {};
      const sellerName = commissionContext.seller_name || 'Seller';

      await writeAuditLog(connection, req, {
        action: 'release',
        module: 'Commissions',
        entityType: 'lot_project_commission',
        entityId: String(commissionId),
        entityLabel: `${sellerName} — ₱${amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        title: 'Released commission',
        description: `Released commission for ${sellerName}.`,
        metadata: {
          amount,
          listingId: commissionContext.lot_project_listing_id || null,
          unitId: commissionContext.lot_project_listing_unit_id || null,
          clientName: commissionContext.buyer_full_name || null,
        },
      });
    }

    let workflow = null;
    if (reviewActionKey) {
      workflow = await createOperationalReview(connection, {
        actor: req.authUser,
        actionKey: reviewActionKey,
        department: 'accounting',
        projectId: project.lot_project_id,
        entityType: 'lot_project_commission',
        entityId: commissionId,
        entityLabel: `Commission #${commissionId}`,
        beforeSnapshot: beforeReviewSnapshot,
        afterSnapshot: {
          ...beforeReviewSnapshot,
          status: nextStatus,
          released: nextReleased,
          netRemaining: nextRemaining,
          ...(action === 'release' ? { actualReleaseAmount: roundFinancialMoney(nextReleased - currentReleased) } : {}),
        },
      });
    }

    await connection.commit();

    return res.json({
      success: true,
      message,
      review: workflow,
      data: {
        id: commissionId,
        commissionId,
        released: nextReleased,
        netRemaining: nextRemaining,
        status: nextStatus,
        released_commission_amount: nextReleased,
        net_remaining_commission_amount: nextRemaining,
        commission_status: nextStatus,
      },
    });
  } catch (error) {
    try { await connection.rollback(); } catch {}
    return res.status(error?.statusCode || 500).json({ success: false, message: getErrorMessage(error) });
  } finally {
    connection.release();
  }
};






