import { calculateScheduleDailyPenalty, columnExists, getComputedSoaTerms, getLatestActiveScheduleGenerationPredicate, getListingPenaltySnapshots, plainDate, tableExists } from '../_shared/lotProject.shared.js';
import { reconcileCommission } from '../../../services/commissionReconciliation.service.js';
import { companyProfitStageStatus, isCompanyProfitSourcePayable, isForfeitedRelease } from '../../../services/inHouseBulkReleasePolicy.js';
import { networkProfitSourceStageStatusSql } from '../../../services/networkCompanyProfit.service.js';
import { calculateProgressFromPrincipal } from '../../../utils/commissionProgress.js';
import { readPrincipalPayment } from '../../../utils/principalPayment.js';

const cents = (value) => Math.round(Number(value || 0) * 100);
const amount = (value) => value / 100;
const day = (value) => plainDate(value, null);
const jsonRows = (value) => (typeof value === 'string' ? JSON.parse(value) : value) || [];

const principalCents = (row) => Math.max(cents(row.cash) - cents(row.interest) - cents(row.penalty), 0);

export const getAccountPaymentProgress = (account, payments, cutoff) => {
  const totals = { verifiedCash: 0, principalPaid: 0, downpaymentPaid: 0 };
  for (const row of payments) {
    if (cutoff && day(row.paid_on) > cutoff) continue;
    totals.verifiedCash += cents(row.cash);
    totals.principalPaid += principalCents(row);
    totals.downpaymentPaid += cents(row.downpayment);
  }
  const waiverInEffect = !cutoff || !account.soa_lmf_waived_at || day(account.soa_lmf_waived_at) <= cutoff;
  return calculateProgressFromPrincipal({
    terms: getComputedSoaTerms({ ...account, soa_selected_tcp: account.lot_project_listing_tcp }),
    verifiedCash: amount(totals.verifiedCash),
    principalPaid: amount(totals.principalPaid),
    downpaymentPaid: amount(totals.downpaymentPaid),
    lmfWaived: waiverInEffect ? Number(account.soa_lmf_waived_amount || 0) : 0,
  });
};

const applyAllocationToPayment = (payment, allocation, paidPenalty, interestRemaining) => {
  if (payment?.principalDues) {
    const saved = payment.principalDues.get(String(allocation.lot_project_payment_schedule_id));
    return Math.max(0, interestRemaining - cents(saved?.interest));
  }
  const penalty = cents(paidPenalty);
  const interest = Math.min(interestRemaining, Math.max(cents(allocation.applied_amount) - penalty, 0));
  if (payment) {
    payment.penalty = amount(cents(payment.penalty) + penalty);
    payment.interest = amount(cents(payment.interest) + interest);
    if (payment.downpayment) payment.downpayment = amount(principalCents(payment));
  }
  return interestRemaining - interest;
};

const applySavedPrincipalSplit = (row, value) => {
  const record = readPrincipalPayment(value);
  if (!record) return;
  row.principalDues = new Map(record.dues.map(due => [String(due.scheduleId), due]));
  row.interest = amount(record.dues.reduce((sum, due) => sum + cents(due.interest), 0));
  row.penalty = amount(record.dues.reduce((sum, due) => sum + cents(due.penalty), 0));
  row.downpayment = amount(record.dues.reduce((sum, due) => sum + (due.kind === 'downpayment' ? cents(due.principal) : 0), 0));
};

const archivedPaymentRow = (payment, accountId) => ({
  account_id: accountId,
  payment_id: payment.lot_project_payment_id,
  archivedPayment: payment,
  paid_on: day(payment.lot_project_payment_date),
  payment_count: 1,
  cash: payment.lot_project_payment_amount,
  downpayment: ['downpayment', 'down_payment'].includes(payment.lot_project_payment_type)
    ? payment.lot_project_payment_amount : 0,
});

