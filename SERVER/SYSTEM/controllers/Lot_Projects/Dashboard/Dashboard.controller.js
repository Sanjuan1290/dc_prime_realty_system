import { BULK_STATUS_OPTIONS } from '../Listings/listingBulkFields.js';
import {
  db,
  getErrorMessage,
  tableExists,
  columnExists,
  getProjectBySlug,
  getProjectDefaultDocuments,
  getProjectCadastralLots,
  mapListingRow,
  formatDocumentsLabel,
  todayDateOnly,
  getLatestActiveScheduleGenerationPredicate,
  getDownpaymentDiscountTotal,
} from '../_shared/lotProject.shared.js';
import { respondToReportError } from '../../../utils/requestErrors.js';
import { writeAuditLog } from '../../System/auditLogs.controller.js';
import { loadProjectPerformance } from './reportPerformance.service.js';
import { reservationHistoryDateSql } from './salesAnalytics.service.js';
import { combinationAvailable, groupSaleableListings, loadProjectCombinations, loadProjectCombinationUnits } from '../_shared/listingCombinations.js';
import { buildAccountReportLedger, loadProjectAccountReportLedger, loadProjectCommissionBalances } from './accountReportLedger.js';

const toNumber = (value) => Number(value || 0);
const roundMoney = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

const buildProjectPayload = async (project, connection) => {
  const cadastralLots = await getProjectCadastralLots(project.lot_project_id, connection);
  const defaultDocuments = await getProjectDefaultDocuments(project.lot_project_id, connection);

  return {
    ...project,
    id: project.lot_project_id,
    name: project.lot_project_name,
    location: project.lot_project_location,
    locationCode: project.lot_project_location_code,
    titleNumber: project.lot_project_title_number,
    cadastralLots,
    defaultDocuments,
  };
};

const toDateOnly = (date) => {
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) return null;
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const parseDateOnly = (value) => {
  const match = String(value || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
};

const startOfMonth = (date) => new Date(date.getFullYear(), date.getMonth(), 1);
const endOfMonth = (date) => new Date(date.getFullYear(), date.getMonth() + 1, 0);
const addMonths = (date, months) => new Date(date.getFullYear(), date.getMonth() + months, date.getDate());
const addDays = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

const shouldBackfillTrendBuckets = (dateRange = {}) => {
  const fromDate = parseDateOnly(dateRange.from);
  const toDate = parseDateOnly(dateRange.to);
  if (!fromDate || !toDate) return false;

  const days = getDayDiff(fromDate, toDate);
  if (dateRange.groupBy === 'day') return days <= 45;
  return days <= 370;
};

const getDayDiff = (fromDate, toDate) => {
  const ms = toDate.getTime() - fromDate.getTime();
  return Math.max(Math.ceil(ms / (1000 * 60 * 60 * 24)), 0);
};

const getInclusiveMonthSpan = (fromDate, toDate) =>
  ((toDate.getFullYear() - fromDate.getFullYear()) * 12)
  + (toDate.getMonth() - fromDate.getMonth())
  + 1;

const normalizeDashboardActor = (userOrRole = '', adminType = '') => {
  if (userOrRole && typeof userOrRole === 'object') {
    return {
      role: String(userOrRole.role || ''),
      adminType: String(userOrRole.admin_type || ''),
    };
  }
  return { role: String(userOrRole || ''), adminType: String(adminType || '') };
};

const exceedsOneYear = (fromDate, toDate) => {
  const maximumEnd = new Date(fromDate.getFullYear() + 1, fromDate.getMonth(), fromDate.getDate());
  maximumEnd.setDate(maximumEnd.getDate() - 1);
  return toDate > maximumEnd;
};

export const resolveDashboardDateRange = (query = {}, userOrRole = '', adminType = '') => {
  const today = new Date();
  const requestedPreset = String(query.range || query.dateRange || 'this_month').toLowerCase();
  const allowedPresets = new Set([
    'this_month',
    'last_month',
    '2_months',
    '3_months',
    '6_months',
    '12_months',
    'custom',
  ]);
  const preset = allowedPresets.has(requestedPreset) ? requestedPreset : 'this_month';

  let fromDate;
  let toDate;

  if (preset === 'custom') {
    const requestedFrom = parseDateOnly(query.from || query.dateFrom) || startOfMonth(today);
    const requestedTo = parseDateOnly(query.to || query.dateTo) || endOfMonth(today);
    fromDate = requestedFrom;
    toDate = requestedTo;
    if (fromDate > toDate) [fromDate, toDate] = [requestedTo, requestedFrom];
  } else if (preset === 'last_month') {
    const lastMonth = addMonths(today, -1);
    fromDate = startOfMonth(lastMonth);
    toDate = endOfMonth(lastMonth);
  } else {
    const presetMonths = {
      this_month: 1,
      '2_months': 2,
      '3_months': 3,
      '6_months': 6,
      '12_months': 12,
    };
    const months = presetMonths[preset] || 1;
    fromDate = startOfMonth(addMonths(today, -(months - 1)));
    toDate = endOfMonth(today);
  }

  const actor = normalizeDashboardActor(userOrRole, adminType);
  const isOverOneYear = exceedsOneYear(fromDate, toDate);
  const spanMonths = getInclusiveMonthSpan(fromDate, toDate);

  const dayDiff = getDayDiff(fromDate, toDate);
  return {
    preset,
    from: toDateOnly(fromDate),
    to: toDateOnly(toDate),
    spanMonths,
    longRangeWarning: ['super_admin', 'system_admin'].includes(actor.role) && isOverOneYear,
    groupBy: dayDiff > 45 ? 'month' : 'day',
  };
};

const formatPeriodLabel = (period, groupBy) => {
  if (!period) return '-';
  const text = String(period);
  if (groupBy === 'month') {
    const [year, month] = text.split('-');
    const date = new Date(Number(year), Number(month || 1) - 1, 1);
    return date.toLocaleDateString('en-PH', { month: 'short', year: 'numeric' });
  }

  const date = parseDateOnly(text);
  return date ? date.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }) : text;
};

const addPeriod = (date, groupBy) => groupBy === 'month'
  ? new Date(date.getFullYear(), date.getMonth() + 1, 1)
  : addDays(date, 1);

const normalizePeriod = (date, groupBy) => {
  if (groupBy === 'month') return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  return toDateOnly(date);
};

const makeEmptyTrendBuckets = (dateRange) => {
  const buckets = [];
  let current = parseDateOnly(dateRange.from);
  const end = parseDateOnly(dateRange.to);

  if (!current || !end) return buckets;
  if (dateRange.groupBy === 'month') current = startOfMonth(current);

  while (current <= end) {
    const period = normalizePeriod(current, dateRange.groupBy);
    buckets.push({ period, label: formatPeriodLabel(period, dateRange.groupBy) });
    current = addPeriod(current, dateRange.groupBy);
  }

  return buckets;
};

const mergeTrendRows = (dateRange, salesRows = [], collectionRows = [], discountRows = [], commissionRows = [], balanceRows = []) => {
  const baseBuckets = shouldBackfillTrendBuckets(dateRange) ? makeEmptyTrendBuckets(dateRange) : [];

  const makeBucket = (period, label = formatPeriodLabel(period, dateRange.groupBy)) => ({
    period,
    label,
    saleCount: 0,
    totalSales: 0,
    collectionCount: 0,
    collected: 0,
    principalCollected: 0,
    discountApplied: 0,
    cashCollectibles: 0,
    netCashCollectibles: 0,
    netSales: 0,
    payableCommission: 0,
  });

  const byPeriod = new Map(
    baseBuckets.map((bucket) => [bucket.period, makeBucket(bucket.period, bucket.label)])
  );

  for (const row of salesRows) {
    const period = String(row.period || '');
    const current = byPeriod.get(period) || makeBucket(period);
    current.saleCount += toNumber(row.sale_count);
    current.totalSales += toNumber(row.total_sales);
    if (row.gross_total != null) current.totalGrossSales = toNumber(current.totalGrossSales) + toNumber(row.gross_total);
    byPeriod.set(period, current);
  }

  for (const row of collectionRows) {
    const period = String(row.period || '');
    const current = byPeriod.get(period) || makeBucket(period);
    current.collectionCount += toNumber(row.collection_count);
    current.collected += toNumber(row.collected_amount);
    current.principalCollected += toNumber(row.principal_amount ?? row.collected_amount);
    byPeriod.set(period, current);
  }

  for (const row of discountRows) {
    const period = String(row.period || '');
    const current = byPeriod.get(period) || makeBucket(period);
    current.discountApplied += toNumber(row.discount_amount ?? row.discountApplied);
    byPeriod.set(period, current);
  }

  for (const row of commissionRows) {
    const period = String(row.period || '');
    const current = byPeriod.get(period) || makeBucket(period);
    current.payableCommission += toNumber(row.payable_commission ?? row.payableCommission);
    byPeriod.set(period, current);
  }
  for (const row of balanceRows) {
    const current = byPeriod.get(row.period) || makeBucket(row.period);
    current.outstandingValue = row.outstandingValue;
    byPeriod.set(row.period, current);
  }

  return [...byPeriod.values()]
    .sort((a, b) => String(a.period).localeCompare(String(b.period)))
    .map((item) => ({
      ...item,
      totalSales: roundMoney(item.totalSales),
      collected: roundMoney(item.collected),
      discountApplied: roundMoney(item.discountApplied),
      cashCollectibles: roundMoney(Math.max(item.totalSales - item.principalCollected, 0)),
      netCashCollectibles: item.outstandingValue ?? roundMoney(Math.max(item.totalSales - item.principalCollected - item.discountApplied, 0)),
      netSales: roundMoney(Math.max(item.totalSales - item.discountApplied, 0)),
      settledValue: roundMoney(item.principalCollected + item.discountApplied),
      outstandingValue: item.outstandingValue ?? roundMoney(Math.max(item.totalSales - item.principalCollected - item.discountApplied, 0)),
      payableCommission: roundMoney(item.payableCommission),
    }));
};

const mergeCancellationTrendRows = (dateRange, rows = []) => {
  const baseBuckets = shouldBackfillTrendBuckets(dateRange) ? makeEmptyTrendBuckets(dateRange) : [];
  const byPeriod = new Map(baseBuckets.map((bucket) => [bucket.period, {
    ...bucket,
    cancellationCount: 0,
    cancellationAmount: 0,
  }]));

  for (const row of rows) {
    const period = String(row.period || '');
    const current = byPeriod.get(period) || {
      period,
      label: formatPeriodLabel(period, dateRange.groupBy),
      cancellationCount: 0,
      cancellationAmount: 0,
    };
    current.cancellationCount += toNumber(row.cancellation_count ?? row.cancellationCount);
    current.cancellationAmount += toNumber(row.cancellation_amount ?? row.cancellationAmount);
    byPeriod.set(period, current);
  }

  return [...byPeriod.values()]
    .sort((a, b) => String(a.period).localeCompare(String(b.period)))
    .map((item) => ({
      ...item,
      cancellationAmount: roundMoney(item.cancellationAmount),
    }));
};

