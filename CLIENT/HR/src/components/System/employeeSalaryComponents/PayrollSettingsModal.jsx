import { formatPhilippineDateTime } from '../../../utils/formatDateTime'
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FiSave, FiSettings, FiX } from 'react-icons/fi'
import StatusAlert from '../../Shared/StatusAlert'
import { useFetch, useFetchPut } from '../../../utils/useFetch'
import PayrollRuleVersions from './PayrollRuleVersions'
import PayrollPolicySettings from './PayrollPolicySettings'
import { hourlyRateFactor, hourlyRatePercent, payrollPremiumRates } from './payrollFormatters'
import useCurrentUser from '../../../utils/useCurrentUser'
import { hasPermission, PERMISSIONS } from '../../../config/permissions'
import { HR_FEATURE_FLAGS } from '../../../config/featureFlags'
import useModalFocus from '../../../utils/useModalFocus'

const cleanInput = (value) => value === null || value === undefined ? '' : String(value)
const payloadValue = (value) => String(value ?? '').trim() === '' ? null : Number(value)
const attendanceDeductions = { late: 'Late', undertime: 'Undertime', absence: 'Absence' }
const deductionKinds = Object.keys(attendanceDeductions)

// Maps the simple On/Off controls to the existing approved payroll policies.
const Example = ({ children }) => <span className="mt-1 block text-xs font-medium text-slate-600">Ex. {children}</span>