const addArchivedPayments = async (connection, { projectId, today, clientProfileId, accounts, payments }) => {
  if (!(await tableExists(connection, 'lot_project_cancelled_sale_archives'))) return;
  const [archives] = await connection.query(
    `SELECT a.lot_project_account_id AS account_id, arc.payment_snapshot, arc.payment_schedule_snapshot,
            arc.payment_allocation_snapshot, arc.penalty_relief_snapshot, arc.buyer_profile_snapshot
       FROM lot_project_cancelled_sale_archives arc
       JOIN lot_project_accounts a ON a.lot_project_reservation_history_id = arc.lot_project_reservation_history_id
         AND a.lot_project_id = arc.lot_project_id AND a.lot_project_listing_id = arc.lot_project_listing_id
      WHERE arc.lot_project_id = ? ${clientProfileId ? 'AND a.lot_project_client_profile_id = ?' : ''}`,
    clientProfileId ? [projectId, clientProfileId] : [projectId],
  );
  const byAccount = new Map(accounts.map(account => [String(account.account_id), account]));
  const seen = new Set(payments.map(payment => String(payment.payment_id)));
  const archivedIds = [...new Set(archives.flatMap(archive => jsonRows(archive.payment_snapshot)
    .map(payment => String(payment.lot_project_payment_id || '')).filter(id => id && !seen.has(id))))];
  for (let offset = 0; offset < archivedIds.length; offset += 500) {
    const [live] = await connection.query(
      'SELECT lot_project_payment_id FROM lot_project_payments WHERE lot_project_id = ? AND lot_project_payment_id IN (?)',
      [projectId, archivedIds.slice(offset, offset + 500)],
    );
    for (const payment of live) seen.add(String(payment.lot_project_payment_id));
  }
  for (const archive of archives) {
    const savedPayments = new Map();
    const missingPayments = new Map();
    for (const payment of jsonRows(archive.payment_snapshot)) {
      const id = String(payment.lot_project_payment_id || '');
      const row = archivedPaymentRow(payment, archive.account_id);
      if (!id || String(payment.lot_project_payment_status).toLowerCase() !== 'verified' || !row.paid_on || row.paid_on > today) continue;
      savedPayments.set(id, row);
      applySavedPrincipalSplit(row, payment.lot_project_payment_principal_json);
      if (seen.has(id)) continue;
      seen.add(id);
      missingPayments.set(id, row);
    }
    if (!missingPayments.size) continue;
    const allocations = jsonRows(archive.payment_allocation_snapshot);
    const reliefs = jsonRows(archive.penalty_relief_snapshot);
    const profile = jsonRows(archive.buyer_profile_snapshot)[0] || byAccount.get(String(archive.account_id)) || {};
    for (const schedule of jsonRows(archive.payment_schedule_snapshot)) {
      const id = String(schedule.lot_project_payment_schedule_id);
      const scheduleAllocations = allocations.filter(row => String(row.lot_project_payment_schedule_id) === id)
        .map(row => ({ ...row, payment_date: savedPayments.get(String(row.lot_project_payment_id))?.paid_on }))
        .filter(row => row.payment_date);
      let interest = cents(schedule.interest_amount);
      calculateScheduleDailyPenalty({
        row: schedule, clientProfile: profile, allocations: scheduleAllocations,
        reliefs: reliefs.filter(row => String(row.lot_project_payment_schedule_id) === id), asOfDate: today,
        onPaymentAllocation: (allocation, penalty) => {
          interest = applyAllocationToPayment(missingPayments.get(String(allocation.lot_project_payment_id)), allocation, penalty, interest);
        },
      });
    }
    payments.push(...missingPayments.values());
  }
};

