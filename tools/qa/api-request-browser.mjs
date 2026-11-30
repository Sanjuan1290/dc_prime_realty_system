import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { readFileSync, statSync } from 'node:fs'
import { resolve, extname, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { proxy } from '../../CLIENT/shared/proxy.js'

const root = fileURLToPath(new URL('../../CLIENT/', import.meta.url))
const applications = ['system', 'hr', 'finance']
const apiPrefixes = { system: '', hr: '/hr-api', finance: '/finance-api' }
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml' }
const started = Date.UTC(2026, 10, 30)
const originalFetch = globalThis.fetch
const issues = []
let scenario
const record = (predicate) => scenario.requests.filter(predicate)
const reads = (service, path) => record(r => r.service === service && r.path === '/api/v1' + path && r.method === 'GET')
const writes = path => record(r => r.path === '/api/v1' + path && r.method === 'POST')

globalThis.fetch = async (url, request) => {
  const target = new URL(url)
  const service = target.hostname.split('.')[0]
  assert.equal(target.hostname, service + '.fixture.invalid')
  assert.ok(applications.includes(service))
  const path = target.pathname
  const method = request.method
  scenario.requests.push({ service, path, method })
  const data = (content, status) => Response.json(content, { status })
  if (scenario.down.has(service)) return data({ code: 'SERVER_UNAVAILABLE', message: 'QA backend unavailable.' }, 503)
  if (path === '/api/v1/health') {
    if (service === 'system') return data({ status: 'success', availability: {
      status: scenario.maintenance ? 'maintenance' : 'active', maintenanceMessage: 'QA scheduled maintenance.',
    } })
    if (service === 'hr') return data({ service: 'hr', success: true, status: 'ok' })
    return data({ service: 'finance', ok: true })
  }
  if (path === '/api/v1/system-status') return data({ status: 'active' })
  if (path === '/api/v1/user/me' || path === '/api/v1/auth/me') return data({ code: 'NOT_AUTHENTICATED' }, 401)
  if (path === '/api/v1/attendance-kiosk/session') return data({ success: true, unlocked: scenario.unlocked, expiresAt: scenario.expiresAt })
  if (path === '/api/v1/attendance-kiosk/unlock') {
    scenario.unlocked = true
    return data({ success: true, unlocked: true, expiresAt: scenario.expiresAt })
  }
  if (path === '/api/v1/attendance-kiosk/lock') {
    scenario.unlocked = false
    return data({ success: true, unlocked: false })
  }
  if (path === '/api/v1/attendance-kiosk/scan') {
    scenario.unlocked = false
    return data({ code: 'ATTENDANCE_PIN_REQUIRED' }, 401)
  }
  return data({ code: 'ROUTE_NOT_IN_FIXTURE' }, 404)
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost')
    const service = applications.find(app => url.pathname.startsWith(apiPrefixes[app] + '/api/v1/'))
    if (service) {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = Buffer.concat(chunks)
      const response = await proxy({ request: new Request(url, { method: req.method, headers: req.headers, ...(body.length ? { body } : {}) }),
        env: { API_ORIGIN: 'https://' + service + '.fixture.invalid' },
      }, { system: service, prefix: apiPrefixes[service], originVar: 'API_ORIGIN' })
      const headers = Object.fromEntries(response.headers)
      res.writeHead(response.status, headers)
      res.end(Buffer.from(await response.arrayBuffer()))
      return
    }
    const subapp = url.pathname.split('/')[1]
    if (!applications.includes(subapp)) { res.writeHead(404); res.end(); return }
    const assets = resolve(root, subapp.toUpperCase(), 'dist')
    let file = resolve(assets, '.' + decodeURIComponent(url.pathname.slice(subapp.length + 1)))
    if (file !== assets && !file.startsWith(assets + sep)) { res.writeHead(403); res.end(); return }
    try { if (!statSync(file).isFile()) file = resolve(assets, 'index.html') } catch { file = resolve(assets, 'index.html') }
    res.setHeader('Content-Type', mime[extname(file)] || 'application/octet-stream')
    res.end(readFileSync(file))
  } catch (error) { res.writeHead(500); res.end(error.message) }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const address = 'http://127.0.0.1:' + server.address().port
let browser

async function open(context, path) {
  const tab = await context.newPage()
  tab.setDefaultTimeout(8000)
  tab.on('pageerror', error => issues.push(error.message))
  await tab.clock.install({ time: started })
  // Keep the four test tabs eligible for probes even when Chromium groups
  // them in one foreground window. Hidden-page behavior is tested separately.
  await tab.addInitScript(() => { Object.defineProperty(document, 'hidden', { get: () => false }) })
  await tab.route('**/*', route => route.request().url().startsWith(address) ? route.continue() : route.abort())
  await tab.goto(address + path, { waitUntil: 'networkidle' })
  return tab
}

async function waitForRequests(predicate) {
  const deadline = Date.now() + 4000
  while (!predicate() && Date.now() < deadline) await new Promise(done => setTimeout(done, 25))
  assert.ok(predicate(), JSON.stringify(scenario.requests))
}

try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.QA_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  for (const service of applications) {
    scenario = { down: new Set([service]), requests: [] }
    const context = await browser.newContext()
    const [system, hr, kiosk, finance] = await Promise.all([
      open(context, '/system/portal'), open(context, '/hr/login'), open(context, '/hr/kiosk'), open(context, '/finance/'),
    ])
    try { await kiosk.getByRole('heading', { name: 'Unlock Attendance' }).waitFor() } catch (error) {
      console.error(JSON.stringify({ body: await kiosk.locator('body').innerText(), url: kiosk.url(), issues, requests: scenario.requests }))
      throw error
    }
    assert.equal(reads('hr', '/attendance-kiosk/session').length, 1)
    assert.ok(reads('system', '/user/me').length)
    assert.ok(reads('hr', '/auth/me').length)
    assert.ok(reads('finance', '/auth/me').length)
    const affected = { system: [system], hr: [hr, kiosk], finance: [finance] }[service]
    const recovered = Promise.race(affected.map(tab => tab.waitForResponse(
      response => new URL(response.url()).pathname.endsWith('/health') && response.ok(),
    )))
    scenario.down.clear()
    await Promise.all([system, hr, kiosk, finance].map(tab => tab.clock.fastForward(18_000)))
    await recovered
    await waitForRequests(() => reads(service, service === 'system' ? '/user/me' : '/auth/me').length === 2)
    if (service === 'hr') await waitForRequests(() => reads('hr', '/attendance-kiosk/session').length === 2)
    assert.equal(reads(service, '/health').length, 1, JSON.stringify(scenario.requests))
    for (const name of applications.filter(name => name !== service)) assert.equal(reads(name, '/health').length, 0)
    assert.equal(record(r => r.method === 'POST').length, 0)
    console.log('PASS', service, 'independent outage and recovery with four browser tabs', JSON.stringify(scenario.requests))
    await context.close()
  }

  scenario = { down: new Set(), requests: [], maintenance: true }
  const systemContext = await browser.newContext()
  const recovery = await open(systemContext, '/system/server-down')
  await recovery.getByRole('heading', { name: 'We could not connect to the internal system' }).waitFor()
  await recovery.clock.fastForward(18_000)
  await recovery.waitForURL('**/system/maintenance')
  assert.equal(reads('system', '/health').length, 1)
  scenario.maintenance = false
  await recovery.clock.fastForward(40_000)
  await recovery.waitForURL('**/system/portal')
  assert.equal(reads('system', '/health').length, 2)
  await systemContext.close()
  console.log('PASS one System recovery timer handles Server Down, Maintenance, and return to sign-in')

  scenario = { down: new Set(), requests: [], unlocked: false, expiresAt: started + 7_320_000 }
  const context = await browser.newContext()
  const kiosk = await open(context, '/hr/kiosk')
  await kiosk.getByRole('heading', { name: 'Unlock Attendance' }).waitFor()
  await kiosk.clock.fastForward(7_200_000)
  await kiosk.waitForLoadState('networkidle')
  assert.equal(reads('hr', '/attendance-kiosk/session').length, 1)
  const unlock = async expectedReads => {
    const fresh = kiosk.waitForResponse(r => r.url().endsWith('/attendance-kiosk/session'))
    await kiosk.getByPlaceholder('Enter kiosk password').fill('qa-kiosk-password')
    await kiosk.locator('form button[type=submit]').click()
    await kiosk.getByRole('button', { name: 'Lock Station' }).waitFor()
    await fresh
    assert.equal(reads('hr', '/attendance-kiosk/session').length, expectedReads)
  }
  await unlock(2)
  await kiosk.getByRole('button', { name: 'Lock Station' }).click()
  await kiosk.getByRole('heading', { name: 'Unlock Attendance' }).waitFor()
  await kiosk.waitForLoadState('networkidle')
  assert.equal(writes('/attendance-kiosk/lock').length, 1)
  assert.equal(reads('hr', '/attendance-kiosk/session').length, 3)
  await unlock(4)
  await kiosk.getByPlaceholder('Scan or enter 10-digit attendance barcode').fill('8000000001')
  await kiosk.getByRole('button', { name: 'Submit', exact: true }).click()
  await kiosk.getByRole('heading', { name: 'Unlock Attendance' }).waitFor()
  await kiosk.waitForLoadState('networkidle')
  assert.equal(writes('/attendance-kiosk/scan').length, 1)
  assert.equal(reads('hr', '/attendance-kiosk/session').length, 5)
  await unlock(6)
  await kiosk.clock.fastForward(125_000)
  await kiosk.getByRole('heading', { name: 'Unlock Attendance' }).waitFor()
  assert.equal(reads('hr', '/attendance-kiosk/session').length, 6)
  assert.equal(writes('/attendance-kiosk/unlock').length, 3)
  await context.close()
  assert.deepEqual(issues, [])
  console.log('PASS kiosk two-hour clock, unlock, lock, invalid scan, local expiry and single session refresh')
} finally {
  await browser?.close()
  server.closeAllConnections()
  await new Promise(done => server.close(done))
  globalThis.fetch = originalFetch
}
