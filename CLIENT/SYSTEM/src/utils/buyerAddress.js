const legacyDetailFields = ['house', 'unit', 'street', 'subdivision']
const detailFields = [...legacyDetailFields, 'additional']
const fields = [...detailFields, 'barangayName', 'cityName', 'provinceName', 'regionName', 'countryName']

// Five legacy fields of up to 300 characters, plus the joining commas and spaces.
export const BUYER_ADDRESS_DETAILS_MAX_LENGTH = 1508

const joinFields = (address, keys) => keys.map(key => String(address[key] || '').trim()).filter(Boolean).join(', ')

export const getBuyerAddressDetails = (address) =>
  legacyDetailFields.some(key => address[key]) ? joinFields(address, detailFields) : address.additional || ''

export const withBuyerAddressDetails = (address, additional) => {
  const updated = { ...address, additional }
  for (const key of legacyDetailFields) delete updated[key]
  return updated
}

export const formatBuyerAddress = (address, fallback = '') =>
  address ? joinFields(address, fields) : fallback

export const appendBuyerPostalCode = (address, postalCode) => {
  const value = String(address || '').trim()
  const postal = String(postalCode || '').trim()
  const limit = value.length - postal.length
  if (!postal || (limit >= 0 && value.slice(limit).toLowerCase() === postal.toLowerCase() &&
    (limit === 0 || /[\s,]/.test(value[limit - 1])))) return value
  return [value, postal].filter(Boolean).join(' ')
}
