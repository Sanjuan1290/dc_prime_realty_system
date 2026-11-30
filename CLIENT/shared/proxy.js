// Cloudflare Pages proxy: individual upstreams, no browser-visible secrets.
import { normalizeUpstreamAvailability } from './upstreamAvailability.js'
const TIMEOUT = 120_000
const encoder = new TextEncoder()
let cachedSigningKey
let cachedSecret
const knownCookies = {
  hr: new Set(['hr_auth_session', 'hr_attendance_kiosk_session']),
  finance: new Set(['dc_finance_session']),
}
function filteredCookie(header, system) {
  const parts = String(header || '').split(';').map(s => s.trim()).filter(Boolean)
  return parts.filter(part => {
    const name = part.split('=')[0].trim()
    return knownCookies[system]?.has(name) || (system === 'system' && !knownCookies.hr.has(name) && !knownCookies.finance.has(name))
  }).join('; ')
}
function fail(requestId, code, message, status = 503) {
  return new Response(JSON.stringify({ code, message }), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Request-ID': requestId },
  })
}

async function signClientAddress(request, secret, requestId, headers) {
  const ip = request.headers.get('cf-connecting-ip')
  if (typeof secret !== 'string' || secret.length < 32 || !ip || !/^[\da-f:.]{3,45}$/i.test(ip)) return
  if (cachedSecret !== secret) {
    cachedSecret = secret
    cachedSigningKey = crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  }
  const at = String(Date.now())
  const signature = await crypto.subtle.sign('HMAC', await cachedSigningKey, encoder.encode([requestId, at, ip].join('\n')))
  headers.set('X-DC-Client-IP', ip)
  headers.set('X-DC-Proxy-At', at)
  headers.set('X-DC-Proxy-Signature', Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join(''))
}

export async function proxy({ request, env }, { originVar, prefix, system, timeoutMs = TIMEOUT }) {
  const requestId = crypto.randomUUID()
  const incoming = new URL(request.url)
  const start = Date.now()
  const logFailure = (status, route, recoveryProbe = false) => {
    if (status < 500 && status !== 429) return
    // Sample safely. The generated request ID is also sent to the upstream.
    if (!requestId.endsWith('00')) return
    console.warn(JSON.stringify({ event: 'api.proxy.error', service: system, requestId, status, route,
      durationMs: Date.now() - start, circuit: recoveryProbe ? 'half-open-probe' : 'unknown' }))
  }
  if (request.headers.get('x-dc-prime-proxy-hop') === '1') {
    logFailure(503, 'api')
    return fail(requestId, 'UPSTREAM_NOT_CONFIGURED', 'This application API is not configured.')
  }
  const configured = String(env[originVar] || '').trim()
  let origin
  try {
    origin = new URL(configured)
    const upstreamHost = origin.hostname.replace(/\.$/, '')
    if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.search || origin.hash
      || origin.username || origin.password || upstreamHost === incoming.hostname.replace(/\.$/, '')
      || upstreamHost.endsWith('.pages.dev') || upstreamHost === 'pages.dev') throw new Error('Invalid origin')
  } catch {
    logFailure(503, 'api')
    return fail(requestId, 'UPSTREAM_NOT_CONFIGURED', 'This application API is not configured.')
  }
  if (!incoming.pathname.startsWith(prefix + '/')) return fail(requestId, 'INVALID_API_PATH', 'Invalid API route.', 404)
  const path = incoming.pathname.slice(prefix.length)
  if (!/^\/api\/v1(?:\/|$)/.test(path)) return fail(requestId, 'INVALID_API_PATH', 'Unsupported API route.', 404)
  const target = new URL(path + incoming.search, origin)
  // This is a server-to-server API call. Browser fetch metadata, forwarding
  // chains and Cloudflare challenge cookies describe the Pages request, not
  // this new connection to Render. Forward only application headers.
  const headers = new Headers()
  for(const name of ['accept','content-type','authorization','origin','x-requested-with','if-match','range']){
    const value=request.headers.get(name);if(value)headers.set(name,value)
  }
  const health = /^\/api\/v1\/health\/?$/.test(path)
  const recoveryProbe = health && request.headers.get('x-dc-recovery-probe') === '1'
  if (recoveryProbe) headers.set('X-DC-Recovery-Probe', '1')
  headers.set('X-Request-ID', requestId)
  headers.set('X-DC-Prime-Proxy-Hop', '1')
  if (system === 'hr' && request.method === 'POST' && /^\/api\/v1\/employees\/\d+\/government-ids\/(?:types\/[a-z_]+|\d+)\/documents\/?$/.test(path)) {
    for (const name of ['x-document-name', 'x-replaces-document', 'x-replacement-reason']) {
      const value = request.headers.get(name)
      if (value) headers.set(name, value)
    }
  }
  headers.set('user-agent','dc-prime-pages-api/1.0')
  const cookies = filteredCookie(request.headers.get('cookie'), system)
  if (cookies) headers.set('cookie', cookies)
  headers.set('x-forwarded-host', incoming.host)
  headers.set('x-forwarded-proto', 'https')
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    await signClientAddress(request, env.API_PROXY_SHARED_SECRET, requestId, headers)
    const upstream = await normalizeUpstreamAvailability(await fetch(target, {
      method: request.method, headers,
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
      redirect: 'manual', signal: controller.signal,
    }))
    const responseHeaders = new Headers(upstream.headers)
    responseHeaders.set('X-Request-ID', requestId)
    for (const name of ['x-dc-client-ip', 'x-dc-proxy-at', 'x-dc-proxy-signature', 'x-dc-prime-proxy-hop']) responseHeaders.delete(name)
    responseHeaders.set('x-dc-prime-proxy',system)
    responseHeaders.delete('content-length')
    responseHeaders.set('cache-control', 'private, no-store')
    if (system === 'hr') {
      // HR server sets Path=/api/v1. Browser must return this cookie on
      // /hr-api/api/v1 requests for login to persist through Pages.
      const cookieHeaders = upstream.headers.getSetCookie?.() ?? upstream.headers.getAll?.('set-cookie') ?? [upstream.headers.get('set-cookie')]
      responseHeaders.delete('set-cookie')
      for (const cookie of cookieHeaders) {
        if (cookie) responseHeaders.append('set-cookie', cookie.replace(/;\s*Path=\/api\/v1(?=\/|;|$)/gi, '; Path=/hr-api/api/v1'))
      }
    }
    logFailure(upstream.status, health ? '/api/v1/health' : 'api', recoveryProbe)
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders })
  } catch (error) {
    logFailure(503, health ? '/api/v1/health' : 'api', recoveryProbe)
    return fail(requestId, 'SERVER_UNAVAILABLE', error?.name === 'AbortError' ? 'API request timed out.' : 'The API server is unavailable.')
  } finally {
    clearTimeout(timeout)
  }
}