export const loadProjectAccountReportLedger = async (connection, projectId, today, { clientProfileId = null, includeArchives = true } = {}) => {
  const hasContractDates = await tableExists(connection, 'lot_project_reservation_demographics');
  const [accounts] = await connection.query(
    `SELECT cp.*, a.lot_project_account_id AS account_id, a.account_reference, a.account_status,
       a.reservation_date, a.cancellation_date, a.closed_at, a.buyer_name_snapshot, a.unit_id_snapshot,
       a.cash_collected_at_cancellation, a.commissionable_retained_percent, a.discontinued_amount,
       l.current_account_id, l.lot_project_listing_sold_substatus,
       l.lot_project_listing_reservation_fee, l.lot_project_listing_lmf_amount,
       COALESCE(NULLIF(h.tcp_snapshot,0), cp.soa_selected_tcp, l.lot_project_listing_tcp) AS lot_project_listing_tcp,
       ${hasContractDates ? 'd.contract_date' : 'NULL'} AS contract_date,
       h.cancelled_at, h.reserved_at, h.refund_date, COALESCE(h.refund_amount, a.refund_amount) AS refund_amount
     FROM lot_project_accounts a
     JOIN lot_project_listings l ON l.lot_project_listing_id=a.lot_project_listing_id AND l.lot_project_id=a.lot_project_id
     JOIN lot_project_client_profiles cp ON cp.lot_project_client_profile_id=a.lot_project_client_profile_id
     LEFT JOIN lot_project_reservation_history h ON h.lot_project_reservation_history_id=a.lot_project_reservation_history_id
     ${hasContractDates ? 'LEFT JOIN lot_project_reservation_demographics d ON d.reservation_history_id=h.lot_project_reservation_history_id' : ''}
     WHERE a.lot_project_id=? ${clientProfileId ? 'AND a.lot_project_client_profile_id=?' : ''}`,
    clientProfileId ? [projectId, clientProfileId] : [projectId],
  );
  const hasPrincipalSplit = await columnExists(connection, 'lot_project_payments', 'lot_project_payment_principal_json');
  const [payments] = await connection.query(
    `SELECT COALESCE(p.lot_project_account_id,a.lot_project_account_id) AS account_id,
       p.lot_project_payment_id AS payment_id, p.lot_project_payment_date AS paid_on, 1 AS payment_count,
       p.lot_project_payment_amount AS cash,
       ${hasPrincipalSplit ? 'p.lot_project_payment_principal_json' : 'NULL'} AS principal_split,
       CASE WHEN p.lot_project_payment_type IN ('downpayment', 'down_payment') THEN p.lot_project_payment_amount ELSE 0 END AS downpayment
     FROM lot_project_payments p
     LEFT JOIN lot_project_accounts a ON p.lot_project_account_id IS NULL
       AND a.lot_project_client_profile_id=p.lot_project_client_profile_id AND a.lot_project_id=p.lot_project_id
       AND a.lot_project_listing_id=p.lot_project_listing_id
     WHERE p.lot_project_id=? AND p.lot_project_payment_status='Verified' AND p.lot_project_payment_date<=?
       ${clientProfileId ? 'AND p.lot_project_client_profile_id=?' : ''}
     ORDER BY p.lot_project_payment_date,p.lot_project_payment_id`,
    clientProfileId ? [projectId, today, clientProfileId] : [projectId, today],
  );
  for (const row of payments) applySavedPrincipalSplit(row, row.principal_split);
  if (payments.length && await tableExists(connection, 'lot_project_payment_allocations')) {
    const [schedules] = await connection.query(
      `SELECT s.*, a.lot_project_account_id AS report_account_id
       FROM lot_project_payment_schedules s
       JOIN lot_project_accounts a ON a.lot_project_client_profile_id = s.lot_project_client_profile_id
         AND a.lot_project_id = s.lot_project_id AND a.lot_project_listing_id = s.lot_project_listing_id
         AND (s.lot_project_account_id IS NULL OR a.lot_project_account_id = s.lot_project_account_id)
       WHERE s.lot_project_id = ?
         ${clientProfileId ? 'AND s.lot_project_client_profile_id = ?' : ''}
         AND (a.account_status IN ('cancelled', 'deletion_pending') OR (${getLatestActiveScheduleGenerationPredicate('s')}))
         AND EXISTS (SELECT 1 FROM lot_project_payment_allocations allocation
           WHERE allocation.lot_project_payment_schedule_id = s.lot_project_payment_schedule_id)`,
      clientProfileId ? [projectId, clientProfileId] : [projectId],
    );
    const byAccount = new Map(accounts.map(account => [String(account.account_id), account]));
    const bySchedule = new Map(schedules.map(row => [
      Number(row.lot_project_payment_schedule_id), byAccount.get(String(row.report_account_id)),
    ]));
    const byId = new Map(payments.map(row => [String(row.payment_id), row]));
    const remainingInterest = new Map(schedules.map(row => [row.lot_project_payment_schedule_id, cents(row.interest_amount)]));
    await getListingPenaltySnapshots(connection, projectId, null, {}, schedules, today, {
      clientProfilesBySchedule: bySchedule,
      onPaymentAllocation: (schedule, allocation, penalty) => {
        const row = byId.get(String(allocation.lot_project_payment_id));
        if (!row || String(row.account_id) !== String(schedule.report_account_id)) return;
        const scheduleId = schedule.lot_project_payment_schedule_id;
        remainingInterest.set(scheduleId, applyAllocationToPayment(row, allocation, penalty, remainingInterest.get(scheduleId)));
      },
    });
  }
  if (includeArchives) await addArchivedPayments(connection, { projectId, today, clientProfileId, accounts, payments });
  payments.sort((left, right) => String(day(left.paid_on)).localeCompare(String(day(right.paid_on))));
  return { accounts, payments };
};

