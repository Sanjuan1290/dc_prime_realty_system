import { columnExists, tableExists } from '../_shared/lotProject.shared.js';
import { PROPERTY_COLLECTION } from '../../../services/companyFinances.service.js';

const ageLabels = ['Under 18', '18–24', '25–34', '35–44', '45–54', '55–64', '65+', 'Unknown'];
const ageLimits = [18, 25, 35, 45, 55, 65, Infinity];
const levels = ['country', 'region', 'province', 'city'];
const toCents = value => Math.round((Number(value || 0) + Number.EPSILON) * 100);
const money = value => value / 100;
const cleanMode = value => ['cash', 'installment'].includes(String(value).toLowerCase()) ? value.toLowerCase() : 'unclassified';
const metrics = () => ({ transactions: 0, units: 0, cancelledUnits: 0, area: 0, gross: 0, net: 0, discount: 0, lmf: 0, tcp: 0, collected: 0, cash: 0, installment: 0, unverifiedPricing: 0 });
const modeMetrics = () => ({ ...metrics(), activeUnits: 0, pendingCancellationUnits: 0, fullyPaidUnits: 0, cancelledTransactions: 0 });
const add = (total, transaction) => {
  total.transactions++;
  total.units += transaction.units;
  total.area += transaction.area;
  for (const field of ['gross', 'net', 'discount', 'lmf', 'tcp', 'collected', 'unverifiedPricing']) total[field] += transaction[field];
  if (transaction.mode === 'cash' || transaction.mode === 'installment') total[transaction.mode] += transaction.net;
};
const serialize = row => ({
  transactions: row.transactions, units: row.units, cancelledUnits: row.cancelledUnits, area: Math.round(row.area * 100) / 100,
  gross: money(row.gross), discount: money(row.discount), net: money(row.net), tcp: money(row.tcp),
  lmf: money(row.lmf), collected: money(row.collected), cashSales: money(row.cash), installmentSales: money(row.installment),
  unverifiedPricing: row.unverifiedPricing,
  average: row.transactions ? money(Math.round(row.net / row.transactions)) : 0,
});
const getBucket = (map, key) => {
  if (!map.has(key)) map.set(key, metrics());
  return map.get(key);
};
const asJson = value => typeof value === 'string' ? JSON.parse(value) : value;
const percent = (part, total) => total ? Math.round(part / total * 1000) / 10 : 0;
const activityKey = row => row.account_id == null ? `history:${row.reservation_id}` : String(row.account_id);
const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const periodKeys = date => {
  const year = date.slice(0, 4);
  return { day: date, month: date.slice(0, 7), quarter: `${year} Q${Math.ceil(Number(date.slice(5, 7)) / 3)}`, year };
};

