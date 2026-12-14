import 'dotenv/config'
import { requestControl, requestControlHeaderNames } from './utils/requestControl.js'
import { isDatabaseRequestError, logRequestError } from './utils/requestErrors.js'
import { carryForwardOpenAuditCases } from './services/auditCaseWorkflow.service.js'
import express from 'express'
import cors from 'cors'
import cookieParser from 'cookie-parser'
import helmet from 'helmet'
import 'express-async-errors'

import { db } from './db/connect.js'
import { ensureAuditLogTable } from './controllers/System/auditLogs.controller.js'
import { checkStartupDatabase, readStartupTimeout } from './services/serverStartup.service.js'
import { getSystemAvailability } from './services/systemAvailability.service.js'
import { startDailyPenaltyScheduler } from './jobs/dailyPenalty.job.js'
import { parseTrustProxySetting } from './utils/requestIp.js'
import { maintenanceGuard } from './middleware/maintenance.middleware.js'
import { makeLegacyHrFreeze, parseLegacyHrMode } from './middleware/legacyHrFreeze.middleware.js'

// Routers
import userRouter from './routers/System/users.routers.js'
import documentsRouter from './routers/System/documents.routers.js'
import sellerGroupRouter from './routers/System/sellerGroup.routers.js'
import accreditedRouter from './routers/System/accredited.routers.js'
import projectsRouter from './routers/System/projects.routers.js'
import notificationsRouter from './routers/System/notifications.routers.js'
import dataIntegrityRouter from './routers/System/dataIntegrity.routers.js'
import auditLogsRouter from './routers/System/auditLogs.router.js'
import systemSettingsRouter from './routers/System/systemSettings.routers.js'
import publicBuyerFormsRouter from './routers/publicBuyerForms.router.js'
import publicSystemStatusRouter from './routers/publicSystemStatus.router.js'
import cloudinaryWebhookRouter from './routers/cloudinaryWebhook.router.js'
import workflowRouter from './routers/System/workflow.routers.js'
import companyFinancesRouter from './routers/System/companyFinances.routers.js'
import hrSalaryEventsRouter from './routers/System/hrSalaryEvents.router.js'

const app = express()
app.disable('x-powered-by')
let databaseReady = false
const startupTimeoutMs = readStartupTimeout(process.env.DATABASE_STARTUP_TIMEOUT_MS, 30_000, 'DATABASE_STARTUP_TIMEOUT_MS')

const trustProxySetting = parseTrustProxySetting(process.env.TRUST_PROXY)
if (trustProxySetting !== false) {
  app.set('trust proxy', trustProxySetting)
}

const normalizeOrigin = (value) =>
  String(value || '').trim().replace(/\/+$/, '')

const configuredOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map(normalizeOrigin)
  .filter(Boolean)

const allowedOrigins = new Set([
  ...configuredOrigins,
  ...(process.env.NODE_ENV !== 'production'
    ? ['http://localhost:5173', 'http://localhost:5174']
    : []),
])

app.use(requestControl.observe)
app.use(helmet())
app.use(express.json({
  limit: '10mb',
  verify(req, _res, buffer) {
    req.rawBody = buffer.toString('utf8')
  },
}))
app.use(cookieParser())

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(normalizeOrigin(origin))) {
        callback(null, true)
        return
      }

      const error = new Error('This website is not allowed to access the API.')
      error.statusCode = 403
      error.code = 'CORS_ORIGIN_BLOCKED'
      callback(error)
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-DC-Recovery-Probe'],
    exposedHeaders: requestControlHeaderNames,
  })
)

app.get('/', (_req, res) => {
  res.json({ message: 'Server is running' })
})

app.get('/api/v1/health', async (req, res) => {
  res.set('Cache-Control', 'no-store')
  if (!databaseReady) return res.status(503).set('Retry-After', '5').json({
    status: 'starting',
    code: 'SERVER_UNAVAILABLE',
    message: 'The server is connecting to its database. Please try again shortly.',
  })
  if (req.query.availability !== '1') return res.json({ status: 'success', message: 'API is healthy' })
  try {
    const availability = await getSystemAvailability()
    return res.json({ status: 'success', availability })
  } catch {
    return res.status(503).json({ code: 'SERVER_UNAVAILABLE', message: 'System availability could not be checked.' })
  }
})

