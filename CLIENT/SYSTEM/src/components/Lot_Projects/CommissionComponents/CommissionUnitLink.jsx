import { Link } from 'react-router-dom'

export default function CommissionUnitLink({ unit, projectSlug, accountId, canViewProfile }) {
  const label = unit.unitId || '—'
  if (!canViewProfile || !projectSlug || !unit.listingId) return label

  const accountPath = accountId ? `/accounts/${accountId}` : ''
  return (
    <Link
      to={`/portal/lot-projects/${encodeURIComponent(projectSlug)}/listings/${unit.listingId}${accountPath}?tab=unit`}
      target="_blank"
      rel="noopener noreferrer"
      className="whitespace-nowrap font-bold text-blue-700 underline underline-offset-2 hover:text-blue-900"
    >
      {label}
    </Link>
  )
}
