import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { createApiCircuit } from '../../CLIENT/shared/apiCircuit.js'

export function virtualClock(start = Date.UTC(2026, 10, 30)) {
  const jobs = new Map()
  let now = start
  let id = 0
  const timers = {
    set(fn, milliseconds) {
      jobs.set(++id, { fn, at: now + milliseconds })
      return id
    },
    clear(key) { jobs.delete(key) },
  }
  const settle = () => new Promise(resolve => setImmediate(resolve))
  async function run(until) {
    await settle()
    while (true) {
      const [key, job] = [...jobs.entries()].sort((a, b) => a[1].at - b[1].at)[0] || []
      if (!job || job.at >= start + until) break
      jobs.delete(key)
      now = job.at
      job.fn()
      await settle()
    }
    now = start + until
  }
  return { timers, start, now: () => now, run, settle }
}

export async function withTabCoordination(run) {
  const channels = new Map()
  const lease = new Set()
  const originalChannel = Object.getOwnPropertyDescriptor(globalThis, 'BroadcastChannel')
  const originalLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks')
  class TabChannel {
    constructor(name) {
      this.name = name
      const listeners = channels.get(name) || new Set()
      listeners.add(this)
      channels.set(name, listeners)
    }
    postMessage(data) {
      for (const subscriber of channels.get(this.name)) {
        if (subscriber !== this) queueMicrotask(() => subscriber.onmessage?.({ data: structuredClone(data) }))
      }
    }
    close() { channels.get(this.name).delete(this) }
  }
  Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: TabChannel })
  Object.defineProperty(globalThis.navigator, 'locks', { configurable: true, value: {
    async request(name, _options, callback) {
      if (lease.has(name)) return callback(null)
      lease.add(name)
      try { return await callback({ name }) } finally { lease.delete(name) }
    },
  } })
  try { return await run() } finally {
    Object.defineProperty(globalThis, 'BroadcastChannel', originalChannel)
    if (originalLocks) Object.defineProperty(globalThis.navigator, 'locks', originalLocks)
    else delete globalThis.navigator.locks
  }
}

export const page = () => Object.assign(new EventTarget(), { hidden: false })
export const answer = (status, body = {}, headers = {}) => {
  const response = { status, ok: status >= 200 && status < 300, headers: new Headers({ 'content-type': 'application/json', ...headers }),
    json: async () => body, clone: () => response }
  return response
}

const seconds = 7200
const scenarios = ['healthy', '503', '502', 'timeout', '429', 'recovery']
const combinations = ['S', 'H', 'K', 'SH', 'SK', 'HK', 'SHK', 'SHKF']
const services = { S: 'SYSTEM', H: 'HR', K: 'HR', F: 'FINANCE' }
const healthPaths = { SYSTEM: '/api/v1/health?availability=1', HR: '/hr-api/api/v1/health', FINANCE: '/finance-api/api/v1/health' }
const sessionPaths = { S: '/api/v1/user/me', H: '/hr-api/api/v1/auth/me', K: '/hr-api/api/v1/attendance-kiosk/session', F: '/finance-api/api/v1/auth/me' }

async function measure(combination, outcome) {
  return withTabCoordination(async () => {
    const clock = virtualClock()
    const counts = { SYSTEM: 0, HR: 0, FINANCE: 0, kiosk: 0, health: 0, retries: 0, responses503: 0, duplicateInFlight: 0, firstMinute: 0, firstHour: 0 }
    const perTab = Object.fromEntries([...combination].map(tab => [tab, 0]))
    const inFlight = new Set()
    const circuits = []
    const isDown = at => outcome !== 'healthy' && !(outcome === 'recovery' && at >= 3600)
    for (const tab of combination) {
      const service = services[tab]
      const healthUrl = healthPaths[service]
      const fetcher = async (url, options) => {
        const time = (clock.now() - clock.start) / 1000
        const target = new URL(url, 'https://fixture.invalid')
        const key = target.pathname
        const isHealth = url === healthUrl
        const down = isDown(time)
        counts[service]++
        perTab[tab]++
        if (url === sessionPaths.K) counts.kiosk++
        if (isHealth) counts.health++
        if (down && ['503', 'recovery'].includes(outcome)) counts.responses503++
        if (time < 60) counts.firstMinute++
        if (time < 3600) counts.firstHour++
        if (inFlight.has(key)) counts.duplicateInFlight++
        inFlight.add(key)
        try {
          if (down && outcome === 'timeout') {
            await new Promise((_, reject) => {
              const onAbort = () => { clock.timers.clear(timer); reject(new DOMException('Fixture timeout', 'AbortError')) }
              const timer = clock.timers.set(onAbort, 60_000)
              options?.signal?.addEventListener('abort', onAbort, { once: true })
            })
          }
          const status = !down ? 200 : outcome === 'recovery' ? 503 : Number(outcome)
          return answer(status, status === 200 ? { ready: true } : status === 429 ? { code: 'RATE_LIMITED' } : {},
            status === 429 ? { 'Retry-After': '60' } : {})
        } finally { inFlight.delete(key) }
      }
      const circuit = createApiCircuit({ service, healthUrl, isHealthy: data => data.ready, fetcher, now: clock.now,
        timers: clock.timers, random: () => 0.5, page: page(), coordination: true })
      circuits.push(circuit)
      const read = url => circuit.guardedFetch(url, {}, { key: url }).catch(() => {})
      const startSession = () => {
        void read(sessionPaths[tab])
        if (tab === 'S') void read('/api/v1/system-status')
      }
      startSession()
      let lastRecovery = 0
      circuit.subscribe(state => {
        if (state.recovered === lastRecovery) return
        lastRecovery = state.recovered
        startSession()
      })
      if (tab === 'S' && outcome === 'healthy') {
        for (const [url, interval] of [
          ['/api/v1/workflow/reviews', 30],
          ['/api/v1/notifications/payment-dues', 60],
          ['/api/v1/notifications/documents', 60],
        ]) {
          for (let at = 0; at < seconds; at += interval) {
            clock.timers.set(() => {
              if (circuit.getSnapshot().mode === 'closed') void read(url)
            }, at * 1000)
          }
        }
      }
    }
    try {
      await clock.run(seconds * 1000)
      return { outcome, combination, ...counts, perTab, total: counts.SYSTEM + counts.HR + counts.FINANCE }
    } finally { circuits.forEach(circuit => circuit.dispose()) }
  })
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  for (const outcome of scenarios) {
    for (const combination of combinations) {
      const result = await measure(combination, outcome)
      if (outcome === '503' && combination === 'SHKF') {
        assert.ok(result.total < 100, JSON.stringify(result))
        assert.equal(result.kiosk, 1)
        assert.equal(result.duplicateInFlight, 0)
      }
      console.log(JSON.stringify(result))
    }
  }
}
