import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'

// Keep the standalone deployment copies identical. Each Render service has its own root.
const minute = 60_000
const headerNames = ['X-Request-ID', 'X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset', 'Retry-After']
export const requestControlHeaders = headerNames.join(', ')
export const requestControlHeaderNames = headerNames
const defaults = {
  read: ['AUTH_READ', 300],
  write: ['AUTH_WRITE', 60],
  report: ['REPORT', 5],
  publicRead: ['PUBLIC_READ', 60],
  publicWrite: ['PUBLIC_WRITE', 10],
  kiosk: ['KIOSK_SESSION', 30],
  userIp: ['AUTH_IP', 1800],
}
const apiPrefix = /^\/api\/v1\/(finance|user|auth|projects|workflow|notifications|data-integrity|documents|audit-logs|system-settings|system-status|company-finances|accredited|seller-groups|employees|attendance|employee-payroll|attendance-kiosk|public\/buyer-forms|internal\/finance|webhooks\/cloudinary)(?:\/|$)/
const initialRoutes = new Set([
  '/', '/api/v1/health', '/api/v1/live', '/api/v1/system-status',
  '/api/v1/user/me', '/api/v1/user/login', '/api/v1/auth/me', '/api/v1/auth/login',
  '/api/v1/attendance-kiosk/session', '/api/v1/notifications/payment-dues',
  '/api/v1/notifications/documents', '/api/v1/workflow/reviews',
])
const reportRoutes = /^(?:finance\/(?:reports|dashboard|reconciliation)|employee-payroll\/(?:reports|summary-export|finance-export)|attendance\/export-data|accredited\/export|company-finances\/transactions\/export|audit-logs\/report\/(?:data|cases)|projects\/(?:reports|lot-projects\/[^/]+\/(?:reports|listing-bulk\/export|price-list)))(?:\/|$)/
const safeId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const safeMethod = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/
const pathOf = req => (req.originalUrl || req.path || '').split('?')[0]

function signedIp(req, env) {
  const secret = env.API_PROXY_SHARED_SECRET
  const ip = req.headers?.['x-dc-client-ip']
  const at = req.headers?.['x-dc-proxy-at']
  const signature = req.headers?.['x-dc-proxy-signature']
  const id = req.headers?.['x-request-id']
  if (!secret || secret.length < 32 || typeof ip !== 'string' || !isIP(ip)
    || !/^\d{13}$/.test(at || '') || Math.abs(Date.now() - Number(at)) > 120_000
    || !safeId.test(id || '') || !/^[\da-f]{64}$/.test(signature || '')) return null
  const expected = createHmac('sha256', secret).update([id, at, ip].join('\n')).digest()
  return timingSafeEqual(expected, Buffer.from(signature, 'hex')) ? ip : null
}

export function getTrustedClientIp(req, env = process.env) {
  // Express evaluates its explicit trust-proxy configuration. Never read an
  // arbitrary forwarding chain or a Cloudflare header supplied to Render.
  return signedIp(req, env) || req.ip || req.socket?.remoteAddress || 'unknown'
}

function routeTemplate(req, path) {
  const template = req.route?.path
  if (typeof template !== 'string') return initialRoutes.has(path) ? path : 'unmatched'
  if (template.startsWith('/api/v1/')) return template
  const base = apiPrefix.exec(path)?.[1]
  return base ? '/api/v1/' + base + (template === '/' ? '' : template) : 'unmatched'
}

