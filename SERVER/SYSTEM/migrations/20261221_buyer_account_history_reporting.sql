-- Preserve the combined-unit identity for buyer accounts reserved before the
-- application began saving an immutable package snapshot on each account.
-- Safe to re-run: existing member snapshots are left intact.
UPDATE lot_project_combination_accounts link
JOIN lot_project_listing_combinations combination ON combination.id = link.combination_id
SET link.reservation_snapshot = JSON_SET(
  COALESCE(link.reservation_snapshot, JSON_OBJECT()),
  '$.members', JSON_EXTRACT(combination.members, '$'),
  '$.primaryListingId', combination.primary_listing_id,
  '$.combinationReference', CONCAT('COMB-', LPAD(combination.id, 6, '0'))
)
WHERE JSON_TYPE(JSON_EXTRACT(
  COALESCE(link.reservation_snapshot, JSON_OBJECT()), '$.members'
)) IS NULL;
