import { useMemo, useState } from 'react'
import {
  FiAlertTriangle,
  FiCheckCircle,
  FiEdit3,
  FiEye,
  FiEyeOff,
  FiKey,
  FiLoader,
  FiLock,
  FiMail,
  FiX,
} from 'react-icons/fi'
import StatusAlert from '../../../Shared/StatusAlert'
import CommissionDistribution from './CommissionDistribution'
import { getSettingsAuthorizationLabel } from '../../../../utils/settingsAuthorizationRole'

const money = (value) =>
  new Intl.NumberFormat('en-PH', {
    style: 'currency',
    currency: 'PHP',
    minimumFractionDigits: 2,
  }).format(Number(value || 0))

const roundRate = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 10000) / 10000

const RecalculateCommissionModal = ({
  listing,
  commissionState = {},
  isRequestingCode = false,
  isSaving = false,
  actorRole = '',
  auditCaseId = null,
  onClose,
  onRequestCode,
  onConfirm,
  onOpenCompanyProfit,
}) => {
  const currentHierarchy = useMemo(
    () => (Array.isArray(commissionState.currentHierarchy) ? commissionState.currentHierarchy : []),
    [commissionState.currentHierarchy]
  )
  const initialGroupRate = useMemo(
    () => Number(commissionState.groupRate || roundRate(currentHierarchy.reduce((sum, row) => sum + Number(row.rate || 0), 0))),
    [commissionState.groupRate, currentHierarchy]
  )
  const [groupRate, setGroupRate] = useState(initialGroupRate ? String(initialGroupRate) : '')
  const [rates, setRates] = useState(() => Object.fromEntries(
    currentHierarchy.map((row) => [String(row.commissionId), String(Number(row.rate || 0))])
  ))
  const [reason, setReason] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [requestData, setRequestData] = useState(null)
  const [code, setCode] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [notice, setNotice] = useState(null)

  const unitId = listing?.unit_id || listing?.unitCode || '-'
  const companyProfit = commissionState.companyProfit
  const isAllowed = Boolean(commissionState.allowed)
  const busy = isRequestingCode || isSaving
  // Super Admin and System Admin are both owner-level. Opened from an Auditor
  // case they use the case-correction flow; otherwise the emergency flow
  // (current password + email code).
  const isOwner = ['super_admin', 'system_admin'].includes(actorRole)
  const isSuperAdmin = isOwner && !(Number(auditCaseId || 0) > 0)
  const administratorLabel = getSettingsAuthorizationLabel(actorRole)
  const isAccountingHead = actorRole === 'accounting_head'
  const isSystemAdminAuditCorrection = isOwner && Number(auditCaseId || 0) > 0
  const authorizationReady = Boolean(
    requestData?.directCorrection
    || requestData?.directHeadApproval
    || requestData?.status === 'approved'
    || (isSuperAdmin && requestData?.verificationId)
  )
  const numericGroupRate = Number(groupRate)
  const proposalRows = useMemo(() => currentHierarchy.map((row) => {
    const rate = Number(rates[String(row.commissionId)] || 0)
    const commissionBase = Number(row.commissionBase || commissionState.commissionBase || currentHierarchy.find((item) => Number(item.commissionBase || 0) > 0)?.commissionBase || 0)
    return {
      ...row,
      rate,
      grossCommission: commissionBase > 0 ? commissionBase * (rate / 100) : 0,
    }
  }), [commissionState.commissionBase, currentHierarchy, rates])
  const allocatedRate = roundRate(proposalRows.reduce((sum, row) => sum + Number(row.rate || 0), 0))
  const difference = roundRate(numericGroupRate - allocatedRate)
  const unallocatedRate = Math.max(difference, 0)
  const overallocatedRate = Math.max(-difference, 0)

  const validationMessage = useMemo(() => {
    if (!isAllowed) return commissionState.reason || 'This commission cannot be adjusted.'
    if (!currentHierarchy.length) return 'No saved commission recipients are available for adjustment.'
    if (!Number.isFinite(numericGroupRate) || numericGroupRate <= 0 || numericGroupRate > 15) {
      return 'Unit Network Distribution Rate must be greater than 0% and no more than 15.00%.'
    }
    for (const row of proposalRows) {
      if (!Number.isFinite(row.rate) || row.rate <= 0) return `${row.roleLabel || row.role} rate must be greater than 0%.`
      if (row.rate > numericGroupRate + 0.0001) return `${row.roleLabel || row.role} rate cannot be greater than the Unit Network Distribution Rate.`
    }
    if (unallocatedRate > 0.0001) return `Allocate the remaining ${unallocatedRate.toFixed(4)}% to sellers before saving. Unallocated must be 0.0000%.`
    if (overallocatedRate > 0.0001) return `Allocated commission exceeds the Unit Network Distribution Rate by ${overallocatedRate.toFixed(4)}%.`
    if (reason.trim().length < 10) return 'Enter an adjustment reason with at least 10 characters.'
    return ''
  }, [isAllowed, commissionState.reason, currentHierarchy.length, numericGroupRate, proposalRows, reason, unallocatedRate, overallocatedRate])

  const adjustmentPayload = () => ({
    groupRate: roundRate(numericGroupRate),
    rates: proposalRows.map((row) => ({ commissionId: Number(row.commissionId), rate: roundRate(row.rate) })),
    reason: reason.trim(),
  })

  const requestCode = async (event) => {
    event.preventDefault()
    if (validationMessage) return setNotice({ type: 'warning', message: validationMessage })
    if (isSuperAdmin && !password) return setNotice({ type: 'warning', message: 'Enter your password for emergency fallback.' })

    setNotice({ type: 'loading', message: isSuperAdmin ? 'Verifying emergency owner credentials...' : 'Checking governed commission authorization...' })
    try {
      const result = await onRequestCode?.({
        ...adjustmentPayload(),
        password: isSuperAdmin ? password : undefined,
        auditCaseId: isSystemAdminAuditCorrection ? Number(auditCaseId) : undefined,
      })
      setRequestData(result?.data || null)
      setPassword('')
      setCode('')
      setNotice({ type: result?.data?.status === 'pending' ? 'info' : 'success', message: result?.message || 'Authorization checked.' })
    } catch (error) {
      setNotice({ type: 'error', message: error?.message || 'Failed to request commission authorization.' })
    }
  }


  const confirmAdjustment = async (event) => {
    event.preventDefault()
    if (!authorizationReady) return setNotice({ type: 'warning', message: 'Department Head or Audit Case authorization is still required.' })
    if (isSuperAdmin && !/^\d{6}$/.test(code)) return setNotice({ type: 'warning', message: 'Enter the six-digit emergency email verification code.' })
    if (!confirmed) return setNotice({ type: 'warning', message: 'Confirm that you reviewed the final commission distribution.' })

    setNotice({ type: 'loading', message: `Applying the unit commission adjustment for ${unitId}...` })
    try {
      await onConfirm?.({
        ...adjustmentPayload(),
        verificationId: isSuperAdmin ? requestData?.verificationId : undefined,
        code: isSuperAdmin ? code : undefined,
        approvalRequestId: !['super_admin','accounting_head','system_admin'].includes(actorRole) ? requestData?.approvalRequestId : undefined,
        auditCaseId: isSystemAdminAuditCorrection ? Number(auditCaseId) : undefined,
      })
      onClose?.()
    } catch (error) {
      setNotice({ type: 'error', message: error?.message || 'Failed to adjust the unit commission.' })
    }
  }


  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/55 p-3 backdrop-blur-sm sm:p-5">
      <form
        onSubmit={authorizationReady ? confirmAdjustment : requestCode}
        className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl"
      >
        <header className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 sm:px-6">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-blue-50 text-blue-700">
              <FiEdit3 className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h2 className="text-xl font-black text-slate-950">Adjust Unit Commission</h2>
              <p className="mt-1 text-sm font-semibold text-slate-500">
                Change the saved rates for {unitId} only. Network Settings and other reservations are not changed.
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 transition hover:bg-slate-100 hover:text-slate-950 disabled:opacity-50" aria-label="Close commission adjustment">
            <FiX className="h-5 w-5" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto p-5 sm:p-6">
          {notice ? <StatusAlert type={notice.type} message={notice.message} onClose={notice.type === 'loading' ? undefined : () => setNotice(null)} /> : null}

          <StatusAlert
            type={isAllowed ? (commissionState.hasInvalidSnapshot ? 'warning' : 'success') : 'warning'}
            title={isAllowed ? (commissionState.hasInvalidSnapshot ? 'Saved commission needs correction' : 'Unit adjustment available') : 'Unit adjustment locked'}
            message={commissionState.hasInvalidSnapshot
              ? 'The saved commission contains a zero or invalid amount. Review every rate carefully before applying the correction.'
              : commissionState.reason || 'Commission release status could not be verified.'}
          />

          <section className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><p className="text-[10px] font-black uppercase tracking-wide text-slate-500">Unit</p><p className="mt-1 text-sm font-black text-slate-950">{unitId}</p></div>
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><p className="text-[10px] font-black uppercase tracking-wide text-slate-500">Assigned Seller</p><p className="mt-1 text-sm font-black text-slate-950">{listing?.seller || '-'}</p></div>
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><p className="text-[10px] font-black uppercase tracking-wide text-slate-500">Saved Recipients</p><p className="mt-1 text-sm font-black text-slate-950">{currentHierarchy.length}</p></div>
          </section>

          <CommissionDistribution
            rows={currentHierarchy}
            title="Current Saved Commission Distribution"
            description="This is the reservation snapshot currently saved for this buyer account."
            compact
          />

          <section aria-label="Network Company Profit" className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-black text-slate-950">Network Company Profit</h3>
              {onOpenCompanyProfit && <button type="button" onClick={onOpenCompanyProfit} disabled={busy}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-blue-800 disabled:opacity-50">Adjust Unit Company Profit</button>}
            </div>
            {Array.isArray(companyProfit) ? (
              companyProfit.length ? (
                <ul className="mt-2 divide-y divide-slate-200">
                  {companyProfit.map(record => (
                    <li key={record.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2 text-sm">
                      <span className="font-semibold text-slate-600">{record.network}</span>
                      <span className="font-black tabular-nums text-slate-950">{record.companyProfitRate.toFixed(4)}% · {money(record.totalProfit)}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-1 text-sm text-slate-600">No Company Profit payout is recorded for this buyer account.</p>
            ) : <p className="mt-1 text-sm text-slate-600">Company Profit information is unavailable.</p>}
            <p className="mt-1 text-xs text-slate-600">Adjust this unit’s Company Profit separately. Payouts are recorded in Commissions.</p>
          </section>

          {!requestData ? (
            <>
              <section className="rounded-2xl border border-blue-200 bg-blue-50/40 p-4 sm:p-5">
                <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
                  <div>
                    <h3 className="text-base font-black text-slate-950">Proposed Unit Commission</h3>
                    <p className="mt-1 text-xs font-semibold text-slate-600">The seller rates below must add up to the Unit Network Distribution Rate.</p>
                  </div>
                  <label className="mt-3 sm:mt-0">
                    <span className="mb-1 block text-xs font-black text-slate-700">Unit Network Distribution Rate *</span>
                    <div className="relative w-full sm:w-44">
                      <input type="number" min="0.0001" max="15" step="0.0001" value={groupRate} onChange={(event) => { setGroupRate(event.target.value); setNotice(null) }} disabled={busy} className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 pr-9 text-right text-sm font-black outline-none focus:border-blue-400 focus:ring-4 focus:ring-blue-100" />
                      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm font-black text-slate-500">%</span>
                    </div>
                  </label>
                </div>

                <div className="mt-4 max-w-full overflow-x-auto rounded-2xl border border-slate-200 bg-white" role="region" aria-label="Proposed unit commission rates" tabIndex={0}>
                  <table className="min-w-[760px] w-full text-sm">
                    <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-left text-[11px] font-black uppercase tracking-wide text-slate-500">
                      <tr><th className="px-4 py-3">Recipient</th><th className="px-4 py-3">Role</th><th className="px-4 py-3 text-right">Current Rate</th><th className="px-4 py-3 text-right">New Rate</th><th className="px-4 py-3 text-right">New Amount</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {proposalRows.map((row) => (
                        <tr key={row.commissionId} className={Math.abs(Number(currentHierarchy.find((item) => item.commissionId === row.commissionId)?.rate || 0) - Number(row.rate || 0)) > 0.00005 ? 'bg-blue-50/50' : 'bg-white'}>
                          <td className="px-4 py-3 font-bold text-slate-900">{row.sellerName || '-'}
                            {Math.abs(Number(currentHierarchy.find((item) => item.commissionId === row.commissionId)?.rate || 0) - Number(row.rate || 0)) > 0.00005 ? <span className="ml-2 inline-flex rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-bold text-blue-700">Changed</span> : null}</td>
                          <td className="px-4 py-3 font-semibold text-slate-600">{row.roleLabel || row.role}</td>
                          <td className="px-4 py-3 text-right font-bold text-slate-600">{Number(currentHierarchy.find((item) => item.commissionId === row.commissionId)?.rate || 0).toFixed(4)}%</td>
                          <td className="px-4 py-3">
                            <div className="relative ml-auto w-36">
                              <input type="number" min="0.0001" max={Number.isFinite(numericGroupRate) ? numericGroupRate : 15} step="0.0001" value={rates[String(row.commissionId)] ?? ''} onChange={(event) => { setRates((current) => ({ ...current, [String(row.commissionId)]: event.target.value })); setNotice(null) }} disabled={busy} className="h-10 w-full rounded-xl border border-slate-300 px-3 pr-8 text-right font-black outline-none focus:border-blue-400 focus:ring-4 focus:ring-blue-100" />
                              <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center font-black text-slate-500">%</span>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right font-black text-slate-950">{money(row.grossCommission)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-blue-200 bg-white p-3"><p className="text-[10px] font-black uppercase text-slate-500">Unit Network Distribution Rate</p><p className="mt-1 text-lg font-black text-blue-800">{Number.isFinite(numericGroupRate) ? numericGroupRate.toFixed(4) : '0.0000'}%</p></div>
                  <div className="rounded-xl border border-emerald-200 bg-white p-3"><p className="text-[10px] font-black uppercase text-slate-500">Allocated</p><p className="mt-1 text-lg font-black text-emerald-800">{allocatedRate.toFixed(4)}%</p></div>
                  <div className={`rounded-xl border bg-white p-3 ${Math.abs(difference) <= 0.0001 ? 'border-emerald-200' : 'border-amber-300'}`}><p className="text-[10px] font-black uppercase text-slate-500">Unallocated / Over</p><p className={`mt-1 text-lg font-black ${Math.abs(difference) <= 0.0001 ? 'text-emerald-800' : 'text-amber-800'}`}>{unallocatedRate > 0 ? `${unallocatedRate.toFixed(4)}% unallocated` : overallocatedRate > 0 ? `${overallocatedRate.toFixed(4)}% over` : '0.0000%'}</p></div>
                </div>

                {Math.abs(difference) > 0.0001 ? (
                  <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-bold text-amber-900">
                    <FiAlertTriangle className="mr-2 inline" />Adjust the seller rates or the distribution rate until the difference is 0.0000%.
                  </div>
                ) : null}
              </section>

              <label className="block rounded-2xl border border-slate-200 p-4">
                <span className="block text-sm font-black text-slate-900">Adjustment Reason *</span>
                <span className="mt-1 block text-xs font-semibold text-slate-500">Explain the promo, event rate, or correction for this specific reservation.</span>
                <textarea rows={3} value={reason} onChange={(event) => { setReason(event.target.value); setNotice(null) }} disabled={busy} placeholder="Example: Special project event commission approved for this reservation." className="mt-3 w-full rounded-xl border border-slate-300 px-4 py-3 text-sm font-semibold outline-none focus:border-blue-400 focus:ring-4 focus:ring-blue-100" />
              </label>

              <section className="rounded-2xl border border-blue-200 bg-blue-50/60 p-4">
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-blue-700 shadow-sm"><FiLock className="h-4 w-4" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-black text-slate-900">Governed authorization</p>
                    <p className="mt-1 text-xs font-semibold text-slate-600">
                      {isSuperAdmin
                        ? `${administratorLabel} emergency access requires password and email verification.`
                        : isSystemAdminAuditCorrection
                          ? 'System Admin may apply only the correction authorized by the Auditor case.'
                          : isAccountingHead
                            ? 'Accounting Head changes skip self-approval and go to the Auditor after saving.'
                            : 'Accounting Staff must obtain Accounting Head approval for this exact rate distribution.'}
                    </p>
                    {isSuperAdmin ? <div className="relative mt-3"><input id="commission-adjustment-password" type={showPassword ? 'text' : 'password'} value={password} onChange={(event) => { setPassword(event.target.value); setNotice(null) }} disabled={busy} autoComplete="current-password" placeholder={`Enter ${administratorLabel} password`} className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 pr-12 text-sm font-semibold outline-none focus:border-blue-400 focus:ring-4 focus:ring-blue-100" /><button type="button" onClick={() => setShowPassword((current) => !current)} disabled={busy} className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-slate-500" aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <FiEyeOff /> : <FiEye />}</button></div> : null}
                    {isSystemAdminAuditCorrection ? <p className="mt-3 rounded-xl border border-violet-200 bg-white px-3 py-2 text-xs font-black text-violet-800">Audit Case #{auditCaseId} will be validated against this exact commission record.</p> : null}
                  </div>
                </div>
              </section>
            </>
          ) : (
            <>
              <div className={`rounded-2xl border p-4 text-sm font-semibold ${authorizationReady ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
                {isSuperAdmin && requestData?.verificationId ? <><FiMail className="mr-2 inline" />Emergency code sent to <strong>{requestData.maskedEmail}</strong>. Enter it below to continue.</> : authorizationReady ? <><FiCheckCircle className="mr-2 inline" />Authorization is ready. Review the exact distribution one final time before applying it.</> : <>Approval request <strong>{requestData?.requestNumber || requestData?.approvalRequestId || ''}</strong> is pending with the Accounting Head. Use Check Head Approval after the Head reviews it.</>}
              </div>

              <CommissionDistribution
                rows={requestData?.after || proposalRows}
                title="Final Commission Distribution"
                description={`Unit Network Distribution Rate ${Number(requestData?.groupRate || numericGroupRate || 0).toFixed(4)}% · Allocated ${Number(requestData?.allocatedRate || allocatedRate || 0).toFixed(4)}% · Unallocated 0.0000%`}
                compact
              />

              {isSuperAdmin && requestData?.verificationId ? <label className="block rounded-2xl border border-slate-200 p-4"><span className="mb-1.5 flex items-center gap-2 text-sm font-black text-slate-700"><FiKey /> Emergency Email Verification Code *</span><input inputMode="numeric" maxLength={6} value={code} onChange={(event) => { setCode(event.target.value.replace(/\D/g, '').slice(0, 6)); setNotice(null) }} disabled={busy} placeholder="000000" className="h-14 w-full rounded-xl border border-slate-300 px-4 text-center font-mono text-2xl font-black tracking-[0.4em] outline-none focus:border-blue-400 focus:ring-4 focus:ring-blue-100" /></label> : null}

              {authorizationReady ? <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4"><input type="checkbox" checked={confirmed} onChange={(event) => { setConfirmed(event.target.checked); setNotice(null) }} disabled={busy} className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500" /><span><span className="block text-sm font-black text-slate-900">I reviewed the final rates and amounts for this buyer account.</span><span className="mt-1 block text-xs font-semibold text-slate-500">This does not change Network defaults. The saved adjustment will be independently reviewed by the Auditor.</span></span></label> : null}
            </>
          )}
        </div>

        <footer className="flex shrink-0 flex-col-reverse gap-2 border-t border-slate-200 bg-slate-50 px-5 py-4 sm:flex-row sm:justify-end sm:px-6">
          <button type="button" onClick={requestData ? () => { setRequestData(null); setCode(''); setConfirmed(false); setNotice(null) } : onClose} disabled={busy} className="h-11 rounded-xl border border-slate-300 bg-white px-5 text-sm font-black text-slate-700 disabled:opacity-50">{requestData ? 'Start Over' : 'Close'}</button>
          {!authorizationReady ? (
            <button type="submit" disabled={busy || Boolean(validationMessage) || (isSuperAdmin && !password) || false} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 text-sm font-black text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-300">
              {isRequestingCode ? <FiLoader className="animate-spin" /> : <FiLock />} {isRequestingCode ? 'Checking...' : isSuperAdmin ? 'Verify Password & Send Emergency Code' : isSystemAdminAuditCorrection ? 'Validate Audit Case' : isAccountingHead ? 'Continue as Accounting Head' : requestData?.status === 'pending' ? 'Check Head Approval' : 'Request Accounting Head Approval'}
            </button>
          ) : (
            <button type="submit" disabled={busy || (isSuperAdmin && code.length !== 6) || !confirmed} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-blue-700 px-5 text-sm font-black text-white transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-blue-300">
              {isSaving ? <FiLoader className="animate-spin" /> : <FiCheckCircle />} {isSaving ? 'Applying...' : 'Apply Unit Commission'}
            </button>
          )}
        </footer>
      </form>
    </div>
  )
}

export default RecalculateCommissionModal





