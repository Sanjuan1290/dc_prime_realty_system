const sameOneOf = (path, candidates) => candidates.includes(path)

export const attachHeadReviewEdit = (requestPath, body, location) => {
  if (!location || typeof body !== 'string') return body
  const params = new URLSearchParams(location.search)
  const revision = Number(params.get('headReviewRevision'))
  const reviewId = Number(params.get('reviewId'))
  const version = params.get('headRecordVersion') || ''
  const action = params.get('headReviewAction') || ''
  if (!revision || !reviewId || !/^[a-f0-9]{64}$/.test(version)) return body

  const unit = location.pathname.match(/\/portal\/lot-projects\/([^/]+)\/listings\/([^/]+)(?:\/|$)/)
  const settings = location.pathname.match(/\/portal\/lot-projects\/([^/]+)\/settings\/?$/)
  const group = location.pathname.match(/\/accredited\/groups\/[^/]+\/(\d+)\/?$/)
  const listingPath = unit ? `/projects/lot-projects/${unit[1]}/listings/${unit[2]}` : null
  const paymentPath = listingPath && /^\d+$/.test(params.get('paymentId') || '')
    ? `${listingPath}/payments/${params.get('paymentId')}` : null
  const paths = {
    'listing.create': [listingPath], 'listing.edit': [listingPath], 'listing.protected_edit': [listingPath],
    'listing.documents.update': listingPath ? [`${listingPath}/document-requirements`] : [],
    'buyer_profile.edit': listingPath ? [`${listingPath}/client-profile`] : [],
    'payment.create': [paymentPath], 'payment.edit': [paymentPath],
    'payment_proof.verify': paymentPath ? [`${paymentPath}/proofs`] : [],
    'signed_receipt.upload': paymentPath ? [`${paymentPath}/acknowledgement-signed-copy`] : [],
    'reservation.controlled_correction': listingPath ? [`${listingPath}/reservation-correction`] : [],
    'reservation.correct_unit': listingPath ? [`${listingPath}/reservation-correction`] : [],
    'project.settings.update': settings ? [`/projects/lot-projects/${settings[1]}/settings`] : [],
    'network.create': group ? [`/seller-groups/edit/${group[1]}`] : [],
    'network.edit': group ? [`/seller-groups/edit/${group[1]}`] : [],
    'network.status': group ? [`/seller-groups/edit/${group[1]}`, `/seller-groups/toggle-status/${group[1]}`] : [],
    'network.rates.update': group ? [`/seller-groups/edit/${group[1]}`, `/seller-groups/${group[1]}/projects/${params.get('project')}/pool`] : [],
    'seller.create': group ? [`/user/editUser/${params.get('sellerId')}`] : [],
    'seller.edit': group ? [`/user/editUser/${params.get('sellerId')}`] : [],
    'seller.status': group ? [`/user/editUser/${params.get('sellerId')}`] : [],
  }
  const proofDeletion = action === 'payment_proof.verify' && paymentPath
    && requestPath.startsWith(`${paymentPath}/proofs/`)
    && /^\d+\/delete$/.test(requestPath.slice(`${paymentPath}/proofs/`.length))
  if (!proofDeletion && (!Object.hasOwn(paths, action) || !sameOneOf(requestPath, paths[action]))) return body
  let data
  try { data = JSON.parse(body) } catch { return body }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return body
  delete data.reviewId
  delete data.review_id
  return JSON.stringify({ ...data, headReviewEdit: { reviewId, revision, version } })
}
