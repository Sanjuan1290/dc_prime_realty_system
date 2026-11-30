// Replay the pre-change request schedules against a synthetic transport. This is
// a model of mounted tabs, with an explicit outage page profile, not production traffic.
import { execFileSync } from 'node:child_process'
import { createApiReadiness } from '../../CLIENT/shared/apiReadiness.js'

const source = path => execFileSync('git', ['show', `0fe61c3c:${path}`], { cwd: new URL('../../', import.meta.url), encoding: 'utf8' })
const seconds = 7_200
const findInterval = (path, pattern) => Number(pattern.exec(source(path))?.[1]?.replaceAll('_', '')) / 1000
const model = {
  workflow: findInterval('CLIENT/SYSTEM/src/utils/useWorkflowBadge.js', /refetchInterval: ([\d_]+)/),
  notifications: [...source('CLIENT/SYSTEM/src/utils/useNotificationBadge.js').matchAll(/refetchInterval: ([\d_]+)/g)].map(m => Number(m[1].replaceAll('_', '')) / 1000),
  kiosk: findInterval('CLIENT/HR/src/pages/Public/AttendanceKiosk.jsx', /refetchInterval: ([\d_]+)/),
  serverDown: findInterval('CLIENT/SYSTEM/src/pages/System/ServerDown.jsx', /setInterval\(checkServer, ([\d_]+)/),
}
if (!model.workflow || !model.kiosk || !model.serverDown || model.notifications.length !== 2) throw new Error('Run the baseline against its original source checkout.')

const combinations = ['S', 'H', 'K', 'SH', 'SK', 'HK', 'SHK', 'SHKF']
const outcomes = ['healthy', '503', '502', 'timeout', '429', 'recovery']
for (const outcome of outcomes) {
  for (const combination of combinations) {
    const counts = { SYSTEM: 0, HR: 0, FINANCE: 0, kiosk: 0, health: 0, retries: 0, responses503: 0, duplicateInFlight: 0, firstMinute: 0, firstHour: 0 }
    const downAt = at => outcome !== 'healthy' && !(outcome === 'recovery' && at >= 3_600)
    const request = (service, at, kind) => {
      counts[service]++
      if (kind) counts[kind]++
      if (downAt(at) && ['503', 'recovery'].includes(outcome)) counts.responses503++
      if (at < 60) counts.firstMinute++
      if (at < 3600) counts.firstHour++
    }
    if (combination.includes('S')) {
      // Login uses two explicit no-retry queries. The outage page checks system
      // status on its own timer; badge workloads are evaluated independently.
      request('SYSTEM', 0)
      request('SYSTEM', 0)
      const timeoutRetries = outcome === 'timeout' ? 2 : 0
      if (downAt(0) && outcome !== '429') {
        for (let at = model.serverDown; at < seconds; at += model.serverDown) {
          request('SYSTEM', at)
          if (timeoutRetries && at >= 60) counts.duplicateInFlight++
          if (!downAt(at)) break
        }
      } else if (!downAt(0)) {
        for (const interval of [model.workflow, ...model.notifications]) for (let at = 0; at < seconds; at += interval) request('SYSTEM', at)
      }
    }
    for (const [code, service] of [['H', 'HR'], ['F', 'FINANCE']]) {
      if (!combination.includes(code)) continue
      let now = 0
      let healthAttempts = 0
      const ensureReady = createApiReadiness({ now: () => now, sleep: ms => { now += ms }, fetcher: async () => {
        request(service, now / 1_000, 'health')
        if (healthAttempts++) counts.retries++
        if (outcome === 'timeout') { now += 60_000; throw Error('simulated timeout') }
        const status = !downAt(now / 1_000) ? 200 : outcome === 'recovery' ? 503 : Number(outcome)
        return Response.json({ code: status === 429 ? 'RATE_LIMITED' : status >= 500 ? 'SERVER_UNAVAILABLE' : undefined }, { status, headers: status === 429 ? { 'Retry-After': '60' } : {} })
      } })
      try { await ensureReady('/health', service); request(service, now / 1_000) } catch { /* Initial session check ended. */ }
    }
    if (combination.includes('K')) {
      const interval = outcome === 'timeout' ? 60 + model.kiosk : model.kiosk
      for (let at = 0; at < seconds; at += interval) request('HR', at, 'kiosk')
    }
    console.log(JSON.stringify({ outcome, combination, ...counts, total: counts.SYSTEM + counts.HR + counts.FINANCE }))
  }
}
