import { useEffect, useMemo, useRef, useState } from 'react'
import { FiCreditCard, FiX } from 'react-icons/fi'
import StatusAlert from '../../../Shared/StatusAlert'
import { cleanAcknowledgementName, getAcknowledgementBuyers, getAcknowledgementPayerName } from '../../../../../../shared/paymentAcknowledgement.js'
import { canPaySoaSchedule, getPendingSoaPaymentStage, soaPaymentPrerequisiteMessage } from '../../../../../../shared/soaPaymentSequence.js'
import {
  cleanPaymentNumber,
  formatPaymentAmountInput,
  getRowTotalDue,
  getRowUnpaidAmount,
} from './paymentAmountUtils'

const money = (value) =>
  new Intl.NumberFormat('en-PH', {
    style: 'currency',
    currency: 'PHP',
    minimumFractionDigits: 2,
  }).format(Number(value || 0))

const todayISO = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date())


const createPaymentRequestKey = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replaceAll('-', '')
  }

  return `payment_${Date.now()}_${Math.random().toString(36).slice(2, 14)}`
}

const correctionPaymentTypes = [
  'Reservation',
  'Downpayment',
  'Monthly',
  'Advance Payment',
  'Balloon',
  'Full Payment',
  'Other',
]
const extraPrincipalLabel = 'Extra Payment to Principal'

const getListingValue = (listing, keys, fallback = '') => {
  for (const key of keys) {
    if (
      listing?.[key] !== undefined &&
      listing?.[key] !== null &&
      listing?.[key] !== ''
    ) {
      return listing[key]
    }
  }

  return fallback
}

const getSuggestedRow = (rows = []) => {
  return (
    rows.find((row) => {
      const status = String(row.status || '').toLowerCase()
      const amountPaid = Number(row.amountPaid || 0)
      const totalDue = getRowTotalDue(row)

      return ['unpaid', 'partial', 'overdue'].includes(status) && amountPaid < totalDue
    }) || rows[0]
  )
}

const getPaymentTypeFromDescription = (description = '') => {
  const text = String(description || '').toLowerCase()

  if (text.includes('reservation')) return 'Reservation'
  if (text.includes('downpayment') || text.includes('down payment')) return 'Downpayment'
  if (text.includes('advance')) return 'Advance Payment'
  if (text.includes('balloon')) return 'Balloon'
  if (text.includes('full')) return 'Full Payment'
  if (text.includes('legal') || text.includes('misc') || text.includes('lmf')) return 'Other'
  return 'Monthly'
}

const getRowMatchesPaymentType = (row = {}, paymentType = '') => {
  const type = normalizePaymentType(paymentType)
  const rowType = getPaymentTypeFromDescription(row.description)
  const text = String(row.description || '').toLowerCase()

  if (type === 'Advance Payment') return rowType === 'Monthly'
  if (type === 'Other') return rowType === 'Other' || text.includes('legal') || text.includes('misc') || text.includes('lmf')
  return rowType === type
}

const getSuggestedRowForPaymentType = (rows = [], paymentType = '') => {
  const matchingRows = rows.filter((row) => getRowMatchesPaymentType(row, paymentType))

  return (
    matchingRows.find((row) => {
      const status = String(row.status || '').toLowerCase()
      return ['unpaid', 'partial', 'overdue'].includes(status) && getRowUnpaidAmount(row) > 0
    }) ||
    matchingRows.find((row) => getRowUnpaidAmount(row) > 0) ||
    matchingRows[0] ||
    getSuggestedRow(rows)
  )
}

const normalizePaymentType = (value = '') => {
  if (['extra_principal', extraPrincipalLabel.toLowerCase()].includes(String(value).trim().toLowerCase())) return extraPrincipalLabel
  const clean = String(value || '').trim()
  return correctionPaymentTypes.includes(clean) ? clean : 'Other'
}

const getScheduleType = row => row.scheduleType || ({
  Reservation: 'reservation',
  Downpayment: 'downpayment',
  Monthly: 'monthly',
  Other: 'legal_misc',
}[getPaymentTypeFromDescription(row.description)])

const formatDate = (value) => {
  if (!value || value === '-') return todayISO()
  return String(value).slice(0, 10)
}

const Field = ({
  label,
  value,
  onChange,
  type = 'text',
  placeholder = '',
  helper,
  required = false,
  disabled = false,
  max,
  maxLength,
}) => (
  <label className="flex flex-col gap-1.5">
    <span className="text-sm font-black text-slate-700">
      {label} {required ? <span className="text-red-500">*</span> : null}
    </span>

    <input
      type={type}
      value={value}
      max={max}
      maxLength={maxLength}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      disabled={disabled}
      className={`h-11 rounded-xl border border-slate-300 px-3 text-sm font-semibold text-slate-700 outline-none transition placeholder:text-slate-400 ${
        disabled
          ? 'cursor-not-allowed bg-slate-100 text-slate-500'
          : 'bg-white focus:border-blue-400 focus:ring-4 focus:ring-blue-50'
      }`}
    />

    {helper ? <p className="text-xs font-semibold text-slate-500">{helper}</p> : null}
  </label>
)

const SelectField = ({ label, value, onChange, children, helper, required = false }) => (
  <label className="flex flex-col gap-1.5">
    <span className="text-sm font-black text-slate-700">
      {label} {required ? <span className="text-red-500">*</span> : null}
    </span>

    <select
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-50"
    >
      {children}
    </select>

    {helper ? <p className="text-xs font-semibold text-slate-500">{helper}</p> : null}
  </label>
)

