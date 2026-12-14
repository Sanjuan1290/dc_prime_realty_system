const safeDiagnostic = (value) => typeof value === 'string' && /^[A-Z0-9_]{1,64}$/.test(value) ? value : undefined

export function isDatabaseRequestError(error) {
  return Boolean(error?.sqlState || error?.sqlMessage || error?.sql
    || String(error?.code || '').startsWith('ER_')
    || ['PROTOCOL_CONNECTION_LOST', 'POOL_CLOSED', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT'].includes(error?.code))
}

export function logRequestError(req, res, error, operation) {
  const requestId = res.getHeader?.('X-Request-ID')
  console.error('Request failed', {
    requestId,
    operation,
    method: req.method,
    route: typeof req.route?.path === 'string' ? `${req.baseUrl || ''}${req.route.path}` : undefined,
    code: safeDiagnostic(error?.code),
    errno: Number.isInteger(error?.errno) ? error.errno : undefined,
    sqlState: safeDiagnostic(error?.sqlState),
  })
  return requestId
}

export function respondToReportError(req, res, error, operation) {
  const status = Number(error?.statusCode) || 500
  const internalFailure = status >= 500 || isDatabaseRequestError(error)
  const requestId = internalFailure ? logRequestError(req, res, error, operation) : res.getHeader?.('X-Request-ID')
  return res.status(status).json({
    success: false,
    requestId,
    message: internalFailure ? 'Could not load the report data. Please try again.' : error.message,
  })
}
