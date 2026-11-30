import { useSyncExternalStore } from 'react'
import { isApiOutage } from './apiCircuit.js'

export const useApiAvailability = circuit => useSyncExternalStore(circuit.subscribe, circuit.getSnapshot)

export const useAvailablePoll = (circuit, interval) => {
  const { mode } = useApiAvailability(circuit)
  return mode === 'closed' ? interval : false
}

export const refreshUnavailableQueries = (circuit, client) => {
  let recovered = circuit.getSnapshot().recovered
  return circuit.subscribe(state => {
    if (state.recovered === recovered) return
    recovered = state.recovered
    const predicate = query => isApiOutage(query.state.error)
    client.removeQueries({ type: 'inactive', predicate })
    void client.refetchQueries({ type: 'active', predicate })
  })
}