const AddSOAPaymentModal = ({
  listing = {},
  client,
  rows = [],
  initialPayment = null,
  mode = 'add',
  isSaving = false,
  canWaivePenalty = false,
  onPreview,
  onClose,
  onSave,
}) => {
  const isEdit = Boolean(mode === 'edit' && initialPayment)
  const submitLockRef = useRef(false)
  const previewRequestRef = useRef(0)
  const requestKeyRef = useRef(isEdit ? null : createPaymentRequestKey())
  const outstandingSchedules = rows
    .filter(row => !['cancelled', 'waived'].includes(String(row.status || '').toLowerCase()))
    .map(row => ({ row, type: getScheduleType(row), unpaid: row.remainingDue ?? getRowUnpaidAmount(row) }))
  const pendingStage = getPendingSoaPaymentStage(outstandingSchedules)
  const payableSchedules = outstandingSchedules.filter(({ type, unpaid }) => unpaid >= 0.01 && canPaySoaSchedule(type, pendingStage))
  const canSelectExtraPrincipal = String(listing.modeOfPayment || listing.soaModeOfPayment || 'installment').trim().toLowerCase() === 'installment'
    && outstandingSchedules.some(({ type, unpaid }) => type === 'monthly' && unpaid >= 0.01)
  const suggestedRow = isEdit
    ? rows.find((row) => String(row.id) === String(initialPayment.soaRowId)) || getSuggestedRow(rows)
    : payableSchedules.find(({ type }) => type !== 'legal_misc')?.row || payableSchedules[0]?.row

  const unitCode = getListingValue(listing, ['unitLabel', 'unit_id', 'unitCode', 'unitNo'], 'Unit')
  const isPackage = listing.combinationMembers?.length > 1
  const existingCashReference = isEdit && initialPayment.method === 'Cash' &&
    initialPayment.referenceId && initialPayment.referenceId !== '-' ? initialPayment.referenceId : ''
  const buyerName = getListingValue(listing, ['buyer_name', 'buyerName', 'clientName'], 'Client')
  const projectName = getListingValue(listing, ['project_name', 'projectName'], 'Project')
  const { principal, second } = getAcknowledgementBuyers(client, listing)

  const [alert, setAlert] = useState(null)
  const [settlementReview, setSettlementReview] = useState(initialPayment?.settlement?.review || { interest: 'review', penalties: 'review', reason: '' })
  const [form, setForm] = useState({
    soaRowId: String(initialPayment?.soaRowId || suggestedRow?.id || ''),
    paymentType: normalizePaymentType(initialPayment?.paymentType || initialPayment?.type || (
      suggestedRow ? getPaymentTypeFromDescription(suggestedRow.description) : 'Full Payment'
    )),
    amount: String(
      initialPayment?.amount ||
        (isEdit ? getRowTotalDue(suggestedRow) : getRowUnpaidAmount(suggestedRow))
    ),
    paymentDate: formatDate(initialPayment?.paymentDate),
    method: initialPayment?.method || 'Cash',
    payerType: 'principal_buyer',
    otherPayerName: '',
    bankName:
      initialPayment?.bankName ||
      initialPayment?.bank_name ||
      initialPayment?.paymentBank ||
      '',
    accountNumber:
      initialPayment?.accountNumber ||
      initialPayment?.account_number ||
      initialPayment?.accountNo ||
      '',
    referenceId:
      initialPayment?.referenceId && initialPayment?.referenceId !== '-'
        ? initialPayment.referenceId
        : '',
  })
  const [amountManuallyEdited, setAmountManuallyEdited] = useState(false)
  const [amountOverrideAcknowledged, setAmountOverrideAcknowledged] = useState(false)
  const [paymentPreview, setPaymentPreview] = useState(null)
  const [isPreviewLoading, setIsPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const linkedPenaltyWaiver = initialPayment?.penaltyWaiver || null
  const [penaltyHandling, setPenaltyHandling] = useState(linkedPenaltyWaiver && !['cancelled', 'restored'].includes(String(linkedPenaltyWaiver.status || '').toLowerCase()) ? 'waive' : 'apply')
  // Preserve recorded amounts on open; an explicit penalty choice enables recalculation.
  const [penaltyHandlingChanged, setPenaltyHandlingChanged] = useState(false)
  const [penaltyWaiverReason, setPenaltyWaiverReason] = useState(linkedPenaltyWaiver?.reason || '')
  const [penaltyWaiverInternalNotes, setPenaltyWaiverInternalNotes] = useState(linkedPenaltyWaiver?.internalNotes || '')

  const isBalloonPayment = form.paymentType === 'Balloon'
  const isFullPayment = form.paymentType === 'Full Payment'
  const isExtraPrincipal = form.paymentType === extraPrincipalLabel
  const requiresSoaRow = !isBalloonPayment && !isFullPayment && !isExtraPrincipal
  const principalAmountInput = isExtraPrincipal ? cleanPaymentNumber(form.amount) : null
  const principalQuote = paymentPreview?.principalPayment

  const selectedRow = useMemo(
    () => rows.find((row) => String(row.id) === String(form.soaRowId)),
    [rows, form.soaRowId]
  )
  const paymentTypeForRequest = form.paymentType === 'Other' && selectedRow && getScheduleType(selectedRow) === 'legal_misc'
    ? 'legal_misc' : form.paymentType

  const selectedRowDueDate = String(selectedRow?.dueDate || selectedRow?.due_date || '').slice(0, 10)
  const validPaymentDate = /^\d{4}-\d{2}-\d{2}$/.test(form.paymentDate)
  const validDueDate = /^\d{4}-\d{2}-\d{2}$/.test(selectedRowDueDate)
  // The next contractual installment includes already-paid rows. Filtering
  // to only unpaid rows would incorrectly make November "Paid Early" after
  // the October installment has been settled ahead of schedule.
  const nextContractInstallmentDate = rows
    .filter((row) => !['cancelled'].includes(String(row.status || '').toLowerCase()))
    .filter((row) => ['Downpayment', 'Monthly'].includes(getPaymentTypeFromDescription(row.description)))
    .map((row) => String(row.dueDate || row.due_date || '').slice(0, 10))
    .filter((dueDate) => /^\d{4}-\d{2}-\d{2}$/.test(dueDate) && validPaymentDate && dueDate >= form.paymentDate)
    .sort()[0] || ''
  const selectedTiming = !requiresSoaRow || !validPaymentDate || !validDueDate
    ? null
    : form.paymentDate === selectedRowDueDate
      ? 'on_time'
      : form.paymentDate > selectedRowDueDate
        ? 'late'
        : selectedRowDueDate === nextContractInstallmentDate
          ? 'early'
          : ['Downpayment', 'Monthly'].includes(getPaymentTypeFromDescription(selectedRow?.description))
            ? 'advance'
            : 'early'
  const selectedTimingHint = selectedTiming === 'early'
    ? 'Paid Early: This is the next scheduled installment and you are recording payment before its due date.'
    : selectedTiming === 'advance'
      ? 'Advance Payment: This installment is due after the next scheduled one. The SOA will show it as an advance payment.'
      : null
  const selectedDueDateLabel = validDueDate
    ? new Date(`${selectedRowDueDate}T12:00:00Z`).toLocaleDateString('en-PH', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' })
    : '' 

  useEffect(() => {
    if (typeof onPreview !== 'function' || !form.paymentDate || (requiresSoaRow && !form.soaRowId)) {
      setPaymentPreview(null)
      setPreviewError('')
      setIsPreviewLoading(false)
      return undefined
    }

    const requestId = previewRequestRef.current + 1
    previewRequestRef.current = requestId
    let cancelled = false
    setIsPreviewLoading(true)

    const timer = window.setTimeout(async () => {
      setIsPreviewLoading(true)
      setPreviewError('')

      try {
        const result = await onPreview({
          soaRowId: requiresSoaRow ? form.soaRowId : null,
          paymentType: paymentTypeForRequest,
          paymentDate: form.paymentDate,
          ...(isExtraPrincipal ? { amount: principalAmountInput } : {}),
          excludePaymentId: isEdit ? Number(initialPayment?.paymentId || initialPayment?.id || 0) : 0,
          settlementReview: form.paymentType === 'Full Payment' ? settlementReview : undefined,
        })

        if (cancelled || previewRequestRef.current !== requestId) return
        setPaymentPreview(result || null)

        const previewPenalty = Number(result?.selectedRow?.penaltyOutstanding || 0)
        const previewAmount = form.paymentType === 'Full Payment'
          ? Number(result?.fullPaymentAmount || 0)
          : form.paymentType === 'Balloon' || isExtraPrincipal
            ? 0
            : Math.max(Number(result?.selectedRow?.totalPayable || 0) - (penaltyHandling === 'waive' && canWaivePenalty ? previewPenalty : 0), 0)

        if (previewAmount > 0 && (form.paymentType === 'Full Payment' || (!amountManuallyEdited && (!isEdit || penaltyHandlingChanged)))) {
          setForm((current) => ({
            ...current,
            amount: formatPaymentAmountInput(previewAmount),
          }))
        }
      } catch (error) {
        if (cancelled || previewRequestRef.current !== requestId) return
        setPaymentPreview(null)
        setPreviewError(error?.message || 'Could not calculate the payment amount for this date.')
      } finally {
        if (!cancelled && previewRequestRef.current === requestId) setIsPreviewLoading(false)
      }
    }, 180)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [
    amountManuallyEdited,
    form.paymentDate,
    form.paymentType,
    form.soaRowId,
    initialPayment,
    isEdit,
    onPreview,
    paymentTypeForRequest,
    penaltyHandling,
    penaltyHandlingChanged,
    canWaivePenalty,
    requiresSoaRow,
    isExtraPrincipal,
    principalAmountInput,
    settlementReview,
  ])

  const fallbackBalloonPrincipalCapacity = useMemo(() => {
    const remainingMonthlyPrincipal = rows.reduce((sum, row) => {
      const description = String(row.description || '').toLowerCase()
      const status = String(row.status || '').toLowerCase()
      if (!description.includes('monthly') || status === 'cancelled') return sum

      const principal = Number(row.principalAmount || row.principal_amount || 0)
      const principalPaid = Number(row.paidPrincipalAmount || row.paid_principal_amount || 0)
      return sum + Math.max(principal - principalPaid, 0)
    }, 0)

    const editingBalloonAmount = isEdit && normalizePaymentType(
      initialPayment?.paymentType || initialPayment?.type
    ) === 'Balloon'
      ? Number(initialPayment?.amount || 0)
      : 0

    return Math.max(remainingMonthlyPrincipal + editingBalloonAmount, 0)
  }, [initialPayment, isEdit, rows])

  const fullPaymentAmount = Number(paymentPreview?.fullPaymentAmount ?? 0)
  const balloonPrincipalCapacity = Number(paymentPreview?.balloonPrincipalCapacity ?? fallbackBalloonPrincipalCapacity ?? 0)
  const previewRow = paymentPreview?.selectedRow || null
  const fullSummary = paymentPreview?.fullSummary || null

  const suggestedAmount = useMemo(() => {
    if (isFullPayment) return fullPaymentAmount
    if (isBalloonPayment) return 0
    if (previewRow) return Number(previewRow.totalPayable || 0)
    if (!selectedRow) return 0
    return getRowUnpaidAmount(selectedRow)
  }, [fullPaymentAmount, isBalloonPayment, isFullPayment, previewRow, selectedRow])

  const baseOutstanding = isFullPayment
    ? Number(fullSummary?.principalOutstanding ?? 0)
    : isBalloonPayment
      ? balloonPrincipalCapacity
      : Number(previewRow?.principalOutstanding ?? Math.max(Number(selectedRow?.dueAmount || 0) - Number(selectedRow?.discountAmount || 0) - Number(selectedRow?.interest || 0), 0))

  const automaticInterest = isFullPayment
    ? Number(fullSummary?.interestOutstanding || 0)
    : isBalloonPayment
      ? 0
      : Number(previewRow?.interestOutstanding ?? selectedRow?.interest ?? 0)

  const automaticPenalty = isFullPayment
    ? Number(fullSummary?.penaltyOutstanding || 0)
    : isBalloonPayment
      ? 0
      : Number(previewRow?.penaltyOutstanding ?? selectedRow?.outstandingPenaltyAmount ?? selectedRow?.penalty ?? 0)

  const totalPayable = isFullPayment
    ? fullPaymentAmount
    : isBalloonPayment
      ? balloonPrincipalCapacity
      : Number(previewRow?.totalPayable || suggestedAmount || 0)

  const canOfferPenaltyWaiver = Boolean(canWaivePenalty && requiresSoaRow && automaticPenalty > 0.009)
  const isPenaltyWaivedForPayment = canOfferPenaltyWaiver && penaltyHandling === 'waive'
  const adjustedSuggestedAmount = isPenaltyWaivedForPayment ? Math.max(suggestedAmount - automaticPenalty, 0) : suggestedAmount
  const payableAfterPenaltyHandling = isPenaltyWaivedForPayment ? Math.max(totalPayable - automaticPenalty, 0) : totalPayable
  const enteredAmount = isFullPayment ? fullPaymentAmount : cleanPaymentNumber(form.amount)
  const amountComparisonBaseline = isEdit
    ? Number(initialPayment?.amount || 0)
    : adjustedSuggestedAmount
  const amountDifference = enteredAmount - amountComparisonBaseline
  const hasAmountOverrideWarning = Boolean(
    !isFullPayment &&
    !isBalloonPayment &&
    !isExtraPrincipal &&
    amountManuallyEdited &&
    amountComparisonBaseline > 0 &&
    Math.abs(amountDifference) > 0.009
  )

  useEffect(() => {
    setAmountOverrideAcknowledged(false)
  }, [form.paymentDate, form.paymentType, form.soaRowId, adjustedSuggestedAmount])

  useEffect(() => {
    if (!canOfferPenaltyWaiver && penaltyHandling === 'waive') setPenaltyHandling('apply')
  }, [canOfferPenaltyWaiver, penaltyHandling])

  const displayedAmount = isFullPayment
    ? formatPaymentAmountInput(fullPaymentAmount)
    : form.amount

  const updatePenaltyHandling = (value) => {
    setPenaltyHandling(value)
    setPenaltyHandlingChanged(true)
    if (alert?.type === 'error') setAlert(null)
  }

  const updateField = (key, value) => {
    if (key === 'amount' && isFullPayment) return

    const shouldPreserveManualAmount = amountManuallyEdited || isEdit

    if (key === 'amount') {
      setAmountManuallyEdited(true)
      setAmountOverrideAcknowledged(false)
    }

    if (key === 'paymentType' && normalizePaymentType(value) === 'Full Payment') {
      setAmountManuallyEdited(false)
    }

    setForm((current) => {
      const next = { ...current, [key]: value }

      if (key === 'method' && value === 'Cash') {
        next.bankName = ''
        next.accountNumber = ''
        next.referenceId = isEdit && current.method === 'Cash' ? current.referenceId : ''
      }

      if (key === 'paymentType') {
        const nextType = normalizePaymentType(value)

        if (nextType === 'Balloon' || nextType === extraPrincipalLabel) {
          next.soaRowId = ''
          if (nextType === extraPrincipalLabel && !isEdit) next.amount = ''
        } else if (nextType === 'Full Payment') {
          next.soaRowId = ''
          next.amount = formatPaymentAmountInput(fullPaymentAmount)
        } else {
          const nextRow = isEdit ? getSuggestedRowForPaymentType(rows, nextType) : suggestedRow

          if (nextRow) {
            next.soaRowId = String(nextRow.id || '')

            if (!shouldPreserveManualAmount) {
              next.amount = formatPaymentAmountInput(getRowUnpaidAmount(nextRow))
            }
          }
        }
      }

      if (key === 'soaRowId') {
        const nextRow = rows.find((row) => String(row.id) === String(value))

        if (nextRow && !['Balloon', 'Full Payment', extraPrincipalLabel].includes(next.paymentType)) {
          next.paymentType = getPaymentTypeFromDescription(nextRow.description)

          if (!shouldPreserveManualAmount) {
            next.amount = formatPaymentAmountInput(getRowUnpaidAmount(nextRow))
          }
        }
      }

      return next
    })

    if (alert?.type === 'error') setAlert(null)
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (submitLockRef.current || isSaving || alert?.type === 'loading') return

    const receivedFrom = {
      principal_buyer: principal.name,
      second_buyer: second?.name,
      other: cleanAcknowledgementName(form.otherPayerName),
    }[form.payerType]
    if (!isEdit && form.payerType !== 'principal_buyer' && !receivedFrom) {
      setAlert({ type: 'error', message: 'Enter or select the full name of the person who made this payment.' })
      return
    }

    if (typeof onPreview === 'function' && isPreviewLoading) {
      setAlert({ type: 'error', message: 'Wait for the payment-date calculation to finish.' })
      return
    }

    if (typeof onPreview === 'function' && previewError) {
      setAlert({ type: 'error', message: previewError })
      return
    }

    if (typeof onPreview === 'function' && !paymentPreview) {
      setAlert({ type: 'error', message: 'Payment-date calculation is required before saving.' })
      return
    }

    const paymentAmount = isFullPayment
      ? fullPaymentAmount
      : cleanPaymentNumber(form.amount)

    if (isFullPayment && (!fullSummary || fullSummary.version !== 1 || fullSummary.reviewRequired || paymentPreview.paymentDate !== form.paymentDate || ['interest', 'penalties', 'reason'].some((key) => String(fullSummary.review?.[key] || '').trim() !== String(settlementReview[key] || '').trim()))) {
      setAlert({ type: 'error', message: fullSummary?.reviewReasons?.join(' ') || 'A reviewed payment-date settlement quote is required.' })
      return
    }

    if (requiresSoaRow && !form.soaRowId) {
      setAlert({ type: 'error', message: 'Select an SOA row for this payment.' })
      return
    }

    if (paymentAmount <= 0) {
      setAlert({ type: 'error', message: 'Payment amount is required.' })
      return
    }

    if (isExtraPrincipal && (!principalQuote?.valid || principalQuote.totalReceived !== paymentAmount || !paymentPreview?.principalQuoteKey)) {
      setAlert({ type: 'error', message: principalQuote?.message || 'Refresh the extra principal preview before confirming the payment.' })
      return
    }

    if (isFullPayment && Math.abs(paymentAmount - fullPaymentAmount) > 0.009) {
      setAlert({
        type: 'error',
        message: `Full Payment must equal the payoff as of ${form.paymentDate}: ${money(fullPaymentAmount)}.`,
      })
      return
    }

    if (isBalloonPayment && paymentAmount - balloonPrincipalCapacity > 0.009) {
      setAlert({
        type: 'error',
        message: `Balloon Payment cannot exceed the remaining financed principal of ${money(balloonPrincipalCapacity)}.`,
      })
      return
    }

    if (hasAmountOverrideWarning && !amountOverrideAcknowledged) {
      setAlert({
        type: 'error',
        message: 'Confirm the payment amount override before saving. The entered amount differs from the amount currently due for the selected SOA row.',
      })
      return
    }

    if (form.paymentDate > todayISO()) {
      setAlert({ type: 'error', message: 'Future payment dates are blocked.' })
      return
    }

    if (penaltyHandling === 'waive') {
      if (!canOfferPenaltyWaiver) {
        setAlert({ type: 'error', message: 'There is no calculated penalty available to waive for this payment.' })
        return
      }
      if (!penaltyWaiverReason.trim()) {
        setAlert({ type: 'error', message: 'Reason is required when waiving the penalty for this payment.' })
        return
      }
    }

    if (form.method !== 'Cash' && !form.bankName.trim()) {
      setAlert({
        type: 'error',
        message: 'Bank / payment provider is required for non-cash payments.',
      })
      return
    }

    if (form.method !== 'Cash' && !form.accountNumber.trim()) {
      setAlert({
        type: 'error',
        message: 'Account No. / wallet number is required for non-cash payments.',
      })
      return
    }

    if (form.method !== 'Cash' && !form.referenceId.trim()) {
      setAlert({
        type: 'error',
        message: 'Reference ID / OR No. / Transaction No. is required for non-cash payments.',
      })
      return
    }

    try {
      submitLockRef.current = true
      setAlert({ type: 'loading', message: 'Preparing payment review...' })

      await onSave({
        paymentId: initialPayment?.paymentId || initialPayment?.id,
        soaRowId: requiresSoaRow ? form.soaRowId : null,
        paymentType: paymentTypeForRequest,
        amount: paymentAmount,
        paymentDate: form.paymentDate,
        method: form.method,
        ...(!isEdit ? { payerType: form.payerType, receivedFrom: receivedFrom || null } : {}),
        bankName: form.method === 'Cash' ? null : form.bankName.trim(),
        accountNumber: form.method === 'Cash' ? null : form.accountNumber.trim(),
        referenceId: form.method === 'Cash' ? form.referenceId : form.referenceId.trim(),
        penaltyHandling: isPenaltyWaivedForPayment ? 'waive' : 'apply',
        penaltyPreviewAmount: isPenaltyWaivedForPayment ? automaticPenalty : 0,
        penaltyWaiverReason: isPenaltyWaivedForPayment ? penaltyWaiverReason.trim() : '',
        penaltyWaiverInternalNotes: isPenaltyWaivedForPayment ? penaltyWaiverInternalNotes.trim() : '',
        requestKey: isEdit ? undefined : requestKeyRef.current,
        settlementReview: isFullPayment ? settlementReview : undefined,
        ...(isExtraPrincipal ? { principalPayment: principalQuote, principalQuoteKey: paymentPreview.principalQuoteKey } : {}),
      })
    } catch (error) {
      submitLockRef.current = false
      setAlert({ type: 'error', message: error?.message || 'Failed to save payment.' })
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/50 p-4">
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        <div className="flex h-16 shrink-0 items-center justify-between border-b border-slate-200 px-5">
          <div>
            <h2 className="text-xl font-black text-slate-950">
              {isEdit ? 'Edit Payment' : 'Add Payment'}
            </h2>
            <p className="text-sm font-semibold text-slate-500">
              {buyerName} · {unitCode} · {projectName}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
            aria-label="Close modal"
          >
            <FiX className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {alert ? (
            <StatusAlert
              type={alert.type}
              message={alert.message}
              onClose={alert.type === 'loading' ? undefined : () => setAlert(null)}
              className="mb-4"
            />
          ) : null}

          <div className="mb-5 rounded-2xl border border-blue-200 bg-blue-50 p-4">
            <div className="flex items-start gap-3">
              <FiCreditCard className="mt-1 h-5 w-5 text-blue-700" />

              <div>
                <p className="text-sm font-black text-blue-900">{isPackage ? 'Selected Units' : 'Selected Unit'}</p>
                <p className="mt-1 text-sm font-semibold text-blue-800">
                  {buyerName} · {unitCode} · {projectName}
                </p>

                {isExtraPrincipal ? (
                  <p className="mt-1 text-xs font-semibold text-blue-700">This payment covers unpaid dues first and applies the rest to the buyer account’s financed principal.</p>
                ) : isBalloonPayment ? (
                  <p className="mt-1 text-xs font-semibold text-blue-700">
                    Balloon payment applies directly to principal and shortens the remaining monthly rows.
                  </p>
                ) : isFullPayment ? (
                  <p className="mt-1 text-xs font-semibold text-blue-700">
                    Full Payment settles the account as of {form.paymentDate}, excluding future scheduled interest. The Amount field is locked to{' '}
                    <span className="font-black">{money(fullPaymentAmount)}</span>.
                  </p>
                ) : selectedRow ? (
                  <>
                    <p className="mt-1 text-xs font-semibold text-blue-700">
                      Payment for <span className="font-black">{selectedRow.description}</span>
                      {selectedDueDateLabel ? ` (due ${selectedDueDateLabel})` : ''} ·
                      {' '}Remaining amount: {money(suggestedAmount)}
                    </p>
                    {selectedTimingHint ? (
                      <p className="mt-1 text-xs font-black text-emerald-700">
                        {selectedTimingHint}
                      </p>
                    ) : null}
                  </>
                ) : (
                  <p className="mt-1 text-xs font-semibold text-red-700">
                    No SOA row available.
                  </p>
                )}
              </div>
            </div>
          </div>

          {isPreviewLoading ? (
            <p className="mb-4 text-xs font-black text-blue-600">Calculating the amount as of {form.paymentDate}...</p>
          ) : previewError ? (
            <StatusAlert type="error" message={previewError} className="mb-4" />
          ) : null}

          <div className="mb-5 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs font-black uppercase text-slate-500">
                {isFullPayment ? 'Remaining Principal' : isBalloonPayment ? 'Available Monthly Principal' : 'Base Outstanding'}
              </p>
              <p className="mt-1 text-lg font-black text-slate-950">{money(baseOutstanding)}</p>
            </div>

            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <p className="text-xs font-black uppercase text-amber-700">{isFullPayment ? 'Already-due Interest' : 'Interest'}</p>
              <p className="mt-1 text-lg font-black text-amber-900">{money(automaticInterest)}</p>
            </div>

            <div className="rounded-xl border border-red-200 bg-red-50 p-4">
              <p className="text-xs font-black uppercase text-red-700">Penalty</p>
              <p className="mt-1 text-lg font-black text-red-900">{money(automaticPenalty)}</p>
              {!isFullPayment && !isBalloonPayment && previewRow ? <p className="mt-1 text-[11px] font-bold text-red-700">As of {paymentPreview?.paymentDate || form.paymentDate} · {Number(previewRow.penaltyDays || 0)} penalty day(s)</p> : null}
              {isPenaltyWaivedForPayment ? <p className="mt-1 text-[11px] font-black text-emerald-700">Waived for this payment · Penalty due {money(0)}</p> : null}
            </div>

            <div className="rounded-xl border border-violet-200 bg-violet-50 p-4">
              <p className="text-xs font-black uppercase text-violet-700">Total Payable</p>
              <p className="mt-1 text-lg font-black text-violet-900">{money(payableAfterPenaltyHandling)}</p>
              {isPenaltyWaivedForPayment ? <p className="mt-1 text-[11px] font-bold text-violet-700">Calculated penalty removed from this payment.</p> : null}
            </div>
          </div>

          {isFullPayment ? (
            <div className="mb-5 space-y-3 rounded-2xl border border-blue-200 bg-blue-50 p-4">
              <p className="text-sm font-black text-blue-950">Settlement breakdown · {form.paymentDate}</p>
              {fullSummary?.version === 1 ? (
                <p className="text-sm font-semibold text-blue-900">
                  {fullSummary.lmfIncludedInPrincipal
                    ? 'LMF: Included in remaining principal. No additional amount added.'
                    : <>Separate unpaid LMF: {money(fullSummary.separateLmfOutstanding)} · Added once to the payoff.</>}
                </p>
              ) : null}
              <p className="text-sm font-black text-emerald-800">Future scheduled interest excluded: {money(fullSummary?.excludedFutureInterest)}</p>
              <p className="text-xs font-semibold text-blue-900">Collectible interest: {money(fullSummary?.collectibleInterest)} · Collectible penalties: {money(fullSummary?.collectiblePenalties)}. Adjustments are recorded separately from cash collected.</p>
              <p className="text-xs font-semibold text-blue-900">Already-due interest adjustment: {money(fullSummary?.excludedDueInterest)} · Penalty adjustment: {money(fullSummary?.excludedPenalties)}</p>
              {automaticInterest > 0.009 || automaticPenalty > 0.009 ? (
                <>
                  <p className="text-xs font-semibold text-amber-900">Review charge collectibility under the applicable account rules. Accounting authorization is required before posting these decisions.</p>
                  <div className="grid gap-3 md:grid-cols-2">
                    {[["interest", "Already-due interest", automaticInterest], ["penalties", "Outstanding penalties", automaticPenalty]].filter(([, , value]) => value > 0.009).map(([key, label]) => (
                      <SelectField key={key} label={`${label} treatment`} value={settlementReview[key]} onChange={(value) => setSettlementReview((current) => ({ ...current, [key]: value }))}>
                        <option value="review">Needs review</option>
                        <option value="collectible">Collectible — include in payoff</option>
                        <option value="not_collectible">Not collectible — settlement adjustment</option>
                      </SelectField>
                    ))}
                  </div>
                  <Field label="Applicable rule / approved basis" value={settlementReview.reason} onChange={(value) => setSettlementReview((current) => ({ ...current, reason: value }))} placeholder="Record why each charge is collectible or excluded" required />
                </>
              ) : null}
              {fullSummary?.reviewRequired ? <StatusAlert type="error" message={fullSummary.reviewReasons.join(' ')} /> : null}
            </div>
          ) : null}

          {canOfferPenaltyWaiver ? (
            <div className="mb-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
              <p className="text-sm font-black text-emerald-950">Penalty Handling</p>
              <p className="mt-1 text-xs font-semibold text-emerald-800">The selected payment date creates {money(automaticPenalty)} in penalty. Choose whether to collect it or formally waive it for this payment.</p>
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 ${penaltyHandling === 'apply' ? 'border-red-300 bg-white' : 'border-emerald-200 bg-emerald-50/40'}`}>
                  <input type="radio" name="penaltyHandling" value="apply" checked={penaltyHandling === 'apply'} onChange={() => updatePenaltyHandling('apply')} disabled={isSaving} className="mt-1" />
                  <span><span className="block text-sm font-black text-slate-900">Apply calculated penalty</span><span className="mt-1 block text-xs font-semibold text-slate-500">Buyer owes {money(automaticPenalty)} penalty.</span></span>
                </label>
                <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 ${penaltyHandling === 'waive' ? 'border-emerald-400 bg-white' : 'border-emerald-200 bg-emerald-50/40'}`}>
                  <input type="radio" name="penaltyHandling" value="waive" checked={penaltyHandling === 'waive'} onChange={() => updatePenaltyHandling('waive')} disabled={isSaving} className="mt-1" />
                  <span><span className="block text-sm font-black text-slate-900">Waive penalty for this payment</span><span className="mt-1 block text-xs font-semibold text-slate-500">Keep the real payment date, but save the {money(automaticPenalty)} penalty as formally waived.</span></span>
                </label>
              </div>
              {penaltyHandling === 'waive' ? (
                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <label className="flex flex-col gap-1.5"><span className="text-sm font-black text-emerald-950">Waiver Reason *</span><input value={penaltyWaiverReason} onChange={(event) => { setPenaltyWaiverReason(event.target.value); if (alert?.type === 'error') setAlert(null) }} placeholder="Example: Historical payment — penalty was not applicable at the time." disabled={isSaving} className="h-11 rounded-xl border border-emerald-300 bg-white px-3 text-sm font-semibold text-slate-700 outline-none focus:border-emerald-500 focus:ring-4 focus:ring-emerald-100" /></label>
                  <label className="flex flex-col gap-1.5"><span className="text-sm font-black text-emerald-950">Internal Notes</span><input value={penaltyWaiverInternalNotes} onChange={(event) => setPenaltyWaiverInternalNotes(event.target.value)} placeholder="Optional internal note" disabled={isSaving} className="h-11 rounded-xl border border-emerald-300 bg-white px-3 text-sm font-semibold text-slate-700 outline-none focus:border-emerald-500 focus:ring-4 focus:ring-emerald-100" /></label>
                </div>
              ) : null}
            </div>
          ) : null}

          {isExtraPrincipal && principalQuote ? (
            <section aria-label="Extra principal allocation" className="mb-4 rounded-xl border border-blue-200 bg-blue-50 p-4">
              <dl className="grid gap-3 text-sm sm:grid-cols-3">
                {[
                  ['Current and overdue dues', money(principalQuote.unpaidDues)],
                  ['Regular monthly installment', `${money(principalQuote.regularMonthlyPayment)} · Unchanged`],
                  ['Minimum extra principal', money(principalQuote.minimumExtra)],
                  ['Total received', money(principalQuote.totalReceived)],
                  ['Applied to dues', money(principalQuote.appliedToDues)],
                  ['Applied to principal', principalQuote.valid ? money(principalQuote.appliedToPrincipal) : '—'],
                  ['New principal balance', principalQuote.valid ? money(principalQuote.principalAfter) : '—'],
                  ['Expected remaining payments', principalQuote.remainingPayments ?? '—'],
                  ['Expected finish date', principalQuote.expectedFinishDate || '—'],
                  ['Original contract term', `${principalQuote.originalTerm} months`],
                  ['Original maturity date', principalQuote.originalMaturityDate],
                ].map(([label, value]) => <div key={label}><dt className="text-slate-600">{label}</dt><dd className="font-bold text-slate-950">{value}</dd></div>)}
              </dl>
              {principalQuote.message ? <p role="status" className="mt-3 text-sm font-semibold text-amber-800">{principalQuote.message}</p> : null}
              {principalQuote.fullPaymentRequired && !isEdit ? <button type="button" className="mt-2 text-sm font-bold text-blue-800 underline" onClick={() => updateField('paymentType', 'Full Payment')}>Open Full Payment quote</button> : null}
            </section>
          ) : null}

          <div className="grid gap-4 md:grid-cols-2">
            {isExtraPrincipal ? null : isBalloonPayment || isFullPayment ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-black text-slate-700">Apply To SOA Row</span>
                <div className="flex min-h-11 items-center rounded-xl border border-slate-200 bg-slate-100 px-3 text-sm font-semibold text-slate-600">
                  {isFullPayment
                    ? 'Not required. Full Payment settles the principal and collectible charges using the payment date.'
                    : 'Not required. Balloon payments go directly to principal.'}
                </div>
                <p className="text-xs font-semibold text-slate-500">
                  {isFullPayment
                    ? 'The system starts with the oldest unpaid row and continues until the account balance is cleared.'
                    : 'This will reduce the principal balance and shorten the remaining monthly schedule.'}
                </p>
              </div>
            ) : (
              <SelectField
                label="Apply To SOA Row"
                value={form.soaRowId}
                onChange={(value) => updateField('soaRowId', value)}
                helper={!isEdit && pendingStage ? soaPaymentPrerequisiteMessage(pendingStage) : undefined}
                required
              >
                {(isEdit ? rows : payableSchedules.map(({ row }) => row)).map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.description} · Due {row.dueDate} · {money(getRowTotalDue(row))}
                  </option>
                ))}
              </SelectField>
            )}

            {isEdit ? (
              <SelectField label="Payment Type" value={form.paymentType} onChange={(value) => updateField('paymentType', value)} required>
                {(normalizePaymentType(initialPayment?.paymentType || initialPayment?.type) === extraPrincipalLabel
                  ? [extraPrincipalLabel] : correctionPaymentTypes).map(type => <option key={type} value={type}>{type}</option>)}
              </SelectField>
            ) : (
              <SelectField
                label="Payment Option"
                value={requiresSoaRow ? 'scheduled' : form.paymentType}
                onChange={(value) => updateField('paymentType', value === 'scheduled' ? getPaymentTypeFromDescription(suggestedRow?.description) : value)}
                helper={requiresSoaRow ? 'The selected SOA row sets the payment type. The payment date determines whether it counts as early, on time, late, or in advance.' : undefined}
                required
              >
                {payableSchedules.length > 0 && <option value="scheduled">Scheduled Payment</option>}
                {(canSelectExtraPrincipal || isExtraPrincipal) && <option value={extraPrincipalLabel}>{extraPrincipalLabel}</option>}
                <option value="Full Payment">Full Payment</option>
              </SelectField>
            )}

            <Field
              label={isExtraPrincipal ? 'Total Amount Received' : 'Amount'}
              type="number"
              value={displayedAmount}
              onChange={(value) => updateField('amount', value)}
              placeholder="0.00"
              helper={
                isFullPayment
                  ? `Payoff as of ${form.paymentDate}: ${money(fullPaymentAmount)}. Future scheduled interest is excluded.`
                  : isExtraPrincipal
                    ? 'Enter the total collected for current dues and extra principal.'
                    : isBalloonPayment
                    ? `Direct principal reduction. Maximum available: ${money(balloonPrincipalCapacity)}. The regular monthly amount stays the same while the final monthly rows are removed.`
                    : isEdit
                      ? `Recorded amount: ${money(Number(initialPayment?.amount || 0))}. Calculated unpaid amount for the selected SOA row as of ${form.paymentDate}: ${money(adjustedSuggestedAmount)}${isPenaltyWaivedForPayment ? ' after penalty waiver' : ''}`
                      : `Suggested amount as of ${form.paymentDate}: ${money(adjustedSuggestedAmount)}${isPenaltyWaivedForPayment ? ' after penalty waiver' : ''}`
              }
              disabled={isFullPayment}
              required
            />

            {hasAmountOverrideWarning ? (
              <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 md:col-span-2">
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 text-lg">⚠</span>
                  <div className="w-full">
                    <p className="text-sm font-black text-amber-950">{isEdit ? 'Payment amount changed from the recorded amount' : 'Payment amount changed from the calculated amount due'}</p>
                    <p className="mt-1 text-xs font-semibold text-amber-800">{isEdit ? 'Review the before/after amount carefully before authorizing this correction.' : 'This can be valid for a partial payment, but verify the amount before saving.'}</p>
                    <div className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
                      <div className="rounded-xl border border-amber-200 bg-white p-3"><p className="text-[10px] font-black uppercase text-slate-500">{isEdit ? 'Recorded' : 'Suggested'}</p><p className="mt-1 font-black text-slate-950">{money(amountComparisonBaseline)}</p></div>
                      <div className="rounded-xl border border-amber-200 bg-white p-3"><p className="text-[10px] font-black uppercase text-slate-500">Entered</p><p className="mt-1 font-black text-slate-950">{money(enteredAmount)}</p></div>
                      <div className="rounded-xl border border-amber-200 bg-white p-3"><p className="text-[10px] font-black uppercase text-slate-500">Difference</p><p className={`mt-1 font-black ${amountDifference < 0 ? 'text-amber-700' : 'text-red-700'}`}>{amountDifference > 0 ? '+' : ''}{money(amountDifference)}</p></div>
                    </div>
                    <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm font-bold text-amber-950">
                      <input type="checkbox" checked={amountOverrideAcknowledged} onChange={(event) => setAmountOverrideAcknowledged(event.target.checked)} className="mt-0.5 h-4 w-4" />
                      I verified that the entered amount is intentional for this payment.
                    </label>
                  </div>
                </div>
              </div>
            ) : null}

            <Field
              label="Payment Date"
              type="date"
              value={form.paymentDate}
              max={todayISO()}
              onChange={(value) => updateField('paymentDate', value)}
              helper="Enter the date you received the payment. Any late fees and remaining balance are calculated from this date. Future dates are not allowed."
              required
            />

            <SelectField
              label="Payment Method"
              value={form.method}
              onChange={(value) => updateField('method', value)}
              required
            >
              <option value="Cash">Cash</option>
              <option value="Bank Transfer">Bank Transfer</option>
              <option value="Online Payment">Online Payment</option>
              <option value="Check">Check</option>
              <option value="Other">Other</option>
            </SelectField>

            {isEdit ? (
              <Field label="Paid By / Remitter" value={getAcknowledgementPayerName(initialPayment, principal.name) || '—'} disabled />
            ) : (
              <>
                <SelectField label="Paid By / Remitter" value={form.payerType} onChange={(value) => updateField('payerType', value)}>
                  <option value="principal_buyer">{principal.role}{principal.name ? ` — ${principal.name}` : ''}</option>
                  {second ? <option value="second_buyer">{second.role} — {second.name}</option> : null}
                  <option value="other">Other</option>
                </SelectField>
                {form.payerType === 'other' ? (
                  <Field
                    label="Payer Full Name"
                    value={form.otherPayerName}
                    maxLength={255}
                    onChange={(value) => updateField('otherPayerName', value)}
                    required
                  />
                ) : null}
              </>
            )}

            {form.method !== 'Cash' ? (
              <>
                <Field
                  label="Bank / Payment Provider"
                  value={form.bankName}
                  onChange={(value) => updateField('bankName', value)}
                  placeholder="Example: BPI, BDO, GCash, Maya"
                  helper="This appears under BANK on the acknowledgement receipt."
                  required
                />

                <Field
                  label="Account No. / Wallet No."
                  value={form.accountNumber}
                  onChange={(value) => updateField('accountNumber', value)}
                  placeholder="Enter the receiving account or wallet number"
                  helper="Saved as text to preserve leading zeroes and printed on the acknowledgement receipt."
                  required
                />
              </>
            ) : null}

            <Field
              label="Reference ID / OR No. / Transaction No."
              value={
                form.method === 'Cash'
                  ? existingCashReference || 'Auto-generated after saving'
                  : form.referenceId
              }
              onChange={(value) => updateField('referenceId', value)}
              placeholder="Enter bank ref, OR no., transaction no."
              disabled={form.method === 'Cash'}
              helper={
                form.method === 'Cash'
                  ? (existingCashReference
                      ? 'This is the reference issued for this payment.'
                      : isPackage
                        ? 'Uses the package ID and payment record ID, for example CASH-YYYYMMDD-COMB-030001-P0001.'
                        : 'Cash payments use the payment record ID, for example CASH-YYYYMMDD-UNIT-P60001.')
                  : 'Required for bank, online, check, and other payment methods.'
              }
            />
          </div>

        </div>

        <div className="flex shrink-0 justify-end gap-2 border-t border-slate-200 bg-white px-5 py-4">
          <button
            type="button"
            onClick={onClose}
            className="h-10 rounded-lg border border-slate-300 bg-white px-5 text-sm font-black text-slate-700 transition hover:bg-slate-50"
          >
            Cancel
          </button>

          <button
            type="submit"
            disabled={isSaving || isPreviewLoading || alert?.type === 'loading' || (isFullPayment && (!fullSummary || fullSummary.reviewRequired || fullPaymentAmount <= 0))}
            className="h-10 rounded-lg bg-blue-600 px-5 text-sm font-black text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-300"
          >
            {isSaving || alert?.type === 'loading'
              ? isEdit
                ? 'Opening Review...'
                : 'Opening Review...'
              : isEdit
                ? 'Save Changes'
                : 'Add Payment'}
          </button>
        </div>
      </form>
    </div>
  )
}

export default AddSOAPaymentModal