export function createRequestControl(service, { env = process.env, now = Date.now, emit = data => console.info(JSON.stringify(data)) } = {}) {
  const enforce = env.API_RATE_LIMIT_MODE === 'enforce'
  const limits = Object.fromEntries(Object.entries(defaults).map(([group, [name, fallback]]) => {
    const value = Number(env['API_RATE_LIMIT_' + name])
    return [group, Number.isSafeInteger(value) && value > 0 ? value : fallback]
  }))
  const buckets = new Map()
  const totals = new Map()
  let sweepAt = 0
  let sampledErrors = 0

  const flush = () => {
    sampledErrors = 0
    if (!totals.size) return
    const routes = [...totals.values()].sort((a, b) => b.requests - a.requests).slice(0, 10)
    emit({ event: 'api.request.summary', service, windowSeconds: 60, rateLimitMode: enforce ? 'enforce' : 'observe', routes })
    totals.clear()
  }
  const metricsTimer = setInterval(flush, minute)
  metricsTimer.unref()

  function observe(req, res, next) {
    const path = pathOf(req)
    if (!path.startsWith('/api/v1/')) return next()
    const started = now()
    const id = req.headers?.['x-request-id']
    const requestId = safeId.test(id || '') ? id : randomUUID()
    res.setHeader('X-Request-ID', requestId)
    const finish = status => {
      const route = routeTemplate(req, path)
      const method = safeMethod.test(req.method) ? req.method : 'OTHER'
      const trace = method + ' ' + route
      const sample = totals.get(trace) || {
        method, route, requests: 0, durationMsTotal: 0, durationMsMax: 0, statuses: {}, rateLimits: {}, recoveryProbes: 0,
      }
      const durationMs = Math.max(0, now() - started)
      sample.requests++
      sample.durationMsTotal += durationMs
      sample.durationMsMax = Math.max(sample.durationMsMax, durationMs)
      sample.statuses[status] = (sample.statuses[status] || 0) + 1
      const outcome = status === 429 ? 'blocked' : (res.locals.apiRateLimitOutcome || 'unlimited')
      sample.rateLimits[outcome] = (sample.rateLimits[outcome] || 0) + 1
      const recoveryProbe = req.headers?.['x-dc-recovery-probe'] === '1' && route === '/api/v1/health'
      if (recoveryProbe) sample.recoveryProbes++
      if (status >= 500 || status === 429) {
        const error = { requestId, status, durationMs, rateLimit: outcome, circuit: recoveryProbe ? 'half-open-probe' : 'unknown' }
        sample.errorSample ||= error
        if (requestId.endsWith('00') && sampledErrors < 120) {
          sampledErrors++
          emit({ event: 'api.request.sample', service, method, route, ...error })
        }
      }
      totals.set(trace, sample)
    }
    res.once('finish', () => finish(res.statusCode))
    res.once('close', () => { if (!res.writableFinished) finish(499) })
    return next()
  }

  function allow(req, res, group, key, { limit = limits[group], window = minute, ipScoped = false } = {}) {
    if (!key) return true
    res.locals ??= {}
    const time = now()
    if (time >= sweepAt) {
      for (const [id, bucket] of buckets) if (bucket.until <= time) buckets.delete(id)
      sweepAt = time + minute
    }
    const id = group + ':' + key
    let bucket = buckets.get(id)
    if (!bucket || bucket.until <= time) bucket = { count: 0, until: time + window }
    if (!buckets.has(id) && buckets.size >= 50_000) {
      res.locals.apiRateLimitOutcome = 'storage-capacity'
      return true
    }
    bucket.count++
    buckets.set(id, bucket)
    const canEnforce = enforce && (!ipScoped || signedIp(req, env) || env.API_RATE_LIMIT_TRUST_EXPRESS_IP === 'true')
    const overLimit = bucket.count > limit
    if (res.locals.apiRateLimitOutcome !== 'would-block') res.locals.apiRateLimitOutcome = overLimit ? 'would-block' : 'allowed'
    if (!canEnforce) return true
    for (const [name, value] of [
      ['X-RateLimit-Limit', limit],
      ['X-RateLimit-Remaining', Math.max(0, limit - bucket.count)],
      ['X-RateLimit-Reset', Math.ceil(bucket.until / 1000)],
    ]) if (overLimit || !res.getHeader(name)) res.setHeader(name, String(value))
    if (!overLimit) return true
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.until - time) / 1000))
    res.setHeader('Retry-After', String(retryAfterSeconds))
    res.status(429).json({ code: 'RATE_LIMITED', message: 'Too many requests. Please wait before trying again.', retryAfterSeconds })
    return false
  }

  const safeRead = req => ['GET', 'HEAD'].includes(req.method)
  const control = {
    observe,
    allowUser(req, res) {
      res.locals ??= {}
      const userId = req.authUser?.id ?? req.financeUser?.id
      if (!userId || res.locals.apiUserRateChecked) return true
      const route = pathOf(req).replace(/^\/api\/v1\//, '')
      if (/^(?:user|auth)\/logout\/?$/.test(route)) return true
      res.locals.apiUserRateChecked = true
      const group = reportRoutes.test(route) ? 'report' : safeRead(req) ? 'read' : 'write'
      return allow(req, res, group, String(userId))
        && allow(req, res, 'userIp', getTrustedClientIp(req, env), { ipScoped: true })
    },
    forUser(req, res, next) {
      if (control.allowUser(req, res)) return next()
    },
    forPublic(req, res, next) {
      const group = safeRead(req) ? 'publicRead' : 'publicWrite'
      if (allow(req, res, group, getTrustedClientIp(req, env), { ipScoped: true })) return next()
    },
    forLogin(limit, window) {
      return (req, res, next) => {
        const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
        if (!email || email.length > 254) return next()
        const key = getTrustedClientIp(req, env) + ':' + email
        if (allow(req, res, 'loginIdentity', key, { limit, window, ipScoped: true })) return next()
      }
    },
    allowKiosk(req, res, nonce) { return allow(req, res, 'kiosk', nonce) },
    flush,
    close() { clearInterval(metricsTimer) },
  }
  return control
}

export const requestControl = createRequestControl('finance')