const mapBreakdownTrend = (rows = [], nameKey = 'name') => rows.map((row) => ({
  period: row.period,
  label: row.label,
  [nameKey]: row.name || '-',
  saleCount: toNumber(row.sale_count),
  salesAmount: roundMoney(row.sales_amount),
}));

const getPeriodSql = (column, groupBy) => groupBy === 'month'
  ? `DATE_FORMAT(${column}, '%Y-%m')`
  : `DATE(${column})`;


const buildEarnedDiscountTrendRows = (paymentRows = [], dateRange = {}) => {
  const from = String(dateRange.from || '');
  const to = String(dateRange.to || '');
  const totalsByPeriod = new Map();
  const paidByListing = new Map();

  for (const row of paymentRows) {
    const listingId = Number(row.lot_project_listing_id || 0);
    if (!listingId) continue;

    const effectiveTcp = toNumber(row.lot_project_listing_tcp);
    const legalMiscFeeMode = String(row.soa_legal_misc_fee_mode || 'include_in_monthly');
    const legalMiscFeeAmount = toNumber(
      row.soa_selected_lmf_amount
      ?? row.soa_legal_misc_fee_amount
      ?? row.lot_project_listing_lmf_amount
    );
    const principalTcp = legalMiscFeeMode === 'separate_soa_row'
      ? Math.max(effectiveTcp - legalMiscFeeAmount, 0)
      : effectiveTcp;
    const downpaymentTarget = row.soa_downpayment_input_mode === 'amount'
      ? Math.min(Math.max(toNumber(row.soa_downpayment_amount), 0), principalTcp)
      : roundMoney(principalTcp * (toNumber(row.soa_downpayment_percentage) / 100));
    const totalDiscount = getDownpaymentDiscountTotal(
      downpaymentTarget, toNumber(row.soa_dp_discount_percentage), row.soa_dp_discount_amount
    );
    const discountedDownpaymentTarget = Math.max(
      roundMoney(downpaymentTarget - totalDiscount),
      0
    );
    const reservationCredit = Number(row.soa_reservation_fee_applied_to_downpayment || 0) === 1
      ? Math.min(
          toNumber(row.soa_reservation_fee ?? row.lot_project_listing_reservation_fee),
          discountedDownpaymentTarget
        )
      : 0;
    const netDownpayment = Math.max(
      roundMoney(discountedDownpaymentTarget - reservationCredit),
      0
    );
    const previousPaid = toNumber(paidByListing.get(listingId));
    const nextPaid = previousPaid + toNumber(row.lot_project_payment_amount);
    paidByListing.set(listingId, nextPaid);

    if (totalDiscount <= 0) continue;

    const earnedBefore = netDownpayment <= 0
      ? totalDiscount
      : Math.min(totalDiscount, roundMoney(totalDiscount * (previousPaid / netDownpayment)));
    const earnedAfter = netDownpayment <= 0
      ? totalDiscount
      : Math.min(totalDiscount, roundMoney(totalDiscount * (nextPaid / netDownpayment)));
    const earnedNow = Math.max(roundMoney(earnedAfter - earnedBefore), 0);
    const paymentDate = String(row.lot_project_payment_date || '').slice(0, 10);

    if (earnedNow <= 0 || !paymentDate || paymentDate < from || paymentDate > to) continue;

    const date = parseDateOnly(paymentDate);
    if (!date) continue;
    const period = normalizePeriod(date, dateRange.groupBy);
    totalsByPeriod.set(period, roundMoney(toNumber(totalsByPeriod.get(period)) + earnedNow));
  }

  return [...totalsByPeriod.entries()].map(([period, discountAmount]) => ({
    period,
    discount_amount: discountAmount,
  }));
};