export function aggregateSalesAnalytics(rows, attribution = [], { from, to, sellerIdentities = new Map() } = {}) {
  const total = metrics();
  const modes = { cash: modeMetrics(), installment: modeMetrics(), unclassified: modeMetrics() };
  const ageCounts = new Array(ageLabels.length).fill(0);
  const locations = Object.fromEntries(levels.map(level => [level, new Map()]));
  const periods = { day: new Map(), month: new Map(), quarter: new Map(), year: new Map() };
  if (from && to) {
    const date = new Date(`${from.slice(0, 7)}-01T00:00:00Z`);
    const end = new Date(`${to.slice(0, 7)}-01T00:00:00Z`);
    while (date <= end) {
      const month = date.toISOString().slice(0, 7);
      const keys = periodKeys(`${month}-01`);
      for (const grain of ['month', 'quarter', 'year']) getBucket(periods[grain], keys[grain]);
      date.setUTCMonth(date.getUTCMonth() + 1);
    }
  }
  const projects = new Map();
  const networks = new Map();
  const projectNames = new Map();
  const sellers = new Map();
  const directSeller = new Map();
  const transactions = new Map();
  const attributed = new Map();
  let demographicsCount = 0;
  let unverifiedAttribution = 0;
  const addSellerActivity = (bucket, transaction) => {
    if (transaction.cancelled) {
      bucket.transactions++;
      bucket.cancelledUnits += transaction.units;
    } else {
      add(bucket, transaction);
    }
  };
  const recordSeller = (id, basis, transaction) => {
    if (!sellers.has(id)) sellers.set(id, { direct: metrics(), team: metrics(), projects: new Map() });
    const row = sellers.get(id);
    addSellerActivity(row[basis], transaction);
    if (!row.projects.has(transaction.projectId)) row.projects.set(transaction.projectId, { direct: metrics(), team: metrics() });
    addSellerActivity(row.projects.get(transaction.projectId)[basis], transaction);
  };

  for (const row of rows) {
    const account = activityKey(row);
    if (transactions.has(account)) continue;
    const members = asJson(row.members);
    const net = toCents(row.net_value);
    const discount = toCents(row.sale_discount);
    const lmf = toCents(row.lmf);
    const transaction = {
      mode: cleanMode(row.pricing_mode), units: members?.length || 1, projectId: row.project_id,
      area: members?.length ? members.reduce((sum, member) => sum + Number(member.area || 0), 0) : Number(row.area || 0),
      net, discount, lmf,
      gross: row.base_value == null ? (row.net_value == null || row.sale_discount == null ? 0 : net + discount) : toCents(row.base_value),
      tcp: row.tcp_value == null ? (row.net_value == null || row.lmf == null ? 0 : net + lmf) : toCents(row.tcp_value),
      collected: toCents(row.collected),
      cancelled: row.account_status === 'cancelled',
      unverifiedPricing: Number(row.net_value == null || (row.base_value == null && row.sale_discount == null) || row.lmf == null),
    };
    transactions.set(account, transaction);
    const project = getBucket(projects, row.project_id);
    projectNames.set(row.project_id, row.project_name);
    const mode = modes[transaction.mode];
    const origin = Number(row.seller_id);
    if (transaction.cancelled) {
      mode.cancelledTransactions++;
      mode.cancelledUnits += transaction.units;
    } else if (!row.activity_only) {
      add(total, transaction);
      add(mode, transaction);
      if (row.account_status === 'pending_cancellation') mode.pendingCancellationUnits += transaction.units;
      else if (row.account_status === 'closed_fully_paid' || Number(row.current_listing_fully_paid) === 1) mode.fullyPaidUnits += transaction.units;
      else mode.activeUnits += transaction.units;
      for (const [grain, key] of Object.entries(periodKeys(row.contract_date))) add(getBucket(periods[grain], key), transaction);
      add(project, transaction);
      const identity = sellerIdentities.get(origin);
      const networkId = Number(identity?.groupId) || 0;
      if (!networks.has(networkId)) networks.set(networkId, {
        id: networkId, label: identity?.group || 'Unassigned network', net: 0, transactions: 0,
      });
      const network = networks.get(networkId);
      network.net += transaction.net;
      network.transactions++;
    }

    demographicsCount++;
    const ageBucket = row.age == null || row.age < 0 ? -1 : ageLimits.findIndex(upper => Number(row.age) < upper);
    ageCounts[ageBucket < 0 ? ageLabels.length - 1 : ageBucket]++;
    const place = asJson(row.present_location) || {};
    for (const level of levels) {
      const name = place[`${level}Name`] || (level === 'province' && place.cityCode ? 'No province' : 'Unclassified');
      const context = level === 'city' && place.cityName ? place.provinceName || place.regionName || place.countryName : level === 'province' && place.provinceName ? place.countryName : '';
      const key = name === 'Unclassified' ? 'unclassified'
        : place[`${level}Code`] || [place.countryCode, context, name].filter(Boolean).join('|').toLowerCase();
      const bucket = locations[level].get(key) || { label: [name, context].filter(Boolean).join(', '), count: 0 };
      bucket.count++;
      locations[level].set(key, bucket);
    }
    if (origin) {
      recordSeller(origin, 'direct', transaction);
      directSeller.set(account, origin);
    }
    if (!origin || row.unverified_team) unverifiedAttribution++;
  }

  for (const row of attribution) {
    const account = activityKey(row);
    const seller = Number(row.seller_id);
    if (!seller || !transactions.has(account) || directSeller.get(account) === seller) continue;
    if (!attributed.has(account)) attributed.set(account, new Set());
    if (attributed.get(account).has(seller)) continue;
    attributed.get(account).add(seller);
    recordSeller(seller, 'team', transactions.get(account));
  }

  return {
    total: serialize(total),
    demographicsCount,
    unverifiedAttribution,
    modes: Object.fromEntries(Object.entries(modes).map(([mode, value]) => [mode, {
      ...serialize(value), share: percent(value.net, total.net), activeUnits: value.activeUnits,
      pendingCancellationUnits: value.pendingCancellationUnits, fullyPaidUnits: value.fullyPaidUnits,
      cancelledTransactions: value.cancelledTransactions,
    }])),
    ages: ageLabels.map((label, index) => ({ label, count: ageCounts[index], share: percent(ageCounts[index], demographicsCount) })),
    locations: Object.fromEntries(levels.map(level => [level, [...locations[level].values()]
      .map(row => ({ ...row, share: percent(row.count, demographicsCount) })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))])),
    periods: Object.fromEntries(Object.entries(periods).map(([grain, values]) => [grain, [...values.entries()]
      .sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => ({
        key, label: grain === 'month' ? `${key.slice(0, 4)}-${monthNames[Number(key.slice(5)) - 1]}` : key,
        ...serialize(value),
      }))])),
    projects: [...projects].map(([id, row]) => ({ id, label: projectNames.get(id), ...serialize(row) })).sort((a, b) => b.net - a.net),
    networks: [...networks.values()].sort((a, b) => b.net - a.net || a.label.localeCompare(b.label))
      .map(row => ({ ...row, net: money(row.net) })),
    sellers: [...sellers].map(([id, row]) => ({
      id, direct: serialize(row.direct), team: serialize(row.team),
      projects: Object.fromEntries([...row.projects].map(([projectId, project]) => [
        projectId, { direct: serialize(project.direct), team: serialize(project.team) },
      ])),
    })),
  };
}

