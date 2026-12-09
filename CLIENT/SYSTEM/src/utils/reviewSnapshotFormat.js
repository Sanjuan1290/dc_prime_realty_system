import { formatPhilippineDateTime, formatPhilippineCalendarDate } from './formatDateTime.js'
// Shared formatting for Review Center snapshots: turns saved values into what a
// reviewer reads (names instead of ids, % for rates, pesos for amounts).

const VALUE_LABELS = Object.freeze({
  in_house: 'In-House',
  external: 'External',
  active: 'Active',
  inactive: 'Inactive',
  deleted: 'Deleted',
  fully_paid: 'Fully Paid',
})

const FIELD_DEFINITIONS = Object.freeze({
  commissionid: { label: 'Commission Record ID', type: 'id' },
  lotprojectcommissionid: { label: 'Commission Record ID', type: 'id' },
  releaseid: { label: 'Release Record ID', type: 'id' },
  lotprojectcommissionreleaseid: { label: 'Release Record ID', type: 'id' },
  receiptid: { label: 'Receipt Record ID', type: 'id' },
  lotprojectcommissionreceiptid: { label: 'Receipt Record ID', type: 'id' },
  accountid: { label: 'Account ID', type: 'id' },
  paymentid: { label: 'Payment ID', type: 'id' },
  referenceid: { label: 'Payment Reference', type: 'text' },
  referencenumber: { label: 'Receipt Reference', type: 'text' },
  receiptreference: { label: 'Receipt Reference', type: 'text' },
  unitid: { type: 'text' },
  unitids: { type: 'text' },
  oldunitids: { type: 'text' },
  accountnumber: { label: 'Account Number', type: 'masked' },
  accountno: { label: 'Account Number', type: 'masked' },
  bankaccountnumber: { label: 'Bank Account Number', type: 'masked' },
  bankaccountno: { label: 'Bank Account Number', type: 'masked' },
  receipttotal: { label: 'Receipt Total', type: 'currency' },
  actualreleaseamount: { label: 'Actual Release Amount', type: 'currency' },
  grossreleaseamount: { label: 'Gross Release Amount', type: 'currency' },
  deductionamount: { label: 'Release Deductions', type: 'currency' },
  buyermonthlyincome: { label: 'Monthly Income', type: 'currency' },
})

const fieldDefinition = key => FIELD_DEFINITIONS[String(key).replaceAll('_', '').toLowerCase()]
export const SNAPSHOT_NOT_CAPTURED = 'Not captured in original review snapshot'

const LOOKUP_RULES = [
  { kind: 'project', test: (key) => /^(projectId|lotProjectId|lot_project_id|project_id)$/.test(key) },
  { kind: 'listing', test: (key) => /^(listingId|listingIds|lot_project_listing_id|listing_id)$/.test(key) },
  { kind: 'group', test: (key) => /^(groupId|sellerGroupId|seller_group_id|networkId)$/.test(key) },
  { kind: 'seller', test: (key) => /(SellerId|seller_id)$/i.test(key) && !/user/i.test(key) },
  { kind: 'user', test: (key) => /(^userId$|UserId$|user_id$)/.test(key) },
  { kind: 'document', test: (key) => /^(documentId|document_id)$/.test(key) },
]

const IDENTITY_KEYS = ['projectId', 'lot_project_id', 'listingId', 'lot_project_listing_id', 'accreditedSellerId', 'accredited_seller_id', 'userId', 'documentId', 'document_id', 'id', 'key', 'code']

