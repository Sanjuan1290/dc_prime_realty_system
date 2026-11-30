import { HR_FEATURE_FLAGS } from '../config/featureFlags'
import { readApiFailure } from '../../../shared/apiFailure.js'
import { getRetryAfterSeconds } from '../../../shared/upstreamAvailability.js'
import { AvailabilityError, createApiCircuit, isApiOutage } from '../../../shared/apiCircuit.js'

const AUTH_PATHS = new Set(['/auth/login','/auth/logout','/auth/forgot-password','/auth/reset-password'])
const KIOSK_MUTATION_PATHS = new Set(['/attendance-kiosk/unlock','/attendance-kiosk/lock','/attendance-kiosk/scan'])
const TIMEOUT_MS = 60000

export class ApiError extends Error {
  constructor(message, { status = 0, code = '', data = null, retryAfterSeconds = 0 } = {}) {
    super(message)
    this.name = 'ApiError'; this.status = status; this.code = code; this.data = data
    this.retryAfterSeconds = retryAfterSeconds
  }
}
export const isAuthenticationError = (error) => Number(error?.status) === 401
export const isServerUnavailableError = isApiOutage
export const isMaintenanceError = (error) => error?.code === 'MAINTENANCE_MODE'

export const resolveHrApiBase = (raw) => {
  const value = String(raw || '').trim().replace(/\/+$/, '')
  if (!value) throw new ApiError('HR API URL is not configured.', { code: 'HR_API_URL_REQUIRED' })
  if (/^\/\//.test(value) || !(/^(https:\/\/[^/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?|\/api\/v1|\/hr-api\/api\/v1)(?:\/api\/v1)?$/i.test(value))) {
    throw new ApiError('Invalid HR API URL. Configure the HR-specific API hostname or the staging proxy.', { code: 'INVALID_HR_API_URL' })
  }
  return value
}
const apiBase = () => resolveHrApiBase(import.meta.env.VITE_HR_API_URL)
export const hrAvailability = createApiCircuit({ service: 'HR', healthUrl: () => `${apiBase()}/health`,
  isHealthy: data => data.service === 'hr' && data.status === 'ok' })

const normalizePath = (path) => {
  const value = String(path || '').trim()
  if (!value.startsWith('/') || value.startsWith('//') || /[\r\n]/.test(value)) {
    throw new ApiError('Invalid HR API path.', { code: 'INVALID_HR_PATH' })
  }
  const pathname = value.split('?')[0]
  if (!/^\/(?:auth|employees|attendance|employee-payroll|attendance-kiosk|audit-logs|health)(?:\/|$)/.test(pathname)) {
    throw new ApiError(`Unsupported HR API route: ${pathname}`, { code: 'HR_ROUTE_NOT_ALLOWED' })
  }
  return value
}

const parseResponse = async (response) => {
  const ct = response.headers.get('content-type') || ''
  if (/application\/json/i.test(ct)) return response.json().catch(() => ({}))
  // Never echo HTML proxy errors or private upstream details.
  return { message: response.ok ? '' : `HR API request failed (${response.status}).` }
}

