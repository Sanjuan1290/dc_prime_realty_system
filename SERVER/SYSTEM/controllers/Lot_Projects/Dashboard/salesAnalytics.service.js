import { tableExists } from '../_shared/lotProject.shared.js';

const ageLabels = ['Under 18', '18–24', '25–34', '35–44', '45–54', '55–64', '65+', 'Unknown'];
const ageLimits = [18, 25, 35, 45, 55, 65, Infinity];
const levels = ['country', 'region', 'province', 'city'];
const toCents = value => Math.round((Number(value || 0) + Number.EPSILON) * 100);
const money = value => value / 100;
const cleanMode = value => ['cash', 'installment'].includes(String(value).toLowerCase()) ? value.toLowerCase() : 'unclassified';
const metrics = () => ({ transactions: 0, units: 0, area: 0, net: 0, discount: 0, lmf: 0, collected: 0, cash: 0, installment: 0 });
const add = (total, transaction) => {
  total.transactions++;
  total.units += transaction.units;
  total.area += transaction.area;
  for (const field of ['net', 'discount', 'lmf', 'collected']) total[field] += transaction[field];
  if (transaction.mode === 'cash' || transaction.mode === 'installment') total[transaction.mode] += transaction.net;
};
const serialize = row => ({
  transactions: row.transactions, units: row.units, area: Math.round(row.area * 100) / 100,
  gross: money(row.net + row.discount), discount: money(row.discount), net: money(row.net),
  lmf: money(row.lmf), collected: money(row.collected), cashSales: money(row.cash), installmentSales: money(row.installment),
  average: row.transactions ? money(Math.round(row.net / row.transactions)) : 0,
});
const getBucket = (map, key) => {
  if (!map.has(key)) map.set(key, metrics());
  return map.get(key);
};
const asJson = value => typeof value === 'string' ? JSON.parse(value) : value;
const percent = (part, total) => total ? Math.round(part / total * 1000) / 10 : 0;

export function aggregateSalesAnalytics(rows, attribution = []) {
  const total = metrics();
  const modes = { cash: metrics(), installment: metrics(), unclassified: metrics() };
  const ageCounts = new Array(ageLabels.length).fill(0);
  const locations = Object.fromEntries(levels.map(level => [level, new Map()]));
  const periods = { month: new Map(), quarter: new Map(), year: new Map() };
  const projects = new Map();
  const projectNames = new Map();
  const sellers = new Map();
  const directSeller = new Map();
  const transactions = new Map();
  const attributed = new Map();
  const recordSeller = (id, basis, transaction) => {
    if (!sellers.has(id)) sellers.set(id, { direct: metrics(), team: metrics(), projects: new Map() });
    const row = sellers.get(id);
    add(row[basis], transaction);
    if (!row.projects.has(transaction.projectId)) row.projects.set(transaction.projectId, { direct: metrics(), team: metrics() });
    add(row.projects.get(transaction.projectId)[basis], transaction);
  };

  for (const row of rows) {
    const account = String(row.account_id);
    if (transactions.has(account)) continue;
    const members = asJson(row.members);
    const transaction = {
      mode: cleanMode(row.pricing_mode), units: members?.length || 1, projectId: row.project_id,
      area: members?.length ? members.reduce((sum, member) => sum + Number(member.area || 0), 0) : Number(row.area || 0),
      net: toCents(row.net_value), discount: toCents(row.sale_discount), lmf: toCents(row.lmf), collected: toCents(row.collected),
    };
    transactions.set(account, transaction);
    add(total, transaction);
    add(modes[transaction.mode], transaction);
    const year = row.contract_date.slice(0, 4);
    const month = row.contract_date.slice(0, 7);
    const quarter = `${year} Q${Math.ceil(Number(row.contract_date.slice(5, 7)) / 3)}`;
    for (const [name, key] of Object.entries({ month, quarter, year })) add(getBucket(periods[name], key), transaction);
    add(getBucket(projects, row.project_id), transaction);
    projectNames.set(row.project_id, row.project_name);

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
    const origin = Number(row.seller_id);
    if (origin) {
      recordSeller(origin, 'direct', transaction);
      directSeller.set(account, origin);
    }
  }

  for (const row of attribution) {
    const account = String(row.account_id);
    const seller = Number(row.seller_id);
    if (!seller || !transactions.has(account) || directSeller.get(account) === seller) continue;
    if (!attributed.has(account)) attributed.set(account, new Set());
    if (attributed.get(account).has(seller)) continue;
    attributed.get(account).add(seller);
    recordSeller(seller, 'team', transactions.get(account));
  }

  return {
    total: serialize(total),
    modes: Object.fromEntries(Object.entries(modes).map(([mode, value]) => [mode, { ...serialize(value), share: percent(value.net, total.net) }])),
    ages: ageLabels.map((label, index) => ({ label, count: ageCounts[index], share: percent(ageCounts[index], total.transactions) })),
    locations: Object.fromEntries(levels.map(level => [level, [...locations[level].values()]
      .map(row => ({ ...row, share: percent(row.count, total.transactions) })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))])),
    periods: Object.fromEntries(Object.entries(periods).map(([grain, values]) => [grain, [...values.entries()]
      .sort(([left], [right]) => left.localeCompare(right)).map(([label, value]) => ({ label, ...serialize(value) }))])),
    projects: [...projects].map(([id, row]) => ({ id, label: projectNames.get(id), ...serialize(row) })).sort((a, b) => b.net - a.net),
    sellers: [...sellers].map(([id, row]) => ({
      id, direct: serialize(row.direct), team: serialize(row.team),
      projects: Object.fromEntries([...row.projects].map(([projectId, project]) => [
        projectId, { direct: serialize(project.direct), team: serialize(project.team) },
      ])),
    })),
  };
}

