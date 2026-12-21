export const buyerAccountStatuses = {
  active: 'Active',
  pending_cancellation: 'Pending Cancellation',
  cancelled: 'Cancelled',
  closed_fully_paid: 'Fully Paid',
  deletion_pending: 'Deletion Pending',
}

export const buyerAccountListingPath = (projectSlug, listingId, historicalAccountId) => {
  const listing = Number(listingId)
  const account = Number(historicalAccountId)
  if (!projectSlug || !Number.isSafeInteger(listing) || listing <= 0) return null
  if (historicalAccountId && (!Number.isSafeInteger(account) || account <= 0)) return null
  const accountPath = account ? `/accounts/${account}` : ''
  return `/portal/lot-projects/${encodeURIComponent(projectSlug)}/listings/${listing}${accountPath}?tab=unit`
}
