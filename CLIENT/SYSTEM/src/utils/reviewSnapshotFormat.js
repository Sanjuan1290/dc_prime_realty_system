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
  live: 'Live Entry',
  historical: 'Historical Entry',
})

const FIELD_DEFINITIONS = Object.freeze({
  presentaddress: { label: 'Principal Buyer Present Address', type: 'text' },
  permanentaddress: { label: 'Principal Buyer Permanent Address', type: 'text' },
  secondbuyerpresentaddress: { label: 'Second Buyer Present Address', type: 'text' },
  secondbuyerpermanentaddress: { label: 'Second Buyer Permanent Address', type: 'text' },
  commissionid: { label: 'Commission Record ID', type: 'id' },
  lotprojectcommissionid: { label: 'Commission Record ID', type: 'id' },
  releaseid: { label: 'Release Record ID', type: 'id' },
  lotprojectcommissionreleaseid: { label: 'Release Record ID', type: 'id' },
  receiptid: { label: 'Receipt Record ID', type: 'id' },
  lotprojectcommissionreceiptid: { label: 'Receipt Record ID', type: 'id' },
  accountid: { label: 'Account ID', type: 'id' },
  paymentid: { label: 'Payment ID', type: 'id' },
  paymentreference: { label: 'Payment Reference', type: 'text' },
  paymentreferenceid: { label: 'Payment Reference', type: 'text' },
  referenceid: { label: 'Payment Reference', type: 'text' },
  referencenumber: { label: 'Receipt Reference', type: 'text' },
  receiptreference: { label: 'Receipt Reference', type: 'text' },
  unit: { label: 'Unit', type: 'text' },
  unitid: { label: 'Unit', type: 'text' },
  unitcode: { label: 'Unit', type: 'text' },
  sourceunitid: { label: 'Original Unit', type: 'text' },
  destinationunitid: { label: 'Destination Unit', type: 'text' },
  unitids: { label: 'Units', type: 'text' },
  oldunitids: { label: 'Previous Unit Codes', type: 'text' },
  cadastralnumber: { label: 'Cadastral Lot Number', type: 'text' },
  cadastrallots: { label: 'Cadastral Lot Numbers', type: 'text' },
  filename: { label: 'File Name', type: 'text' },
  buyername: { label: 'Buyer Name', type: 'text' },
  buyernamesnapshot: { label: 'Buyer Name', type: 'text' },
  releasedbyuserid: { label: 'Released By', type: 'id' },
  approvedbyuserid: { label: 'Approved By', type: 'id' },
  reviewedbyuserid: { label: 'Reviewed By', type: 'id' },
  verifiedbyuserid: { label: 'Verified By', type: 'id' },
  uploadedbyuserid: { label: 'Uploaded By', type: 'id' },
  changedbyuserid: { label: 'Changed By', type: 'id' },
  createdbyuserid: { label: 'Created By', type: 'id' },
  updatedbyuserid: { label: 'Updated By', type: 'id' },
  submittedbyuserid: { label: 'Submitted By', type: 'id' },
  requestedbyuserid: { label: 'Requested By', type: 'id' },
  reportsunderuserid: { label: 'Reports To', type: 'id' },
  headuserid: { label: 'Hierarchy Head', type: 'id' },
  userid: { label: 'Person', type: 'id' },
  scheduleid: { label: 'Related SOA Entry', type: 'id' },
  soarowid: { label: 'Related SOA Entry', type: 'id' },
  lotprojectpaymentscheduleid: { label: 'Related SOA Entry', type: 'id' },
  lotareasqm: { label: 'Lot Area (sqm)', type: 'number' },
  method: { label: 'Payment Method', type: 'enum' },
  modeofpayment: { label: 'Payment Mode', type: 'enum' },
  authorizationtype: { label: 'Authorization Method', type: 'enum' },
  lmf: { label: 'Legal / Misc Fee', type: 'currency' },
  downpayment: { label: 'Down Payment', type: 'currency' },
  releasestage: { label: 'Release Stage', type: 'text' },
  stage: { label: 'Release Stage', type: 'text' },
  collectionrate: { label: 'Collection Rate', type: 'percent' },
  outstandingpenalty: { label: 'Outstanding Penalty', type: 'currency' },
  penaltydifference: { label: 'Change in Outstanding Penalty', type: 'currency' },
  accountnumber: { label: 'Account Number', type: 'masked' },
  accountno: { label: 'Account Number', type: 'masked' },
  bankaccountnumber: { label: 'Bank Account Number', type: 'masked' },
  bankaccountno: { label: 'Bank Account Number', type: 'masked' },
  receipttotal: { label: 'Receipt Total', type: 'currency' },
  actualreleaseamount: { label: 'Actual Release Amount', type: 'currency' },
  grossreleaseamount: { label: 'Gross Release Amount', type: 'currency' },
  released: { label: 'Total Released', type: 'currency' },
  netremaining: { label: 'Remaining Commission', type: 'currency' },
  deductionamount: { label: 'Release Deductions', type: 'currency' },
  buyermonthlyincome: { label: 'Monthly Income', type: 'currency' },
  monthlyincome: { label: 'Monthly Income', type: 'currency' },
  secondbuyermonthlyincome: { label: 'Second Buyer Monthly Income', type: 'currency' },
  totalpayable: { label: 'Total Payable', type: 'currency' },
  installmentterms: { label: 'Installment Term (months)', type: 'count' },
  monthlyterms: { label: 'Monthly Term (months)', type: 'count' },
  downpaymentterms: { label: 'Down Payment Term (months)', type: 'count' },
  membercountbefore: { label: 'Members Before Import', type: 'count' },
  penaltygracedays: { label: 'Penalty Grace Period (days)', type: 'count' },
  canlogin: { label: 'Can Sign In', type: 'boolean' },
  paymententryemailnotificationenabled: { label: 'Payment Entry Email Notifications', type: 'boolean' },
  penaltyeffectivefrom: { label: 'Penalty Effective From', type: 'date' },
  proposalreason: { label: 'Reason in Saved Proposal', type: 'text' },
})

