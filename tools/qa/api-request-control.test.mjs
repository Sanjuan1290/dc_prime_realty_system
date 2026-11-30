import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createApiCircuit, isApiOutage } from '../../CLIENT/shared/apiCircuit.js'
import { proxy } from '../../CLIENT/shared/proxy.js'
import { createRequestControl, getTrustedClientIp } from '../../SERVER/SYSTEM/utils/requestControl.js'
import { answer, page, virtualClock, withTabCoordination } from './api-load-control.mjs'

const circuit = (clock, options) => createApiCircuit({ service: 'System', healthUrl: '/health', isHealthy: data => data.ready === true,
  timers: clock.timers, now: clock.now, random: () => 0.5, page: page(), coordination: false, ...options })
const send = (client, path, method = 'GET') => client.guardedFetch(path, { method }, { key: method + ':' + path })

test('ordinary HTTP errors never retry, open the circuit, or schedule probes', async () => {
  const time = virtualClock()
  const requests = []
  const api = circuit(time, { fetcher(url) { requests.push(url); return answer(Number(url.slice(1)), { code: 'TEST' }) } })
  for (const status of [400, 401, 403, 404, 409, 422]) await send(api, '/' + status)
  await time.run(7_200_000)
  assert.equal(requests.length, 6)
  assert.equal(api.getSnapshot().mode, 'closed')
  assert.equal(isApiOutage({ status: 503, code: 'FINANCE_READ_ONLY' }), false)
  assert.equal(isApiOutage({ status: 503, code: 'UPSTREAM_NOT_CONFIGURED' }), true)
  api.dispose()
})

test('429 respects Retry-After and leaves other routes and services available', async () => {
  const time = virtualClock()
  const calls = []
  const api = circuit(time, { fetcher(url) { calls.push(url); return answer(url === '/one' ? 429 : 200, {}, { 'Retry-After': '63' }) } })
  await send(api, '/one')
  await time.run(62_500)
  await assert.rejects(send(api, '/one'), { status: 429, retryAfterSeconds: 1 })
  await send(api, '/other')
  await time.run(63_100)
  await send(api, '/one')
  assert.deepEqual(calls, ['/one', '/other', '/one'])
  assert.equal(api.getSnapshot().mode, 'closed')
  api.dispose()
})

for (const down of ['System', 'HR', 'Finance']) {
  test(down + ' outage preserves the other two APIs and never replays mutations', async () => {
    const time = virtualClock()
    const writes = []
    const calls = []
    let failed = true
    const apis = new Map()
    for (const service of ['System', 'HR', 'Finance']) {
      apis.set(service, circuit(time, { service, fetcher(url, options) {
        calls.push([service, url])
        if (options.method === 'POST') writes.push(url)
        return answer(service === down && failed ? 503 : 200, { ready: true })
      } }))
    }
    const broken = apis.get(down)
    const mutation = { System: '/payment', HR: '/release-payroll', Finance: '/imports/commit' }[down]
    await send(broken, mutation, 'POST')
    await send(broken, '/get')
    assert.equal(broken.getSnapshot().mode, 'open')
    await assert.rejects(send(broken, '/get'), { status: 503 })
    for (const [name, other] of apis) if (name !== down) {
      assert.equal((await send(other, '/get')).status, 200)
      assert.equal(other.getSnapshot().mode, 'closed')
    }
    await time.run(14_999)
    assert.equal(calls.filter(([, path]) => path === '/health').length, 0)
    await time.run(15_001)
    assert.equal(broken.getSnapshot().retryAt - time.start, 45_000)
    failed = false
    await time.run(45_001)
    assert.equal(broken.getSnapshot().mode, 'closed')
    assert.equal(calls.filter(([, path]) => path === '/health').length, 2)
    assert.deepEqual(writes, [mutation])
    apis.forEach(c => c.dispose())
  })
}

