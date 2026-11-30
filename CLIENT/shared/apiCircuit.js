import { getRenderStartupError, getRetryAfterSeconds } from './upstreamAvailability.js'

const unavailableCodes = new Set(['SERVER_UNAVAILABLE', 'SERVER_WAKING_UP', 'REQUEST_TIMEOUT', 'API_ROUTING_UNAVAILABLE'])
const plannedCode = 'MAINTENANCE_MODE'
const featureUnavailable = new Set([
  'API_ACCESS_BLOCKED', 'ATTENDANCE_KIOSK_NOT_CONFIGURED', 'DATA_INTEGRITY_PIN_NOT_CONFIGURED',
  'EMAIL_NOT_CONFIGURED', 'FINANCE_READ_ONLY', 'HR_READ_ONLY', 'HR_SIGNED_RECEIPTS_PENDING', 'IMPORT_DISABLED',
])

export const isApiOutage = error =>
  unavailableCodes.has(error?.code) || error?.code === plannedCode || [502, 504].includes(error?.status) ||
  (error?.status === 503 && !featureUnavailable.has(error?.code))

export class AvailabilityError extends Error {
  constructor(message, options) {
    super(message)
    Object.assign(this, options)
  }
}

const retryAfter = response => getRetryAfterSeconds(response.headers.get('retry-after'))
const jsonType = response => /\bapplication\/(?:[\w.+-]+\+)?json\b/i.test(response.headers.get('content-type') || '')
const htmlType = response => /\btext\/html\b/i.test(response.headers.get('content-type') || '')