const PayrollToggle = ({ id, title, description, example, checked, highlighted = false, onChange }) => (
  <section id={id} className={`flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between ${highlighted ? 'border-blue-300 bg-blue-50/50' : 'border-slate-200 bg-white'}`}>
    <div className="min-w-0">
      <h3 className="text-base font-bold text-slate-900">{title}</h3>
      <p className="mt-1 text-sm leading-5 text-slate-600">{description}</p>
      <Example>{example}</Example>
    </div>
    <div className="flex shrink-0 items-center gap-3 sm:ml-4">
      <span className={`text-sm font-semibold ${checked ? 'text-emerald-700' : 'text-slate-500'}`}>{checked ? 'On' : 'Off'}</span>
      <button
        type="button"
        role="switch"
        aria-label={title}
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-blue-200 ${checked ? 'bg-emerald-600' : 'bg-slate-300'}`}
      >
        <span className={`inline-block h-6 w-6 rounded-full bg-white shadow-sm transition-transform duration-150 ${checked ? 'translate-x-7' : 'translate-x-1'}`} />
      </button>
    </div>
  </section>
)

const CurrentPayrollControls = ({ onSaved, user }) => {
  const queryClient = useQueryClient()
  const canManage = hasPermission(user, PERMISSIONS.PAYROLL_SETTINGS_MANAGE)
  const settingsQuery = useQuery({
    queryKey: ['employee-salary', 'payroll-settings'],
    queryFn: () => useFetch('/employee-payroll/settings'),
    enabled: canManage,
  })
  const [form, setForm] = useState(null)

  useEffect(() => {
    if (!settingsQuery.data?.data) return
    const data = settingsQuery.data.data
    setForm({
      ...Object.fromEntries(payrollPremiumRates.map(([key]) => [key, hourlyRatePercent(data[key])])),
      night_differential_percentage: cleanInput(data.night_differential_percentage),
      mid_period_change_rule: data.mid_period_change_rule || 'period_boundary_only',
      first_half_payday: cleanInput(data.first_half_payday ?? 22),
      second_half_payday: cleanInput(data.second_half_payday ?? 7),
      new_hire_proration_rule: data.new_hire_proration_rule || 'scheduled_workdays',
      attendance_deduction_rules: Object.fromEntries(deductionKinds.map((type) => {
        const rule = data.attendance_deduction_rules?.[type]
        return [type, { mode: rule?.mode || 'percentage', value: cleanInput(rule?.value ?? 100) }]
      })),
    })
  }, [settingsQuery.data])

  const saveMutation = useMutation({
    mutationFn: () => useFetchPut('/employee-payroll/settings', {
      ...Object.fromEntries(payrollPremiumRates.map(([key]) => [key, hourlyRateFactor(form?.[key])])),
      night_differential_percentage: payloadValue(form?.night_differential_percentage),
      mid_period_change_rule: 'period_boundary_only',
      first_half_payday: Number(form?.first_half_payday),
      second_half_payday: Number(form?.second_half_payday),
      new_hire_proration_rule: form?.new_hire_proration_rule || 'scheduled_workdays',
      attendance_deduction_rules: form.attendance_deduction_rules,
    }, { confirmationHandled: 'compact' }),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['employee-salary'] })
      onSaved?.(result)
    },
  })

  const set = (key, value) => setForm((current) => ({ ...(current || {}), [key]: value }))
  const setDeduction = (type, rule) => setForm(current => ({
    ...current, attendance_deduction_rules: { ...current.attendance_deduction_rules, [type]: rule },
  }))
  const validDeductions = form && Object.values(form.attendance_deduction_rules).every(({ mode, value }) =>
    /^\d{1,12}(?:\.\d{1,2})?$/.test(value) && (mode !== 'percentage' || Number(value) <= 100))
  const validPremiums = form && payrollPremiumRates.every(([key]) => form[key] === '' || /^\d{1,6}(?:\.\d{1,2})?$/.test(form[key]))

  const fieldClass = 'mt-2 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100'
  const fieldCardClass = 'rounded-xl border border-slate-200 bg-white p-4'

  return (
    <div className="space-y-5">
          <p className="text-sm text-slate-600">These controls apply to the current payroll engine. The versioned policy workspace prepares settings for the next calculation phase.</p>
          <PayrollRuleVersions initiallyOpen user={user} />
          {settingsQuery.isLoading ? <StatusAlert type="loading" message="Loading payroll settings..." /> : null}
          {settingsQuery.isError ? <StatusAlert type="error" message={settingsQuery.error?.message || 'Unable to load payroll settings.'} /> : null}
          {saveMutation.isError ? <StatusAlert type="error" message={saveMutation.error?.message || 'Unable to save payroll settings.'} /> : null}

          {form ? <>
            <section>
              <h3 className="mb-3 text-base font-black text-slate-900">Paydays</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className={fieldCardClass}>
                  <span className="block text-sm font-bold text-slate-800">Payday for 1st–15th (same month)</span>
                  <input type="number" min="16" max="28" value={form.first_half_payday} onChange={(event) => set('first_half_payday', event.target.value)} className={fieldClass} />
                  <Example>22 pays the November 1–15 cutoff on November 22.</Example>
                </label>
                <label className={fieldCardClass}>
                  <span className="block text-sm font-bold text-slate-800">Payday for 16th–month end (next month)</span>
                  <input type="number" min="1" max="28" value={form.second_half_payday} onChange={(event) => set('second_half_payday', event.target.value)} className={fieldClass} />
                  <Example>7 pays the November 16–30 cutoff on December 7.</Example>
                </label>
              </div>
            </section>

            <PayrollToggle
              title="Pay for newly hired employees"
              description="Pay only scheduled workdays from their hire date in their first pay period."
              example="An employee hired November 10 earns basic pay for their scheduled workdays from November 10–15."
              checked={form.new_hire_proration_rule === 'scheduled_workdays'}
              onChange={(enabled) => set('new_hire_proration_rule', enabled ? 'scheduled_workdays' : 'disabled')}
            />

            <section>
              <h3 className="text-base font-black text-slate-900">Extra Pay Rates</h3>
              <p className="mt-1 mb-3 text-xs font-medium text-slate-600">Enter your approved rate as a percentage of hourly basic pay. At ₱100 per hour, 120% pays ₱120 and 200% pays ₱200 for each qualifying hour. These amounts are added to cutoff basic pay.</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {payrollPremiumRates.map(([key, label, example]) => (
                  <label key={key} className={fieldCardClass}>
                    <span className="block text-sm font-bold text-slate-800">{label} (%)</span>
                    <div className="relative">
                      <input aria-label={`${label} (%)`} type="number" min="0" max="999999.99" step="0.01" value={form[key]} onChange={(event) => set(key, event.target.value)} placeholder="Rate not set" className={`${fieldClass} pr-10`} />
                      <span aria-hidden="true" className="pointer-events-none absolute right-4 top-[1.15rem] text-sm font-bold text-slate-500">%</span>
                    </div>
                    <Example>{example}</Example>
                  </label>
                ))}
                <label className={fieldCardClass}>
                  <span className="block text-sm font-bold text-slate-800">Night Shift Extra Pay (%)</span>
                  <div className="relative">
                    <input aria-label="Night Shift Extra Pay (%)" type="number" min="0" max="100" step="0.001" value={form.night_differential_percentage} onChange={(event) => set('night_differential_percentage', event.target.value)} placeholder="Rate not set" className={`${fieldClass} pr-10`} />
                    <span aria-hidden="true" className="pointer-events-none absolute right-4 top-[1.15rem] text-sm font-bold text-slate-500">%</span>
                  </div>
                  <Example>10% adds ₱10 per eligible hour at ₱100 hourly basic pay.</Example>
                </label>
              </div>
              {!validPremiums && <p className="mt-2 text-xs font-semibold text-red-700">Enter non-negative hourly rates with up to two decimal places, or leave the rate blank.</p>}
            </section>

            <section>
              <h3 className="text-base font-bold text-slate-900">Attendance Deductions</h3>
              <p className="mt-1 text-sm text-slate-600">Percentage uses the pay for missed time. A fixed amount applies once per pay period when that type of missed time is recorded.</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                {deductionKinds.map(type => {
                  const { mode, value } = form.attendance_deduction_rules[type]
                  const label = attendanceDeductions[type]
                  return <fieldset key={type} className={fieldCardClass}>
                    <legend className="px-1 text-sm font-bold text-slate-800">{label}</legend>
                    <label className="block text-xs font-semibold text-slate-700">Method
                      <select aria-label={`${label} deduction method`} className={fieldClass} value={mode} onChange={event => {
                        const next = event.target.value
                        setDeduction(type, { mode: next, value: next === 'percentage' ? '100' : '' })
                      }}>
                        <option value="percentage">Percentage</option>
                        <option value="fixed_amount">Fixed amount (PHP)</option>
                      </select>
                      <Example>Percentage deducts a share of the pay for missed time.</Example>
                    </label>
                    <label className="mt-3 block text-xs font-semibold text-slate-700">{mode === 'percentage' ? 'Rate (%)' : 'Amount (PHP)'}
                      <input aria-label={`${label} deduction value`} className={fieldClass} inputMode="decimal" maxLength={15} value={value} onChange={event => {
                        if (/^\d{0,12}(?:\.\d{0,2})?$/.test(event.target.value)) setDeduction(type, { mode, value: event.target.value })
                      }} />
                      <Example>{mode === 'percentage' ? '100% of pay for the missed time' : '₱100.00 per cutoff when recorded'}</Example>
                    </label>
                  </fieldset>
                })}
              </div>
              {!validDeductions && <p className="mt-2 text-xs font-semibold text-red-700">Enter a rate from 0 to 100% or a non-negative PHP amount.</p>}
            </section>

            <details className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
              <summary className="cursor-pointer font-bold text-slate-700">Settings history</summary>
              <div className="mt-2 space-y-1">
                <p>Version: {settingsQuery.data?.data?.settings_revision ?? '—'}</p>
                <p>Last saved: {settingsQuery.data?.data?.updated_at ? formatPhilippineDateTime(settingsQuery.data.data.updated_at, { timeZoneLabel: true }) : 'Not yet saved'}</p>
                <p>Saved by: {settingsQuery.data?.data?.updated_by_name || '—'}</p>
                <p>Previously finalized and released payroll is not changed. Recalculate existing drafts before finalizing.</p>
              </div>
            </details>
            <button type="button" onClick={() => saveMutation.mutate()} disabled={!HR_FEATURE_FLAGS.writesEnabled || !validDeductions || !validPremiums || saveMutation.isPending} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50"><FiSave />{saveMutation.isPending ? 'Saving...' : 'Save Changes'}</button>
          </> : null}
    </div>
  )
}

const PayrollSettingsModal = ({ onClose, onSaved, initialSection = null }) => {
  const { data } = useCurrentUser()
  const user = data?.user
  const [tab, setTab] = useState(initialSection === 'statutory' || initialSection === 'current' ? 'current' : 'policies')
  const dialogRef = useModalFocus(onClose)
  const tabs = [
    ['policies', 'Policy Settings'], ['history', 'Rule Approval and History'],
    ...(hasPermission(user, PERMISSIONS.PAYROLL_POLICY_ASSIGN) ? [['assignments', 'Employee Assignments']] : []),
    ['current', 'Current Calculation Settings'],
  ]
  return (
    <div className="fixed inset-0 z-[95] flex items-center justify-center bg-slate-950/60 p-3 sm:p-6">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="payroll-settings-title" className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        <header className="flex items-center justify-between gap-4 border-b border-slate-200 px-5 py-4 sm:px-6">
          <div className="flex items-center gap-2 text-slate-950"><FiSettings className="text-blue-600" /><h2 id="payroll-settings-title" className="text-xl font-black">Payroll Settings</h2></div>
          <button type="button" data-dialog-close onClick={onClose} aria-label="Close Payroll Settings" className="grid h-10 w-10 place-items-center rounded-xl border border-slate-200 text-slate-500 hover:bg-slate-50"><FiX /></button>
        </header>
        <nav aria-label="Payroll settings sections" className="flex flex-wrap gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3 sm:px-6">
          {tabs.map(([key, label]) => <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}
            className={`rounded-lg px-3 py-2 text-sm font-bold ${tab === key ? 'bg-blue-600 text-white' : 'bg-white text-slate-700'}`}>{label}</button>)}
        </nav>
        <div className="overflow-y-auto p-5 sm:p-6">
          {tab === 'current' ? <CurrentPayrollControls user={user} onSaved={onSaved} /> : <>
            <div className="mb-4 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-950">
              Policy versions can be prepared and approved here. Payroll uses Current Calculation Settings until the calculation update is activated.
            </div>
            <PayrollPolicySettings tab={tab} user={user} showEditor={() => setTab('policies')} />
          </>}
        </div>
      </div>
    </div>
  )
}

export default PayrollSettingsModal







