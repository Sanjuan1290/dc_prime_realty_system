import { db } from '../db/connect.js'

const cacheMs = Math.max(Number(process.env.SYSTEM_STATUS_CACHE_MS || 5_000), 0)
let cachedValue = null
let cachedUntil = 0
let pendingLookup
let cacheRevision = 0

const mapAvailability = (row = {}) => ({
  status: row.system_status === 'maintenance' ? 'maintenance' : 'active',
  maintenanceMessage: row.maintenance_message || null,
})

export const clearSystemAvailabilityCache = () => {
  cachedValue = null
  cachedUntil = 0
  cacheRevision++
  pendingLookup = undefined
}

export const getSystemAvailability = async ({ force = false } = {}) => {
  const now = Date.now()

  if (!force && cachedValue && cachedUntil > now) {
    return cachedValue
  }
  if (!force && pendingLookup) return pendingLookup

  const revision = force ? ++cacheRevision : cacheRevision
  const lookup = db.query(
    `
      SELECT system_status, maintenance_message
      FROM system_settings
      WHERE system_setting_id = 1
      LIMIT 1
    `
  ).then(([rows]) => {
    const value = mapAvailability(rows[0])
    if (revision === cacheRevision) {
      cachedValue = value
      cachedUntil = Date.now() + cacheMs
    }
    return value
  })
  pendingLookup = lookup
  try {
    return await lookup
  } finally {
    if (pendingLookup === lookup) pendingLookup = undefined
  }
}



