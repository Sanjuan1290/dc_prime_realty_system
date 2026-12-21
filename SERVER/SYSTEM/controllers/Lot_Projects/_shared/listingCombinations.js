import { createHash } from 'node:crypto';
import { lotTypeLabel, tableExists } from './lotProject.shared.js';
import { getListingPricingForMode, roundPricingMoney } from './listingPricing.js';

export const combinationConflict = message => Object.assign(new Error(message), { statusCode: 409 });
export const combinationReference = id => `COMB-${String(id).padStart(6, '0')}`;
export const combinationAvailable = connection => tableExists(connection, 'lot_project_active_combination_members');
const readSnapshot = (value) => typeof value === 'string' ? JSON.parse(value) : value;

export function formatCombinationUnitLabel(group, projectCode) {
  const unitIds = group.members.map(member => member.unitId).filter(Boolean)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (!unitIds.length) return group.reference;
  const prefix = `${projectCode}-`;
  if (projectCode && unitIds.every(unitId => unitId.startsWith(prefix) && unitId.length > prefix.length)) {
    return `${prefix}${unitIds.map(unitId => unitId.slice(prefix.length)).join('/')}`;
  }
  return unitIds.join('/');
}

export async function loadProjectCombinationUnits(connection, projectId, projectCode) {
  if (!(await tableExists(connection, 'lot_project_combination_accounts'))
    || !(await tableExists(connection, 'lot_project_listing_combinations'))) return new Map();

  const [rows] = await connection.query(
    `SELECT link.account_id, g.id, g.primary_listing_id, g.members, link.reservation_snapshot,
            a.account_status, l.current_account_id
       FROM lot_project_listing_combinations g
       JOIN lot_project_combination_accounts link ON link.combination_id = g.id
       JOIN lot_project_accounts a ON a.lot_project_account_id=link.account_id
       JOIN lot_project_listings l ON l.lot_project_listing_id=a.lot_project_listing_id
      WHERE g.project_id = ?`, [projectId]
  );
  return new Map(rows.map(row => {
    const historical = String(row.account_id) !== String(row.current_account_id) ||
      ['cancelled', 'deletion_pending'].includes(row.account_status);
    const snapshot = historical ? readSnapshot(row.reservation_snapshot) : null;
    const members = snapshot?.members || readSnapshot(row.members);
    const reference = snapshot?.combinationReference || combinationReference(row.id);
    return [String(row.account_id), {
      members, reference,
      label: formatCombinationUnitLabel({ members, reference }, projectCode),
      primaryListingId: snapshot?.primaryListingId || row.primary_listing_id,
    }];
  }));
}

export function findCombinationAccountIds(unitsByAccount, search) {
  const keyword = search.toLowerCase();
  return [...unitsByAccount].filter(([, { label, members }]) =>
    [label, ...members.map(member => member.unitId)].some(unit => String(unit || '').toLowerCase().includes(keyword))
  ).map(([accountId]) => accountId);
}

export function combinationMemberDetails(row) {
  return {
    lotType: row.lot_project_listing_unit_type ? lotTypeLabel(row.lot_project_listing_unit_type) : null,
    classification: row.lot_project_listing_classification?.trim() || null,
    storageCode: row.lot_project_listing_storage_code || null,
    oldUnitIds: row.lot_project_listing_old_unit_ids || null,
    annualInterestRate: row.annual_interest_rate == null ? null : Number(row.annual_interest_rate),
  };
}

export async function withActiveMemberDetails(connection, projectId, combinations) {
  const fields = Object.keys(combinationMemberDetails({}));
  const ids = [...new Set(combinations.flatMap(group => group.members
    .filter(member => fields.some(field => !Object.hasOwn(member, field)))
    .map(member => member.id)))];
  if (!ids.length) return combinations;

  const [rows] = await connection.query(
    'SELECT * FROM lot_project_listings WHERE lot_project_id = ? AND lot_project_listing_id IN (?)',
    [projectId, ids]
  );
  const details = new Map(rows.map(row => [Number(row.lot_project_listing_id), combinationMemberDetails(row)]));
  return combinations.map(group => ({
    ...group,
    members: group.members.map(member => ({ ...details.get(member.id), ...member })),
  }));
}

export async function loadProjectCombinations(connection, projectId) {
  const [rows] = await connection.query(
    `SELECT g.*, l.current_account_id AS account_id, l.lot_project_listing_status AS status,
            l.lot_project_listing_sold_substatus AS soldSubstatus
       FROM lot_project_listing_combinations g
       JOIN lot_project_listings l ON l.lot_project_listing_id = g.primary_listing_id
      WHERE g.project_id = ? AND g.ended_at IS NULL`, [projectId]
  );
  return withActiveMemberDetails(connection, projectId, rows.map(describeCombination));
}

