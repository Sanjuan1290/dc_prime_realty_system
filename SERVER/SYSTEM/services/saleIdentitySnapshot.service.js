export const sellerAccountJoin = (source, hasCombinations) => `
  LEFT JOIN lot_project_accounts sale_account
    ON sale_account.lot_project_id = ${source}.lot_project_id
    AND sale_account.lot_project_listing_id = ${source}.lot_project_listing_id
    AND sale_account.lot_project_client_profile_id = ${source}.lot_project_client_profile_id
    AND (${source}.lot_project_account_id IS NULL OR sale_account.lot_project_account_id = ${source}.lot_project_account_id)
  LEFT JOIN lot_project_listings sale_listing
    ON sale_listing.lot_project_listing_id = sale_account.lot_project_listing_id
    AND sale_listing.lot_project_id = sale_account.lot_project_id
    AND sale_listing.current_account_id = sale_account.lot_project_account_id
    AND sale_account.account_status NOT IN ('cancelled', 'deletion_pending')
  ${hasCombinations ? 'LEFT JOIN lot_project_combination_accounts sale_package ON sale_package.account_id = sale_account.lot_project_account_id' : ''}
`;

export const sellerSnapshotFields = (hasCombinations) => `
  sale_account.unit_id_snapshot AS account_unit_snapshot,
  sale_account.lot_project_account_id AS resolved_account_id,
  sale_listing.lot_project_listing_unit_id AS current_unit_id,
  sale_listing.lot_project_listing_old_unit_ids AS current_old_unit_ids,
  ${hasCombinations ? 'sale_package.combination_id, sale_package.reservation_snapshot' : 'NULL AS combination_id, NULL AS reservation_snapshot'}
`;

export const mapSellerSaleUnits = (row) => {
  let snapshot;
  try {
    snapshot = typeof row.reservation_snapshot === 'string' ? JSON.parse(row.reservation_snapshot) : row.reservation_snapshot;
  } catch {
    snapshot = null;
  }
  const members = snapshot?.members;
  if (Array.isArray(members) && members.length && members.every(member => member?.unitId && Number(member.id) > 0)) {
    const units = members.map(({ id, unitId }) => ({ listingId: Number(id), unitId }));
    const oldUnitIds = members.map(member => member.oldUnitIds).filter(Boolean).join(', ');
    return { unitId: units.map(unit => unit.unitId).join(' / '), units, oldUnitIds };
  }
  const unitId = row.combination_id ? 'Original package snapshot unavailable'
    : row.account_unit_snapshot || row.archived_unit_snapshot || 'Original Unit ID snapshot unavailable';
  const listingId = Number(row.lot_project_listing_id || 0);
  const oldUnitIds = row.account_unit_snapshot && row.account_unit_snapshot === row.current_unit_id
    ? row.current_old_unit_ids || '' : '';
  return { unitId, units: [{ listingId, unitId }], oldUnitIds };
};

