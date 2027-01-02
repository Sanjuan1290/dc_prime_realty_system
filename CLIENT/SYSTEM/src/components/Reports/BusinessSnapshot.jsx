import { useEffect, useId, useState } from 'react'
import { FiAlertTriangle, FiInfo } from 'react-icons/fi'

export const BusinessSnapshot = ({ children, cancellations }) => (
  <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
    <h2 className="text-lg font-black text-slate-950">Business Snapshot</h2>
    <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
      {children}
    </div>
    <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {cancellations}
    </div>
  </section>
)

const SnapshotCard = ({ label, formula, helper, className, icon: Icon, children }) => {
  const helpId = useId()
  const [openFrom, setOpenFrom] = useState(null)

  useEffect(() => {
    if (!openFrom) return
    const dismiss = event => {
      if (event.key === 'Escape') setOpenFrom(null)
    }
    document.addEventListener('keydown', dismiss)
    return () => document.removeEventListener('keydown', dismiss)
  }, [openFrom])

  return (
    <div
      className={`relative rounded-3xl border p-5 shadow-sm ${className}`}
      onPointerEnter={event => {
        if (event.pointerType !== 'touch') setOpenFrom(current => current || 'hover')
      }}
      onPointerLeave={() => setOpenFrom(current => current === 'hover' ? null : current)}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-black uppercase tracking-[0.16em] text-slate-500">{label}</p>
          {children}
        </div>
        <button
          type="button"
          aria-label={`About ${label}`}
          aria-describedby={helpId}
          aria-expanded={Boolean(openFrom)}
          onFocus={event => {
            if (event.currentTarget.matches(':focus-visible')) setOpenFrom('focus')
          }}
          onBlur={() => setOpenFrom(null)}
          onClick={() => setOpenFrom(current => current === 'tap' ? null : 'tap')}
          className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white/80 text-current shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
        >
          <Icon aria-hidden="true" className="h-5 w-5" />
          <FiInfo aria-hidden="true" className="absolute bottom-1 right-1 h-3 w-3" />
        </button>
      </div>
      <div id={helpId} role="tooltip" hidden={!openFrom} className="absolute inset-x-0 top-full z-20 pt-1">
        <div className="rounded-xl bg-slate-900 px-4 py-3 text-xs leading-relaxed text-white shadow-lg">
          {formula ? <p className="font-black">Formula: {formula}</p> : null}
          {helper ? <p className={formula ? 'mt-1' : undefined}>{helper}</p> : null}
        </div>
      </div>
    </div>
  )
}

export const MetricCard = ({ label, value, formula, helper, secondary, tone = 'slate', icon }) => {
  const tones = {
    slate: 'bg-white text-slate-950 border-slate-200',
    blue: 'bg-blue-50 text-blue-700 border-blue-100',
    green: 'bg-emerald-50 text-emerald-700 border-emerald-100',
    amber: 'bg-amber-50 text-amber-700 border-amber-100',
    red: 'bg-red-50 text-red-700 border-red-100',
    indigo: 'bg-indigo-50 text-indigo-700 border-indigo-100',
  }

  return (
    <SnapshotCard label={label} formula={formula} helper={helper} className={tones[tone] || tones.slate} icon={icon}>
      <p className="mt-3 break-words text-2xl font-black">{value}</p>
      {secondary ? <p className="mt-1 text-xs font-bold text-slate-600">{secondary}</p> : null}
    </SnapshotCard>
  )
}

export const PenaltySummaryCard = ({ paid, outstanding, format }) => (
  <SnapshotCard label="Penalty Summary" helper="Penalties on current buyer accounts reserved in the selected period." className="border-red-100 bg-red-50 text-red-700" icon={FiAlertTriangle}>
    <div className="mt-4 grid grid-cols-2 rounded-2xl border border-red-100 bg-white/80">
      <div className="min-w-0 px-2 py-3">
        <p className="text-[10px] font-black uppercase tracking-wide text-emerald-700">Paid Penalties</p>
        <p className="mt-1 break-words text-[10px] font-black text-emerald-700">{format(paid)}</p>
      </div>
      <div className="min-w-0 border-l border-red-100 px-2 py-3">
        <p className="text-[10px] font-black uppercase tracking-wide text-red-700">Outstanding Penalties</p>
        <p className="mt-1 break-words text-[10px] font-black text-red-700">{format(outstanding)}</p>
      </div>
    </div>
  </SnapshotCard>
)
