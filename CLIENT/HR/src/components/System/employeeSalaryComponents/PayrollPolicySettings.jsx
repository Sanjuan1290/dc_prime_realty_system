import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { HR_FEATURE_FLAGS } from '../../../config/featureFlags'
import { hasPermission, PERMISSIONS } from '../../../config/permissions'
import { requestApi } from '../../../utils/apiClient'
import StatusAlert from '../../Shared/StatusAlert'
import PayrollRuleActions, { PayrollRuleReference, policyInput, primaryAction, secondaryAction } from './PayrollRuleActions'

const endpoint = '/employee-payroll/policy-versions'
const policyKey = ['hr-payroll-policy-versions']
const assignmentsEndpoint = '/employee-payroll/policy-assignments'
const assignmentsKey = ['hr-payroll-policy-assignments']
const emptyDraft = { effective_from: '', effective_until: '', official_reference: '', values: {} }
const emptyAssignment = { employee_id: '', salary_version_id: '', work_version_id: '', effective_from: '', effective_until: '', authorization_reference: '' }

function PolicyField({ field, value, change, required = !field.optional, name }) {
  const common = { className: policyInput, 'aria-label': name || field.label, value: value ?? '', required, onChange: event => change(event.target.value) }
  if (field.type === 'number') return <input {...common} type="number" min={field.min} max={field.max} step={1 / 10 ** field.decimals} />
  if (field.type === 'textarea') return <textarea {...common} rows={2} maxLength={2000} />
  if (field.type === 'select') return <select {...common}><option value="">Select</option>{Object.entries(field.choices).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
  if (field.type === 'boolean') return <input type="checkbox" aria-label={name || field.label} checked={Boolean(value)} onChange={event => change(event.target.checked)} className="h-4 w-4 rounded border-slate-300" />
  return <input {...common} maxLength={150} />
}

function PolicyFields({ fields, values, setValue }) {
  return <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
    {fields.map(field => <label key={field.key} className="grid content-start gap-1 text-xs font-bold text-slate-700">
      {field.label}{field.optional ? ' (optional)' : ''}
      <PolicyField field={field} value={values[field.key]} change={value => setValue(field.key, value)} />
    </label>)}
  </div>
}

function PolicyTables({ tables, values, setValue }) {
  return (tables || []).map(table => {
    const rows = values[table.key] || []
    return <section key={table.key} className="space-y-2 rounded-xl border border-slate-200 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-bold text-slate-900">{table.label} <span className="text-xs text-slate-500">({rows.length} rows)</span></h4>
        <button type="button" className={secondaryAction} onClick={() => setValue(table.key, [...rows, {}])}>Add Bracket</button>
      </div>
      <div className="max-h-96 overflow-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 bg-slate-100 text-slate-700"><tr>
            {table.columns.map(column => <th key={column.key} scope="col" className="min-w-[106px] p-2">{column.label}</th>)}
            <th scope="col" className="p-2">Action</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((row, index) => <tr key={index}>
              {table.columns.map(column => <td key={column.key} className="p-1">
                <PolicyField field={column} name={`${column.label}, bracket ${index + 1}`} value={row[column.key]}
                  change={value => setValue(table.key, rows.map((item, rowIndex) => rowIndex === index ? { ...item, [column.key]: value } : item))} />
              </td>)}
              <td className="p-1"><button type="button" className={secondaryAction} aria-label={`Remove bracket ${index + 1}`}
                onClick={() => setValue(table.key, rows.filter((_, rowIndex) => rowIndex !== index))}>Remove</button></td>
            </tr>)}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-600">An empty upper limit means the final bracket has no upper cap.</p>
    </section>
  })
}

function EffectiveDates({ values, setValue }) {
  return <div className="grid gap-3 sm:grid-cols-2">
    <label className="grid gap-1 text-xs font-bold">Effective From<input required type="date" className={policyInput} value={values.effective_from} onChange={event => setValue('effective_from', event.target.value)} /></label>
    <label className="grid gap-1 text-xs font-bold">Effective Until (optional)<input type="date" min={values.effective_from} className={policyInput} value={values.effective_until} onChange={event => setValue('effective_until', event.target.value)} /></label>
  </div>
}

function PolicySummary({ row, definition }) {
  return <details className="mt-2 text-xs text-slate-600">
    <summary className="cursor-pointer font-bold text-blue-800">View Submitted Values</summary>
    <dl className="my-2 grid gap-2 sm:grid-cols-2">
      {definition.fields.map(field => {
        const value = row.rule_values[field.key]
        return <div key={field.key}><dt className="font-semibold">{field.label}</dt><dd className="whitespace-pre-wrap break-words">
          {field.key === 'annualReference' ? <PayrollRuleReference value={value} />
            : typeof value === 'boolean' ? value ? 'Yes' : 'No' : field.choices?.[value] ?? value ?? '—'}
        </dd></div>
      })}
    </dl>
    {(definition.tables || []).map(table => <div key={table.key} className="my-2 max-h-72 overflow-auto">
      <table className="w-full text-left">
        <caption className="pb-2 text-left font-bold">{table.label}</caption>
        <thead className="sticky top-0 bg-slate-100"><tr>{table.columns.map(column => <th key={column.key} className="p-2">{column.label}</th>)}</tr></thead>
        <tbody>{(row.rule_values[table.key] || []).map((item, index) => <tr key={index} className="border-t border-slate-100">
          {table.columns.map(column => <td key={column.key} className="p-2 tabular-nums">{column.choices?.[item[column.key]] ?? item[column.key] ?? 'Open'}</td>)}
        </tr>)}</tbody>
      </table>
    </div>)}
  </details>
}

