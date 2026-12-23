import { getComputedSoaTerms, getLatestActiveScheduleGenerationPredicate, getListingPenaltySnapshots, plainDate, tableExists } from '../_shared/lotProject.shared.js';
import { reconcileCommission } from '../../../services/commissionReconciliation.service.js';

const cents = (value) => Math.round(Number(value || 0) * 100);
const amount = (value) => value / 100;
const day = (value) => plainDate(value, null);
const jsonRows = (value) => (typeof value === 'string' ? JSON.parse(value) : value) || [];

export const loadProjectAccountReportLedger = async (connection, projectId, today) => {
  const hasContractDates = await tableExists(connection, 'lot_project_reservation_demographics');
  const [accounts] = await connection.query(
    `SELECT cp.*, a.lot_project_account_id AS account_id, a.account_reference, a.account_status,
       a.reservation_date, a.cancellation_date, a.closed_at, a.buyer_name_snapshot, a.unit_id_snapshot,
       a.cash_collected_at_cancellation,
       l.current_account_id, l.lot_project_listing_sold_substatus,
       l.lot_project_listing_reservation_fee, l.lot_project_listing_lmf_amount,
       COALESCE(NULLIF(h.tcp_snapshot,0), cp.soa_selected_tcp, l.lot_project_listing_tcp) AS lot_project_listing_tcp,
       ${hasContractDates ? 'd.contract_date' : 'NULL'} AS contract_date,
       h.cancelled_at, h.reserved_at, h.refund_date, h.refund_amount
     FROM lot_project_accounts a
     JOIN lot_project_listings l ON l.lot_project_listing_id=a.lot_project_listing_id AND l.lot_project_id=a.lot_project_id
     JOIN lot_project_client_profiles cp ON cp.lot_project_client_profile_id=a.lot_project_client_profile_id
     LEFT JOIN lot_project_reservation_history h ON h.lot_project_reservation_history_id=a.lot_project_reservation_history_id
     ${hasContractDates ? 'LEFT JOIN lot_project_reservation_demographics d ON d.reservation_history_id=h.lot_project_reservation_history_id' : ''}
     WHERE a.lot_project_id=?`, [projectId],
  );
  const [payments] = await connection.query(
    `SELECT COALESCE(p.lot_project_account_id,a.lot_project_account_id) AS account_id,
       p.lot_project_payment_date AS paid_on, COUNT(*) AS payment_count,
       SUM(p.lot_project_payment_amount) AS cash,
       SUM(CASE WHEN p.lot_project_payment_type IN ('downpayment', 'down_payment') THEN p.lot_project_payment_amount ELSE 0 END) AS downpayment
     FROM lot_project_payments p
     LEFT JOIN lot_project_accounts a ON p.lot_project_account_id IS NULL
       AND a.lot_project_client_profile_id=p.lot_project_client_profile_id AND a.lot_project_id=p.lot_project_id
     WHERE p.lot_project_id=? AND p.lot_project_payment_status='Verified' AND p.lot_project_payment_date<=?
     GROUP BY COALESCE(p.lot_project_account_id,a.lot_project_account_id),p.lot_project_payment_date
     ORDER BY p.lot_project_payment_date`, [projectId, today],
  );
  if (payments.length && await tableExists(connection, 'lot_project_payment_allocations')) {
    const [schedules] = await connection.query(
      `SELECT s.*, a.lot_project_account_id AS report_account_id
       FROM lot_project_payment_schedules s
       JOIN lot_project_accounts a ON a.lot_project_client_profile_id = s.lot_project_client_profile_id
         AND a.lot_project_id = s.lot_project_id AND a.lot_project_listing_id = s.lot_project_listing_id
         AND (s.lot_project_account_id IS NULL OR a.lot_project_account_id = s.lot_project_account_id)
       WHERE s.lot_project_id = ?
         AND (a.account_status IN ('cancelled', 'deletion_pending') OR (${getLatestActiveScheduleGenerationPredicate('s')}))
         AND EXISTS (SELECT 1 FROM lot_project_payment_allocations allocation
           WHERE allocation.lot_project_payment_schedule_id = s.lot_project_payment_schedule_id)`,
      [projectId]
    );
    const byAccount = new Map(accounts.map(account => [String(account.account_id), account]));
    const bySchedule = new Map(schedules.map(row => [
      Number(row.lot_project_payment_schedule_id), byAccount.get(String(row.report_account_id)),
    ]));
    const byDay = new Map(payments.map(row => [`${row.account_id}:${day(row.paid_on)}`, row]));
    const remainingInterest = new Map(schedules.map(row => [row.lot_project_payment_schedule_id, cents(row.interest_amount)]));
    await getListingPenaltySnapshots(connection, projectId, null, {}, schedules, today, {
      clientProfilesBySchedule: bySchedule,
      onPaymentAllocation: (schedule, allocation, penalty) => {
        const row = byDay.get(`${schedule.report_account_id}:${day(allocation.payment_date)}`);
        if (!row) return;
        const scheduleId = schedule.lot_project_payment_schedule_id;
        const paidPenalty = cents(penalty);
        const interest = Math.min(remainingInterest.get(scheduleId), Math.max(cents(allocation.applied_amount) - paidPenalty, 0));
        remainingInterest.set(scheduleId, remainingInterest.get(scheduleId) - interest);
        row.penalty = amount(cents(row.penalty) + paidPenalty);
        row.interest = amount(cents(row.interest) + interest);
        if (['downpayment', 'down_payment'].includes(allocation.lot_project_payment_type)) {
          row.downpayment = amount(Math.max(cents(row.downpayment) - paidPenalty - interest, 0));
        }
      },
    });
  }
  return { accounts, payments };
};

