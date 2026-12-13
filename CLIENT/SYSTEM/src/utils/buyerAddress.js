const fields = ['house', 'unit', 'street', 'subdivision', 'additional', 'barangayName', 'cityName', 'provinceName', 'regionName', 'countryName']

export const formatBuyerAddress = (address, fallback = '') =>
  address ? fields.map(key => String(address[key] || '').trim()).filter(Boolean).join(', ') : fallback

export const appendBuyerPostalCode = (address, postalCode) => {
  const value = String(address || '').trim()
  const postal = String(postalCode || '').trim()
  const limit = value.length - postal.length
  if (!postal || (limit >= 0 && value.slice(limit).toLowerCase() === postal.toLowerCase() &&
    (limit === 0 || /[\s,]/.test(value[limit - 1])))) return value
  return [value, postal].filter(Boolean).join(' ')
}
