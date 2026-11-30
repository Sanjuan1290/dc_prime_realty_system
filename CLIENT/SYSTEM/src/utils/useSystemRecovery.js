import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApiAvailability } from '../../../shared/useApiAvailability.js'
import { systemAvailability } from './apiClient'
import { safeAvailabilityMessage } from './availabilityMessage'

export function readSystemAvailabilityNotice() {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem('dc_prime_availability_state') || '{}')
    return { message: safeAvailabilityMessage(saved.message), retryAt: Number(saved.retryAt) || 0 }
  } catch { return {} }
}

export default function useSystemRecovery(reason) {
  const navigate = useNavigate()
  const state = useApiAvailability(systemAvailability)
  const initialRecovery = useRef(state.recovered)
  useEffect(() => { systemAvailability.watch(reason, readSystemAvailabilityNotice().retryAt) }, [reason])
  useEffect(() => {
    if (state.recovered !== initialRecovery.current && state.mode === 'closed') navigate('/portal', { replace: true })
    else if (reason === 'outage' && state.reason === 'maintenance') {
      navigate('/maintenance', { replace: true, state: { message: safeAvailabilityMessage(state.message) } })
    }
  }, [navigate, reason, state])
  return {
    isChecking: state.mode === 'half-open',
    isWaiting: state.mode === 'open',
    message: safeAvailabilityMessage(state.message),
    check: systemAvailability.probe,
  }
}