export const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
export const isEmptyValue = (value) => value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length)
const canonicalSnapshotValue = value => Array.isArray(value) ? value.map(canonicalSnapshotValue) : isPlainObject(value) ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonicalSnapshotValue(value[key])])) : value
export const sameValue = (a, b) => (a === undefined || b === undefined) ? a === b : JSON.stringify(canonicalSnapshotValue(a)) === JSON.stringify(canonicalSnapshotValue(b))
export const savedSnapshotChangeSummary = (before,after,isHidden=()=>false) => {
  let changedFields=0,unavailableFields=0
  const walk=(left,right)=>{
    for(const key of new Set([...Object.keys(left),...Object.keys(right)])){
      if(isHidden(key))continue
      if(!Object.hasOwn(left,key)||!Object.hasOwn(right,key)){unavailableFields++;continue}
      if(isPlainObject(left[key])&&isPlainObject(right[key]))walk(left[key],right[key])
      else if(!sameValue(left[key],right[key]))changedFields++
    }
  }
  const left=isPlainObject(before)?before:{},right=isPlainObject(after)?after:{}
  walk(left,right)
  return {changedFields,unavailableFields,complete:isPlainObject(before)&&isPlainObject(after)&&Object.keys(left).length>0&&Object.keys(right).length>0&&unavailableFields===0}
}

export const parseSnapshotValue = (value) => {
  if (!value) return null
  if (typeof value === 'object') return value
  try { return JSON.parse(value) } catch { return null }
}

export const humanizeKey = (key = '') => {
  const words = String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[._-]+/g, ' ')
    .trim()
    .toLowerCase()
  return words.replace(/\bids?\b/g, (word) => word === 'ids' ? 'IDs' : 'ID')
    .replace(/\b[a-z]/g, (char) => char.toUpperCase())
}

export const snapshotFieldLabel = (key, labels = {}) =>
  (Object.hasOwn(labels, key) ? labels[key] : null) || fieldDefinition(key)?.label || humanizeKey(key)

const trimNumber = (value, max = 4) => Number(value).toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: max })
const peso = (value) => `₱${Number(value).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// Counts (including import summary.total) must never be inferred as pesos.
// Currency is opt-in for fields that explicitly represent money, rather than
// guessing from generic words such as "total" or "paymentCount".
export const snapshotNumericType = (key) => {
  const name = String(key || '')
  const explicitType = fieldDefinition(name)?.type
  if (explicitType) return explicitType
  if (/(?:^|_)(?:bank_?)?account_?(?:number|no)$|BankAccount(?:Number|No)$/i.test(name)) return 'masked'
  if (/^(id|ids)$|(?:Id|ID|_id)s?$/.test(name)) return 'id'
  if (/(reference|phone|contact|mobile|postal|zip|licen[cs]e|prc|tin|account|receipt)(?:_?(?:number|no|code))?$|(?:code|_no|No)$/i.test(name)) return 'text'
  if (/(price_?per_?sqm|PricePerSqm)$/i.test(name)) return 'currency'
  if (/(rate|percent|percentage|share)$/i.test(name)) return 'percent'
  if (/(count|rows?|members|warnings?|errors?|ready|created|updated|transferred)$/i.test(name)
      || /^(total|create|update|transfer|existingUpdates|processed|importedCount)$/i.test(name)) return 'count'
  if (/(amount|price|tcp|fee|balance|payment|commission|lmf|dp|cost|salary|revenue|deposit|refund|penalty|profit|paid|due)$/i.test(name)
      || /^(grandTotal|salesTotal|grossTotal|netTotal|paymentTotal|commissionTotal|contractTotal)$/i.test(name)) return 'currency'
  return 'number'
}


const lookupName = (key, value, lookups = {}) => {
  const rule = LOOKUP_RULES.find((entry) => entry.test(key))
  if (!rule) return null
  return lookups?.[rule.kind]?.[String(value)] || null
}

export const formatSnapshotValue = (key, value, { lookups = {}, labelFor = snapshotFieldLabel, isHidden = () => false, snapshot = null } = {}) => {
  if (value === undefined) return SNAPSHOT_NOT_CAPTURED
  if (isEmptyValue(value)) return 'Not Set'
  if (/^(scheduleId|soaRowId|lot_project_payment_schedule_id)$/.test(key)) {
    const description = String(snapshot?.scheduleDescription || '').trim()
    if (!description) return `Schedule ID #${value}`
    const dueDate = snapshot?.scheduleDueDate
      ? formatPhilippineCalendarDate(snapshot.scheduleDueDate, { style: 'medium' })
      : ''
    return dueDate ? `${description} · Due ${dueDate}` : description
  }
  if (/^(is[A-Z_]|has[A-Z_])/.test(String(key)) && [0, 1, '0', '1'].includes(value)) return Number(value) === 1 ? 'Yes' : 'No'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (Array.isArray(value)) {
    const items = value.map((item) => formatSnapshotValue(key, item, { lookups, labelFor, isHidden }))
    return items.length > 12 ? `${items.slice(0, 12).join(', ')} and ${items.length - 12} more` : items.join(', ')
  }
  if (isPlainObject(value)) {
    return Object.entries(value)
      .filter(([childKey]) => !isHidden(childKey))
      .map(([childKey, childValue]) => `${labelFor(childKey)}: ${formatSnapshotValue(childKey, childValue, { lookups, labelFor, isHidden, snapshot: value })}`)
      .join('; ')
  }
  const type = snapshotNumericType(key)
  if (type === 'masked') {
    if (/^not applicable(?: \(cash\))?$/i.test(String(value).trim())) return 'Not Applicable'
    const digits = String(value).replace(/\s+/g, '')
    return digits.length > 4 ? `••••${digits.slice(-4)}` : '••••'
  }
  if (type === 'text') return String(value)
  const numeric = typeof value === 'number' || (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim()))
  if (numeric) {
    const name = lookupName(key, value, lookups)
    if (name) return name
    if (type === 'id') return `ID #${value}`
    if (type === 'percent') return `${trimNumber(value)}%`
    if (type === 'currency') return peso(value)
    return trimNumber(value, type === 'count' ? 0 : 4)
  }
  const text = String(value)
  if (key === 'paymentType' && text.toLowerCase() === 'reservation') return 'Reservation Payment'
  if (/^(payment_?method|release_?entry_?mode)$/i.test(key) && /^[a-z_]+$/.test(text)) return humanizeKey(text)
  if (Object.hasOwn(VALUE_LABELS, text)) return VALUE_LABELS[text]
  if (/(At|_at|Date|_date)$/.test(key) && !Number.isNaN(Date.parse(text))) {
    return text.length > 10
      ? formatPhilippineDateTime(text, { fallback: text, timeZoneLabel: true })
      : formatPhilippineCalendarDate(text, { fallback: text, style: 'medium' })
  }
  if (/^[a-z]+(_[a-z]+)+$/.test(text)) return humanizeKey(text)
  return text
}