export const getLotProjectDashboard = async (req, res) => {
  let connection;
  let operation = 'projectDashboard.connect';
  try {
    connection = await db.getConnection();
    operation = 'projectDashboard.project';
    const slug = String(req.params.projectSlug || '').trim();
    const project = await getProjectBySlug(slug, connection);

    if (!project) {
      return res.status(404).json({ success: false, message: 'Lot project not found.' });
    }

    const projectPayload = await buildProjectPayload(project, connection);
    const hasListings = await tableExists(connection, 'lot_project_listings');
    const dateRange = resolveDashboardDateRange(req.query, req.authUser);

    const emptyStats = {
      totalUnits: 0,
      available: 0,
      hold: 0,
      soldActive: 0,
      fullyPaid: 0,
      pendingCancellation: 0,
      cancelled: 0,
      totalContractPrice: 0,
      totalSales: 0,
      totalGrossSales: 0,
      totalCollected: 0,
      totalCashCollected: 0,
      discountApplied: 0,
      settledValue: 0,
      cashCollectibles: 0,
      grossCashCollectibles: 0,
      netCashCollectibles: 0,
      totalNetSales: 0,
      totalPenaltyAccumulated: 0,
      totalPenaltyPaid: 0,
      totalPenaltyOutstanding: 0,
      reservationCount: 0,
      cancelledCount: 0,
      cancelledValue: 0,
      totalRefundedAmount: 0,
      totalDiscontinuedAmount: 0,
      cancellationCashCollected: 0,
      pendingCancellationValue: 0,
      cancelledInventoryValue: 0,
      pendingSales: 0,
      outstandingBalance: 0,
      collectionProgress: 0,
      cashCollectionProgress: 0,
      settlementProgress: 0,
      listedLotValue: 0,
      availableLotValue: 0,
      soldLotValue: 0,
      totalCommission: 0,
      grossCommission: 0,
      eligibleCommission: 0,
      releasedCommission: 0,
      cashAdvanceDeductions: 0,
      netRemainingCommission: 0,
      overdueCount: 0,
      dueSoonCount: 0,
      upcomingDueAmount: 0,
    };

    if (!hasListings) {
      return res.json({
        success: true,
        data: {
          project: projectPayload,
          stats: emptyStats,
          dateRange,
          salesTrend: mergeTrendRows(dateRange),
          cancellationTrend: mergeCancellationTrendRows(dateRange),
          sellerSalesTrend: [],
          groupSalesTrend: [],
          upcomingDues: [],
          sellerPerformance: [],
          groupPerformance: [],
          recentUnits: [],
        },
      });
    }

    operation = 'projectDashboard.schema';
    const hasPayments = await tableExists(connection, 'lot_project_payments');
    const hasSchedules = await tableExists(connection, 'lot_project_payment_schedules');
    const hasCommissions = await tableExists(connection, 'lot_project_commissions');
    const hasCommissionReleases = await tableExists(connection, 'lot_project_commission_releases');
    const hasClientProfiles = await tableExists(connection, 'lot_project_client_profiles');

    const hasAccounts = await tableExists(connection, 'lot_project_accounts');
    const hasListingDocuments = await tableExists(connection, 'lot_project_listing_documents');
    const hasClientDocuments = await tableExists(connection, 'lot_project_client_documents');
    const hasListingCadastralLinks = await tableExists(connection, 'lot_project_listing_cadastral_lots');
    const hasReservationHistory = await tableExists(connection, 'lot_project_reservation_history');
    const hasCancellationSettlementFields = hasReservationHistory
      && await columnExists(connection, 'lot_project_reservation_history', 'refund_amount');
    const hasSelectedContractTcp = hasClientProfiles
      && await columnExists(connection, 'lot_project_client_profiles', 'soa_selected_tcp');
    const hasExactDownpaymentDiscount = hasClientProfiles
      && await columnExists(connection, 'lot_project_client_profiles', 'soa_dp_discount_amount');
    const hasStoredScheduleDiscount = hasExactDownpaymentDiscount && hasSchedules
      && await columnExists(connection, 'lot_project_payment_schedules', 'discount_amount');
    const hasScheduleAccountId = hasSchedules
      && await columnExists(connection, 'lot_project_payment_schedules', 'lot_project_account_id');
    const hasPaymentAccountId = hasPayments
      && await columnExists(connection, 'lot_project_payments', 'lot_project_account_id');
    const hasListingCurrentAccountId = await columnExists(connection, 'lot_project_listings', 'current_account_id');
    const canScopeCurrentAccount = hasAccounts && hasListingCurrentAccountId;
    const getCurrentClientJoin = (
      listingAlias = 'l',
      clientAlias = 'cp',
      accountAlias = 'current_account'
    ) => {
      if (!hasClientProfiles) return '';
      if (canScopeCurrentAccount) {
        return `LEFT JOIN lot_project_accounts ${accountAlias}
          ON ${accountAlias}.lot_project_account_id = ${listingAlias}.current_account_id
        LEFT JOIN lot_project_client_profiles ${clientAlias}
          ON ${clientAlias}.lot_project_client_profile_id = ${accountAlias}.lot_project_client_profile_id`;
      }
      return `LEFT JOIN lot_project_client_profiles ${clientAlias}
        ON ${clientAlias}.lot_project_listing_id = ${listingAlias}.lot_project_listing_id
        AND ${clientAlias}.lot_project_client_profile_status = 'active'`;
    };
    const currentPaymentPredicate = hasPaymentAccountId && hasListingCurrentAccountId
      ? 'p.lot_project_account_id = l.current_account_id'
      : hasClientProfiles
        ? 'p.lot_project_client_profile_id = cp.lot_project_client_profile_id'
        : '1 = 1';
    const effectiveTcpExpr = hasSelectedContractTcp
      ? 'COALESCE(cp.soa_selected_tcp, l.lot_project_listing_tcp)'
      : 'l.lot_project_listing_tcp';
    const effectiveLmfExpr = hasClientProfiles
      ? 'COALESCE(cp.soa_selected_lmf_amount, cp.soa_legal_misc_fee_amount, l.lot_project_listing_lmf_amount, 0)'
      : 'COALESCE(l.lot_project_listing_lmf_amount, 0)';
    const principalTcpExpr = hasClientProfiles
      ? `CASE
          WHEN COALESCE(cp.soa_legal_misc_fee_mode, 'include_in_monthly') = 'separate_soa_row'
            THEN GREATEST(ROUND((${effectiveTcpExpr}) - (${effectiveLmfExpr}), 2), 0)
          ELSE (${effectiveTcpExpr})
        END`
      : effectiveTcpExpr;

    const paymentSummarySelect = hasPayments
      ? `COALESCE((
          SELECT SUM(p.lot_project_payment_amount)
          FROM lot_project_payments p
          WHERE p.lot_project_id = l.lot_project_id
            AND p.lot_project_listing_id = l.lot_project_listing_id
            AND p.lot_project_payment_status = 'Verified'
            AND ${currentPaymentPredicate}
        ), 0)`
      : '0';

    const downpaymentPaidSelect = hasPayments
      ? `COALESCE((
          SELECT SUM(p.lot_project_payment_amount)
          FROM lot_project_payments p
          WHERE p.lot_project_id = l.lot_project_id
            AND p.lot_project_listing_id = l.lot_project_listing_id
            AND p.lot_project_payment_status = 'Verified'
            AND ${currentPaymentPredicate}
            AND p.lot_project_payment_type IN ('downpayment', 'down_payment')
        ), 0)`
      : '0';

    const percentageDownpaymentTargetExpr = hasClientProfiles
      ? `ROUND((${principalTcpExpr}) * (COALESCE(cp.soa_downpayment_percentage, 0) / 100), 2)`
      : '0';
    const downpaymentTargetExpr = hasExactDownpaymentDiscount
      ? `CASE WHEN cp.soa_downpayment_input_mode = 'amount'
          THEN LEAST(GREATEST(COALESCE(cp.soa_downpayment_amount, 0), 0), (${principalTcpExpr}))
          ELSE ${percentageDownpaymentTargetExpr}
        END`
      : percentageDownpaymentTargetExpr;
    const totalDiscountExpr = hasClientProfiles
      ? `COALESCE(${hasExactDownpaymentDiscount ? `LEAST(GREATEST(cp.soa_dp_discount_amount, 0), (${downpaymentTargetExpr}))` : 'NULL'},
           ROUND((${downpaymentTargetExpr}) * (COALESCE(cp.soa_dp_discount_percentage, 0) / 100), 2))`
      : '0';
    const discountedDownpaymentTargetExpr = `GREATEST(ROUND((${downpaymentTargetExpr}) - (${totalDiscountExpr}), 2), 0)`;
    const reservationFeeDownpaymentCreditExpr = hasClientProfiles
      ? `CASE
          WHEN COALESCE(cp.soa_reservation_fee_applied_to_downpayment, 0) = 1
            THEN LEAST(
              COALESCE(cp.soa_reservation_fee, l.lot_project_listing_reservation_fee, 0),
              (${discountedDownpaymentTargetExpr})
            )
          ELSE 0
        END`
      : '0';
    const netDownpaymentExpr = `GREATEST(ROUND((${discountedDownpaymentTargetExpr}) - (${reservationFeeDownpaymentCreditExpr}), 2), 0)`;
    const earnedDiscountExpr = hasClientProfiles
      ? `CASE
          WHEN (${totalDiscountExpr}) <= 0 THEN 0
          WHEN (${netDownpaymentExpr}) <= 0 THEN (${totalDiscountExpr})
          ELSE LEAST(
            (${totalDiscountExpr}),
            ROUND((${totalDiscountExpr}) * (${downpaymentPaidSelect}) / NULLIF((${netDownpaymentExpr}), 0), 2)
          )
        END`
      : '0';
    const settledValueExpr = `LEAST(${paymentSummarySelect} + (${earnedDiscountExpr}), ${effectiveTcpExpr})`;
    const escapedRangeFrom = connection.escape(dateRange.from);
    const escapedRangeTo = connection.escape(dateRange.to);
    const rangePaymentSummarySelect = hasPayments
      ? `COALESCE((
          SELECT SUM(p.lot_project_payment_amount)
          FROM lot_project_payments p
          WHERE p.lot_project_id = l.lot_project_id
            AND p.lot_project_listing_id = l.lot_project_listing_id
            AND p.lot_project_payment_status = 'Verified'
            AND ${currentPaymentPredicate}
            AND DATE(p.lot_project_payment_date) BETWEEN ${escapedRangeFrom} AND ${escapedRangeTo}
        ), 0)`
      : '0';
    const rangeDownpaymentPaidSelect = hasPayments
      ? `COALESCE((
          SELECT SUM(p.lot_project_payment_amount)
          FROM lot_project_payments p
          WHERE p.lot_project_id = l.lot_project_id
            AND p.lot_project_listing_id = l.lot_project_listing_id
            AND p.lot_project_payment_status = 'Verified'
            AND ${currentPaymentPredicate}
            AND p.lot_project_payment_type IN ('downpayment', 'down_payment')
            AND DATE(p.lot_project_payment_date) BETWEEN ${escapedRangeFrom} AND ${escapedRangeTo}
        ), 0)`
      : '0';
    const rangeEarnedDiscountExpr = hasClientProfiles
      ? `CASE
          WHEN (${totalDiscountExpr}) <= 0 THEN 0
          WHEN (${netDownpaymentExpr}) <= 0 THEN (${totalDiscountExpr})
          ELSE LEAST(
            (${totalDiscountExpr}),
            ROUND((${totalDiscountExpr}) * (${rangeDownpaymentPaidSelect}) / NULLIF((${netDownpaymentExpr}), 0), 2)
          )
        END`
      : '0';
    const rangeSettledValueExpr = `LEAST(${rangePaymentSummarySelect} + (${rangeEarnedDiscountExpr}), ${effectiveTcpExpr})`;
    const reservationRangeScope = hasReservationHistory
      ? `EXISTS (
          SELECT 1
          FROM lot_project_reservation_history rh_scope
          WHERE rh_scope.lot_project_listing_id = l.lot_project_listing_id
            AND rh_scope.lot_project_id = l.lot_project_id
            AND rh_scope.reservation_status IN ('active', 'pending_for_cancellation')
            AND DATE(rh_scope.reserved_at) BETWEEN ${escapedRangeFrom} AND ${escapedRangeTo}
        )`
      : `${hasClientProfiles ? 'DATE(COALESCE(cp.lot_project_client_profile_created_at, l.lot_project_listing_updated_at))' : 'DATE(l.lot_project_listing_updated_at)'} BETWEEN ${escapedRangeFrom} AND ${escapedRangeTo}`;

    const currentScheduleAccountPredicate = hasScheduleAccountId && hasListingCurrentAccountId
      ? 's.lot_project_account_id = l.current_account_id'
      : hasClientProfiles
        ? "COALESCE(cp.lot_project_client_profile_status, 'active') = 'active'"
        : '1 = 1';
    const penaltyScheduleScope = `
      s.schedule_status <> 'Cancelled'
      AND l.lot_project_listing_status IN ('sold', 'pending_for_cancellation')
      AND ${currentScheduleAccountPredicate}
      AND (${reservationRangeScope})
    `;

    const releaseSummaryJoin = hasCommissionReleases
      ? `
        LEFT JOIN (
          SELECT
            lot_project_commission_id,
            COALESCE(SUM(CASE WHEN release_status IN ('Eligible','Earned on Cancellation') THEN net_release_amount ELSE 0 END), 0) AS eligible_amount,
            COALESCE(SUM(CASE WHEN release_status = 'Released' THEN net_release_amount ELSE 0 END), 0) AS released_amount,
            COALESCE(SUM(deduction_amount), 0) AS deduction_amount,
            COALESCE(SUM(CASE WHEN release_status NOT IN ('Released','Cancelled','Forfeited on Cancellation') THEN net_release_amount ELSE 0 END), 0) AS remaining_amount
          FROM lot_project_commission_releases
          GROUP BY lot_project_commission_id
        ) release_summary ON release_summary.lot_project_commission_id = c.lot_project_commission_id
      `
      : '';

    const releaseEligibleExpr = hasCommissionReleases
      ? 'COALESCE(release_summary.eligible_amount, 0)'
      : `CASE WHEN c.commission_status = 'Eligible' THEN c.net_remaining_commission_amount ELSE 0 END`;
    const releaseReleasedExpr = hasCommissionReleases
      ? 'COALESCE(release_summary.released_amount, 0)'
      : 'c.released_commission_amount';
    const releaseDeductionExpr = hasCommissionReleases ? 'COALESCE(release_summary.deduction_amount, 0)' : '0';
    const releaseRemainingExpr = hasCommissionReleases
      ? 'COALESCE(release_summary.remaining_amount, c.net_remaining_commission_amount)' : 'c.net_remaining_commission_amount';

    const hasCombinations = await combinationAvailable(connection);
    const listingTcpExpr = hasSelectedContractTcp
      ? `CASE
          WHEN l.lot_project_listing_status IN ('sold', 'pending_for_cancellation', 'cancelled')
            THEN COALESCE(cp.soa_selected_tcp, l.lot_project_listing_tcp)
          ELSE l.lot_project_listing_tcp
        END`
      : 'l.lot_project_listing_tcp';
    const inventoryTcpExpr = hasCombinations && hasSelectedContractTcp
      ? `CASE WHEN l.lot_project_listing_status IN ('sold','pending_for_cancellation','cancelled')
                    AND EXISTS (SELECT 1 FROM lot_project_active_combination_members m
                      JOIN lot_project_listing_combinations g ON g.id = m.combination_id
                      JOIN lot_project_listings primary_unit ON primary_unit.lot_project_listing_id = g.primary_listing_id
                      WHERE m.listing_id = l.lot_project_listing_id AND g.primary_listing_id <> l.lot_project_listing_id
                        AND primary_unit.current_account_id IS NOT NULL)
               THEN 0 ELSE ${listingTcpExpr} END`
      : listingTcpExpr;

    operation = 'projectDashboard.inventory';
    const hasCashPrice = await columnExists(connection, 'lot_project_listings', 'lot_project_listing_cash_price_per_sqm');
    const [cashInventoryRows] = hasCashPrice ? await connection.query(`
      SELECT lot_project_listing_status AS status,
             SUM(ROUND(lot_project_listing_area_sqm * COALESCE(lot_project_listing_cash_price_per_sqm, 0), 2)) AS cash_value
      FROM lot_project_listings WHERE lot_project_id = ?
      GROUP BY lot_project_listing_status`, [project.lot_project_id]) : [[]];
    const cashInventoryByStatus = new Map(cashInventoryRows.map(row => [row.status, toNumber(row.cash_value)]));
    const inventoryCashValue = {
      available: cashInventoryByStatus.get('available') || 0,
      hold: cashInventoryByStatus.get('hold') || 0,
      sold: cashInventoryByStatus.get('sold') || 0,
      pendingCancellation: cashInventoryByStatus.get('pending_for_cancellation') || 0,
    };
    inventoryCashValue.listed = roundMoney(Object.values(inventoryCashValue).reduce((sum, value) => sum + value, 0));
    const [summaryRows] = await connection.query(
      `
        SELECT
          COUNT(*) AS totalUnits,
          SUM(l.lot_project_listing_status = 'available') AS available,
          SUM(l.lot_project_listing_status = 'hold') AS hold,
          SUM(l.lot_project_listing_status = 'sold' AND COALESCE(l.lot_project_listing_sold_substatus, 'active') = 'active') AS soldActive,
          SUM(l.lot_project_listing_status = 'sold' AND l.lot_project_listing_sold_substatus = 'fully_paid') AS fullyPaid,
          SUM(l.lot_project_listing_status = 'pending_for_cancellation') AS pendingCancellation,
          SUM(l.lot_project_listing_status = 'cancelled') AS cancelled,
          COALESCE(SUM(${inventoryTcpExpr}), 0) AS totalContractPrice,
          COALESCE(SUM(CASE WHEN l.lot_project_listing_status <> 'cancelled' THEN ${inventoryTcpExpr} ELSE 0 END), 0) AS listedLotValue,
          COALESCE(SUM(CASE WHEN l.lot_project_listing_status IN ('available', 'hold') THEN ${inventoryTcpExpr} ELSE 0 END), 0) AS availableLotValue,
          COALESCE(SUM(CASE WHEN l.lot_project_listing_status = 'sold' THEN ${inventoryTcpExpr} ELSE 0 END), 0) AS soldLotValue,
          COALESCE(SUM(CASE WHEN l.lot_project_listing_status = 'pending_for_cancellation' THEN ${inventoryTcpExpr} ELSE 0 END), 0) AS pendingCancellationValue,
          COALESCE(SUM(CASE WHEN l.lot_project_listing_status = 'cancelled' THEN ${inventoryTcpExpr} ELSE 0 END), 0) AS cancelledInventoryValue
        FROM lot_project_listings l
        ${getCurrentClientJoin()}
        WHERE l.lot_project_id = ?
      `,
      [project.lot_project_id]
    );

    operation = 'projectDashboard.collections';
    const today = todayDateOnly();
    const sourceLedger = canScopeCurrentAccount && hasClientProfiles && hasPayments && hasReservationHistory
      ? await loadProjectAccountReportLedger(connection, project.lot_project_id, today) : null;
    const balanceCutoffs = sourceLedger ? makeEmptyTrendBuckets(dateRange).map(({ period }) => {
      const end = dateRange.groupBy === 'month' ? toDateOnly(endOfMonth(parseDateOnly(`${period}-01`))) : period;
      return { period, date: end > today ? today : end };
    }) : [];
    const accountLedger = sourceLedger && buildAccountReportLedger(
      sourceLedger.accounts, sourceLedger.payments, dateRange, balanceCutoffs, today,
    );
    const [moneyRows] = accountLedger ? [[]] : await connection.query(
      `
        SELECT
          COALESCE(SUM(${effectiveTcpExpr}), 0) AS totalSales,
          COALESCE(SUM(${rangePaymentSummarySelect}), 0) AS totalCashCollected,
          COALESCE(SUM(${rangeEarnedDiscountExpr}), 0) AS discountApplied,
          COALESCE(SUM(${rangeSettledValueExpr}), 0) AS settledValue,
          COALESCE(SUM(GREATEST(${effectiveTcpExpr} - ${paymentSummarySelect}, 0)), 0) AS cashCollectibles,
          COALESCE(SUM(GREATEST(${effectiveTcpExpr} - ${paymentSummarySelect} - (${earnedDiscountExpr}), 0)), 0) AS netCashCollectibles,
          COALESCE(SUM(GREATEST(${effectiveTcpExpr} - (${rangeEarnedDiscountExpr}), 0)), 0) AS totalNetSales,
          COALESCE(SUM(GREATEST(${effectiveTcpExpr} - ${paymentSummarySelect} - (${earnedDiscountExpr}), 0)), 0) AS pendingSales
        FROM lot_project_listings l
        ${getCurrentClientJoin()}
        WHERE l.lot_project_id = ?
          AND l.lot_project_listing_status IN ('sold', 'pending_for_cancellation')
      `,
      [project.lot_project_id]
    );

    operation = 'projectDashboard.commissions';
    const hasProfit = await tableExists(connection, 'lot_project_network_profit_accounts')
      && await tableExists(connection, 'lot_project_network_profit_releases');
    const commissionSummary = hasCommissions ? await loadProjectCommissionBalances(
      connection, project.lot_project_id, { hasReleases: hasCommissionReleases, hasProfit },
    ) : {};

    const downpaymentRowSql = `(LOWER(s.description) LIKE '%downpayment%' OR LOWER(s.description) LIKE '%down payment%')`;
    const expectedDownpaymentTargetSql = `ROUND((${effectiveTcpExpr}) * (COALESCE(cp.soa_downpayment_percentage, 0) / 100), 2)`;
    const expectedReservationDpCreditSql = `CASE
      WHEN COALESCE(cp.soa_reservation_fee_applied_to_downpayment, 0) = 1
        THEN LEAST(COALESCE(cp.soa_reservation_fee, l.lot_project_listing_reservation_fee, 0), ${expectedDownpaymentTargetSql})
      ELSE 0
    END`;
    const expectedDownpaymentGrossSql = `ROUND(GREATEST(${expectedDownpaymentTargetSql} - (${expectedReservationDpCreditSql}), 0) / GREATEST(COALESCE(cp.soa_downpayment_terms, 0), 1), 2)`;
    const expectedDownpaymentDiscountSql = `ROUND(${expectedDownpaymentGrossSql} * (COALESCE(cp.soa_dp_discount_percentage, 0) / 100), 2)`;
    const expectedDownpaymentNetSql = `ROUND(${expectedDownpaymentGrossSql} - ${expectedDownpaymentDiscountSql}, 2)`;
    const dueDiscountExpr = `CASE
      ${hasStoredScheduleDiscount ? `WHEN ${downpaymentRowSql} AND cp.soa_dp_discount_amount IS NOT NULL THEN COALESCE(s.discount_amount, 0)` : ''}
      WHEN ${downpaymentRowSql} AND COALESCE(cp.soa_dp_discount_percentage, 0) > 0
        THEN ${expectedDownpaymentDiscountSql}
      ELSE 0
    END`;
    const dueCashRequiredExpr = `CASE
      ${hasStoredScheduleDiscount ? `WHEN ${downpaymentRowSql} AND cp.soa_dp_discount_amount IS NOT NULL
        THEN GREATEST(s.due_amount - COALESCE(s.discount_amount, 0), 0) + s.penalty_amount` : ''}
      WHEN ${downpaymentRowSql} AND COALESCE(cp.soa_dp_discount_percentage, 0) > 0
        THEN CASE
          WHEN ABS(s.due_amount - ${expectedDownpaymentNetSql}) <= 0.05
            THEN s.due_amount + s.penalty_amount
          ELSE GREATEST(s.due_amount - ${dueDiscountExpr}, 0) + s.penalty_amount
        END
      ELSE s.due_amount + s.penalty_amount
    END`;
    const dueBalanceExpr = `GREATEST((${dueCashRequiredExpr}) - s.amount_paid, 0)`;

    operation = 'projectDashboard.paymentSchedules';
    const [scheduleRows] = hasSchedules
      ? await connection.query(
          `
            SELECT
              COALESCE(SUM(CASE WHEN ${penaltyScheduleScope} THEN GREATEST(s.paid_penalty_amount, 0) + GREATEST(s.penalty_amount - s.paid_penalty_amount, 0) ELSE 0 END), 0) AS totalPenaltyAccumulated,
              COALESCE(SUM(CASE WHEN ${penaltyScheduleScope} THEN GREATEST(s.paid_penalty_amount, 0) ELSE 0 END), 0) AS totalPenaltyPaid,
              COALESCE(SUM(CASE WHEN ${penaltyScheduleScope} THEN GREATEST(s.penalty_amount - s.paid_penalty_amount, 0) ELSE 0 END), 0) AS totalPenaltyOutstanding,
              COALESCE(SUM(s.due_date < CURDATE() AND s.schedule_status IN ('Unpaid', 'Partial', 'Overdue') AND ${dueBalanceExpr} > 0), 0) AS overdueCount,
              COALESCE(SUM(s.due_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 7 DAY) AND s.schedule_status IN ('Unpaid', 'Partial', 'Overdue') AND ${dueBalanceExpr} > 0), 0) AS dueSoonCount,
              COALESCE(SUM(CASE
                WHEN s.due_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 7 DAY)
                  AND s.schedule_status IN ('Unpaid', 'Partial', 'Overdue')
                  THEN ${dueBalanceExpr}
                ELSE 0
              END), 0) AS upcomingDueAmount
            FROM lot_project_payment_schedules s
            INNER JOIN lot_project_listings l
              ON l.lot_project_listing_id = s.lot_project_listing_id
            LEFT JOIN lot_project_client_profiles cp
              ON cp.lot_project_client_profile_id = s.lot_project_client_profile_id
            WHERE s.lot_project_id = ?
              AND s.due_date IS NOT NULL
              AND l.current_account_id = s.lot_project_account_id
              AND ${getLatestActiveScheduleGenerationPredicate('s')}
          `,
          [project.lot_project_id]
        )
      : [[{
          totalPenaltyAccumulated: 0,
          totalPenaltyPaid: 0,
          totalPenaltyOutstanding: 0,
          overdueCount: 0,
          dueSoonCount: 0,
          upcomingDueAmount: 0,
        }]];

    const [upcomingDueRows] = hasSchedules
      ? await connection.query(
          `
            SELECT
              s.lot_project_payment_schedule_id,
              s.due_date,
              s.description,
              s.due_amount,
              s.penalty_amount,
              s.amount_paid,
              ${dueDiscountExpr} AS discount_amount,
              ${dueBalanceExpr} AS balance_due,
              l.lot_project_listing_unit_id,
              cp.buyer_full_name
            FROM lot_project_payment_schedules s
            INNER JOIN lot_project_listings l
              ON l.lot_project_listing_id = s.lot_project_listing_id
            LEFT JOIN lot_project_client_profiles cp
              ON cp.lot_project_client_profile_id = s.lot_project_client_profile_id
            WHERE s.lot_project_id = ?
              AND s.due_date IS NOT NULL
              AND l.current_account_id = s.lot_project_account_id
              AND ${getLatestActiveScheduleGenerationPredicate('s')}
              AND s.schedule_status IN ('Unpaid', 'Partial', 'Overdue')
              AND s.due_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 7 DAY)
              AND ${dueBalanceExpr} > 0
            ORDER BY s.due_date ASC, l.lot_project_listing_unit_id ASC, s.lot_project_payment_schedule_id ASC
            LIMIT 8
          `,
          [project.lot_project_id]
        )
      : [[]];

    const saleDateSelect = hasClientProfiles
      ? 'DATE(COALESCE(cp.lot_project_client_profile_created_at, l.lot_project_listing_updated_at))'
      : 'DATE(l.lot_project_listing_updated_at)';
    const saleClientJoin = getCurrentClientJoin();
    const hasReservationDates = hasReservationHistory
      && await tableExists(connection, 'lot_project_reservation_demographics');
    const contractDate = reservationHistoryDateSql(hasReservationDates);

    operation = 'projectDashboard.trends';
    const [salesTrendRows] = hasReservationHistory
      ? await connection.query(
          `
            SELECT
              ${getPeriodSql(contractDate, dateRange.groupBy)} AS period,
              COUNT(*) AS sale_count,
              COALESCE(SUM(h.tcp_snapshot), 0) AS total_sales,
              COALESCE(SUM(COALESCE(NULLIF(h.base_selling_price_snapshot,0) + h.lmf_amount_snapshot, h.tcp_snapshot)), 0) AS gross_total
            FROM lot_project_reservation_history h
            ${hasReservationDates ? 'LEFT JOIN lot_project_reservation_demographics d ON d.reservation_history_id=h.lot_project_reservation_history_id' : ''}
            WHERE h.lot_project_id = ?
              AND ${contractDate} BETWEEN ? AND ?
            GROUP BY period
            ORDER BY period ASC
          `,
          [project.lot_project_id, dateRange.from, dateRange.to]
        )
      : await connection.query(
          `
            SELECT
              ${getPeriodSql('sale_date', dateRange.groupBy)} AS period,
              COUNT(*) AS sale_count,
              COALESCE(SUM(tcp), 0) AS total_sales
            FROM (
              SELECT
                l.lot_project_listing_id,
                ${effectiveTcpExpr} AS tcp,
                ${saleDateSelect} AS sale_date
              FROM lot_project_listings l
              ${saleClientJoin}
              WHERE l.lot_project_id = ?
                AND l.lot_project_listing_status IN ('sold', 'pending_for_cancellation')
            ) sales_data
            WHERE sale_date BETWEEN ? AND ?
            GROUP BY period
            ORDER BY period ASC
          `,
          [project.lot_project_id, dateRange.from, dateRange.to]
        );

    const [collectionTrendRows] = accountLedger ? [accountLedger.collectionRows] : hasPayments
      ? await connection.query(
          `
            SELECT
              ${getPeriodSql('p.lot_project_payment_date', dateRange.groupBy)} AS period,
              COUNT(*) AS collection_count,
              COALESCE(SUM(p.lot_project_payment_amount), 0) AS collected_amount
            FROM lot_project_payments p
            INNER JOIN lot_project_listings l
              ON l.lot_project_listing_id = p.lot_project_listing_id
            ${getCurrentClientJoin()}
            WHERE p.lot_project_id = ?
              AND p.lot_project_payment_status = 'Verified'
              AND ${currentPaymentPredicate}
              AND DATE(p.lot_project_payment_date) BETWEEN ? AND ?
              AND l.lot_project_listing_status IN ('sold', 'pending_for_cancellation')
              AND ${reservationRangeScope}
            GROUP BY period
            ORDER BY period ASC
          `,
          [project.lot_project_id, dateRange.from, dateRange.to]
        )
      : [[]];

    const [discountPaymentRows] = !accountLedger && hasPayments && hasClientProfiles
      ? await connection.query(
          `
            SELECT
              p.lot_project_payment_id,
              p.lot_project_listing_id,
              p.lot_project_payment_date,
              p.lot_project_payment_amount,
              ${effectiveTcpExpr} AS lot_project_listing_tcp,
              l.lot_project_listing_reservation_fee,
              cp.soa_reservation_fee,
              cp.soa_reservation_fee_applied_to_downpayment,
              cp.soa_downpayment_percentage,
              cp.soa_dp_discount_percentage,
              ${hasExactDownpaymentDiscount ? 'cp.soa_dp_discount_amount, cp.soa_downpayment_input_mode, cp.soa_downpayment_amount,' : ''}
              cp.soa_legal_misc_fee_mode,
              cp.soa_selected_lmf_amount,
              cp.soa_legal_misc_fee_amount,
              l.lot_project_listing_lmf_amount
            FROM lot_project_payments p
            INNER JOIN lot_project_listings l
              ON l.lot_project_listing_id = p.lot_project_listing_id
            ${getCurrentClientJoin()}
            WHERE p.lot_project_id = ?
              AND p.lot_project_payment_status = 'Verified'
              AND ${currentPaymentPredicate}
              AND p.lot_project_payment_type IN ('downpayment', 'down_payment')
              AND DATE(p.lot_project_payment_date) BETWEEN ? AND ?
              AND l.lot_project_listing_status IN ('sold', 'pending_for_cancellation')
              AND ${reservationRangeScope}
            ORDER BY p.lot_project_listing_id ASC, p.lot_project_payment_date ASC, p.lot_project_payment_id ASC
          `,
          [project.lot_project_id, dateRange.from, dateRange.to]
        )
      : [[]];
    const discountTrendRows = accountLedger?.discountRows ?? buildEarnedDiscountTrendRows(discountPaymentRows, dateRange);

    const [commissionTrendRows] = hasCommissions
      ? await connection.query(
          `
            SELECT
              ${getPeriodSql('DATE(c.created_at)', dateRange.groupBy)} AS period,
              COALESCE(SUM(${releaseEligibleExpr}), 0) AS payable_commission
            FROM lot_project_commissions c
            ${releaseSummaryJoin}
            WHERE c.lot_project_id = ?
              AND DATE(c.created_at) BETWEEN ? AND ?
            GROUP BY period
            ORDER BY period ASC
          `,
          [project.lot_project_id, dateRange.from, dateRange.to]
        )
      : [[]];

    operation = 'projectDashboard.reservations';
    const [reservationSummaryRows] = hasReservationHistory
      ? await connection.query(
          `
            SELECT
              COALESCE(SUM(${reservationHistoryDateSql(hasReservationDates)} BETWEEN ? AND ?), 0) AS reservationCount,
              COALESCE(SUM(reservation_status = 'cancelled' AND DATE(cancelled_at) BETWEEN ? AND ?), 0) AS cancelledCount,
              COALESCE(SUM(CASE
                WHEN reservation_status = 'cancelled' AND DATE(cancelled_at) BETWEEN ? AND ?
                  THEN cancelled_value
                ELSE 0
              END), 0) AS cancelledValue,
              ${hasCancellationSettlementFields
                ? `COALESCE(SUM(CASE
                    WHEN reservation_status = 'cancelled' AND refund_date BETWEEN ? AND ?
                      THEN refund_amount
                    ELSE 0
                  END), 0)`
                : '0'} AS totalRefundedAmount,
              ${hasCancellationSettlementFields
                ? `COALESCE(SUM(CASE
                    WHEN reservation_status = 'cancelled' AND DATE(cancelled_at) BETWEEN ? AND ?
                      THEN cash_collected_at_cancellation - refund_amount
                    ELSE 0
                  END), 0)`
                : '0'} AS totalDiscontinuedAmount,
              COALESCE(SUM(CASE
                WHEN reservation_status = 'cancelled' AND DATE(cancelled_at) BETWEEN ? AND ?
                  THEN cash_collected_at_cancellation
                ELSE 0
              END), 0) AS cancellationCashCollected
            FROM lot_project_reservation_history h
            ${hasReservationDates ? 'LEFT JOIN lot_project_reservation_demographics d ON d.reservation_history_id = h.lot_project_reservation_history_id' : ''}
            WHERE h.lot_project_id = ?
          `,
          [
            dateRange.from,
            dateRange.to,
            dateRange.from,
            dateRange.to,
            dateRange.from,
            dateRange.to,
            ...(hasCancellationSettlementFields ? [
              dateRange.from,
              dateRange.to,
              dateRange.from,
              dateRange.to,
            ] : []),
            dateRange.from,
            dateRange.to,
            project.lot_project_id,
          ]
        )
      : [[{
          reservationCount: null,
          cancelledCount: toNumber(summaryRows[0]?.cancelled),
          cancelledValue: toNumber(summaryRows[0]?.cancelledInventoryValue),
          totalRefundedAmount: 0,
          totalDiscontinuedAmount: 0,
          cancellationCashCollected: 0,
        }]];

    const [cancellationTrendRows] = hasReservationHistory
      ? await connection.query(
          `
            SELECT
              ${getPeriodSql('DATE(cancelled_at)', dateRange.groupBy)} AS period,
              COUNT(*) AS cancellation_count,
              COALESCE(SUM(cancelled_value), 0) AS cancellation_amount
            FROM lot_project_reservation_history
            WHERE lot_project_id = ?
              AND reservation_status = 'cancelled'
              AND cancelled_at IS NOT NULL
              AND DATE(cancelled_at) BETWEEN ? AND ?
            GROUP BY period
            ORDER BY period ASC
          `,
          [project.lot_project_id, dateRange.from, dateRange.to]
        )
      : await connection.query(
          `
            SELECT
              ${getPeriodSql('DATE(lot_project_listing_updated_at)', dateRange.groupBy)} AS period,
              COUNT(*) AS cancellation_count,
              COALESCE(SUM(lot_project_listing_tcp), 0) AS cancellation_amount
            FROM lot_project_listings
            WHERE lot_project_id = ?
              AND lot_project_listing_status = 'cancelled'
              AND DATE(lot_project_listing_updated_at) BETWEEN ? AND ?
            GROUP BY period
            ORDER BY period ASC
          `,
          [project.lot_project_id, dateRange.from, dateRange.to]
        );

    const sellerPerformanceQuery = hasCommissions
      ? `
        SELECT
          acs.accredited_seller_id,
          sg.seller_group_id,
          COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name)), ''), 'Unassigned Seller') AS seller_name,
          u.role AS seller_role,
          COALESCE(sg.seller_group_name, 'No Group') AS seller_group_name,
          COUNT(DISTINCT c.lot_project_listing_id) AS unit_count,
          COALESCE(SUM(c.commission_base_amount), 0) AS sales_amount,
          COALESCE(SUM(c.gross_commission_amount), 0) AS gross_commission,
          COALESCE(SUM(${releaseEligibleExpr}), 0) AS eligible_commission,
          COALESCE(SUM(${releaseReleasedExpr}), 0) AS released_commission,
          COALESCE(SUM(${releaseDeductionExpr}), 0) AS deduction_amount,
          COALESCE(SUM(${releaseRemainingExpr}), 0) AS remaining_commission
        FROM lot_project_commissions c
        LEFT JOIN accredited_sellers acs
          ON acs.accredited_seller_id = c.accredited_seller_id
        LEFT JOIN users u
          ON u.id = acs.user_id
        LEFT JOIN seller_groups sg
          ON sg.seller_group_id = acs.seller_group_id
        ${releaseSummaryJoin}
        WHERE c.lot_project_id = ?
          AND DATE(c.created_at) BETWEEN ? AND ?
        GROUP BY acs.accredited_seller_id, sg.seller_group_id, u.first_name, u.middle_name, u.last_name, u.role, sg.seller_group_name
        ORDER BY sales_amount DESC, gross_commission DESC, seller_name ASC
      `
      : '';

    const groupPerformanceQuery = hasCommissions
      ? `
        SELECT
          group_data.seller_group_id,
          group_data.seller_group_name,
          COUNT(*) AS unit_count,
          COALESCE(SUM(group_data.sales_amount), 0) AS sales_amount,
          COALESCE(SUM(group_data.gross_commission), 0) AS gross_commission,
          COALESCE(SUM(group_data.eligible_commission), 0) AS eligible_commission,
          COALESCE(SUM(group_data.released_commission), 0) AS released_commission,
          COALESCE(SUM(group_data.deduction_amount), 0) AS deduction_amount,
          COALESCE(SUM(group_data.remaining_commission), 0) AS remaining_commission
        FROM (
          SELECT
            COALESCE(sg.seller_group_id, 0) AS seller_group_id,
            COALESCE(sg.seller_group_name, 'No Group') AS seller_group_name,
            c.lot_project_listing_id,
            MAX(c.commission_base_amount) AS sales_amount,
            SUM(c.gross_commission_amount) AS gross_commission,
            SUM(${releaseEligibleExpr}) AS eligible_commission,
            SUM(${releaseReleasedExpr}) AS released_commission,
            SUM(${releaseDeductionExpr}) AS deduction_amount,
            SUM(${releaseRemainingExpr}) AS remaining_commission
          FROM lot_project_commissions c
          LEFT JOIN accredited_sellers acs
            ON acs.accredited_seller_id = c.accredited_seller_id
          LEFT JOIN seller_groups sg
            ON sg.seller_group_id = acs.seller_group_id
          ${releaseSummaryJoin}
          WHERE c.lot_project_id = ?
            AND DATE(c.created_at) BETWEEN ? AND ?
          GROUP BY COALESCE(sg.seller_group_id, 0), COALESCE(sg.seller_group_name, 'No Group'), c.lot_project_listing_id
        ) group_data
        GROUP BY group_data.seller_group_id, group_data.seller_group_name
        ORDER BY sales_amount DESC, gross_commission DESC, seller_group_name ASC
        LIMIT 8
      `
      : '';

    operation = 'projectDashboard.sellerCommissions';
    const [sellerRows] = hasCommissions
      ? await connection.query(
          sellerPerformanceQuery,
          [project.lot_project_id, dateRange.from, dateRange.to]
        )
      : [[]];

    const [groupRows] = hasCommissions
      ? await connection.query(groupPerformanceQuery, [project.lot_project_id, dateRange.from, dateRange.to])
      : [[]];

    const [sellerTrendRows] = hasCommissions
      ? await connection.query(
          `
            SELECT
              ${getPeriodSql('DATE(c.created_at)', dateRange.groupBy)} AS period,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name)), ''), 'Unassigned Seller') AS name,
              COUNT(DISTINCT c.lot_project_listing_id) AS sale_count,
              COALESCE(SUM(c.commission_base_amount), 0) AS sales_amount
            FROM lot_project_commissions c
            LEFT JOIN accredited_sellers acs
              ON acs.accredited_seller_id = c.accredited_seller_id
            LEFT JOIN users u
              ON u.id = acs.user_id
            WHERE c.lot_project_id = ?
              AND DATE(c.created_at) BETWEEN ? AND ?
            GROUP BY period, c.accredited_seller_id, name
            ORDER BY period ASC, sales_amount DESC, name ASC
          `,
          [project.lot_project_id, dateRange.from, dateRange.to]
        )
      : [[]];

    const [groupTrendRows] = hasCommissions
      ? await connection.query(
          `
            SELECT
              group_rows.period,
              group_rows.name,
              COUNT(*) AS sale_count,
              COALESCE(SUM(group_rows.sales_amount), 0) AS sales_amount
            FROM (
              SELECT
                ${getPeriodSql('DATE(c.created_at)', dateRange.groupBy)} AS period,
                COALESCE(sg.seller_group_name, 'No Group') AS name,
                COALESCE(sg.seller_group_id, 0) AS seller_group_id,
                c.lot_project_listing_id,
                MAX(c.commission_base_amount) AS sales_amount
              FROM lot_project_commissions c
              LEFT JOIN accredited_sellers acs
                ON acs.accredited_seller_id = c.accredited_seller_id
              LEFT JOIN seller_groups sg
                ON sg.seller_group_id = acs.seller_group_id
              WHERE c.lot_project_id = ?
                AND DATE(c.created_at) BETWEEN ? AND ?
              GROUP BY period, COALESCE(sg.seller_group_id, 0), COALESCE(sg.seller_group_name, 'No Group'), c.lot_project_listing_id
            ) group_rows
            GROUP BY group_rows.period, group_rows.seller_group_id, group_rows.name
            ORDER BY group_rows.period ASC, sales_amount DESC, group_rows.name ASC
          `,
          [project.lot_project_id, dateRange.from, dateRange.to]
        )
      : [[]];

    const cadastralSelect = hasListingCadastralLinks
      ? `(
          SELECT GROUP_CONCAT(c.lot_project_cadastral_lot_number ORDER BY c.lot_project_cadastral_lot_number SEPARATOR ', ')
          FROM lot_project_listing_cadastral_lots lcl
          INNER JOIN lot_project_cadastral_lot_numbers c
            ON c.lot_project_cadastral_lot_number_id = lcl.lot_project_cadastral_lot_number_id
          WHERE lcl.lot_project_listing_id = l.lot_project_listing_id
        ) AS cadastral_lots,`
      : `NULL AS cadastral_lots,`;

    const clientJoin = hasClientProfiles
      ? getCurrentClientJoin()
      : `LEFT JOIN (SELECT NULL AS lot_project_listing_id, NULL AS lot_project_client_profile_id, NULL AS buyer_full_name) cp ON 1 = 0`;

    const listingDocumentJoin = hasListingDocuments
      ? `
          LEFT JOIN (
            SELECT
              lpd.lot_project_listing_id,
              COUNT(DISTINCT lpd.lot_project_listing_document_id) AS listing_document_count,
              COUNT(DISTINCT CASE
                WHEN lpd.lot_project_listing_document_is_required = 1
                  THEN lpd.lot_project_listing_document_id
                ELSE NULL
              END) AS required_document_count,
              COUNT(DISTINCT CASE
                WHEN lpd.lot_project_listing_document_is_required = 1
                  AND lcd.lot_project_client_document_status IN ('Submitted', 'Approved')
                  THEN lpd.lot_project_listing_document_id
                ELSE NULL
              END) AS completed_required_document_count
            FROM lot_project_listing_documents lpd
            ${hasClientDocuments && canScopeCurrentAccount ? `JOIN lot_project_listings document_listing
              ON document_listing.lot_project_listing_id=lpd.lot_project_listing_id
              LEFT JOIN lot_project_accounts document_account ON document_account.lot_project_account_id=document_listing.current_account_id` : ''}
            ${hasClientDocuments ? `LEFT JOIN lot_project_client_documents lcd
              ON lcd.lot_project_listing_id = lpd.lot_project_listing_id
              AND lcd.document_id = lpd.document_id
              ${canScopeCurrentAccount ? 'AND lcd.lot_project_client_profile_id=document_account.lot_project_client_profile_id' : ''}` : `LEFT JOIN (
                SELECT NULL AS lot_project_listing_id, NULL AS document_id, NULL AS lot_project_client_document_status
              ) lcd ON 1 = 0`}
            WHERE lpd.lot_project_listing_document_status = 'active'
            GROUP BY lpd.lot_project_listing_id
          ) ldoc ON ldoc.lot_project_listing_id = l.lot_project_listing_id
        `
      : `LEFT JOIN (
          SELECT
            NULL AS lot_project_listing_id,
            0 AS listing_document_count,
            0 AS required_document_count,
            0 AS completed_required_document_count
        ) ldoc ON 1 = 0`;

    const recentListingTcpExpr = hasSelectedContractTcp
      ? 'COALESCE(cp2.soa_selected_tcp, l2.lot_project_listing_tcp)'
      : 'l2.lot_project_listing_tcp';
    const recentDpTargetExpr = `ROUND((${recentListingTcpExpr}) * (COALESCE(cp2.soa_downpayment_percentage, 0) / 100), 2)`;
    const recentReservationDpCreditExpr = `CASE
      WHEN COALESCE(cp2.soa_reservation_fee_applied_to_downpayment, 0) = 1
        THEN LEAST(COALESCE(cp2.soa_reservation_fee, l2.lot_project_listing_reservation_fee, 0), ${recentDpTargetExpr})
      ELSE 0
    END`;
    const recentDpGrossPerRowExpr = `ROUND(GREATEST(${recentDpTargetExpr} - (${recentReservationDpCreditExpr}), 0) / GREATEST(COALESCE(cp2.soa_downpayment_terms, 0), 1), 2)`;
    const recentScheduleOutstandingExpr = `GREATEST((CASE
      ${hasStoredScheduleDiscount ? `WHEN ${downpaymentRowSql} AND cp2.soa_dp_discount_amount IS NOT NULL
        THEN GREATEST(s.due_amount - COALESCE(s.discount_amount, 0), 0) + s.penalty_amount` : ''}
      WHEN (LOWER(s.description) LIKE '%downpayment%' OR LOWER(s.description) LIKE '%down payment%')
        AND COALESCE(cp2.soa_dp_discount_percentage, 0) > 0
        THEN CASE
          WHEN ABS(s.due_amount - ROUND(
            (${recentDpGrossPerRowExpr})
            - ((${recentDpGrossPerRowExpr}) * (COALESCE(cp2.soa_dp_discount_percentage, 0) / 100)),
            2
          )) <= 0.05
            THEN s.due_amount + s.penalty_amount
          ELSE GREATEST(s.due_amount - ROUND((${recentDpGrossPerRowExpr}) * (COALESCE(cp2.soa_dp_discount_percentage, 0) / 100), 2), 0) + s.penalty_amount
        END
      ELSE s.due_amount + s.penalty_amount
    END) - s.amount_paid, 0)`;

    const scheduleBalanceJoin = hasSchedules
      ? `
          LEFT JOIN (
            SELECT
              s.lot_project_listing_id,
              COALESCE(SUM(${recentScheduleOutstandingExpr}), 0) AS actual_remaining_balance,
              COALESCE(SUM(CASE
                WHEN s.due_date < CURDATE()
                  AND s.schedule_status IN ('Unpaid', 'Partial', 'Overdue')
                  AND ${recentScheduleOutstandingExpr} > 0
                  THEN 1
                ELSE 0
              END), 0) AS overdue_schedule_count,
              COALESCE(SUM(CASE
                WHEN s.due_date < CURDATE()
                  AND s.schedule_status IN ('Unpaid', 'Partial', 'Overdue')
                  THEN ${recentScheduleOutstandingExpr}
                ELSE 0
              END), 0) AS overdue_amount,
              MIN(CASE
                WHEN s.due_date < CURDATE()
                  AND s.schedule_status IN ('Unpaid', 'Partial', 'Overdue')
                  AND ${recentScheduleOutstandingExpr} > 0
                  THEN s.due_date
                ELSE NULL
              END) AS oldest_overdue_date
            FROM lot_project_payment_schedules s
            INNER JOIN lot_project_listings l2
              ON l2.lot_project_listing_id = s.lot_project_listing_id
            LEFT JOIN lot_project_client_profiles cp2
              ON cp2.lot_project_client_profile_id = s.lot_project_client_profile_id
            WHERE l2.current_account_id = s.lot_project_account_id
              AND ${getLatestActiveScheduleGenerationPredicate('s')}
            GROUP BY s.lot_project_listing_id
          ) sbalance ON sbalance.lot_project_listing_id = l.lot_project_listing_id
        `
      : `LEFT JOIN (
          SELECT
            NULL AS lot_project_listing_id,
            NULL AS actual_remaining_balance,
            0 AS overdue_schedule_count,
            0 AS overdue_amount,
            NULL AS oldest_overdue_date
        ) sbalance ON 1 = 0`;

    operation = 'projectDashboard.recentUnits';
    const [recentRows] = await connection.query(
      `
        SELECT
          l.*,
          ${effectiveTcpExpr} AS lot_project_listing_tcp,
          ${cadastralSelect}
          cp.lot_project_client_profile_id,
          cp.buyer_full_name,
          ${canScopeCurrentAccount ? 'current_account.account_reference, current_account.account_status,' : ''}
          ${paymentSummarySelect} AS total_paid,
          ${earnedDiscountExpr} AS discount_applied,
          ${settledValueExpr} AS settled_value,
          sbalance.actual_remaining_balance,
          COALESCE(sbalance.overdue_schedule_count, 0) AS overdue_schedule_count,
          COALESCE(sbalance.overdue_amount, 0) AS overdue_amount,
          sbalance.oldest_overdue_date,
          COALESCE(ldoc.listing_document_count, 0) AS listing_document_count,
          COALESCE(ldoc.required_document_count, 0) AS required_document_count,
          COALESCE(ldoc.completed_required_document_count, 0) AS completed_required_document_count,
          COALESCE(pdoc.project_default_document_count, 0) AS project_default_document_count,
          COALESCE(pdoc.project_required_document_count, 0) AS project_required_document_count
        FROM lot_project_listings l
        ${clientJoin}
        ${listingDocumentJoin}
        ${scheduleBalanceJoin}
        LEFT JOIN (
          SELECT
            lot_project_id,
            COUNT(*) AS project_default_document_count,
            SUM(lot_project_default_document_is_required = 1) AS project_required_document_count
          FROM lot_project_default_documents
          WHERE lot_project_default_document_status = 'active'
          GROUP BY lot_project_id
        ) pdoc ON pdoc.lot_project_id = l.lot_project_id
        WHERE l.lot_project_id = ?
        ORDER BY l.lot_project_listing_updated_at DESC, l.lot_project_listing_id DESC
      `,
      [project.lot_project_id]
    );

    const summary = summaryRows[0] || {};
    const moneySummary = moneyRows[0] || {};
    const scheduleSummary = scheduleRows[0] || {};
    const totalSales = accountLedger ? salesTrendRows.reduce((sum, row) => sum + toNumber(row.total_sales), 0) : toNumber(moneySummary.totalSales);
    const totalCashCollected = accountLedger
      ? accountLedger.collectionRows.reduce((sum, row) => sum + row.collected_amount, 0) : toNumber(moneySummary.totalCashCollected);
    const discountApplied = accountLedger
      ? accountLedger.discountRows.reduce((sum, row) => sum + row.discount_amount, 0) : toNumber(moneySummary.discountApplied);
    const principalCollected = accountLedger
      ? accountLedger.collectionRows.reduce((sum, row) => sum + row.principal_amount, 0) : totalCashCollected;
    const settledValue = accountLedger ? principalCollected + discountApplied : toNumber(moneySummary.settledValue);
    const cashCollectibles = accountLedger?.gross ?? Math.max(toNumber(moneySummary.cashCollectibles), 0);
    const netCashCollectibles = accountLedger?.net ?? Math.max(toNumber(moneySummary.netCashCollectibles), 0);
    const totalNetSales = Math.max(accountLedger ? totalSales - discountApplied : toNumber(moneySummary.totalNetSales), 0);
    const packageByAccount = sourceLedger
      ? await loadProjectCombinationUnits(connection, project.lot_project_id, project.lot_project_location_code) : new Map();
    const cancelledAccounts = (sourceLedger?.accounts || []).filter((row) =>
      row.account_status === 'cancelled' || (row.account_status === 'deletion_pending' && (row.cancellation_date || row.cancelled_at)));
    const cancelledIds = new Set(cancelledAccounts.map((row) => String(row.account_id)));
    const reservationSummary = reservationSummaryRows[0] || {};
    const fallbackReservationCount = toNumber(summary.soldActive)
      + toNumber(summary.fullyPaid)
      + toNumber(summary.pendingCancellation)
      + toNumber(summary.cancelled);

    // Rankings are separate from the pre-existing Seller/Network series and KPI calculations.
    // Keep groupPerformance untouched for the original Network Sales Comparison chart.
    operation = 'projectDashboard.performance';
    const performanceRankings = hasCommissions && hasCommissionReleases && hasPayments && hasClientProfiles
      ? await loadProjectPerformance(connection, project.lot_project_id, dateRange.from, dateRange.to, {
          hasCombinationAccounts: await tableExists(connection, 'lot_project_combination_accounts'),
          hasProfit,
          hasProfitAdjustments: await tableExists(connection, 'lot_project_unit_company_profit_adjustments'),
        })
      : { sellerPerformance: [], groupPerformance: [] };

    return res.json({
      success: true,
      data: {
        project: projectPayload,
        dateRange,
        salesTrend: mergeTrendRows(dateRange, salesTrendRows, collectionTrendRows, discountTrendRows, commissionTrendRows, accountLedger?.balanceRows),
        cancellationTrend: mergeCancellationTrendRows(dateRange, cancellationTrendRows),
        performanceRankings,
        sellerSalesTrend: mapBreakdownTrend(sellerTrendRows, 'seller'),
        groupSalesTrend: mapBreakdownTrend(groupTrendRows, 'group'),
        stats: {
          ...emptyStats,
          totalUnits: toNumber(summary.totalUnits),
          available: toNumber(summary.available),
          hold: toNumber(summary.hold),
          soldActive: toNumber(summary.soldActive),
          fullyPaid: toNumber(summary.fullyPaid),
          pendingCancellation: toNumber(summary.pendingCancellation),
          cancelled: toNumber(summary.cancelled),
          totalContractPrice: toNumber(summary.totalContractPrice),
          totalSales,
          totalGrossSales: hasReservationHistory ? roundMoney(salesTrendRows.reduce((sum, row) => sum + toNumber(row.gross_total), 0)) : totalSales,
          totalCollected: totalCashCollected,
          totalCashCollected,
          principalCollected,
          interestCollected: accountLedger?.collectionRows.reduce((sum, row) => sum + row.interest_amount, 0) || 0,
          penaltyCollected: accountLedger?.collectionRows.reduce((sum, row) => sum + row.penalty_amount, 0) || 0,
          discountApplied,
          currentCollectiblesDiscount: accountLedger?.currentDiscount ?? Math.max(cashCollectibles - netCashCollectibles, 0),
          settledValue,
          cashCollectibles,
          grossCashCollectibles: cashCollectibles,
          netCashCollectibles,
          totalNetSales,
          reservationCount: reservationSummary.reservationCount === null || reservationSummary.reservationCount === undefined
            ? fallbackReservationCount
            : toNumber(reservationSummary.reservationCount),
          cancelledCount: toNumber(reservationSummary.cancelledCount),
          cancelledValue: toNumber(reservationSummary.cancelledValue),
          totalRefundedAmount: accountLedger?.refunds ?? toNumber(reservationSummary.totalRefundedAmount),
          totalDiscontinuedAmount: toNumber(reservationSummary.totalDiscontinuedAmount),
          cancellationCashCollected: toNumber(reservationSummary.cancellationCashCollected),
          pendingCancellationValue: toNumber(summary.pendingCancellationValue),
          cancelledInventoryValue: toNumber(summary.cancelledInventoryValue),
          pendingSales: netCashCollectibles,
          outstandingBalance: netCashCollectibles,
          collectionProgress: totalSales > 0 ? Math.min((principalCollected / totalSales) * 100, 100) : 0,
          cashCollectionProgress: totalSales > 0 ? Math.min((totalCashCollected / totalSales) * 100, 100) : 0,
          settlementProgress: totalSales > 0 ? Math.min((settledValue / totalSales) * 100, 100) : 0,
          listedLotValue: toNumber(summary.listedLotValue),
          availableLotValue: toNumber(summary.availableLotValue),
          soldLotValue: toNumber(summary.soldLotValue),
          inventoryCashValue,
          totalCommission: toNumber(commissionSummary.totalCommission),
          grossCommission: toNumber(commissionSummary.totalCommission),
          eligibleCommission: toNumber(commissionSummary.eligibleCommission),
          releasedCommission: toNumber(commissionSummary.releasedCommission),
          cashAdvanceDeductions: toNumber(commissionSummary.cashAdvanceDeductions),
          netRemainingCommission: toNumber(commissionSummary.netRemainingCommission),
          forfeitedCommission: toNumber(commissionSummary.forfeitedCommission),
          companyProfit: commissionSummary.companyProfit,
          earnedOnCancellation: toNumber(commissionSummary.earnedOnCancellation),
          totalPenaltyAccumulated: toNumber(scheduleSummary.totalPenaltyAccumulated),
          totalPenaltyPaid: toNumber(scheduleSummary.totalPenaltyPaid),
          totalPenaltyOutstanding: toNumber(scheduleSummary.totalPenaltyOutstanding),
          overdueCount: toNumber(scheduleSummary.overdueCount),
          dueSoonCount: toNumber(scheduleSummary.dueSoonCount),
          upcomingDueAmount: toNumber(scheduleSummary.upcomingDueAmount),
        },
        upcomingDues: upcomingDueRows.map((row) => ({
          id: row.lot_project_payment_schedule_id,
          unit: row.lot_project_listing_unit_id,
          buyer: row.buyer_full_name || '-',
          dueDate: row.due_date,
          description: row.description,
          dueAmount: toNumber(row.due_amount),
          penalty: toNumber(row.penalty_amount),
          paid: toNumber(row.amount_paid),
          discount: toNumber(row.discount_amount),
          balanceDue: toNumber(row.balance_due),
        })),
        sellerPerformance: sellerRows.map((row) => ({
          id: row.accredited_seller_id,
          seller: row.seller_name,
          role: row.seller_role,
          group: row.seller_group_name,
          units: toNumber(row.unit_count),
          salesAmount: toNumber(row.sales_amount),
          grossCommission: toNumber(row.gross_commission),
          eligibleCommission: toNumber(row.eligible_commission),
          releasedCommission: toNumber(row.released_commission),
          cashAdvanceDeductions: toNumber(row.deduction_amount),
          remainingCommission: toNumber(row.remaining_commission),
        })),
        groupPerformance: groupRows.map((row) => ({
          id: row.seller_group_id,
          group: row.seller_group_name,
          units: toNumber(row.unit_count),
          salesAmount: toNumber(row.sales_amount),
          grossCommission: toNumber(row.gross_commission),
          eligibleCommission: toNumber(row.eligible_commission),
          releasedCommission: toNumber(row.released_commission),
          cashAdvanceDeductions: toNumber(row.deduction_amount),
          remainingCommission: toNumber(row.remaining_commission),
        })),
        recentUnits: recentRows.filter((row) => !cancelledIds.has(String(row.current_account_id))).map((row) => {
          const tcp = toNumber(row.lot_project_listing_tcp);
          const settlement = accountLedger?.history.get(String(row.current_account_id));
          const cashCollected = settlement?.cash ?? toNumber(row.total_paid);
          const unitDiscountApplied = settlement?.discount ?? toNumber(row.discount_applied);
          const unitSettledValue = Math.min(settlement?.settledValue ?? toNumber(row.settled_value), tcp);
          const scheduleBalance = row.actual_remaining_balance === null || row.actual_remaining_balance === undefined
            ? Math.max(tcp - unitSettledValue, 0)
            : Math.max(toNumber(row.actual_remaining_balance), 0);
          const isFullyPaid = row.lot_project_listing_sold_substatus === 'fully_paid'
            || (tcp > 0 && (settlement?.balance ?? scheduleBalance) <= 0.009);
          const hasClientAccount = Boolean(row.lot_project_client_profile_id);
          const balance = isFullyPaid ? 0 : settlement?.balance ?? Math.max(tcp - unitSettledValue, 0);
          const pendingBalance = hasClientAccount ? (settlement ? balance : isFullyPaid ? 0 : scheduleBalance) : null;
          const overdueCount = hasClientAccount && !isFullyPaid ? toNumber(row.overdue_schedule_count) : 0;
          const overdueAmount = overdueCount > 0 ? toNumber(row.overdue_amount) : 0;
          const requiredDocumentCount = hasClientAccount ? toNumber(row.required_document_count) : 0;
          const completedRequiredDocumentCount = hasClientAccount
            ? Math.min(toNumber(row.completed_required_document_count), requiredDocumentCount)
            : 0;
          const missingRequiredDocumentCount = Math.max(requiredDocumentCount - completedRequiredDocumentCount, 0);
          const documentsComplete = hasClientAccount
            ? requiredDocumentCount <= 0 || missingRequiredDocumentCount === 0
            : null;
          const progressPercent = settlement?.progress ?? (tcp > 0
            ? (isFullyPaid ? 100 : Math.min((unitSettledValue / tcp) * 100, 100)) : 0);

          return {
            ...mapListingRow(row),
            activityAt: row.lot_project_listing_updated_at,
            listingId: Number(row.lot_project_listing_id),
            accountId: Number(row.current_account_id) || null,
            accountReference: row.account_reference || null,
            accountStatus: row.account_status || null,
            ...(packageByAccount.has(String(row.current_account_id)) ? {
              unitCode: packageByAccount.get(String(row.current_account_id)).label,
              combinationReference: packageByAccount.get(String(row.current_account_id)).reference,
              unitMembers: packageByAccount.get(String(row.current_account_id)).members,
            } : {}),
            collected: cashCollected,
            cashCollected,
            discountApplied: unitDiscountApplied,
            settledValue: unitSettledValue,
            balance,
            scheduleBalance,
            pendingBalance,
            hasClientAccount,
            overdueCount,
            overdueAmount,
            oldestOverdueDate: overdueCount > 0 ? row.oldest_overdue_date : null,
            requiredDocumentCount,
            completedRequiredDocumentCount,
            missingRequiredDocumentCount,
            documentsComplete,
            progressValue: progressPercent,
            progress: `${progressPercent.toFixed(1)}%`,
            documents: formatDocumentsLabel(row),
          };
        }).concat(cancelledAccounts.map((row) => {
          const unit = packageByAccount.get(String(row.account_id));
          const settlement = accountLedger.history.get(String(row.account_id));
          const cashCollected = settlement?.cash ?? toNumber(row.cash_collected_at_cancellation);
          const refundAmount = toNumber(row.refund_amount);
          return {
            id: `account-${row.account_id}`, accountId: Number(row.account_id),
            listingId: Number(row.lot_project_listing_id), accountReference: row.account_reference,
            accountStatus: row.account_status || 'cancelled',
            status: row.account_status === 'deletion_pending' ? 'Deletion Pending' : 'Cancelled', historicalAccount: true,
            unitCode: unit?.label || row.unit_id_snapshot || 'Original Unit ID snapshot unavailable',
            combinationReference: unit?.reference, unitMembers: unit?.members,
            buyer: row.buyer_name_snapshot || row.buyer_full_name,
            tcp: toNumber(row.lot_project_listing_tcp),
            collected: cashCollected, cashCollected,
            refundAmount, retainedCash: roundMoney(cashCollected - refundAmount),
            discountApplied: settlement?.discount || 0,
            progressValue: settlement?.progress || 0, progress: `${roundMoney(settlement?.progress || 0)}%`,
            pendingBalance: null, overdueCount: null, overdueAmount: null, documents: 'Historical record',
            activityAt: row.cancellation_date || row.cancelled_at || row.closed_at,
            hasClientAccount: true,
          };
        })).sort((left, right) => String(right.activityAt || '').localeCompare(String(left.activityAt || ''))),
      },
    });
  } catch (error) {
    return respondToReportError(req, res, error, operation);
  } finally {
    connection?.release();
  }
};


