// Cloudflare Pages proxy: individual upstreams, no browser-visible secrets.
import { normalizeUpstreamAvailability } from './upstreamAvailability.js'
const TIMEOUT = 120_000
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
function fail(code, message, status = 503) {
  return new Response(JSON.stringify({ code, message }), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}
export async function proxy({ request, env }, { originVar, prefix, system }) {
  const configured = String(env[originVar] || '').trim()
  let origin
  try {
    origin = new URL(configured)
    if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('Invalid origin')
  } catch {
    return fail('UPSTREAM_NOT_CONFIGURED', 'This application API is not configured.')
  }
  const incoming = new URL(request.url)
  if (!incoming.pathname.startsWith(prefix + '/')) return fail('INVALID_API_PATH', 'Invalid API route.', 404)
  const path = incoming.pathname.slice(prefix.length)
  if (!/^\/api\/v1(?:\/|$)/.test(path)) return fail('INVALID_API_PATH', 'Unsupported API route.', 404)
  const target = new URL(path + incoming.search, origin)
  // This is a server-to-server API call. Browser fetch metadata, forwarding
  // chains and Cloudflare challenge cookies describe the Pages request, not
  // this new connection to Render. Forward only application headers.
  const headers = new Headers()
  for(const name of ['accept','content-type','authorization','origin','x-requested-with','if-match','range']){
    const value=request.headers.get(name);if(value)headers.set(name,value)
  }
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
  const timeout = setTimeout(() => controller.abort(), TIMEOUT)
  try {
    const upstream = await normalizeUpstreamAvailability(await fetch(target, {
      method: request.method, headers,
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
      redirect: 'manual', signal: controller.signal,
    }))
    const responseHeaders = new Headers(upstream.headers)
    responseHeaders.set('x-dc-prime-proxy',system)
    responseHeaders.delete('content-length')
    responseHeaders.set('cache-control', 'private, no-store')
    if (system === 'hr') {
      // HR server sets Path=/api/v1. Browser must return this cookie on
      // /hr-api/api/v1 requests for login to persist through Pages.
      const setCookie = upstream.headers.get('set-cookie')
      if (setCookie) responseHeaders.set('set-cookie', setCookie.replace(/;\s*Path=\/api\/v1(?=\/|;|$)/gi, '; Path=/hr-api/api/v1'))
    }
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders })
  } catch (error) {
    return fail('SERVER_UNAVAILABLE', error?.name === 'AbortError' ? 'API request timed out.' : 'The API server is unavailable.')
  } finally {
    clearTimeout(timeout)
  }
}