const fieldDefinition = key => FIELD_DEFINITIONS[String(key).replaceAll('_', '').toLowerCase()]
export const SNAPSHOT_NOT_CAPTURED = 'Not captured in original review snapshot'

const LOOKUP_RULES = [
  { kind: 'project', label: 'Project', test: (key) => /^(?:lot)?projectid$/i.test(key) },
  { kind: 'listing', label: 'Unit', test: (key) => /^(?:lotproject|source|destination)?listingids?$/i.test(key) },
  { kind: 'group', label: 'Network', test: (key) => /^(?:sellergroup|group|network)id$/i.test(key) },
  { kind: 'seller', label: 'Seller', test: (key) => /sellerid$/i.test(key) },
  { kind: 'user', label: 'Person', test: (key) => /userid$/i.test(key) },
  { kind: 'document', label: 'Document', test: (key) => /^documentid$/i.test(key) },
]
const lookupRule = key => LOOKUP_RULES.find(rule => rule.test(String(key).replaceAll('_', '')))

export const isTechnicalReviewField = (key = '') =>
  /password|passcode|token|secret|otp|cookie|private.?key|verification.?code|_normalized|Normalized/i.test(key)
  || /^(?:authorization|projectSlug|storageCode|storage_code|storageKey|storage_key|documentRequirementsChanged|batchId|revision|approvalRequestId|statusTransitionAction|requestPayloadHash|payloadHash)$/i.test(key)

const IDENTITY_KEYS = ['projectId', 'lot_project_id', 'listingId', 'lot_project_listing_id', 'accreditedSellerId', 'accredited_seller_id', 'userId', 'documentId', 'document_id', 'id', 'key', 'code']

export const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
export const isEmptyValue = (value) => value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length)
const canonicalSnapshotValue = value => Array.isArray(value) ? value.map(canonicalSnapshotValue) : isPlainObject(value) ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonicalSnapshotValue(value[key])])) : value
export const sameValue = (a, b) => (a === undefined || b === undefined) ? a === b : JSON.stringify(canonicalSnapshotValue(a)) === JSON.stringify(canonicalSnapshotValue(b))
const isNumericSnapshotValue = value => (typeof value === 'number' && Number.isFinite(value)) ||
  (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim()))