const fetchHr = async (path, options = {}, asBlob = false) => {
  const normalized = normalizePath(path)
  const pathname = normalized.split('?')[0]
  const method = String(options.method || 'GET').toUpperCase()
  if (!['GET','HEAD','POST','PATCH','PUT','DELETE'].includes(method)) throw new ApiError('Unsupported method.', {code:'HR_METHOD_NOT_ALLOWED'})
  const isMutation = !['GET','HEAD'].includes(method)
  if (isMutation && !AUTH_PATHS.has(pathname)) {
    if (KIOSK_MUTATION_PATHS.has(pathname)) {
      if (!HR_FEATURE_FLAGS.kiosk) throw new ApiError('HR kiosk is disabled by your administrator.', {code:'HR_KIOSK_DISABLED'})
    } else if (!HR_FEATURE_FLAGS.writesEnabled) {
      throw new ApiError('HR is temporarily read-only.', { code:'HR_READ_ONLY' })
    }
    if (/^\/employee-payroll\/payrolls\/[^/]+\/release(?:\/|$)/.test(pathname)) {
      if(!HR_FEATURE_FLAGS.payrollRelease)throw new ApiError('Payroll release is temporarily disabled.', {code:'HR_PAYROLL_RELEASE_DISABLED'})
    }
    if (/signed-receipts(?:\/|$)/.test(pathname)) {
      throw new ApiError('Signed receipts require Batch 9.', {code:'HR_SIGNED_RECEIPTS_DISABLED'})
    }
    if (options.confirmationHandled === 'technical' && !['/employees/employee-code-preview','/employees/barcode-preview','/attendance/scan','/attendance/bulk-time-out/preview'].includes(pathname) && !KIOSK_MUTATION_PATHS.has(pathname)) {
      throw new ApiError('Technical confirmation is unavailable for this HR action.', {code:'HR_CONFIRMATION_REQUIRED'})
    }
    const verifiedUndo = options.confirmationHandled === 'payroll-undo' && /^\/employee-payroll\/payrolls\/[1-9]\d*\/undo\/(request|confirm)$/.test(pathname)
    const previewedBulkTimeOut = options.confirmationHandled === 'bulk-time-out' && pathname==='/attendance/bulk-time-out' && method==='POST'
    const confirmedKioskRotation = options.confirmationHandled === 'kiosk-password' && pathname==='/attendance/kiosk-password' && method==='POST'
    if (!KIOSK_MUTATION_PATHS.has(pathname) && options.confirmationHandled !== 'technical' && !verifiedUndo && !previewedBulkTimeOut && !confirmedKioskRotation) {
      if (typeof window === 'undefined' || !window.confirm('Confirm this HR change?')) {
        throw new ApiError('Changes cancelled.', {status:499,code:'REVIEW_CANCELLED'})
      }
    }
  }
  // Do not pass UI-only mutation policy data into fetch.
  const { confirmationHandled, doubleCheck, confirmationToken, redirectOnUnavailable, timeoutMs = TIMEOUT_MS, onUploadProgress, ...fetchOptions } = options
  if (onUploadProgress) {
    const request = hrAvailability.before(`${method}:${pathname}`)
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open(method, `${apiBase()}${normalized}`)
      xhr.withCredentials = true
      xhr.timeout = timeoutMs
      xhr.responseType = 'json'
      for (const [name, value] of Object.entries(fetchOptions.headers || {})) xhr.setRequestHeader(name, value)
      xhr.upload.onprogress = event => {
        if (event.lengthComputable) onUploadProgress(Math.round(100 * event.loaded / event.total))
      }
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300 && xhr.response) {
          hrAvailability.record(request, null)
          resolve(xhr.response)
        } else {
          const error = new ApiError(xhr.response?.message || `Upload failed (${xhr.status}).`, {
            status: xhr.status, code: xhr.response?.code || (xhr.status >= 200 && xhr.status < 300 ? 'API_ROUTING_UNAVAILABLE' : ''),
            retryAfterSeconds: getRetryAfterSeconds(xhr.getResponseHeader('Retry-After'), xhr.response?.retryAfterSeconds || 0),
          })
          hrAvailability.record(request, error)
          reject(error)
        }
      }
      const fail = (message, code) => {
        const error = new ApiError(message, { code })
        hrAvailability.record(request, error)
        reject(error)
      }
      xhr.onerror = () => fail('HR API unavailable.', 'SERVER_UNAVAILABLE')
      xhr.ontimeout = () => fail('Upload timed out.', 'REQUEST_TIMEOUT')
      xhr.send(fetchOptions.body)
    })
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await hrAvailability.guardedFetch(`${apiBase()}${normalized}`, {
      ...fetchOptions,
      method,
      credentials:'include',
      headers: {
        ...(fetchOptions.body && !(typeof FormData !== 'undefined' && fetchOptions.body instanceof FormData) ? { 'Content-Type':'application/json' } : {}),
        ...fetchOptions.headers,
      },
      signal: controller.signal,
    }, { key: `${method}:${pathname}`, json: !asBlob })
    if (!response.ok) {
      const failure = await readApiFailure(response, 'HR')
      throw new ApiError(failure.message,{status:response.status,code:failure.code,data:failure.data,retryAfterSeconds:failure.retryAfterSeconds})
    }
    if (asBlob) return {
      blob: await response.blob(),
      contentType: response.headers.get('content-type') || '',
      contentDisposition: response.headers.get('content-disposition') || '',
    }
    return parseResponse(response)
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (error instanceof AvailabilityError) throw new ApiError(error.message, error)
    throw new ApiError(error?.name==='AbortError' ? 'HR API request timed out.' : 'HR API unavailable.',{
      code:error?.name==='AbortError'?'REQUEST_TIMEOUT':'SERVER_UNAVAILABLE',
      retryAfterSeconds:30,
    })
  } finally {clearTimeout(timeout)}
}
export const requestApi = (path, options = {}) => fetchHr(path, options)
export const requestApiBlob = (path, options = {}) => fetchHr(path, {...options, method:'GET'}, true)