export async function loadSalesAnalytics(connection, { projectIds, from, to }) {
  if (projectIds?.length === 0) return aggregateSalesAnalytics([]);
  const historySnapshots = await tableExists(connection, 'lot_project_reservation_demographics');
  const packages = await tableExists(connection, 'lot_project_combination_accounts');
  const date = historySnapshots
    ? 'COALESCE(d.contract_date, DATE(h.reserved_at), DATE(a.reservation_date))'
    : 'COALESCE(DATE(h.reserved_at), DATE(a.reservation_date))';
  const age = `CASE WHEN p.buyer_birth_date <= ${date} THEN TIMESTAMPDIFF(YEAR, p.buyer_birth_date, ${date}) END`;
  const [rows] = await connection.query(
    `SELECT a.lot_project_account_id AS account_id, a.lot_project_id AS project_id, project.lot_project_name AS project_name,
       DATE_FORMAT(${date}, '%Y-%m-%d') AS contract_date,
       ${historySnapshots ? `CASE WHEN d.reservation_history_id IS NULL THEN ${age} ELSE d.buyer_age END` : age} AS age,
       ${historySnapshots ? 'd.present_location' : 'NULL'} AS present_location,
       COALESCE(h.pricing_mode_snapshot, p.soa_mode_of_payment) AS pricing_mode,
       CASE WHEN h.pricing_mode_snapshot IS NOT NULL THEN h.tcp_snapshot
         ELSE COALESCE(NULLIF(h.tcp_snapshot, 0), p.soa_selected_tcp, 0) END AS net_value,
       COALESCE(NULLIF(h.sale_discount_amount_snapshot, 0), NULLIF(h.discount_applied_snapshot, 0), p.soa_sale_discount_amount, 0) AS sale_discount,
       CASE WHEN h.pricing_mode_snapshot IS NOT NULL THEN h.lmf_amount_snapshot ELSE COALESCE(p.soa_selected_lmf_amount, 0) END AS lmf,
       l.lot_project_listing_area_sqm AS area, ${packages ? 'package.members' : 'NULL'} AS members,
       COALESCE(NULLIF(origin.sale_origin_id, 0), origin.main_seller_id, p.assigned_accredited_seller_id) AS seller_id,
       (SELECT COALESCE(SUM(pay.lot_project_payment_amount), 0) FROM lot_project_payments pay
          WHERE pay.lot_project_account_id = a.lot_project_account_id AND pay.lot_project_payment_status = 'Verified'
            AND pay.lot_project_payment_date BETWEEN ? AND ?) AS collected
     FROM lot_project_accounts a
     JOIN lot_projects project ON project.lot_project_id = a.lot_project_id
     JOIN lot_project_listings l ON l.lot_project_listing_id = a.lot_project_listing_id
     LEFT JOIN lot_project_client_profiles p ON p.lot_project_client_profile_id = a.lot_project_client_profile_id
     LEFT JOIN lot_project_reservation_history h ON h.lot_project_reservation_history_id = a.lot_project_reservation_history_id
     LEFT JOIN (
       SELECT lot_project_account_id, MAX(sale_origin_accredited_seller_id) AS sale_origin_id,
              MAX(CASE WHEN commission_seller_type = 'main_seller' THEN accredited_seller_id END) AS main_seller_id
       FROM lot_project_commissions GROUP BY lot_project_account_id
     ) origin ON origin.lot_project_account_id = a.lot_project_account_id
     ${historySnapshots ? 'LEFT JOIN lot_project_reservation_demographics d ON d.reservation_history_id = h.lot_project_reservation_history_id' : ''}
     ${packages ? 'LEFT JOIN lot_project_combination_accounts link ON link.account_id = a.lot_project_account_id LEFT JOIN lot_project_listing_combinations package ON package.id = link.combination_id' : ''}
     WHERE a.account_status IN ('active', 'pending_cancellation', 'closed_fully_paid')
       ${projectIds ? 'AND a.lot_project_id IN (?)' : ''} AND ${date} BETWEEN ? AND ?`,
    [from, to, ...(projectIds ? [projectIds] : []), from, to]
  );
  const [attribution] = rows.length ? await connection.query(
    `SELECT DISTINCT lot_project_account_id AS account_id, accredited_seller_id AS seller_id
       FROM lot_project_commissions
      WHERE lot_project_account_id IN (?) AND commission_seller_type = 'hierarchy_seller'`,
    [rows.map(row => row.account_id)]
  ) : [[]];
  return aggregateSalesAnalytics(rows, attribution);
}