export function aggregatePaymentReceipts(rows, months) {
  const periods = { month: new Map(months.map(key => [key, []])), day: new Map(), dayOfMonth: new Map() };
  for (const { payment_date: date, amount } of rows) {
    const keys = { month: date.slice(0, 7), day: date, dayOfMonth: date.slice(8, 10) };
    const cents = toCents(amount);
    for (const [grain, buckets] of Object.entries(periods)) {
      const key = keys[grain];
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(cents);
    }
  }
  return Object.fromEntries(Object.entries(periods).map(([grain, buckets]) => [grain, [...buckets.entries()]
    .sort(([left], [right]) => left.localeCompare(right)).map(([key, amounts]) => {
      amounts.sort((left, right) => left - right);
      const paymentCount = amounts.length;
      const lowerMiddle = amounts[Math.floor((paymentCount - 1) / 2)];
      const upperMiddle = amounts[Math.floor(paymentCount / 2)];
      return {
        key, paymentCount,
        totalReceived: money(amounts.reduce((sum, amount) => sum + amount, 0)),
        typicalPayment: paymentCount ? money(Math.round((lowerMiddle + upperMiddle) / 2)) : null,
      };
    })]));
}

export const reservationHistoryDateSql = hasSnapshot => hasSnapshot
  ? 'COALESCE(d.contract_date, DATE(h.reserved_at))' : 'DATE(h.reserved_at)';

