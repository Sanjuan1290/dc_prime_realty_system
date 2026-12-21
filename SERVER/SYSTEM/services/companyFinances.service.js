/** Read-only consolidated cash activity from existing source tables + manual entries.
 * In legacy mode salary is read from original payroll; in external mode salary is projected from HR cash events.
 * Each source contributes at most once to this view. Archived buyer receipts are checked against Property Collections.
 */
const fail = (message, code = 'FINANCE_INVALID', statusCode = 400) => Object.assign(new Error(message), {code, statusCode});
export const financeReconciliationThrough = (end, today = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())) => end > today ? today : end;
export const moneyAmount = (value) => {
  if (typeof value !== 'string' && typeof value !== 'number') throw fail('Enter a valid amount.');
  const text = String(value).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw fail('Enter a positive amount with up to 2 decimals.');
  const n = Number(text);
  if (!Number.isFinite(n) || n <= 0 || n > 999999999999.99) throw fail('Enter an amount above zero.');
  return n.toFixed(2);
};
export const dateOnly = (value) => {
  const s = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00.000Z`)) || new Date(`${s}T00:00:00.000Z`).toISOString().slice(0,10) !== s) throw fail('Choose a valid date.');
  return s;
};
export const cents = (value) => Math.round(Number(value || 0) * 100);
const pesos = (value) => Number((value / 100).toFixed(2));
export const validateFinanceEntry = (entry, settings) => {
  const kind = entry.kind;
  if (!['income','expense'].includes(kind)) throw fail('Choose Income or Expense.');
  const amount = moneyAmount(entry.amount);
  const transactionDate = dateOnly(entry.transaction_date);
  if (transactionDate > new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())) throw fail('Future payments cannot be recorded.');
  const categoryId = Number(entry.category_id);
  if (!Number.isSafeInteger(categoryId) || categoryId <= 0) throw fail('Choose a category.');
  const description = String(entry.description || '').trim();
  if (!description || description.length > 240) throw fail('Description is required (maximum 240 characters).');
  const notes = String(entry.notes || '').trim();
  if (notes.length > 1000) throw fail('Notes are too long.');
  return { kind, amount, transactionDate, categoryId, description, notes: notes || null };
};

/** These columns are known from the October 26 TiDB backup.
 * 'Check' collections are excluded: Verified does NOT prove a cheque has cleared.
 * Network company-profit payouts are cash outflows, never extra income.
 */
const SALARY_SQL_LEGACY = `
    SELECT CONCAT('salary:',p.employee_payroll_id), DATE_FORMAT(p.released_date,'%Y-%m-%d'), 'expense',
      p.net_fund_release, CONCAT('Salary: ',COALESCE(p.employee_name_snapshot,'Employee')), 'Salary', 'salary', NULL,
      DATE_FORMAT(p.released_at,'%Y-%m-%d %H:%i:%s')
    FROM employee_payrolls p WHERE p.payroll_status='released' AND p.released_date IS NOT NULL`;
const SALARY_SQL_EXTERNAL = `
    SELECT CONCAT('salary:',e.source_payroll_id), DATE_FORMAT(e.cash_date,'%Y-%m-%d'), e.kind,
      e.amount, CONCAT('Salary payment #',e.source_payroll_id), 'Salary', 'salary', NULL,
      DATE_FORMAT(e.recorded_at,'%Y-%m-%d %H:%i:%s')
    FROM finance_external_salary_entries e
    UNION ALL
    SELECT CONCAT('salary:',i.source_payroll_id,':',i.source_event_version),
      JSON_UNQUOTE(JSON_EXTRACT(i.payload_json,'$.cash_date')),
      IF(i.event_type='salary.cash_reversed.v1','income','expense'),
      CAST(JSON_UNQUOTE(JSON_EXTRACT(i.payload_json,'$.amount')) AS DECIMAL(14,2)),
      JSON_UNQUOTE(JSON_EXTRACT(i.payload_json,'$.display_label')), 'Salary', 'salary', NULL,
      DATE_FORMAT(CONVERT_TZ(STR_TO_DATE(LEFT(JSON_UNQUOTE(JSON_EXTRACT(i.payload_json,'$.recorded_at')),19),'%Y-%m-%dT%H:%i:%s'),'+00:00','+08:00'),'%Y-%m-%d %H:%i:%s')
    FROM finance_external_salary_event_inbox i WHERE i.source_event_version>1`;
/** Old source remains authoritative until reconciliation and an explicit config cutover. */
export const FINANCE_SALARY_SOURCE = process.env.FINANCE_SALARY_SOURCE === 'external' ? 'external' : 'legacy';
export const financeActivitySqlFor = (source) => {
  if (!['legacy','external'].includes(source)) throw new Error('Invalid salary source mode.');
  return FINANCE_ACTIVITY_SQL_TEMPLATE.replace('__SALARY_QUERY__', source === 'external' ? SALARY_SQL_EXTERNAL : SALARY_SQL_LEGACY);
};
export const PROPERTY_COLLECTION = `p.lot_project_payment_status='Verified' AND p.lot_project_payment_method <> 'Check'`;
const RELEASED_COMMISSION = `r.release_status='Released' AND r.actual_release_date IS NOT NULL`;
const ARCHIVED_COMMISSION = `NOT EXISTS (SELECT 1 FROM lot_project_commission_releases live
      WHERE live.lot_project_commission_release_id=a.source_commission_release_id AND live.release_status='Released')`;
const NETWORK_PAYOUT = `n.release_status='Released' AND n.actual_release_date IS NOT NULL`;
const SETTLED_REFUND = `h.reservation_status='cancelled' AND h.refund_amount > 0`;
const PROPERTY_REFUND = `${SETTLED_REFUND} AND h.refund_date IS NOT NULL`;
const UNDATED_REFUND_COUNT = `(SELECT COUNT(*) FROM lot_project_reservation_history h
      WHERE ${SETTLED_REFUND} AND h.refund_date IS NULL
        AND COALESCE(h.cancelled_at,h.created_at) < DATE_ADD(?,INTERVAL 1 DAY)) AS refunds_to_review`;

const FINANCE_ACTIVITY_SQL_TEMPLATE = `
  SELECT * FROM (
    SELECT CONCAT('manual:',t.id) AS reference, DATE_FORMAT(t.transaction_date,'%Y-%m-%d') AS txn_date, t.kind,
      t.amount AS amount, t.description AS title, c.name AS category, 'manual' AS source, t.notes AS notes,
      DATE_FORMAT(COALESCE(t.updated_at,t.created_at),'%Y-%m-%d %H:%i:%s') AS recorded_at
    FROM company_finance_transactions t INNER JOIN company_finance_categories c ON c.id=t.category_id
    WHERE t.status='posted'
    UNION ALL
    SELECT CONCAT('property:',p.lot_project_payment_id), DATE_FORMAT(p.lot_project_payment_date,'%Y-%m-%d'), 'income',
      p.lot_project_payment_amount, CONCAT('Property payment #',p.lot_project_payment_id), 'Property Collections', 'property', NULL,
      DATE_FORMAT(COALESCE(p.lot_project_payment_verified_at,p.lot_project_payment_created_at),'%Y-%m-%d %H:%i:%s')
    FROM lot_project_payments p WHERE ${PROPERTY_COLLECTION}
    UNION ALL
    __SALARY_QUERY__
    UNION ALL
    SELECT CONCAT('commission:',r.lot_project_commission_release_id), DATE_FORMAT(r.actual_release_date,'%Y-%m-%d'), 'expense',
      r.net_release_amount, CONCAT('Commission: ',r.release_stage), 'Commissions', 'commission', NULL,
      DATE_FORMAT(r.release_recorded_at,'%Y-%m-%d %H:%i:%s')
    FROM lot_project_commission_releases r WHERE ${RELEASED_COMMISSION}
    UNION ALL
    SELECT CONCAT('commission:',a.source_commission_release_id), DATE_FORMAT(a.actual_release_date,'%Y-%m-%d'), 'expense',
      a.net_release_amount, CONCAT('Archived commission: ',a.release_stage), 'Commissions', 'commission_archive', NULL, NULL
    FROM lot_project_archived_commission_releases a
    WHERE ${ARCHIVED_COMMISSION}
    UNION ALL
    SELECT CONCAT('network:',n.id), DATE_FORMAT(n.actual_release_date,'%Y-%m-%d'), 'expense',
      n.release_amount, CONCAT('Network payout: ',COALESCE(n.payee_name,'Recipient')), 'Commissions', 'network_payout', NULL,
      DATE_FORMAT(n.release_recorded_at,'%Y-%m-%d %H:%i:%s')
    FROM lot_project_network_profit_releases n WHERE ${NETWORK_PAYOUT}
    UNION ALL
    SELECT CONCAT('refund:',h.lot_project_reservation_history_id), DATE_FORMAT(h.refund_date,'%Y-%m-%d'), 'expense',
      h.refund_amount, CONCAT('Property refund #',h.lot_project_reservation_history_id), 'Refunds', 'refund', NULL, NULL
    FROM lot_project_reservation_history h
    WHERE ${PROPERTY_REFUND}
  ) activity
  WHERE activity.txn_date BETWEEN ? AND ? AND activity.amount > 0
`;

export const FINANCE_ACTIVITY_SQL = financeActivitySqlFor(FINANCE_SALARY_SOURCE);

const financeUnitSources = new Map([
  ['property', {
    record: 'p', id: 'p.lot_project_payment_id',
    from: 'lot_project_payments p',
    eligible: `${PROPERTY_COLLECTION} AND p.lot_project_payment_amount > 0`,
  }],
  ['commission', {
    record: 'c', id: 'r.lot_project_commission_release_id',
    from: `lot_project_commission_releases r
      JOIN lot_project_commissions c ON c.lot_project_commission_id = r.lot_project_commission_id`,
    eligible: `${RELEASED_COMMISSION} AND r.net_release_amount > 0`,
  }],
  ['commission_archive', {
    record: 'a', id: 'a.source_commission_release_id',
    from: 'lot_project_archived_commission_releases a',
    eligible: `${ARCHIVED_COMMISSION} AND a.net_release_amount > 0`,
    unitSnapshot: 'a.unit_id_snapshot',
    projectName: "COALESCE(NULLIF(a.project_name_snapshot,''), project.lot_project_name)",
    projectLocation: "COALESCE(NULLIF(a.project_location_snapshot,''), project.lot_project_location)",
  }],
  ['network_payout', {
    record: 'profit', id: 'n.id',
    from: `lot_project_network_profit_releases n
      JOIN lot_project_network_profit_accounts profit ON profit.id = n.profit_account_id`,
    eligible: `${NETWORK_PAYOUT} AND n.release_amount > 0`,
  }],
  ['refund', {
    record: 'h', id: 'h.lot_project_reservation_history_id',
    from: 'lot_project_reservation_history h', eligible: PROPERTY_REFUND,
    unitSnapshot: 'h.unit_id_snapshot',
  }],
]);

export const loadFinanceTransactionUnit = async (connection, source, id) => {
  const origin = financeUnitSources.get(source);
  if (!origin || !/^[1-9]\d{0,19}$/.test(id) || BigInt(id) > 18446744073709551615n) {
    throw fail('Choose a valid property transaction.');
  }
  const {
    record, unitSnapshot, projectName = 'project.lot_project_name',
    projectLocation = 'project.lot_project_location',
  } = origin;
  const unit = unitSnapshot ? `NULLIF(${unitSnapshot},''), ` : '';
  const [rows] = await connection.execute(`
    SELECT ${projectName} AS project_name, ${projectLocation} AS project_location,
      COALESCE(${unit}listing.lot_project_listing_unit_id, account.unit_id_snapshot) AS unit_id,
      project.lot_project_slug AS project_slug, listing.lot_project_listing_id AS listing_id,
      CAST(account.lot_project_account_id AS CHAR) AS account_id
    FROM ${origin.from}
    LEFT JOIN lot_projects project ON project.lot_project_id = ${record}.lot_project_id
    LEFT JOIN lot_project_listings listing ON listing.lot_project_listing_id = ${record}.lot_project_listing_id
      AND listing.lot_project_id = ${record}.lot_project_id
    LEFT JOIN lot_project_accounts account ON account.lot_project_account_id = ${record}.lot_project_account_id
      AND account.lot_project_id = ${record}.lot_project_id
      AND account.lot_project_listing_id = ${record}.lot_project_listing_id
    WHERE ${origin.id} = CAST(? AS UNSIGNED) AND ${origin.eligible}
  `, [id]);
  if (!rows.length) throw fail('The source record is no longer available in Company Finances.', 'FINANCE_SOURCE_NOT_FOUND', 404);
  return rows[0];
};

export const computeCashSummary = ({openingBalance, startDate, from, to, activities, includeProperty = true}) => {
  const start = dateOnly(startDate), end = dateOnly(to), requestedFrom = dateOnly(from);
  if (end < requestedFrom) throw fail('From date cannot be after To date.');
  const activity = activities.filter(row => String(row.txn_date).slice(0,10)>=start && String(row.txn_date).slice(0,10)<=end && (includeProperty || row.source!=='property'));
  const visibleFrom = requestedFrom > start ? requestedFrom : start;
  const net = rows => rows.reduce((sum,r)=>sum+(r.kind==='income'?cents(r.amount):-cents(r.amount)),0);
  const visible = activity.filter(r => String(r.txn_date).slice(0,10)>=visibleFrom);
  const totalIn = visible.filter(r=>r.kind==='income').reduce((s,r)=>s+cents(r.amount),0);
  const totalOut = visible.filter(r=>r.kind==='expense').reduce((s,r)=>s+cents(r.amount),0);
  const openingForRange = cents(openingBalance) + net(activity.filter(r=>String(r.txn_date).slice(0,10)<visibleFrom));
  const ending = cents(openingBalance) + net(activity);
  return {
    from: visibleFrom, to:end, opening_for_range:pesos(openingForRange),
    money_in:pesos(totalIn),money_out:pesos(totalOut),available_balance:pesos(ending),
    transactions:visible.sort((a,b)=>String(b.recorded_at || `${b.txn_date} 00:00:00`).localeCompare(String(a.recorded_at || `${a.txn_date} 00:00:00`)) || String(b.reference).localeCompare(String(a.reference)))
  };
};

/** Report totals are constrained by the ledger start, but reconciliation diagnostics must
 * inspect the ENTIRE requested date range or an October 25 collection can disappear
 * behind an October 26 setup date with no explanation. */
export const summarizeSourceExclusions = ({rows, start, from, to, includeProperty}) => {
  const inRange=rows.filter(row=>row.txn_date>=from&&row.txn_date<=to);
  const before=inRange.filter(row=>row.txn_date<start);
  const excludedProperty=inRange.filter(row=>row.source==='property'&&!includeProperty&&row.txn_date>=start);
  const total=(items)=>pesos(items.reduce((sum,row)=>sum+cents(row.amount),0));
  return {
    before_start: {
      count:before.length,
      money_in:total(before.filter(row=>row.kind==='income')),
      money_out:total(before.filter(row=>row.kind==='expense')),
      property_collections:total(before.filter(row=>row.source==='property')),
      salary_paid:pesos(before.filter(row=>row.source==='salary').reduce((sum,row)=>sum+(row.kind==='income'?-1:1)*cents(row.amount),0)),
      commissions_paid:total(before.filter(row=>['commission','commission_archive','network_payout'].includes(row.source))),
    },
    property_excluded_by_setting:total(excludedProperty),
    property_excluded_count:excludedProperty.length,
  };
};

export const summarizeCashSources = ({transactions}) => {
  const total=(filter)=>pesos(transactions.filter(filter).reduce((sum,row)=>sum+cents(row.amount),0));
  return {
    property_collections: total(r=>r.source==='property'),
    other_income: total(r=>r.kind==='income'&&!['property','salary'].includes(r.source)),
    salary_paid: pesos(transactions.filter(r=>r.source==='salary').reduce((sum,row)=>sum+(row.kind==='income'?-1:1)*cents(row.amount),0)),
    salary_reversals: total(r=>r.source==='salary'&&r.kind==='income'),
    commissions_paid: total(r=>r.source==='commission'||r.source==='commission_archive'),
    network_payouts: total(r=>r.source==='network_payout'),
    refunds_paid: total(r=>r.source==='refund'),
    other_expenses: total(r=>r.kind==='expense'&&!['salary','commission','commission_archive','network_payout','refund'].includes(r.source)),
  };
};

/** One hundred entries per page. Totals always use every transaction, never just the page. */
export const FINANCE_PAGE_SIZE = 100;
export const pageFinanceTransactions = (transactions, page = 1) => {
  const requested = Number(page);
  if (!Number.isSafeInteger(requested) || requested < 1 || requested > 1_000_000) {
    throw fail('Choose a valid transactions page.');
  }
  const total = transactions.length;
  const pages = Math.max(1, Math.ceil(total / FINANCE_PAGE_SIZE));
  const current = Math.min(requested, pages);
  const offset = (current - 1) * FINANCE_PAGE_SIZE;
  return {
    transactions: transactions.slice(offset, offset + FINANCE_PAGE_SIZE),
    total_records: total,
    page: current,
    page_size: FINANCE_PAGE_SIZE,
    total_pages: pages,
    range_start: total ? offset + 1 : 0,
    range_end: Math.min(total, offset + FINANCE_PAGE_SIZE),
  };
};

/** Export every matching record, not only the currently displayed 100. */
export const buildFinanceCsv = (transactions) => {
  const cell = (value, numeric = false) => {
    const original = String(value ?? '');
    // Prevent Excel/LibreOffice formula interpretation of user-supplied names.
    const safe = !numeric && /^[\s\uFEFF]*[=+@\-]/.test(original) ? `'${original}` : original;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  const lines = [[ 'Name', 'Type', 'Category', 'Entry', 'Date & Time', 'Amount (PHP)', 'Reference' ].map(cell).join(',')];
  for (const tx of transactions) {
    const amount = (tx.kind === 'income' ? 1 : -1) * cents(tx.amount) / 100;
    lines.push([
      tx.title, tx.kind === 'income' ? 'Income' : 'Expense', tx.category,
      tx.source === 'manual' ? 'Manual' : 'Automatic', tx.recorded_at || `${tx.txn_date} (time unavailable)`,
      amount.toFixed(2), tx.reference,
    ].map((value,index)=>cell(value,index===5)).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
};

const archivePayments = (snapshot) => {
  try {
    const payments = typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot;
    return Array.isArray(payments) ? payments : [];
  } catch {
    return [];
  }
};

const archiveReceiptReviewLimit = 100;
const validPaymentId = (id) => /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= 18446744073709551615n;

async function loadArchiveReceiptReview(connection, activity, end) {
  const [archives] = await connection.query(`
    SELECT CAST(a.lot_project_cancelled_sale_archive_id AS CHAR) AS archive_id,
      a.unit_id_snapshot AS unit_id, account.account_reference, a.cash_collected_at_cancellation,
      DATE_FORMAT(a.archived_at,'%Y-%m-%d') AS archive_date, a.payment_snapshot
    FROM lot_project_cancelled_sale_archives a
    LEFT JOIN lot_project_accounts account ON account.lot_project_account_id = a.lot_project_account_id
      AND account.lot_project_id = a.lot_project_id
    WHERE a.payment_snapshot IS NOT NULL OR a.cash_collected_at_cancellation > 0
    ORDER BY a.archived_at DESC, a.lot_project_cancelled_sale_archive_id DESC
  `);
  const included = new Map(activity
    .filter((row) => row.source === 'property')
    .map((row) => [row.reference, row]));
  const candidates = [];
  for (const archive of archives) {
    const { archive_id, unit_id, account_reference, archive_date } = archive;
    const context = { archive_id, unit_id, account_reference };
    const payments = archivePayments(archive.payment_snapshot);
    if (!payments.length && archive_date <= end && Number(archive.cash_collected_at_cancellation) > 0) {
      candidates.push({ ...context, reason: 'missing_snapshot' });
    }
    for (const payment of payments) {
      if (payment?.lot_project_payment_status !== 'Verified'
        || Number(payment.lot_project_payment_amount) <= 0) continue;
      const savedDate = String(payment.lot_project_payment_date ?? '').slice(0, 10);
      const receiptDate = /^\d{4}-\d{2}-\d{2}$/.test(savedDate) ? savedDate : null;
      if ((receiptDate || archive_date) > end) continue;
      const id = String(payment.lot_project_payment_id ?? '');
      const paymentId = validPaymentId(id) ? id : null;
      const amount = Number(payment.lot_project_payment_amount);
      const current = included.get(`property:${paymentId}`);
      if (current && current.txn_date === receiptDate && cents(current.amount) === cents(amount)) continue;
      candidates.push({
        ...context, payment_id: paymentId, receipt_date: receiptDate,
        amount: Number.isFinite(amount) ? amount : null,
        reason: current ? 'mismatched_receipt' : 'missing_receipt',
      });
    }
  }

  // A retained void is an intentional exclusion. Verified checks are covered by
  // the existing clearing warning when their live record falls within the cutoff.
  const ids = [...new Set(candidates.map(({ payment_id }) => payment_id).filter(Boolean))];
  const excludedIds = new Set();
  for (let offset = 0; offset < ids.length; offset += 500) {
    const [excluded] = await connection.query(`
      SELECT CAST(lot_project_payment_id AS CHAR) AS payment_id
      FROM lot_project_payments
      WHERE lot_project_payment_id IN (?)
        AND (lot_project_payment_status = 'Cancelled'
          OR (lot_project_payment_status = 'Verified' AND lot_project_payment_method = 'Check'
            AND lot_project_payment_date <= ?))
    `, [ids.slice(offset, offset + 500), end]);
    for (const row of excluded) excludedIds.add(row.payment_id);
  }
  const unresolved = candidates.filter((row) => !excludedIds.has(row.payment_id));
  return { count: unresolved.length, records: unresolved.slice(0, archiveReceiptReviewLimit) };
}

/** Always use a zero ledger baseline. Existing company_finance_settings cutovers are
 * deliberately ignored; opening-balance corrections cannot affect this view.
 * Use actual source payments and manual transactions exactly once. */
export const loadFinanceSummary = async (connection, {from,to,page=1,allTransactions=false}) => {
  const end=dateOnly(to), requestedFrom=dateOnly(from || `${end.slice(0,7)}-01`);
  if(requestedFrom>end) throw fail('From date cannot be after To date.');
  // Include ALL historical movements through end date for an honest zero-based
  // company-wide balance, while Money In/Out remain scoped to selected dates.
  const baseline='1000-01-01';
  const [rows]=await connection.query(FINANCE_ACTIVITY_SQL,[baseline,end]);
  const summary=computeCashSummary({openingBalance:0,startDate:baseline,from:requestedFrom,to:end,activities:rows,includeProperty:true});
  const sources=summarizeCashSources({transactions:summary.transactions});
  const archivedReceiptReview = await loadArchiveReceiptReview(connection, rows, end);
  const checksSql = FINANCE_SALARY_SOURCE === 'external' ? `SELECT
    (SELECT COUNT(*) FROM lot_project_payments WHERE lot_project_payment_method='Check' AND lot_project_payment_status='Verified' AND lot_project_payment_date <= ?) AS unconfirmed_checks,
    ${UNDATED_REFUND_COUNT}`
  : `SELECT
    (SELECT COUNT(*) FROM lot_project_payments WHERE lot_project_payment_method='Check' AND lot_project_payment_status='Verified' AND lot_project_payment_date <= ?) AS unconfirmed_checks,
    (SELECT COUNT(*) FROM employee_cash_advances WHERE cash_advance_status IN ('active','paid') AND request_date <= ?) AS cash_advances_to_review,
    ${UNDATED_REFUND_COUNT}`;
  const [checks]=await connection.query(checksSql,FINANCE_SALARY_SOURCE === 'external' ? [end,end] : [end,end,end]);
  const check=checks[0]||{};
  const warnings=[];
  if (archivedReceiptReview.count) warnings.push('Archived receipts need reconciliation with Property Collections.');
  if(Number(check.unconfirmed_checks)>0)warnings.push('Verified checks are excluded because clearing is not recorded.');
  if (FINANCE_SALARY_SOURCE === 'legacy' && Number(check.cash_advances_to_review)>0) warnings.push('Employee cash advances require payment-date reconciliation.');
  let hrSync = null;
  if (FINANCE_SALARY_SOURCE === 'external') {
    const [sync] = await connection.query('SELECT reconciled_through_date,reconciled_at,cash_advances_to_review FROM finance_hr_sync_state WHERE id=1');
    hrSync = sync[0] || null;
    const through = String(hrSync?.reconciled_through_date || '').slice(0,10);
    if (!through || through < financeReconciliationThrough(end)) warnings.push('HR salary transfer is not reconciled through this report date. Salary expenses may be incomplete.');
    if (hrSync?.cash_advances_to_review == null) warnings.push('HR cash-advance status is unavailable; manual reconciliation required.');
    else if (Number(hrSync.cash_advances_to_review)>0) warnings.push('Employee cash advances require payment-date reconciliation.');
  }
  if(Number(check.refunds_to_review)>0)warnings.push('Some finalized refunds have no payment date and are excluded from Money Out.');
  const pagination=pageFinanceTransactions(summary.transactions,page);
  return {configured:true,opening_balance:0,includes_property_collections:true,sources,...summary,
    ...pagination,transactions:allTransactions?summary.transactions:pagination.transactions,
    warnings,archived_receipt_review:archivedReceiptReview,hr_salary_sync:hrSync,balance_verified:warnings.length===0};
};