test('maintenance opens immediately, a hidden tab waits, and only valid JSON can recover it', async () => {
  const time = virtualClock()
  const tab = page()
  let probes = 0
  const api = circuit(time, { page: tab, fetcher(url) {
    if (url !== '/health') return answer(503, { code: 'MAINTENANCE_MODE' }, { 'Retry-After': '60' })
    if (++probes === 1) return new Response('<html>Fallback</html>', { headers: { 'Content-Type': 'text/html' } })
    return answer(200, { ready: true })
  } })
  await send(api, '/business')
  assert.equal(api.getSnapshot().reason, 'maintenance')
  assert.equal(api.getSnapshot().retryAt - time.start, 60_000)
  tab.hidden = true
  tab.dispatchEvent(new Event('visibilitychange'))
  await time.run(90_000)
  assert.equal(probes, 0)
  tab.hidden = false
  tab.dispatchEvent(new Event('visibilitychange'))
  tab.dispatchEvent(new Event('visibilitychange'))
  await time.run(90_001)
  assert.equal(probes, 1)
  assert.equal(api.getSnapshot().mode, 'open')
  assert.equal(api.getSnapshot().reason, 'maintenance')
  await time.run(120_001)
  assert.equal(probes, 2)
  assert.equal(api.getSnapshot().mode, 'closed')
  api.dispose()
})

test('cross-tab HR health leases are single flight and closed state reaches both tabs', async () => {
  await withTabCoordination(async () => {
    const time = virtualClock()
    let probes = 0
    const fetcher = async (url) => {
      if (url !== '/health') return answer(502)
      probes++
      await new Promise(resolve => time.timers.set(resolve, 1000))
      return answer(200, { ready: true })
    }
    const hr = circuit(time, { service: 'HR', coordination: true, fetcher })
    const kiosk = circuit(time, { service: 'HR', coordination: true, fetcher })
    await Promise.all([send(hr, '/auth/me'), send(kiosk, '/attendance-kiosk/session')])
    await time.run(15_001)
    assert.equal(probes, 1)
    await time.run(16_001)
    assert.equal(hr.getSnapshot().mode, 'closed')
    assert.equal(kiosk.getSnapshot().mode, 'closed')
    await time.run(240_000)
    assert.equal(probes, 1)
    hr.dispose()
    kiosk.dispose()
  })
})

function response() {
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200, locals: {}, headers: new Map(),
    getHeader(key) { return this.headers.get(key) },
    setHeader(key, value) { this.headers.set(key, value) },
    status(code) { this.statusCode = code; return this },
    json(value) { this.body = value; this.emit('finish'); return this },
  })
  return res
}

test('limits are observed by default and enforcing keeps user, report, public and kiosk budgets separate', () => {
  let now = Date.UTC(2026, 10, 30)
  const output = []
  const environment = { API_RATE_LIMIT_AUTH_READ: 2, API_RATE_LIMIT_REPORT: 1, API_RATE_LIMIT_KIOSK_SESSION: 1, API_RATE_LIMIT_PUBLIC_READ: 1 }
  const observer = createRequestControl('system', { env: environment, now: () => now, emit: value => output.push(value) })
  const enforcing = createRequestControl('system', { env: { ...environment, API_RATE_LIMIT_MODE: 'enforce', API_RATE_LIMIT_TRUST_EXPRESS_IP: 'true' }, now: () => now })
  const call = (control, path, handler = control.forUser, id = 11) => {
    const req = { originalUrl: path + '?private=QA-no-log', headers: {}, method: 'GET', ip: '192.0.2.1', authUser: { id }, route: { path: '/:id' } }
    const res = response()
    control.observe(req, res, () => handler(req, res, () => res.emit('finish')))
    return res
  }
  for (let i = 0; i < 3; i++) assert.equal(call(observer, '/api/v1/projects/299').statusCode, 200)
  observer.flush()
  assert.equal(output[0].routes[0].route, '/api/v1/projects/:id')
  assert.equal(output[0].routes[0].rateLimits['would-block'], 1)
  assert.doesNotMatch(JSON.stringify(output), /299|QA-no-log|192\.0\.2\.1/)
  assert.equal(call(enforcing, '/api/v1/projects/299').statusCode, 200)
  assert.equal(call(enforcing, '/api/v1/projects/299').statusCode, 200)
  const limited = call(enforcing, '/api/v1/projects/299')
  assert.equal(limited.statusCode, 429)
  assert.equal(limited.getHeader('Retry-After'), '60')
  assert.equal(limited.getHeader('X-RateLimit-Remaining'), '0')
  assert.equal(call(enforcing, '/api/v1/projects/299', enforcing.forUser, 12).statusCode, 200)
  assert.equal(call(enforcing, '/api/v1/projects/reports').statusCode, 200)
  assert.equal(call(enforcing, '/api/v1/projects/reports').statusCode, 429)
  assert.equal(call(enforcing, '/api/v1/system-status', enforcing.forPublic).statusCode, 200)
  assert.equal(call(enforcing, '/api/v1/system-status', enforcing.forPublic).statusCode, 429)
  assert.equal(enforcing.allowKiosk({}, response(), 'station-1'), true)
  assert.equal(enforcing.allowKiosk({}, response(), 'station-1'), false)
  assert.equal(enforcing.allowKiosk({}, response(), 'station-2'), true)
  now += 60_000
  assert.equal(call(enforcing, '/api/v1/projects/299').statusCode, 200)
  observer.close()
  enforcing.close()
})

