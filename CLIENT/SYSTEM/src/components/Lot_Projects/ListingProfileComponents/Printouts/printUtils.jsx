const peso = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', minimumFractionDigits: 2 })

export const money = (value) => peso.format(Number(value || 0))

export const cleanMoney = (value) => {
  if (typeof value === 'number') return value
  return Number(String(value || '').replace(/[₱,\s]/g, '')) || 0
}

export const formatDate = (value) => {
  if (!value || value === '-') return '-'

  const text = String(value).trim()
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/)
  if (match) return match[1]

  const date = new Date(text)

  if (Number.isNaN(date.getTime())) return text

  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

export const getValue = (source, keys, fallback = '-') => {
  for (const key of keys) {
    if (
      source?.[key] !== undefined &&
      source?.[key] !== null &&
      source?.[key] !== ''
    ) {
      return source[key]
    }
  }

  return fallback
}

export const readPrintPayload = () => {
  try {
    const printKey = new URLSearchParams(window.location.search).get('printKey')
    const storageKey = printKey
      ? `lot_project_print_payload:${printKey}`
      : 'lot_project_print_payload'
    const saved = localStorage.getItem(storageKey)
    if (!saved) return {}

    return JSON.parse(saved)
  } catch {
    return {}
  }
}

export const CheckBox = ({ label, checked = false }) => (
  <span className="mr-2 inline-flex items-center gap-1">
    <span className="text-[10px]">{checked ? '☑' : '☐'}</span>
    {label}
  </span>
)

export const PrintHeaderCell = ({ children, className = '' }) => (
  <div
    className={`border border-black bg-[#d9d9d9] px-2 py-1 text-center text-[11px] font-black ${className}`}
  >
    {children}
  </div>
)

export const PrintCell = ({ children, className = '' }) => (
  <div
    className={`border border-black px-2 py-1 text-[10px] leading-snug ${className}`}
  >
    {children}
  </div>
)

export const getNormalizedSoaRows = (soaRows = []) => {
  if (!soaRows.length) return []

  return soaRows.map((row, index) => ({
    id: row.id || row.lot_project_payment_schedule_id || index + 1,
    dueDate: row.dueDate || row.due_date || '-',
    description: row.description || row.payment_description || '-',
    scheduleType: row.scheduleType || row.schedule_type || '',
    appliedToDues: cleanMoney(row.appliedToDues),
    dueAmount: cleanMoney(row.dueAmount ?? row.due_amount),
    principalAmount: cleanMoney(row.principalAmount ?? row.principal_amount ?? row.dueAmount ?? row.due_amount),
    interest: cleanMoney(row.interest ?? row.interestAmount ?? row.interest_amount),
    discountAmount: cleanMoney(row.discountAmount ?? row.discount_amount),
    totalDue: cleanMoney(row.totalDue ?? row.total_due ?? row.dueAmount ?? row.due_amount),
    penalty: cleanMoney(row.penalty ?? row.penaltyAmount ?? row.penalty_amount),
    datePaid: row.datePaid || row.date_paid || '-',
    amountPaid: cleanMoney(row.amountPaid ?? row.amount_paid),
    referenceId: row.referenceId || row.reference_id || row.reference || '-',
    remainingBalance: cleanMoney(
      row.remainingBalance ??
        row.endingBalance ??
        row.runningBalance ??
        row.ending_balance
    ),
  }))
}