export function groupSaleableListings(listings, groups, projectCode) {
  const byMember = new Map(groups.flatMap(group => group.members.map(member => [member.id, group])));
  return listings.flatMap(listing => {
    const group = byMember.get(Number(listing.id));
    if (!group) return [listing];
    return group.primaryListingId === Number(listing.id) ? [packageListing(listing, group, projectCode)] : [];
  });
}

export function describeCombination(row) {
  const members = typeof row.members === 'string' ? JSON.parse(row.members) : row.members;
  const listing = { combinationMembers: members };
  const installment = getListingPricingForMode(listing);
  const cash = getListingPricingForMode(listing, 'cash');
  const fees = new Set(members.map(member => member.reservationFee));
  return {
    id: Number(row.id), reference: row.id ? combinationReference(row.id) : null,
    primaryListingId: Number(row.primary_listing_id), accountId: Number(row.account_id) || null,
    status: row.status || 'available', soldSubstatus: row.soldSubstatus || null, members,
    memberVersion: createHash('sha256').update(JSON.stringify(members)).digest('hex'),
    documents: typeof row.documents === 'string' ? JSON.parse(row.documents) : row.documents || [],
    reservation: typeof row.reservation_snapshot === 'string' ? JSON.parse(row.reservation_snapshot) : row.reservation_snapshot || null,
    area: installment.lotAreaSqm, installmentTcp: installment.tcp, cashTcp: cash.tcp,
    installmentBase: installment.baseSellingPrice, cashBase: cash.baseSellingPrice,
    reservationFee: fees.size === 1 && members[0].reservationFee > 0 ? members[0].reservationFee : null,
    lmfRate: roundPricingMoney(installment.legalMiscRate),
  };
}