function EmployeeAssignments({ versions }) {
  const queryClient = useQueryClient()
  const query = useQuery({ queryKey: assignmentsKey, queryFn: () => requestApi(assignmentsEndpoint) })
  const [assignment, setAssignment] = useState(emptyAssignment)
  const [submitted, setSubmitted] = useState(false)
  const setValue = (key, value) => setAssignment(current => ({ ...current, [key]: value }))
  const save = useMutation({
    mutationFn: () => requestApi(assignmentsEndpoint, { method: 'POST', body: JSON.stringify({
      ...assignment, employee_id: Number(assignment.employee_id), salary_version_id: Number(assignment.salary_version_id),
      work_version_id: Number(assignment.work_version_id),
    }) }),
    onSuccess: () => { setAssignment(emptyAssignment); setSubmitted(true); queryClient.invalidateQueries({ queryKey: assignmentsKey }) },
  })
  const employees = query.data?.data?.employees || []
  const choices = [
    ['salary_version_id', 'Salary Policy', 'salary_policy'], ['work_version_id', 'Work Policy', 'work_policy'],
  ].map(([key, label, category]) => ({ key, label, options: versions.filter(row => row.category === category && row.approved_by) }))
  return <section className="space-y-4">
    <div><h3 className="text-lg font-black">Employee Assignments</h3>
      <p className="text-sm text-slate-600">Assign approved salary and work versions to an individual. An assignment with a later start takes precedence during its dates.</p></div>
    {query.isError && <StatusAlert type="error" message={query.error.message} />}
    {save.isError && <StatusAlert type="error" message={save.error.message} />}
    {submitted && <StatusAlert type="success" message="Employee policy assignment saved." onClose={() => setSubmitted(false)} />}
    {choices.some(item => !item.options.length) && <p className="text-sm font-semibold text-amber-800">Approve a salary policy and a work policy before assigning them.</p>}
    <form className="grid gap-3 rounded-xl border border-slate-200 p-4" onSubmit={event => { event.preventDefault(); save.mutate() }}>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="grid gap-1 text-xs font-bold">Employee<select required className={policyInput} value={assignment.employee_id} onChange={event => setValue('employee_id', event.target.value)}>
          <option value="">Select employee</option>{employees.map(row => <option key={row.employee_id} value={row.employee_id}>{row.employee_name} · {row.employee_code}</option>)}
        </select></label>
        {choices.map(({ key, label, options }) => <label key={key} className="grid gap-1 text-xs font-bold">{label}
          <select required className={policyInput} value={assignment[key]} onChange={event => setValue(key, event.target.value)}>
            <option value="">Select approved version</option>{options.map(row => <option key={row.id} value={row.id}>{row.rule_values.name} · {row.effective_from} · #{row.id}</option>)}
          </select></label>)}
      </div>
      <EffectiveDates values={assignment} setValue={setValue} />
      <label className="grid gap-1 text-xs font-bold">Employee Policy Authorization<input required minLength={8} maxLength={500} className={policyInput} value={assignment.authorization_reference}
        placeholder="Company policy or approved CWW agreement reference" onChange={event => setValue('authorization_reference', event.target.value)} /></label>
      <button type="submit" className={`${primaryAction} justify-self-start`} disabled={!HR_FEATURE_FLAGS.writesEnabled || save.isPending || query.isLoading}>Save Assignment</button>
    </form>
    <h4 className="font-bold">Assignment History</h4>
    {query.isSuccess && !query.data?.data?.assignments.length && <p className="text-sm text-slate-600">No employee policy assignments yet.</p>}
    <ul className="divide-y divide-slate-100">{query.data?.data?.assignments.map(row => <li key={row.id} className="py-2 text-sm">
      <p className="font-bold">{row.employee_name}</p>
      <p>{row.salary_name} #{row.salary_version_id} · {row.work_name} #{row.work_version_id}</p>
      <p className="text-xs text-slate-600">{row.effective_from} to {row.effective_until || 'open'} · {row.authorization_reference}</p>
    </li>)}</ul>
  </section>
}

export default function PayrollPolicySettings({ tab, user, showEditor, initialCategory = 'calendar' }) {
  const queryClient = useQueryClient()
  const query = useQuery({ queryKey: policyKey, queryFn: () => requestApi(endpoint) })
  const [category, setCategory] = useState(initialCategory)
  const [draft, setDraft] = useState(emptyDraft)
  const [editing, setEditing] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const { catalog = {}, versions = [] } = query.data?.data || {}
  const definition = catalog[category]
  const canCreate = HR_FEATURE_FLAGS.writesEnabled && hasPermission(user, PERMISSIONS.PAYROLL_RULE_CREATE)
  const setValue = (key, value) => setDraft(current => ({ ...current, [key]: value }))
  const setRuleValue = (key, value) => setDraft(current => ({ ...current, values: { ...current.values, [key]: value } }))
  const visible = versions.filter(row => row.category === category)
  const save = useMutation({
    mutationFn: () => requestApi(endpoint, { method: 'POST', body: JSON.stringify({ category, ...draft }) }),
    onSuccess: () => {
      setDraft(emptyDraft)
      setEditing(false)
      setSubmitted(true)
      queryClient.invalidateQueries({ queryKey: policyKey })
    },
  })
  const start = (next, existing) => {
    save.reset()
    setSubmitted(false)
    setDraft(next)
    setEditing(true)
    if (existing) showEditor()
  }
  if (query.isError) return <StatusAlert type="error" message={query.error.message} />
  if (query.isLoading || !definition) return <StatusAlert type="loading" message="Loading payroll policies…" />
  if (tab === 'assignments') return <EmployeeAssignments versions={versions} />

  return <section className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="max-w-2xl"><h3 className="text-lg font-black">{definition.label}</h3><p className="text-sm text-slate-600">{definition.description}</p></div>
      <label className="min-w-[220px] text-xs font-bold">Settings Section<select className={policyInput} value={category} onChange={event => {
        setCategory(event.target.value); setDraft(emptyDraft); setEditing(false); setSubmitted(false); save.reset()
      }}>{Object.entries(catalog).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}</select></label>
    </div>
    {submitted && <StatusAlert type="success" message="Version saved as Draft — Needs Verification." onClose={() => setSubmitted(false)} />}
    {tab === 'policies' && canCreate && <>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondaryAction} onClick={() => start({ ...emptyDraft, values: category === 'benefit' ? { active: true } : {} })}>{category === 'benefit' ? 'Add Custom Benefit' : 'Add Rule Version'}</button>
        {definition.templates.length > 0 && <select aria-label="Load a reference template" className={`${policyInput} max-w-md`} value="" onChange={event => {
          if (!event.target.value) return
          const item = definition.templates[Number(event.target.value)]
          start({ ...emptyDraft, official_reference: item.reference, values: item.values })
        }}>
          <option value="">Load a reference template</option>
          {definition.templates.map((item, index) => <option key={item.label} value={index}>{item.label}</option>)}
        </select>}
      </div>
      {editing && <form className="space-y-4 rounded-xl border border-blue-200 bg-blue-50/30 p-4" onSubmit={event => { event.preventDefault(); save.mutate() }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-black">{draft.benefit_id ? `New Version for Benefit #${draft.benefit_id}` : 'New Version'}</h4>
          <p className="rounded-full bg-amber-100 px-2 py-1 text-xs font-bold text-amber-900">Draft — Needs Verification</p>
        </div>
        <EffectiveDates values={draft} setValue={setValue} />
        <label className="grid gap-1 text-xs font-bold">Official Reference or Company Approval<input required minLength={8} maxLength={500} className={policyInput}
          value={draft.official_reference} onChange={event => setValue('official_reference', event.target.value)} /></label>
        <PolicyFields fields={definition.fields} values={draft.values} setValue={setRuleValue} />
        <PolicyTables tables={definition.tables} values={draft.values} setValue={setRuleValue} />
        {save.isError && <StatusAlert type="error" message={save.error.message} />}
        <div className="flex flex-wrap gap-2"><button type="submit" className={primaryAction} disabled={save.isPending}>Save for Verification</button>
          <button type="button" className={secondaryAction} onClick={() => setEditing(false)}>Cancel</button></div>
      </form>}
    </>}
    <h4 className="font-bold">{tab === 'history' ? 'Approval and Version History' : 'Saved Versions'}</h4>
    {!visible.length && <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600">No versions have been saved in this section.</p>}
    <ul className="space-y-2">{visible.map(row => <li key={row.id} className="rounded-xl border border-slate-200 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><p className="font-bold">{row.rule_values.name || definition.label} <span className="text-xs font-normal text-slate-500">Version #{row.id}{row.benefit_id && ` · Benefit #${row.benefit_id}`}</span></p>
          <p className="text-xs text-slate-600">{row.effective_from} to {row.effective_until || 'open'}{row.category === 'benefit' && ` · ${row.rule_values.active ? 'Active' : 'Inactive'}`}</p>
        </div>
        {canCreate && <button type="button" className={secondaryAction} onClick={() => start({
          ...emptyDraft, benefit_id: row.benefit_id, official_reference: row.official_reference, values: row.rule_values,
        }, true)}>Edit as New Version</button>}
      </div>
      <p className="my-2 text-xs text-slate-600"><PayrollRuleReference value={row.official_reference} /></p>
      <PolicySummary row={row} definition={definition} />
      <div className="mt-3 border-t border-slate-100 pt-2"><PayrollRuleActions row={row} user={user} endpoint={endpoint} queryKey={policyKey} /></div>
    </li>)}</ul>
  </section>
}