export async function loadSalesAnalytics(connection, { projectIds, from, to }) {
  if (projectIds?.length === 0) {
    const report = aggregateSalesAnalytics([], [], { from, to });
    report.paymentReceipts = aggregatePaymentReceipts([], report.periods.month.map(row => row.key));
    return report;
  }
  const historySnapshots = await tableExists(connection, 'lot_project_reservation_demographics');
  const sellerSnapshots = historySnapshots && await columnExists(connection, 'lot_project_reservation_demographics', 'seller_attribution');
  const packages = await tableExists(connection, 'lot_project_combination_accounts');
  const historicalDate = reservationHistoryDateSql(historySnapshots);
  const date = `COALESCE(${historicalDate}, DATE(a.reservation_date))`;
  const age = `CASE WHEN p.buyer_birth_date <= ${date} THEN TIMESTAMPDIFF(YEAR, p.buyer_birth_date, ${date}) END`;
  const savedPricing = `(h.net_selling_price_snapshot > 0 OR
    (h.base_selling_price_snapshot > 0 AND h.base_selling_price_snapshot = h.sale_discount_amount_snapshot))`;
  const savedLmf = `CASE WHEN ${savedPricing} THEN h.lmf_amount_snapshot ELSE p.soa_selected_lmf_amount END`;
  const [rows] = await connection.query(
    `SELECT a.lot_project_account_id AS account_id, a.account_status,
       (l.current_account_id = a.lot_project_account_id AND l.lot_project_listing_status = 'sold'
         AND l.lot_project_listing_sold_substatus = 'fully_paid') AS current_listing_fully_paid,
       a.lot_project_id AS project_id, project.lot_project_name AS project_name,
       DATE_FORMAT(${date}, '%Y-%m-%d') AS contract_date,
       ${historySnapshots ? `CASE WHEN d.reservation_history_id IS NULL THEN ${age} ELSE d.buyer_age END` : age} AS age,
       ${historySnapshots ? 'd.present_location' : 'NULL'} AS present_location,
       ${sellerSnapshots ? 'd.seller_attribution' : 'NULL'} AS seller_attribution,
       ${packages ? 'link.reservation_snapshot' : 'NULL'} AS package_reservation,
       COALESCE(h.pricing_mode_snapshot, p.soa_mode_of_payment) AS pricing_mode,
       COALESCE(NULLIF(h.base_selling_price_snapshot, 0), p.soa_selected_base_selling_price) AS base_value,
       CASE WHEN ${savedPricing} THEN h.net_selling_price_snapshot
         ELSE COALESCE(p.soa_selected_net_selling_price,
           GREATEST(COALESCE(NULLIF(h.tcp_snapshot, 0), p.soa_selected_tcp) - (${savedLmf}), 0)) END AS net_value,
       CASE WHEN ${savedPricing} THEN h.sale_discount_amount_snapshot ELSE p.soa_sale_discount_amount END AS sale_discount,
       ${savedLmf} AS lmf,
       COALESCE(NULLIF(h.tcp_snapshot, 0), p.soa_selected_tcp) AS tcp_value,
       l.lot_project_listing_area_sqm AS area, ${packages ? 'package.members' : 'NULL'} AS members,
       (SELECT COALESCE(SUM(pay.lot_project_payment_amount), 0) FROM lot_project_payments pay
          WHERE pay.lot_project_account_id = a.lot_project_account_id AND pay.lot_project_payment_status = 'Verified'
            AND pay.lot_project_payment_date BETWEEN ? AND ?) AS collected
     FROM lot_project_accounts a
     JOIN lot_projects project ON project.lot_project_id = a.lot_project_id
     JOIN lot_project_listings l ON l.lot_project_listing_id = a.lot_project_listing_id
     LEFT JOIN lot_project_client_profiles p ON p.lot_project_client_profile_id = a.lot_project_client_profile_id
     LEFT JOIN (
       SELECT lot_project_account_id, MAX(lot_project_reservation_history_id) AS history_id
         FROM lot_project_reservation_history WHERE lot_project_account_id IS NOT NULL GROUP BY lot_project_account_id
     ) history_link ON history_link.lot_project_account_id = a.lot_project_account_id AND a.lot_project_reservation_history_id IS NULL
     LEFT JOIN lot_project_reservation_history h
       ON h.lot_project_reservation_history_id = COALESCE(a.lot_project_reservation_history_id, history_link.history_id)
     ${historySnapshots ? 'LEFT JOIN lot_project_reservation_demographics d ON d.reservation_history_id = h.lot_project_reservation_history_id' : ''}
     ${packages ? 'LEFT JOIN lot_project_combination_accounts link ON link.account_id = a.lot_project_account_id LEFT JOIN lot_project_listing_combinations package ON package.id = link.combination_id' : ''}
     WHERE a.account_status IN ('active', 'pending_cancellation', 'closed_fully_paid', 'cancelled')
       ${projectIds ? 'AND a.lot_project_id IN (?)' : ''} AND ${date} BETWEEN ? AND ?`,
    [from, to, ...(projectIds ? [projectIds] : []), from, to]
  );
  const historicalAge = `CASE WHEN p.buyer_birth_date <= ${historicalDate} THEN TIMESTAMPDIFF(YEAR, p.buyer_birth_date, ${historicalDate}) END`;
  const [unlinkedHistory] = await connection.query(
    `SELECT h.lot_project_reservation_history_id AS reservation_id, h.lot_project_id AS project_id,
       project.lot_project_name AS project_name, h.reservation_status AS account_status,
       COALESCE(h.pricing_mode_snapshot, p.soa_mode_of_payment) AS pricing_mode,
       DATE_FORMAT(${historicalDate}, '%Y-%m-%d') AS contract_date, 1 AS activity_only,
       ${historySnapshots ? `CASE WHEN d.reservation_history_id IS NULL THEN ${historicalAge} ELSE d.buyer_age END` : historicalAge} AS age,
       ${historySnapshots ? 'd.present_location' : 'NULL'} AS present_location,
       ${sellerSnapshots ? 'd.seller_attribution' : 'NULL'} AS seller_attribution
     FROM lot_project_reservation_history h
     JOIN lot_projects project ON project.lot_project_id = h.lot_project_id
     LEFT JOIN lot_project_client_profiles p ON p.lot_project_client_profile_id = h.lot_project_client_profile_id
     ${historySnapshots ? 'LEFT JOIN lot_project_reservation_demographics d ON d.reservation_history_id = h.lot_project_reservation_history_id' : ''}
     WHERE ${historicalDate} BETWEEN ? AND ?
       ${projectIds ? 'AND h.lot_project_id IN (?)' : ''}
       AND NOT EXISTS (SELECT 1 FROM lot_project_accounts a
         WHERE a.lot_project_reservation_history_id = h.lot_project_reservation_history_id
            OR a.lot_project_account_id = h.lot_project_account_id)`,
    [from, to, ...(projectIds ? [projectIds] : [])]
  );
  for (const reservation of unlinkedHistory) rows.push(reservation);
  const attribution = await loadSellerAttribution(connection, rows);
  const sellerIds = [...new Set([...rows, ...attribution].map(row => Number(row.seller_id)).filter(Boolean))];
  const [identities] = sellerIds.length ? await connection.query(
    `SELECT s.accredited_seller_id AS id, TRIM(CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name)) AS seller,
       u.role, s.accredited_seller_status AS status, s.seller_group_id AS groupId,
       g.seller_group_name AS groupName, g.seller_group_type AS groupType
       FROM accredited_sellers s JOIN users u ON u.id = s.user_id
       LEFT JOIN seller_groups g ON g.seller_group_id = s.seller_group_id
      WHERE s.accredited_seller_id IN (?) AND COALESCE(s.is_system_dummy, 0) = 0`,
    [sellerIds]
  ) : [[]];
  const byId = new Map(identities.map(({ groupName, ...row }) => [Number(row.id), { ...row, group: groupName }]));
  const report = aggregateSalesAnalytics(rows, attribution, { from, to, sellerIdentities: byId });
  const [receipts] = await connection.query(
    `SELECT DATE_FORMAT(p.lot_project_payment_date, '%Y-%m-%d') AS payment_date, p.lot_project_payment_amount AS amount
       FROM lot_project_payments p
      WHERE ${PROPERTY_COLLECTION} AND p.lot_project_payment_amount > 0
        AND p.lot_project_payment_date BETWEEN ? AND ?
        ${projectIds ? 'AND p.lot_project_id IN (?)' : ''}`,
    [from, to, ...(projectIds ? [projectIds] : [])]
  );
  report.paymentReceipts = aggregatePaymentReceipts(receipts, report.periods.month.map(row => row.key));
  report.sellers = report.sellers.map(row => ({ ...row, identity: byId.get(row.id) }));
  return report;
}

