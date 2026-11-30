import { FiCloudOff, FiRefreshCw } from 'react-icons/fi'
import { useLocation } from 'react-router-dom'
import { safeAvailabilityMessage } from '../../utils/availabilityMessage'
import useSystemRecovery, { readSystemAvailabilityNotice } from '../../utils/useSystemRecovery'

const ServerDown = () => {
  const location = useLocation()
  const recovery = useSystemRecovery('outage')
  const { isChecking } = recovery
  const message = recovery.message || safeAvailabilityMessage(location.state?.message || readSystemAvailabilityNotice().message)
    || 'The server cannot be reached right now.'

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-10 text-white">
      <section className="w-full max-w-xl rounded-3xl border border-white/10 bg-slate-900 p-8 text-center shadow-2xl sm:p-10">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-blue-500/15 text-blue-300">
          <FiCloudOff className="h-8 w-8" />
        </div>

        <p className="mt-6 text-xs font-black uppercase tracking-[0.2em] text-blue-300">
          Server unavailable
        </p>
        <h1 className="mt-3 text-3xl font-black">
          We could not connect to the internal system
        </h1>
        <p className="mt-4 text-sm font-semibold leading-7 text-slate-300">
          {message}
        </p>
        <p className="mt-3 text-xs leading-6 text-slate-400">
          The free server may be waking up after inactivity. The first request can take longer than normal.
        </p>

        <button
          type="button"
          onClick={recovery.check}
          disabled={isChecking || recovery.isWaiting}
          className="mt-8 inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-blue-600 px-7 text-sm font-black text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:bg-blue-400/50"
        >
          <FiRefreshCw className={isChecking ? 'animate-spin' : ''} />
          {isChecking ? 'Connecting...' : recovery.isWaiting ? 'Waiting to check availability...' : 'Try again'}
        </button>
      </section>
    </main>
  )
}

export default ServerDown