export const getLotProjectPriceList = async (req, res) => {
  let connection;
  try {
    connection = await db.getConnection();
    const slug = String(req.params.projectSlug || '').trim();
    const project = await getProjectBySlug(slug, connection);

    if (!project) {
      return res.status(404).json({ success: false, message: 'Lot project not found.' });
    }

    const projectPayload = await buildProjectPayload(project, connection);
    const requestedStatus = String(req.query.status || 'available').trim().toLowerCase();
    const supportedStatuses = new Set(BULK_STATUS_OPTIONS.map(([value]) => value));
    const statusFilter = supportedStatuses.has(requestedStatus) ? requestedStatus : 'available';
    const printedAt = todayDateOnly();
    const hasListings = await tableExists(connection, 'lot_project_listings');

    if (!hasListings) {
      return res.json({ success: true, data: { project: projectPayload, listings: [], statusFilter, printedAt } });
    }

    const hasListingCadastralLinks = await tableExists(connection, 'lot_project_listing_cadastral_lots');
    const cadastralSelect = hasListingCadastralLinks
      ? `(
          SELECT GROUP_CONCAT(c.lot_project_cadastral_lot_number ORDER BY c.lot_project_cadastral_lot_number SEPARATOR ', ')
          FROM lot_project_listing_cadastral_lots lcl
          INNER JOIN lot_project_cadastral_lot_numbers c
            ON c.lot_project_cadastral_lot_number_id = lcl.lot_project_cadastral_lot_number_id
          WHERE lcl.lot_project_listing_id = l.lot_project_listing_id
        ) AS cadastral_lots,`
      : `NULL AS cadastral_lots,`;

    const statusSql = statusFilter === 'all'
      ? ''
      : statusFilter === 'fully_paid'
        ? "AND l.lot_project_listing_status = 'sold' AND l.lot_project_listing_sold_substatus = 'fully_paid'"
        : statusFilter === 'sold'
          ? "AND l.lot_project_listing_status = 'sold' AND COALESCE(l.lot_project_listing_sold_substatus, 'active') = 'active'"
          : 'AND l.lot_project_listing_status = ?';
    const statusParams = ['all', 'fully_paid', 'sold'].includes(statusFilter) ? [] : [statusFilter];

    const [rows] = await connection.query(
      `
        SELECT
          l.*,
          ${cadastralSelect}
          NULL AS buyer_full_name,
          0 AS listing_document_count,
          0 AS project_default_document_count,
          0 AS project_required_document_count
        FROM lot_project_listings l
        WHERE l.lot_project_id = ?
          ${statusSql}
        ORDER BY l.lot_project_listing_unit_id ASC, l.lot_project_listing_id ASC
      `,
      [project.lot_project_id, ...statusParams]
    );

    const data = { project: projectPayload, listings: rows.map(mapListingRow), statusFilter, printedAt };
    if (await combinationAvailable(connection)) {
      data.listings = groupSaleableListings(data.listings, await loadProjectCombinations(connection, project.lot_project_id));
    }
    return res.json({ success: true, data });
  } catch (error) {
    return res.status(500).json({ success: false, message: getErrorMessage(error) });
  } finally {
    connection?.release();
  }
};


