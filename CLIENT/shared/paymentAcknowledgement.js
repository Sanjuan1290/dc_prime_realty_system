const buyerRoles = new Map([
  ['spouse', 'Spouse'],
  ['co_owner', 'Co-owner'],
  ['second_buyer', 'Second Buyer'],
])

export const cleanAcknowledgementName = (value) => {
  if (typeof value !== 'string') return ''
  const name = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim()
  return /^(?:[-–—]+|n\/?a|none|null|unknown)$/i.test(name) ? '' : name
}

export const getAcknowledgementBuyers = (client, listing) => {
  const profile = client || {}
  const name = cleanAcknowledgementName
  const principal = {
    name: name(profile.buyerName) ||
      [profile.buyerFirstName, profile.buyerMiddleName, profile.buyerLastName, profile.buyerSuffix].map(name).filter(Boolean).join(' ') ||
      name(listing?.buyer_name) || name(listing?.buyerName),
    role: 'Principal Buyer',
  }
  const requiresSecondBuyer = ['spouses', 'and_account'].includes(profile.buyerType)
  const secondName = name(profile.secondBuyerFirstName) && name(profile.secondBuyerLastName) &&
    [profile.secondBuyerFirstName, profile.secondBuyerMiddleName, profile.secondBuyerLastName, profile.secondBuyerSuffix].map(name).filter(Boolean).join(' ')
  const second = requiresSecondBuyer && secondName && profile.secondBuyerNameComplete !== false
    ? { name: secondName, role: profile.buyerType === 'spouses' ? 'Spouse' : (buyerRoles.get(profile.secondBuyerRole) || 'Co-owner') }
    : null
  return { principal, second, requiresSecondBuyer }
}

export const getAcknowledgementPayerName = (payment, principalName) =>
  cleanAcknowledgementName(payment?.receivedFrom) || principalName

export const isVerifiedAcknowledgementPayment = (payment) =>
  String(payment?.status || '').trim().toLowerCase() === 'verified'