export function createApiCircuit({
  service, healthUrl, isHealthy, fetcher = (...args) => fetch(...args), now = Date.now, random = Math.random,
  timers = { set: (...args) => setTimeout(...args), clear: id => clearTimeout(id) },
  delays = [15_000, 30_000, 60_000, 120_000, 300_000], threshold = 2, failureWindow = 30_000,
  page = typeof document === 'undefined' ? null : document, coordination = typeof window !== 'undefined',
} = {}) {
  let state = { mode: 'closed', reason: '', message: '', retryAt: 0, recovered: 0 }
  let attempt = 0, failedAt = 0, failures = 0, confirmationAt = 0, timer, pending, version = 0, observedAt = 0
  let channel
  let disposed = false
  const listeners = new Set()
  const throttled = new Map()
  const visible = () => !page?.hidden
  const publish = (next) => {
    state = next
    for (const listener of listeners) listener(state)
    schedule()
  }
  const share = () => {
    observedAt = now()
    channel?.postMessage({ mode: state.mode, reason: state.reason, retryAt: state.retryAt, attempt, at: observedAt })
  }
  const delay = (index, retrySeconds) => {
    const base = delays[Math.min(index, delays.length - 1)]
    return Math.max(retrySeconds * 1000, Math.min(delays.at(-1), Math.round(base * (0.85 + random() * 0.3))))
  }
  const open = ({ code, message, retryAfterSeconds = 0 }) => {
    const planned = code === plannedCode || state.reason === 'maintenance'
    version++
    confirmationAt = 0
    const retryAt = now() + delay(attempt++, retryAfterSeconds)
    publish({ ...state, mode: 'open', reason: planned ? 'maintenance' : 'outage', retryAt,
      message: planned ? (code === plannedCode ? message : state.message) : message })
    share()
  }
  const recover = (notify = true) => {
    attempt = 0
    failures = 0
    confirmationAt = 0
    version++
    publish({ mode: 'closed', reason: '', message: '', retryAt: 0, recovered: state.recovered + 1 })
    if (notify) share()
  }
  function schedule() {
    timers.clear(timer)
    const due = state.mode === 'open' ? state.retryAt : confirmationAt
    if (!disposed && page && due && visible() && !pending) timer = timers.set(probe, Math.max(0, due - now()))
  }

  function probeIsDue() {
    const due = state.mode === 'open' ? state.retryAt : confirmationAt
    return !disposed && visible() && due && now() >= due
  }

  async function runProbe() {
    if (!probeIsDue()) return
    const checkingVersion = version
    publish({ ...state, mode: 'half-open' })
    const controller = new AbortController()
    const timeout = timers.set(() => controller.abort(), 20_000)
    try {
      const response = await fetcher(typeof healthUrl === 'function' ? healthUrl() : healthUrl, {
        credentials: 'include', cache: 'no-store', headers: { Accept: 'application/json', 'X-DC-Recovery-Probe': '1' }, signal: controller.signal,
      })
      const data = jsonType(response) ? await response.json().catch(() => null) : null
      if (disposed || checkingVersion !== version) return
      const readiness = response.ok && data && isHealthy(data)
      const maintenance = data?.availability?.status === 'maintenance' || data?.code === plannedCode
      if (maintenance) {
        open({ code: plannedCode, message: data.availability?.maintenanceMessage || data.message, retryAfterSeconds: retryAfter(response) })
      } else if (readiness) {
        recover()
      } else {
        open({ code: 'SERVER_UNAVAILABLE', message: 'The service is still unavailable.', retryAfterSeconds: retryAfter(response) })
      }
    } catch {
      if (!disposed && checkingVersion === version) open({ code: 'SERVER_UNAVAILABLE', message: 'Could not check service availability.' })
    } finally { timers.clear(timeout) }
  }

  function probe() {
    if (pending) return pending
    if (!probeIsDue()) return Promise.resolve()
    const locks = coordination && channel && globalThis.navigator?.locks
    pending = Promise.resolve().then(() => locks ? locks.request(`dc-prime-health:${service}`, { ifAvailable: true }, lock => {
      if (lock) return runProbe()
      // The owner normally broadcasts its result. Retry the lease if it closes.
      if (!probeIsDue()) return
      if (state.mode === 'open') publish({ ...state, retryAt: now() + 2_000 })
      else confirmationAt = now() + 2_000
    }).catch(() => runProbe()) : runProbe()).finally(() => { pending = null; schedule() })
    return pending
  }

  const before = (key, { allowDuringMaintenance = false } = {}) => {
    const rateUntil = throttled.get(key)
    if (rateUntil > now()) throw new AvailabilityError('Too many requests. Please wait before trying again.', {
      code: 'RATE_LIMITED', status: 429, retryAfterSeconds: Math.ceil((rateUntil - now()) / 1000),
    })
    if (rateUntil) throttled.delete(key)
    if (state.mode !== 'closed' && !(allowDuringMaintenance && state.reason === 'maintenance')) {
      throw new AvailabilityError(state.message || `${service} is temporarily unavailable.`, {
        status: 503, code: state.reason === 'maintenance' ? plannedCode : 'SERVER_UNAVAILABLE',
        retryAfterSeconds: Math.max(1, Math.ceil((state.retryAt - now()) / 1000)),
      })
    }
    return { version, key }
  }
  const record = (request, error) => {
    if (!request) return
    if (error?.status === 429 && error.code !== 'API_ACCESS_BLOCKED') {
      if (throttled.size >= 256) throttled.delete(throttled.keys().next().value)
      throttled.set(request.key, now() + (error.retryAfterSeconds || 60) * 1000)
      if (error.code !== 'SERVER_WAKING_UP') return
    }
    if (request.version !== version || state.mode !== 'closed') return
    if (!error) {
      failures = 0
      confirmationAt = 0
      schedule()
      return
    }
    if (!isApiOutage(error)) return
    failures = now() - failedAt <= failureWindow ? failures + 1 : 1
    failedAt = now()
    if (error.code === plannedCode || failures >= threshold) open(error)
    else {
      confirmationAt = now() + delay(0, error.retryAfterSeconds || 0)
      schedule()
    }
  }

  const guardedFetch = async (url, options, { key, json = true, allowDuringMaintenance = false } = {}) => {
    const request = before(key, { allowDuringMaintenance })
    let response
    try { response = await fetcher(url, options) }
    catch (error) {
      record(request, { code: error.name === 'AbortError' ? 'REQUEST_TIMEOUT' : 'SERVER_UNAVAILABLE' })
      throw error
    }
    if ((response.ok && json && !jsonType(response) && htmlType(response)) || (response.status === 405 && htmlType(response))) {
      const error = new AvailabilityError('The website could not reach the API route.', { status: 503, code: 'API_ROUTING_UNAVAILABLE' })
      record(request, error)
      await response.body?.cancel().catch(() => {})
      throw error
    }
    if (response.ok) record(request, null)
    else if ([429, 502, 503, 504].includes(response.status)) {
      const provider = getRenderStartupError(response)
      const data = jsonType(response) ? await response.clone().json().catch(() => ({})) : {}
      const code = provider?.code || data?.code || data?.error?.code
      record(request, { status: response.status, code, message: typeof data?.message === 'string' ? data.message.slice(0, 500) : '',
        retryAfterSeconds: Math.max(retryAfter(response), getRetryAfterSeconds(data?.retryAfterSeconds ?? data?.error?.retryAfterSeconds), provider?.retryAfterSeconds || 0) })
    } else if (response.status >= 400 && response.status < 500 && jsonType(response)) record(request, null)
    return response
  }

  if (coordination && typeof BroadcastChannel === 'function') {
    try {
      channel = new BroadcastChannel(`dc-prime-availability:${service}`)
      channel.onmessage = ({ data }) => {
        if (data?.mode === 'hello') {
          if (state.mode === 'open') channel.postMessage({ mode: 'open', reason: state.reason, retryAt: state.retryAt, attempt, at: observedAt })
          return
        }
        if (!Number.isFinite(data?.at) || data.at < observedAt || data.at > now() + 5_000) return
        if (data.mode === 'closed' && (state.mode !== 'closed' || confirmationAt)) recover(false)
        else if (data.mode === 'open' && Number.isFinite(data.retryAt) && data.retryAt > now()) {
          confirmationAt = 0
          attempt = Math.min(Math.max(1, Number(data.attempt) || 1), delays.length)
          version++
          publish({ ...state, mode: 'open', retryAt: data.retryAt, message: '', reason: data.reason === 'maintenance' ? 'maintenance' : 'outage' })
        }
        observedAt = data.at
      }
      channel.postMessage({ mode: 'hello' })
    } catch { channel = undefined }
  }
  page?.addEventListener('visibilitychange', schedule)
  return {
    before, record, guardedFetch, probe,
    getSnapshot: () => state,
    subscribe(callback) { listeners.add(callback); return () => listeners.delete(callback) },
    watch(reason, retryAt = 0) {
      if (state.mode !== 'closed' || confirmationAt) return
      open({ code: reason === 'maintenance' ? plannedCode : 'SERVER_UNAVAILABLE', retryAfterSeconds: Math.max(0, (retryAt - now()) / 1000) })
    },
    dispose() {
      disposed = true
      timers.clear(timer)
      page?.removeEventListener('visibilitychange', schedule)
      channel?.close()
      channel = undefined
      listeners.clear()
    },
  }
}