test('Pages rejects loops, sends only one request, signs the edge address, preserves status and HR cookies', async () => {
  const secret = 'qa-generated-shared-value-0123456789'
  const opts = { system: 'hr', originVar: 'HR_API_ORIGIN', prefix: '/hr-api' }
  let calls = 0
  const originalFetch = globalThis.fetch
  const request = new Request('https://platform.example/hr-api/api/v1/auth/me', { headers: {
    'CF-Connecting-IP': '192.0.2.23', Cookie: 'token=system; hr_auth_session=fixture', 'X-DC-Client-IP': '203.0.113.99',
  } })
  globalThis.fetch = async (url, { headers, redirect }) => {
    calls++
    assert.equal(String(url), 'https://render.example/api/v1/auth/me')
    assert.equal(redirect, 'manual')
    assert.equal(headers.get('cookie'), 'hr_auth_session=fixture')
    const req = { headers: Object.fromEntries(headers), ip: '203.0.113.2' }
    assert.equal(getTrustedClientIp(req, { API_PROXY_SHARED_SECRET: secret }), '192.0.2.23')
    req.headers['x-dc-client-ip'] = '203.0.113.99'
    assert.equal(getTrustedClientIp(req, { API_PROXY_SHARED_SECRET: secret }), '203.0.113.2')
    const result = new Response('fixture', { status: 429, headers: {
      'Retry-After': '63', 'X-Request-ID': headers.get('x-request-id'), 'x-dc-proxy-signature': 'should-not-return',
    } })
    result.headers.append('Set-Cookie', 'hr_auth_session=fixture; Path=/api/v1; HttpOnly')
    result.headers.append('Set-Cookie', 'hr_attendance_kiosk_session=fixture; Path=/api/v1; HttpOnly')
    return result
  }
  try {
    for (const upstream of ['https://platform.example', 'https://build.project.pages.dev']) {
      assert.equal((await proxy({ request, env: { HR_API_ORIGIN: upstream } }, opts)).status, 503)
    }
    const recursive = new Request(request, { headers: { 'X-DC-Prime-Proxy-Hop': '1' } })
    assert.equal((await proxy({ request: recursive, env: { HR_API_ORIGIN: 'https://render.example' } }, opts)).status, 503)
    assert.equal(calls, 0)
    const result = await proxy({ request, env: { HR_API_ORIGIN: 'https://render.example', API_PROXY_SHARED_SECRET: secret } }, opts)
    assert.equal(calls, 1)
    assert.equal(result.status, 429)
    assert.equal(result.headers.get('Retry-After'), '63')
    assert.match(result.headers.get('X-Request-ID'), /^[\da-f-]{36}$/)
    assert.equal(result.headers.get('x-dc-proxy-signature'), null)
    assert.equal(result.headers.getSetCookie().length, 2)
    assert.ok(result.headers.getSetCookie().every(cookie => cookie.includes('Path=/hr-api/api/v1')))
  } finally { globalThis.fetch = originalFetch }
})

test('standalone deployment middleware copies are identical apart from service identity', () => {
  const paths = ['SERVER/SYSTEM/utils/requestControl.js', 'SERVER/HR/middleware/requestControl.js', 'SERVER/FINANCE/src/requestControl.js']
  const contents = paths.map(path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
    .replace(/createRequestControl\('(system|hr|finance)'\)\s*$/, ''))
  assert.equal(contents[0], contents[1])
  assert.equal(contents[0], contents[2])
})

test('System and HR do not queue writes for automatic dispatch when the browser reconnects', () => {
  for (const service of ['SYSTEM', 'HR']) {
    const main = readFileSync(new URL(`../../CLIENT/${service}/src/main.jsx`, import.meta.url), 'utf8')
    assert.match(main, /mutations:\s*\{\s*retry:\s*false,\s*networkMode:\s*'always'/)
  }
})