export const groupAccountPayments = (payments) => {
  const groups = new Map();
  for (const row of payments) {
    const id = String(row.account_id);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return groups;
};

export function buildAccountReportLedger(accounts, payments, { from, to, groupBy }, cutoffs, today) {
  const history = new Map();
  const period = new Map();
  const groupedPayments = groupAccountPayments(payments);
  for (const row of payments) {
    const date = day(row.paid_on);
    if (!date || date < from || date > to) continue;
    const bucket = groupBy === 'month' ? date.slice(0, 7) : date;
    const entry = period.get(bucket) || { period: bucket, collected_amount: 0, principal_amount: 0, interest_amount: 0, penalty_amount: 0, collection_count: 0 };
    entry.collected_amount += cents(row.cash);
    entry.interest_amount += cents(row.interest);
    entry.penalty_amount += cents(row.penalty);
    entry.principal_amount += principalCents(row);
    entry.collection_count += Number(row.payment_count || 0);
    period.set(bucket, entry);
  }
  const adjustments = new Map();
  const addAdjustment = (date, delta) => {
    if (date) adjustments.set(date, (adjustments.get(date) || 0) + delta);
  };
  let gross = 0;
  let net = 0;
  let refund = 0;
  const discounts = new Map();
  for (const account of accounts) {
    const key = String(account.account_id);
    const start = day(account.contract_date || account.reservation_date || account.reserved_at || account.lot_project_client_profile_created_at);
    const accountPayments = groupedPayments.get(key) || [];
    const cancelled = day(account.cancellation_date || account.cancelled_at) ||
      (['cancelled', 'deletion_pending'].includes(account.account_status) ? day(account.closed_at) || today : null);
    const fullyPaid = account.account_status === 'closed_fully_paid' ||
      (String(account.current_account_id) === key && account.lot_project_listing_sold_substatus === 'fully_paid');
    const closedPaid = fullyPaid ? day(account.closed_at || accountPayments.at(-1)?.paid_on) || today : null;
    const end = cancelled || closedPaid;
    const refundDate = day(account.refund_date);
    if (refundDate && refundDate >= from && refundDate <= to) refund += cents(account.refund_amount);
    if (!start || start > today) continue;

    const tcp = cents(account.lot_project_listing_tcp);
    const terms = getComputedSoaTerms({ ...account, soa_selected_tcp: amount(tcp) });
    const waiver = Math.min(cents(account.soa_lmf_waived_amount), cents(terms.legalMiscFeeAmount));
    const waiverDate = waiver ? day(account.soa_lmf_waived_at) || start : null;
    let cash = 0;
    let downpayment = 0;
    let waived = 0;
    let remaining = 0;
    let priorDiscount = 0;
    const events = new Map([[start, { cash: 0, downpayment: 0, waiver: 0 }]]);
    for (const row of accountPayments) {
      const date = day(row.paid_on);
      if (!date || (end && date >= end)) continue;
      const effective = date < start ? start : date;
      const event = events.get(effective) || { cash: 0, downpayment: 0, waiver: 0 };
      event.cash += principalCents(row);
      event.downpayment += cents(row.downpayment);
      events.set(effective, event);
    }
    if (waiverDate && waiverDate <= today && (!end || waiverDate < end)) {
      const event = events.get(waiverDate) || { cash: 0, downpayment: 0, waiver: 0 };
      events.set(waiverDate, { ...event, waiver });
    }
    for (const [date, entry] of [...events].sort(([left], [right]) => left.localeCompare(right))) {
      if (end && date >= end) break;
      cash += entry.cash;
      downpayment += entry.downpayment;
      waived += entry.waiver;
      const progress = calculateProgressFromPrincipal({
        terms, principalPaid: amount(cash), downpaymentPaid: amount(downpayment), lmfWaived: amount(waived),
      });
      const discount = cents(progress.earnedDpDiscount);
      if (date >= from && date <= to && discount !== priorDiscount) {
        const bucket = groupBy === 'month' ? date.slice(0, 7) : date;
        discounts.set(bucket, (discounts.get(bucket) || 0) + discount - priorDiscount);
      }
      const outstanding = cents(progress.remainingBalance);
      addAdjustment(date, outstanding - remaining);
      remaining = outstanding;
      priorDiscount = discount;
    }
    if (end && end <= today) addAdjustment(end, -remaining);
    const current = String(account.current_account_id) === key && ['active', 'pending_cancellation'].includes(account.account_status)
      && account.lot_project_listing_sold_substatus !== 'fully_paid';
    if (current) {
      gross += Math.max(tcp - cash - waived, 0);
      net += remaining;
    }
    const progress = getAccountPaymentProgress(account, accountPayments, cancelled || today);
    const reportedCash = cancelled && account.cash_collected_at_cancellation != null
      ? Number(account.cash_collected_at_cancellation) : progress.verifiedCash;
    history.set(key, {
      cash: reportedCash, principal: progress.principalPaid, discount: progress.earnedDpDiscount,
      balance: progress.remainingBalance, progress: progress.paymentPercent,
      settledValue: progress.settledValue, paymentComplete: progress.paymentComplete,
    });
  }
  const events = [...adjustments].sort(([left], [right]) => left.localeCompare(right));
  let index = 0;
  let running = 0;
  const balanceRows = cutoffs.map(({ period: bucket, date }) => {
    while (events[index]?.[0] <= date) running += events[index++][1];
    return { period: bucket, outstandingValue: amount(running) };
  });
  return {
    history, balanceRows, gross: amount(gross), net: amount(net), currentDiscount: amount(gross - net), refunds: amount(refund),
    collectionRows: [...period.values()].map((row) => ({
      ...row, collected_amount: amount(row.collected_amount), principal_amount: amount(row.principal_amount),
      interest_amount: amount(row.interest_amount), penalty_amount: amount(row.penalty_amount),
    })),
    discountRows: [...discounts].map(([bucket, discount]) => ({ period: bucket, discount_amount: amount(discount) })),
  };
}

export function summarizeCompanyProfitBalances(rows, stagesByCommission = new Map()) {
  const byAccount = new Map();
  for (const row of rows) {
    if (!byAccount.has(row.profit_id)) {
      byAccount.set(row.profit_id, { gross: cents(row.gross_profit_snapshot), eligible: 0, released: 0, forfeited: 0 });
    }
    if (!row.release_stage) continue;

    const totals = byAccount.get(row.profit_id);
    const source = row.source_stage_status ?? stagesByCommission.get(String(row.source_commission_id))
      ?.find((stage) => stage.release_stage === row.release_stage)?.release_status;
    const status = companyProfitStageStatus(row.release_status, row.account_status, source);
    const value = cents(row.release_amount);
    if (status === 'Released') totals.released += value;
    if (isForfeitedRelease(status)) totals.forfeited += value;
    if (row.release_status === 'Pending' && row.seller_group_type === 'in_house' && row.seller_group_status === 'active'
      && !['pending_cancellation', 'deletion_pending'].includes(row.account_status)
      && isCompanyProfitSourcePayable(row.account_status, source)) {
      totals.eligible += value;
    }
  }

  const totals = { gross: 0, eligible: 0, released: 0, remaining: 0, forfeited: 0 };
  for (const account of byAccount.values()) {
    totals.gross += account.gross;
    totals.eligible += account.eligible;
    totals.released += account.released;
    totals.forfeited += account.forfeited;
    totals.remaining += Math.max(account.gross - account.released - account.forfeited, 0);
  }
  return Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, amount(value)]));
}