// Pairs records from the before and after lists by their id (projectId etc.).
export const matchSnapshotRecords = (before = [], after = []) => {
  const sample = [...before, ...after].find(isPlainObject) || {}
  const idKey = IDENTITY_KEYS.find((key) => key in sample) || Object.keys(sample).find((key) => /(Id|_id)$/.test(key)) || null
  const keyOf = (item, index) => (idKey && item?.[idKey] != null ? `${idKey}:${item[idKey]}` : `index:${index}`)
  const map = new Map()
  before.forEach((item, index) => map.set(keyOf(item, index), { before: item, after: undefined }))
  after.forEach((item, index) => {
    const key = keyOf(item, index)
    map.set(key, { ...(map.get(key) || { before: undefined }), after: item })
  })
  const entries = [...map.values()].map((entry, index) => ({
    ...entry,
    index,
    state: entry.before === undefined ? 'added' : entry.after === undefined ? 'removed' : sameValue(entry.before, entry.after) ? 'unchanged' : 'changed',
  }))
  return { idKey, entries }
}

export const RECORD_STATE_STYLES = Object.freeze({
  added: { label: 'Added', badge: 'bg-emerald-100 text-emerald-800', border: 'border-emerald-200' },
  removed: { label: 'Removed', badge: 'bg-red-100 text-red-800', border: 'border-red-200' },
  changed: { label: 'Changed', badge: 'bg-amber-100 text-amber-800', border: 'border-amber-200' },
  unchanged: { label: 'No Change', badge: 'bg-slate-100 text-slate-600', border: 'border-slate-200' },
})






