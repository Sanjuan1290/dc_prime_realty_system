import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useFetch, useFetchPut } from '../../../utils/useFetch'
import StatusAlert from '../../Shared/StatusAlert'
import { HR_FEATURE_FLAGS } from '../../../config/featureFlags'

export default function AttendanceBonusPolicy() {
  const queryClient = useQueryClient()
  const [selected, setSelected] = useState('')
  const query = useQuery({
    queryKey: ['employee-salary', 'payroll-settings'],
    queryFn: () => useFetch('/employee-payroll/settings'),
  })
  const current = query.data?.data?.attendance_bonus_rule
  const rule = selected || current || 'not_configured'
  const save = useMutation({
    mutationFn: () => useFetchPut('/employee-payroll/attendance-bonus-policy', { attendance_bonus_rule: rule }),
    onSuccess: (result) => {
      queryClient.setQueryData(['employee-salary', 'payroll-settings'], result)
      queryClient.invalidateQueries({ queryKey: ['employee-salary'] })
      setSelected('')
    },
  })
  return <section id="attendance-bonus-policy" className="mt-5 space-y-2 rounded-xl border border-slate-200 p-3">
    <h3 className="text-sm font-bold text-slate-900">Attendance Bonus Eligibility</h3>
    <p className="text-xs text-slate-600">Perfect attendance requires a completed cutoff, complete attendance records, and zero late or absent time. Payroll uses the saved employee bonus amount.</p>
    {query.isError && <StatusAlert type="error" message={query.error.message} />}
    {save.isError && <StatusAlert type="error" message={save.error.message} />}
    {save.isSuccess && !selected && <p className="text-xs font-semibold text-emerald-800">Saved. Recalculate affected payroll drafts.</p>}
    <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); save.mutate() }}>
      <label className="grid grow gap-1 text-xs font-bold">Eligibility Rule
        <select className="rounded-lg border border-slate-300 bg-white px-2 py-2" value={rule}
          disabled={!HR_FEATURE_FLAGS.writesEnabled || query.isLoading || query.isError || save.isPending} onChange={event => setSelected(event.target.value)}>
          <option value="not_configured" disabled>Needs a company policy</option>
          <option value="perfect_attendance_per_period">Perfect attendance for the cutoff</option>
          <option value="disabled">Disabled</option>
        </select>
      </label>
      <button type="submit" className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
        disabled={!HR_FEATURE_FLAGS.writesEnabled || !selected || selected === current || save.isPending || query.isError}>Save Eligibility</button>
    </form>
  </section>
}