export async function canEditCombinationMembers(connection, group, { lock = false } = {}) {
  if (group.accountId || !['available', 'hold'].includes(group.status)) return false;
  const [[account]] = await connection.query(
    `SELECT account_id FROM lot_project_combination_accounts WHERE combination_id = ? LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [group.id]
  );
  if (account) return false;
  if (!(await tableExists(connection, 'lot_project_buyer_form_links'))) return true;
  const [[form]] = await connection.query(
    `SELECT 1 FROM lot_project_listings l
      LEFT JOIN lot_project_buyer_form_links f ON f.lot_project_listing_id = l.lot_project_listing_id
        AND f.link_status IN ('active', 'opened') AND f.expires_at > NOW()
      WHERE l.lot_project_listing_id IN (?)
        AND (l.pending_buyer_form_submission_id IS NOT NULL OR f.lot_project_listing_id IS NOT NULL)
      LIMIT 1${lock ? ' FOR UPDATE' : ''}`, [group.members.map(member => member.id)]
  );
  return !form;
}

export async function preserveExistingCombinationAccounts(connection, combinationId) {
  await connection.query(
    `UPDATE lot_project_combination_accounts link
     JOIN lot_project_listing_combinations g ON g.id=link.combination_id
     SET link.reservation_snapshot=JSON_SET(link.reservation_snapshot,
       '$.members',g.members,'$.primaryListingId',g.primary_listing_id,'$.combinationReference',?)
     WHERE link.combination_id=? AND JSON_EXTRACT(link.reservation_snapshot,'$.members') IS NULL`,
    [combinationReference(combinationId), combinationId],
  );
}

export async function refreshCombinationMember(connection, group, listingId, cadastralLots, { inventoryFieldsLocked = false } = {}) {
  const [[row]] = await connection.query('SELECT * FROM lot_project_listings WHERE lot_project_listing_id = ?', [listingId]);
  const { lotType, classification, oldUnitIds, ...inventoryDetails } = combinationMemberDetails(row);
  const changes = { unitId: row.lot_project_listing_unit_id, lotType, classification, oldUnitIds, cadastralLots };
  if (!inventoryFieldsLocked) {
    const installment = getListingPricingForMode(row);
    const cash = getListingPricingForMode(row, 'cash');
    Object.assign(changes, inventoryDetails, {
      area: installment.lotAreaSqm, installmentPricePerSqm: installment.pricePerSqm,
      cashPricePerSqm: cash.pricePerSqm, installmentPrice: installment.tcp, cashPrice: cash.tcp,
      lmfRate: installment.legalMiscRate, reservationFee: Number(row.lot_project_listing_reservation_fee || 0),
    });
  }
  const members = group.members.map(member => member.id === Number(listingId) ? { ...member, ...changes } : member);
  await preserveExistingCombinationAccounts(connection, group.id);
  await connection.query('UPDATE lot_project_listing_combinations SET members = ? WHERE id = ?', [JSON.stringify(members), group.id]);
}

export async function loadActiveCombination(connection, listingId, { lock = false } = {}) {
  if (!(await combinationAvailable(connection))) return null;
  const [[row]] = await connection.query(
    `SELECT g.*, l.current_account_id AS account_id, l.lot_project_listing_status AS status, l.lot_project_listing_sold_substatus AS soldSubstatus
       FROM lot_project_active_combination_members m
       JOIN lot_project_listing_combinations g ON g.id = m.combination_id
       JOIN lot_project_listings l ON l.lot_project_listing_id = g.primary_listing_id
      WHERE m.listing_id = ? AND g.ended_at IS NULL${lock ? ' FOR UPDATE' : ''}`, [listingId]
  );
  return row ? describeCombination(row) : null;
}

export async function loadAccountCombination(connection, projectId, accountId) {
  if (!(await combinationAvailable(connection))) return null;
  const [[row]] = await connection.query(
    `SELECT g.*, link.documents, link.reservation_snapshot, a.account_status AS status, a.lot_project_account_id AS account_id,
            l.current_account_id
       FROM lot_project_combination_accounts link
       JOIN lot_project_listing_combinations g ON g.id = link.combination_id
       JOIN lot_project_accounts a ON a.lot_project_account_id = link.account_id
       JOIN lot_project_listings l ON l.lot_project_listing_id=a.lot_project_listing_id
      WHERE g.project_id = ? AND a.lot_project_id = ? AND link.account_id = ?`, [projectId, projectId, accountId]
  );
  if (!row) return null;
  const historical = String(row.account_id) !== String(row.current_account_id) ||
    ['cancelled', 'deletion_pending'].includes(row.status);
  const snapshot = historical ? readSnapshot(row.reservation_snapshot) : null;
  return describeCombination({
    ...row, members: snapshot?.members || row.members,
    primary_listing_id: snapshot?.primaryListingId || row.primary_listing_id,
  });
}

export async function assertIndividualListing(connection, listingId, { lock = true } = {}) {
  if (!(await combinationAvailable(connection))) return;
  const [[member]] = await connection.query(
    `SELECT listing_id FROM lot_project_active_combination_members WHERE listing_id = ?${lock ? ' FOR UPDATE' : ''}`,
    [listingId]
  );
  if (member) throw combinationConflict('This unit belongs to a combined listing. Open the package to manage it.');
}

export async function getCombinationAction(connection, listingId, combinationId) {
  if (!combinationId) {
    await assertIndividualListing(connection, listingId);
    return null;
  }
  const group = await loadActiveCombination(connection, listingId, { lock: true });
  if (!group || group.id !== Number(combinationId) || group.primaryListingId !== Number(listingId)) {
    throw combinationConflict('Open the current combined listing before performing this action.');
  }
  return group;
}

export async function syncCombinationMemberStatus(connection, group) {
  if (!group) return;
  await connection.query(
    `UPDATE lot_project_listings member
       JOIN lot_project_active_combination_members m ON m.listing_id = member.lot_project_listing_id
       JOIN lot_project_listings primary_unit ON primary_unit.lot_project_listing_id = ?
        SET member.lot_project_listing_status = primary_unit.lot_project_listing_status,
            member.lot_project_listing_sold_substatus = primary_unit.lot_project_listing_sold_substatus,
            member.lot_project_listing_cancellation_type = primary_unit.lot_project_listing_cancellation_type
      WHERE m.combination_id = ? AND member.lot_project_listing_id <> ?`,
    [group.primaryListingId, group.id, group.primaryListingId]
  );
}

export function packageListing(listing, group, projectCode) {
  return {
    ...listing,
    unit_id: group.reference, unitCode: group.reference,
    unitLabel: projectCode ? formatCombinationUnitLabel(group, projectCode) : group.reference,
    lotAreaSqm: group.area, area: group.area,
    installmentPricePerSqm: roundPricingMoney(group.installmentBase / group.area),
    cashPricePerSqm: roundPricingMoney(group.cashBase / group.area),
    installmentNetSellingPrice: group.installmentBase,
    cashNetSellingPrice: group.cashBase,
    installmentTcp: group.installmentTcp,
    cashTcp: group.cashTcp,
    tcp: group.installmentTcp,
    lmfRate: group.lmfRate,
    lotType: 'Combined',
    cadastralLots: [...new Set(group.members.flatMap(member => member.cadastralLots))],
    lot_project_listing_area_sqm: group.area,
    lot_project_listing_lmf_rate: group.lmfRate,
    reservationFee: group.reservationFee,
    combination: group,
    combinationMembers: group.members,
  };
}