export const sameReviewFieldValue = (key, before, after) => {
  if (Array.isArray(before) && Array.isArray(after)) {
    return before.length === after.length && before.every((value,index) => sameReviewFieldValue(key,value,after[index]))
  }
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)])
    return [...keys].every(field => isTechnicalReviewField(field) || sameReviewFieldValue(field,before[field],after[field]))
  }
  if (isFlagField(key) && [0, 1, '0', '1', true, false].includes(before)
      && [0, 1, '0', '1', true, false].includes(after)) return Number(before) === Number(after)
  const type = snapshotNumericType(key)
  if (isNumericSnapshotValue(before) && isNumericSnapshotValue(after)) {
    if (type === 'id') return String(before).trim() === String(after).trim()
    if (['number','currency','percent','count'].includes(type)) return Number(before) === Number(after)
  }
  return sameValue(before, after)
}
const isFlagField = key => fieldDefinition(key)?.type === 'boolean' || /^(is[A-Z_]|has[A-Z_])/.test(key)
export const savedSnapshotChangeSummary = (before,after,isHidden=()=>false) => {
  let changedFields=0,unavailableFields=0
  const walk=(left,right)=>{
    for(const key of new Set([...Object.keys(left),...Object.keys(right)])){
      if(isHidden(key))continue
      if(!Object.hasOwn(left,key)||!Object.hasOwn(right,key)){unavailableFields++;continue}
      if(isPlainObject(left[key])&&isPlainObject(right[key]))walk(left[key],right[key])
      else if(!sameReviewFieldValue(key,left[key],right[key]))changedFields++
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

export const reviewComparisonSnapshots = (before, after) => {
  const snapshots = [before, after].map(snapshot => ({ ...snapshot }))
  const includesStructuredAddress = snapshots.some(snapshot => snapshot.profile?.structuredAddresses)
  if (includesStructuredAddress) {
    const parties = {
      present: 'Principal Buyer Present Address', permanent: 'Principal Buyer Permanent Address',
      secondPresent: 'Second Buyer Present Address', secondPermanent: 'Second Buyer Permanent Address',
    }
    const components = {
      countryName: 'Country', regionName: 'Region / State', provinceName: 'Province',
      cityName: 'City / Municipality', barangayName: 'Barangay', postalCode: 'Postal Code',
    }
    for (const snapshot of snapshots) {
      if (!isPlainObject(snapshot.profile)) continue
      const { structuredAddresses, ...profile } = snapshot.profile
      snapshot.profile = profile
      for (const [slot, label] of Object.entries(parties)) {
        if (![before, after].some(item => item?.profile?.structuredAddresses?.[slot])) continue
        for (const [field, name] of Object.entries(components)) {
          profile[`${label} ${name}`] = structuredAddresses?.[slot]?.[field] || null
        }
      }
    }
  }
  const populated = snapshots.filter(snapshot => Object.keys(snapshot).length)
  const hasDuplicateUnits = populated.length > 0 && populated.every(snapshot =>
    !isEmptyValue(snapshot.unitCode) && sameValue(snapshot.unitCode, snapshot.unitId))
  if (hasDuplicateUnits) for (const snapshot of populated) delete snapshot.unitId

  const listings = populated.map(snapshot => snapshot.listingId)
  if (listings.every(id => !isEmptyValue(id) && String(id) !== '0') && new Set(listings.map(String)).size === 1 &&
      populated.every(snapshot => !isEmptyValue(snapshot.unitCode ?? snapshot.unitId))) {
    for (const snapshot of populated) delete snapshot.listingId
  }
  return snapshots
}

export const approvalProposalSnapshots = (value, requestReason) => {
  const payload = parseSnapshotValue(value)
  if (!isPlainObject(payload)) return { before: null, after: null }
  const { before, current, after, proposed, settings, actorId, entityId, action, reason, paymentApprovalHash, ...subject } = payload
  const savedBefore = [before, current].find(isPlainObject) || null
  const proposal = [after, proposed, settings].find(isPlainObject)
  return { before: savedBefore, after: { ...subject, ...proposal, ...(reason && reason !== requestReason ? { proposalReason: reason } : {}) } }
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

export const snapshotFieldLabel = (key, labels = {}) => {
  const explicit = (Object.hasOwn(labels, key) ? labels[key] : null) || fieldDefinition(key)?.label
  if (explicit) return explicit
  const reference = lookupRule(key)
  if (reference?.kind === 'listing' && /^source/i.test(key)) return 'Original Unit'
  if (reference?.kind === 'listing' && /^destination/i.test(key)) return 'Destination Unit'
  if (reference?.kind === 'seller' && /^(assigned|new|old|previous|replacement|eligible)/i.test(key)) {
    return humanizeKey(key).replace(/\s+ID$/, '').replace(/\bAccredited Seller\b/, 'Seller')
  }
  if (reference?.kind === 'user' && !/^user_?id$/i.test(key)) {
    return humanizeKey(key).replace(/(?:\s+User)?\s+ID$/, '')
  }
  return reference?.label || humanizeKey(key)
}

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
  if (/(amount|price|tcp|fee|balance|payment|commission|lmf|dp|cost|salary|revenue|deposit|refund|penalty|profit|paid|due|outstanding|interest|penalties|adjustment|income)$/i.test(name)
      || /^(grandTotal|salesTotal|grossTotal|netTotal|paymentTotal|commissionTotal|contractTotal)$/i.test(name)) return 'currency'
  return 'number'
}


const lookupName = (key, value, lookups = {}) => {
  const rule = lookupRule(key)
  if (!rule) return null
  return lookups?.[rule.kind]?.[String(value).trim()] || null
}

const savedReferenceName = (key, snapshot) => {
  if (!snapshot) return null
  const field = String(key).replaceAll('_', '').toLowerCase()
  const kind = lookupRule(key)?.kind
  const savedLabels = {
    listingid: ['unitCode', 'unitId'],
    lotprojectlistingid: ['unitCode', 'unitId'],
    sourcelistingid: ['sourceUnitId', 'sourceUnitCode'],
    destinationlistingid: ['destinationUnitId', 'destinationUnitCode'],
    documentid: ['documentName'],
    projectid: ['projectName'],
    lotprojectid: ['projectName'],
    groupid: ['groupName', 'networkName'],
    sellergroupid: ['groupName', 'networkName'],
    networkid: ['networkName', 'groupName'],
  }[field] || []
  if (kind === 'user' || kind === 'seller') {
    const nameKey = field.replace(/userid$/, 'name').replace(/id$/, 'name').replace('accreditedsellername', 'sellername')
    return Object.entries(snapshot).find(([name, value]) => name.replaceAll('_', '').toLowerCase() === nameKey
      && typeof value === 'string' && value.trim())?.[1] || null
  }
  return savedLabels.map(name => snapshot[name]).find(value => typeof value === 'string' && value.trim()) || null
}

export const formatSnapshotValue = (key, value, { lookups = {}, labelFor = snapshotFieldLabel, isHidden = isTechnicalReviewField, snapshot = null } = {}) => {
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
  if (isFlagField(key) && [0, 1, '0', '1'].includes(value)) return Number(value) === 1 ? 'Yes' : 'No'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (Array.isArray(value)) {
    const items = value.map((item) => formatSnapshotValue(key, item, { lookups, labelFor, isHidden, snapshot }))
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
  const numeric = isNumericSnapshotValue(value)
  if (numeric) {
    if (type === 'id' && Number(value) === 0) return 'Not Set'
    const name = savedReferenceName(key, snapshot) || lookupName(key, value, lookups)
    if (name) return name
    if (type === 'id') return lookupRule(key)?.kind === 'user' ? `User #${value}` : `ID #${value}`
    if (type === 'percent') return `${trimNumber(value)}%`
    if (type === 'currency') return peso(value)
    return trimNumber(value, type === 'count' ? 0 : 4)
  }
  const text = String(value)
  if (key === 'paymentType' && text.toLowerCase() === 'reservation') return 'Reservation Payment'
  const enumField = type === 'enum' || /(?:status|role|type|method|mode|channel|classification|responsible_?party|penalty_?handling|relief_?type|authorization_?type)$/i.test(key)
  if (enumField && Object.hasOwn(VALUE_LABELS, text)) return VALUE_LABELS[text]
  if ((type === 'date' || /(?:At|_at|Date|_date)$/.test(key)) && !Number.isNaN(Date.parse(text))) {
    return text.length > 10
      ? formatPhilippineDateTime(text, { fallback: text, timeZoneLabel: true })
      : formatPhilippineCalendarDate(text, { fallback: text, style: 'medium' })
  }
  if (enumField && /^[a-z]+(?:_[a-z]+)*$/.test(text)) return humanizeKey(text)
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