export const auditLotProjectPriceListPrint = async (req, res) => {
  const connection = await db.getConnection();
  try {
    const slug = String(req.params.projectSlug || '').trim();
    const project = await getProjectBySlug(slug, connection);
    if (!project) return res.status(404).json({ success: false, message: 'Lot project not found.' });

    const requestedStatus = String(req.body?.status || 'available').trim().toLowerCase();
    const supportedStatuses = new Set(BULK_STATUS_OPTIONS.map(([value]) => value));
    const status = supportedStatuses.has(requestedStatus) ? requestedStatus : 'available';
    const months = Math.max(1, Math.min(120, Math.round(Number(req.body?.straightPaymentMonths || 20))));

    await connection.beginTransaction();
    await writeAuditLog(connection, req, {
      action: 'export',
      module: 'Price List',
      entityType: 'lot_project_price_list',
      entityId: String(project.lot_project_id),
      entityLabel: project.lot_project_name,
      title: 'Printed project price list',
      description: `Prepared ${project.lot_project_name} price list for printing.`,
      metadata: {
        projectId: project.lot_project_id,
        projectName: project.lot_project_name,
        status,
        straightPaymentMonths: months,
      },
    });
    await connection.commit();
    return res.json({ success: true });
  } catch (error) {
    try { await connection.rollback(); } catch {}
    return res.status(500).json({ success: false, message: getErrorMessage(error) });
  } finally {
    connection.release();
  }
};