// Liveness is independent of database readiness; keep Render's deployment
// health check on /api/v1/health so a failed database check cannot pass a deploy.
app.get('/api/v1/live', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ status: 'alive', service: 'system' })
})

app.use('/api/v1', (_req, res, next) => {
  if (databaseReady) return next()
  return res.status(503).set('Retry-After', '5').json({
    code: 'SERVER_UNAVAILABLE',
    message: 'The server is connecting to its database. Please try again shortly.',
    retryAfterSeconds: 5,
  })
})

// Public status must remain available during planned maintenance.
app.use('/api/v1/system-status', requestControl.forPublic, publicSystemStatusRouter)

// Cloudinary malware callbacks are public machine-to-machine requests. The
// signature is verified inside the webhook controller and must work during maintenance.
app.use('/api/v1/webhooks/cloudinary', cloudinaryWebhookRouter)

// Blocks non-Super-Admin API traffic only while maintenance mode is enabled.
app.use('/api/v1', maintenanceGuard)

// Batch 10: freeze legacy HR before the old routers. Mode defaults to 'active'.
const legacyHrMode = parseLegacyHrMode(process.env.HR_LEGACY_MODE)
app.use('/api/v1', makeLegacyHrFreeze(legacyHrMode))

// API Routers
app.use('/api/v1/public/buyer-forms', requestControl.forPublic, publicBuyerFormsRouter)
app.use('/api/v1/user', userRouter)
app.use('/api/v1/documents', documentsRouter)
app.use('/api/v1/seller-groups', sellerGroupRouter)
app.use('/api/v1/accredited', accreditedRouter)
app.use('/api/v1/projects', projectsRouter)
app.use('/api/v1/notifications', notificationsRouter)
app.use('/api/v1/data-integrity', dataIntegrityRouter)
app.use('/api/v1/audit-logs', auditLogsRouter)
app.use('/api/v1/system-settings', systemSettingsRouter)
app.use('/api/v1/company-finances', companyFinancesRouter)
app.use('/api/v1/internal/finance', hrSalaryEventsRouter)
app.use('/api/v1/workflow', workflowRouter)

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err)
  const isDatabaseError = isDatabaseRequestError(err)

  const statusCode = Number(err?.statusCode || err?.status || 0)
    || (isDatabaseError ? 503 : 500)

  if (statusCode === 429 && !res.getHeader('Retry-After')) res.set('Retry-After', String(err.retryAfterSeconds || 60))
  const requestId = statusCode >= 500
    ? logRequestError(req, res, err, 'system.request')
    : res.getHeader('X-Request-ID')
  res.status(statusCode).json({
    code: isDatabaseError ? 'DATABASE_OPERATION_FAILED' : err?.code || 'INTERNAL_ERROR',
    requestId,
    message: isDatabaseError
      ? 'Database operation failed. Please try again.'
      : statusCode >= 500 ? 'Internal server error' : err.message || 'Request failed',
  })
})

const PORT = Number(process.env.PORT || 5001)
const HOST = '0.0.0.0'

const startServer = () => {
  // Open the HTTP port before performing network I/O. Render can now detect
  // the process while readiness remains 503 until the database check succeeds.
  const server = app.listen(PORT, HOST, async () => {
    console.log(`Server running on ${HOST}:${PORT}`)
    console.log(`Checking TiDB connection (startup deadline: ${startupTimeoutMs}ms).`)
    try {
      await checkStartupDatabase(db, { timeoutMs: startupTimeoutMs })
      await ensureAuditLogTable(db)
      await carryForwardOpenAuditCases(db)
      databaseReady = true
      console.log('TiDB connected')
      startDailyPenaltyScheduler()
      // Exactly one attendance scheduler may run. Freeze disables the old job.
      // Standalone HR owns attendance scheduler; legacy job intentionally not started.
    } catch (error) {
      databaseReady = false
      console.error('Server initialization failed:', {
        code: error.code || error.name,
        stage: error.stage || 'background_jobs',
        timeoutMs: startupTimeoutMs,
      })
      console.error('Check Render TIDB_* variables, TLS and database network access.')
      // Pool acquisition can still be waiting on a remote handshake. Exit
      // decisively instead of waiting for pool.end() to drain that operation.
      server.close()
      process.exit(1)
    }
  })
  server.on('error', (error) => {
    console.error('HTTP port binding failed:', { code: error.code || error.name, port: PORT })
    process.exit(1)
  })
}

startServer()





