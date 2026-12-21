import { Link } from 'react-router-dom'
import { buyerAccountListingPath } from '../../../utils/buyerAccountLinks'

export default function CommissionUnitLink({ unit, projectSlug, accountId, historicalAccount, canViewProfile }) {
  const label = unit.unitId || '—'
  const path = buyerAccountListingPath(projectSlug, unit.listingId, historicalAccount === false ? null : accountId)
  if (!canViewProfile || !path) return label
  return (
    <Link
      to={path}
      target="_blank"
      rel="noopener noreferrer"
      className="whitespace-nowrap font-bold text-blue-700 underline underline-offset-2 hover:text-blue-900"
    >
      {label}
    </Link>
  )
}