export function buildAccountReportLedger(accounts, payments, { from, to, groupBy }, cutoffs, today) {
  const history = new Map();
  const period = new Map();
  const groupedPayments = new Map();
  for (const row of payments) {
    const key = String(row.account_id);
    if (!groupedPayments.has(key)) groupedPayments.set(key, []);
    groupedPayments.get(key).push(row);
    const date = day(row.paid_on);
    if (!date || date < from || date > to) continue;
    const bucket = groupBy === 'month' ? date.slice(0, 7) : date;
    const entry = period.get(bucket) || { period: bucket, collected_amount: 0, principal_amount: 0, interest_amount: 0, penalty_amount: 0, collection_count: 0 };
    entry.collected_amount += cents(row.cash);
    entry.interest_amount += cents(row.interest);
    entry.penalty_amount += cents(row.penalty);
    entry.principal_amount += Math.max(cents(row.cash) - cents(row.interest) - cents(row.penalty), 0);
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
    const availableDiscount = cents(terms.downpaymentDiscountTotal);
    const dpCashTarget = cents(terms.downpaymentTotal);
    const earned = (dp) => dpCashTarget > 0 ? Math.min(availableDiscount, Math.round(availableDiscount * dp / dpCashTarget)) : availableDiscount;
    const waiver = cents(account.soa_lmf_waived_amount);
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
      event.cash += Math.max(cents(row.cash) - cents(row.penalty) - cents(row.interest), 0);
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
      const discount = earned(downpayment);
      if (date >= from && date <= to && discount !== priorDiscount) {
        const bucket = groupBy === 'month' ? date.slice(0, 7) : date;
        discounts.set(bucket, (discounts.get(bucket) || 0) + discount - priorDiscount);
      }
      const outstanding = Math.max(tcp - cash - waived - discount, 0);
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
    const historicalCash = cancelled ? cents(account.cash_collected_at_cancellation)
      : accountPayments.reduce((total, row) => total + cents(row.cash), 0);
    const historicalDiscount = cancelled ? earned(accountPayments.reduce((total, payment) =>
      day(payment.paid_on) <= cancelled ? total + cents(payment.downpayment) : total, 0)) : priorDiscount;
    const principal = cancelled ? Math.max(historicalCash - accountPayments.reduce((total, row) =>
      day(row.paid_on) <= cancelled ? total + cents(row.penalty) + cents(row.interest) : total, 0), 0) : cash;
    history.set(key, { cash: amount(historicalCash), principal: amount(principal), discount: amount(historicalDiscount),
      balance: amount(Math.max(tcp - principal - waived - historicalDiscount, 0)),
      progress: tcp > 0 ? Math.min(100, (principal + historicalDiscount) * 100 / tcp) : 0 });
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

export async function loadProjectCommissionBalances(connection, projectId, { hasReleases }) {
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
  const saveStage = (row) => {
    const key = String(row.lot_project_commission_id);
    if (!stagesByCommission.has(key)) stagesByCommission.set(key, []);
    stagesByCommission.get(key).push(row);
  };
  releases.forEach(saveStage);
  if (await tableExists(connection, 'lot_project_cancelled_sale_archives')) {
    const live = new Set(commissions.map(row => String(row.lot_project_commission_id)));
    const [archives] = await connection.query(
      'SELECT commission_snapshot,commission_release_snapshot FROM lot_project_cancelled_sale_archives WHERE lot_project_id=?',
      [projectId],
    );
    for (const archive of archives) {
      const missing = new Set();
      for (const commission of jsonRows(archive.commission_snapshot)) {
        const id = String(commission.lot_project_commission_id);
        if (live.has(id)) continue;
        live.add(id);
        missing.add(id);
        commissions.push(commission);
      }
      for (const stage of jsonRows(archive.commission_release_snapshot)) {
        if (missing.has(String(stage.lot_project_commission_id))) saveStage(stage);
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
  return Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, amount(value)]));
}
