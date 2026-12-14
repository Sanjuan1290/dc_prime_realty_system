import test from 'node:test'
import assert from 'node:assert/strict'
import { respondToReportError } from '../utils/requestErrors.js'

test('report SQL failures share a request ID with sanitized server diagnostics', t => {
  const log = t.mock.method(console, 'error', () => {})
  const req = {
    method: 'GET',
    baseUrl: '/api/v1/projects',
    route: { path: '/lot-projects/:projectSlug/dashboard' },
    originalUrl: '/api/v1/projects/lot-projects/example/dashboard?private=buyer',
  }
  const response = {
    getHeader: () => 'test-request-id',
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body },
  }
  const error = Object.assign(new Error('Raw SQL error with private data'), {
    code: 'ER_BAD_FIELD_ERROR', errno: 1054, sqlState: '42S22', sql: 'SELECT private_data', sqlMessage: 'Unknown column',
  })
  respondToReportError(req, response, error, 'projectDashboard.paymentSchedules')
  assert.equal(response.statusCode, 500)
  assert.deepEqual(response.body, {
    success: false,
    message: 'Could not load the report data. Please try again.',
    requestId: 'test-request-id',
  })
  assert.deepEqual(log.mock.calls[0].arguments[1], {
    method: 'GET',
    route: '/api/v1/projects/lot-projects/:projectSlug/dashboard',
    operation: 'projectDashboard.paymentSchedules',
    requestId: 'test-request-id',
    code: 'ER_BAD_FIELD_ERROR',
    errno: 1054,
    sqlState: '42S22',
  })
})