async function loadSellerAttribution(connection, rows) {
  const legacy = rows.filter(row => row.account_id != null && row.seller_attribution == null);
  const originals = new Map();
  const savedCommissions = new Map();
  const changes = new Map();
  if (legacy.length) {
    const accountIds = legacy.map(row => row.account_id);
    const auditTables = ['audit_logs'];
    if (await tableExists(connection, 'audit_logs_archive')) auditTables.push('audit_logs_archive');
    const [audit] = await connection.query(auditTables.map(table =>
      `SELECT JSON_UNQUOTE(JSON_EXTRACT(metadata_json, '$.accountId')) AS account_id,
              JSON_UNQUOTE(JSON_EXTRACT(metadata_json, '$.assignedSellerId')) AS seller_id
         FROM ${table}
        WHERE module = 'Reservations' AND action = 'create' AND title = 'Reserved listing for client'
          AND JSON_UNQUOTE(JSON_EXTRACT(metadata_json, '$.accountId')) IN (?)`
    ).join(' UNION ALL '), auditTables.map(() => accountIds.map(String))
    );
    for (const item of audit) {
      const key = String(item.account_id);
      if (!originals.has(key)) originals.set(key, new Set());
      if (Number(item.seller_id)) originals.get(key).add(Number(item.seller_id));
    }
    if (await tableExists(connection, 'lot_project_assigned_seller_changes')) {
      const [history] = await connection.query(
        `SELECT c.lot_project_account_id AS account_id, c.old_seller_id, c.before_snapshot_json
           FROM lot_project_assigned_seller_changes c
           JOIN (SELECT MIN(change_id) AS change_id FROM lot_project_assigned_seller_changes
                  WHERE lot_project_account_id IN (?) GROUP BY lot_project_account_id) first_change USING (change_id)`,
        [accountIds]
      );
      for (const item of history) changes.set(String(item.account_id), item);
    }
    const [commissions] = await connection.query(
      `SELECT lot_project_account_id AS account_id, sale_origin_accredited_seller_id AS origin,
              accredited_seller_id AS seller_id, commission_seller_type AS seller_type
         FROM lot_project_commissions WHERE lot_project_account_id IN (?)`,
      [accountIds]
    );
    for (const item of commissions) {
      const key = String(item.account_id);
      if (!savedCommissions.has(key)) savedCommissions.set(key, []);
      savedCommissions.get(key).push(item);
    }
  }

  return rows.flatMap(row => {
    const key = String(row.account_id);
    const saved = asJson(row.seller_attribution);
    const change = changes.get(key);
    const originalSellers = originals.get(key);
    const original = asJson(row.package_reservation)?.assignedSellerId ||
      (originalSellers?.size === 1 ? [...originalSellers][0] : null) || change?.old_seller_id;
    const commissions = savedCommissions.get(key) || [];
    const priorHierarchy = Number(change?.old_seller_id) === Number(original) && asJson(change?.before_snapshot_json)?.hierarchy;
    let team = saved?.team;
    if (!saved && Array.isArray(priorHierarchy)) {
      team = priorHierarchy.filter(item => ['unit_manager', 'sales_director', 'division_manager'].includes(item.role))
        .map(item => item.accreditedSellerId);
    } else if (!saved && !change && original && commissions.length &&
        commissions.every(item => Number(item.origin) === Number(original))) {
      team = commissions.filter(item => item.seller_type === 'hierarchy_seller').map(item => item.seller_id);
    }
    row.seller_id = saved?.origin || original;
    row.unverified_team = !Array.isArray(team);
    return (team || []).map(seller_id => ({
      account_id: row.account_id, reservation_id: row.reservation_id, seller_id,
    }));
  });
}