export async function loadProjectCommissionBalances(connection, projectId, { hasReleases, hasProfit = false }) {
  const [commissions] = await connection.query(
    'SELECT lot_project_commission_id,gross_commission_amount,released_commission_amount FROM lot_project_commissions WHERE lot_project_id=?',
    [projectId],
  );
  const [releases] = hasReleases ? await connection.query(
    `SELECT r.* FROM lot_project_commission_releases r
     JOIN lot_project_commissions c ON c.lot_project_commission_id=r.lot_project_commission_id WHERE c.lot_project_id=?`,
    [projectId],
  ) : [[]];
  const stagesByCommission = new Map();
  const seenStages = new Set();
  const saveStage = (row) => {
    const id = String(row.lot_project_commission_release_id || `${row.lot_project_commission_id}:${row.release_stage}`);
    if (seenStages.has(id)) return;
    seenStages.add(id);
    const key = String(row.lot_project_commission_id);
    if (!stagesByCommission.has(key)) stagesByCommission.set(key, []);
    stagesByCommission.get(key).push(row);
  };
  releases.forEach(saveStage);
  if (await tableExists(connection, 'lot_project_cancelled_sale_archives')) {
    const live = new Set(commissions.map(row => String(row.lot_project_commission_id)));
    const archiveOnly = new Set();
    const [archives] = await connection.query(
      'SELECT commission_snapshot,commission_release_snapshot FROM lot_project_cancelled_sale_archives WHERE lot_project_id=?',
      [projectId],
    );
    for (const archive of archives) {
      for (const commission of jsonRows(archive.commission_snapshot)) {
        const id = String(commission.lot_project_commission_id);
        if (live.has(id)) continue;
        if (archiveOnly.has(id)) continue;
        archiveOnly.add(id);
        commissions.push(commission);
      }
      for (const stage of jsonRows(archive.commission_release_snapshot)) {
        if (archiveOnly.has(String(stage.lot_project_commission_id)) || stage.release_status === 'Released') saveStage(stage);
      }
    }
  }
  const totals = { totalCommission: 0, eligibleCommission: 0, releasedCommission: 0,
    cashAdvanceDeductions: 0, netRemainingCommission: 0, forfeitedCommission: 0, earnedOnCancellation: 0 };
  for (const row of commissions) {
    const summary = reconcileCommission({
      grossCommission: row.gross_commission_amount, fallbackReleased: row.released_commission_amount,
      releases: stagesByCommission.get(String(row.lot_project_commission_id)) || [],
    });
    totals.totalCommission += cents(summary.grossCommission);
    totals.eligibleCommission += cents(summary.eligibleUnreleased);
    totals.releasedCommission += cents(summary.released);
    totals.cashAdvanceDeductions += cents(summary.deductions);
    totals.netRemainingCommission += cents(summary.remaining);
    totals.forfeitedCommission += cents(summary.forfeitedOnCancellation);
    totals.earnedOnCancellation += cents(summary.earnedOnCancellation);
  }
  const [profitRows] = hasProfit ? await connection.query(`
    SELECT p.id AS profit_id, p.source_commission_id, p.gross_profit_snapshot, a.account_status,
      sg.seller_group_type, sg.seller_group_status, pr.release_stage, pr.release_status, pr.release_amount,
      ${hasReleases ? networkProfitSourceStageStatusSql : 'NULL'} AS source_stage_status
    FROM lot_project_network_profit_accounts p
    JOIN lot_project_accounts a ON a.lot_project_account_id = p.lot_project_account_id
    JOIN seller_groups sg ON sg.seller_group_id = p.seller_group_id
    LEFT JOIN lot_project_network_profit_releases pr ON pr.profit_account_id = p.id
    WHERE p.lot_project_id = ?`, [projectId]) : [[]];
  return {
    ...Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, amount(value)])),
    companyProfit: summarizeCompanyProfitBalances(profitRows, stagesByCommission),
  };
}
