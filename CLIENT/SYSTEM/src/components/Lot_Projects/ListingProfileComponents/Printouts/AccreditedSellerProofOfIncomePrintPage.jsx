import PrintPageShell from './PrintPageShell'
import { useScopedProofOfIncomePrint } from './useScopedProofOfIncomePrint'

const readProofPayload = () => {
  try {
    const saved = localStorage.getItem('accredited_seller_proof_payload')
    if (!saved) return {}
    return JSON.parse(saved)
  } catch {
    return {}
  }
}

const roleLabels = {
  division_manager: 'DIVISION MANAGER',
  sales_director: 'SALES DIRECTOR',
  unit_manager: 'UNIT MANAGER',
  sales_agent: 'SALES AGENT',
  external_group: 'EXTERNAL GROUP',
  network_company_profit: 'NETWORK COMPANY PROFIT',
}

const amountNumber = (value) =>
  new Intl.NumberFormat('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value || 0))

const formatPercent = (value) => {
  const number = Number(value || 0)
  return Number.isInteger(number) ? String(number) : number.toFixed(2)
}

const formatLongDate = (value) => {
  if (!value || value === '-') return '-'

  const text = String(value).trim()
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})/)

  if (match) {
    const [, year, month, day] = match
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(date)
  }

  const date = new Date(text)
  if (Number.isNaN(date.getTime())) return text

  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date)
}

const underTwenty = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen',
  'seventeen', 'eighteen', 'nineteen',
]
const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

const integerToWords = (value) => {
  const number = Math.floor(Math.abs(Number(value || 0)))
  if (number < 20) return underTwenty[number]
  if (number < 100) return `${tens[Math.floor(number / 10)]}${number % 10 ? `-${underTwenty[number % 10]}` : ''}`
  if (number < 1000) return `${underTwenty[Math.floor(number / 100)]} hundred${number % 100 ? ` ${integerToWords(number % 100)}` : ''}`
  if (number < 1_000_000) return `${integerToWords(Math.floor(number / 1000))} thousand${number % 1000 ? ` ${integerToWords(number % 1000)}` : ''}`
  if (number < 1_000_000_000) return `${integerToWords(Math.floor(number / 1_000_000))} million${number % 1_000_000 ? ` ${integerToWords(number % 1_000_000)}` : ''}`
  return `${integerToWords(Math.floor(number / 1_000_000_000))} billion${number % 1_000_000_000 ? ` ${integerToWords(number % 1_000_000_000)}` : ''}`
}

const amountInWords = (value) => {
  const amount = Math.max(Number(value || 0), 0)
  const pesos = Math.floor(amount)
  const centavos = Math.round((amount - pesos) * 100)
  const centavoWords = centavos ? ` AND ${integerToWords(centavos).toUpperCase()} CENTAVOS` : ''
  return `${integerToWords(pesos).toUpperCase()} PESOS${centavoWords} ONLY`
}

export const CommissionReceiptPrint = ({ seller = {}, receipt = {} }) => {
  const totalAmount = Number(receipt.totalAmount || 0)
  const releases = Array.isArray(receipt.releases) ? receipt.releases : []
  const tranchePercent = Number(receipt.releasePercent ?? releases.reduce(
    (sum, release) => sum + Number(release.releasePercent || 0),
    0
  ))
  const cumulativeTargetPercent = Number(
    receipt.cumulativeTargetPercent ??
      Math.max(0, ...releases.map((release) => Number(release.triggerPercent || 0)))
  )
  const grossCommission = Number(receipt.grossCommission || 0)
  const cumulativeGrossTarget = Number(
    receipt.cumulativeGrossTarget ||
      (grossCommission * (cumulativeTargetPercent / 100))
  )
  const releaseStages = releases
    .map((release) => release.stage)
    .filter(Boolean)
    .join(', ')
  const commissionRate = Number(receipt.commissionRate || 0)
  const role = receipt.commissionRole || seller.role
  const amountText = amountNumber(totalAmount)
  const isCompanyProfit = role === 'network_company_profit'
  const isExternalGroup = role === 'external_group' || seller.seller_group_type === 'external'
  const payeeName = isCompanyProfit ? seller.payee_name || seller.full_name || '-' : isExternalGroup ? seller.seller_group_name || seller.sellerGroupName || seller.full_name || '-' : seller.full_name || seller.fullName || '-'
  const representativeName = isExternalGroup ? seller.full_name || seller.fullName || '-' : null

  return (
    <section
      className="commission-receipt-page print-page mx-auto min-h-[297mm] w-[210mm] bg-white px-[30mm] py-[18mm] text-[#4b5563] shadow-lg print:shadow-none"
      style={{ fontFamily: 'Arial, Helvetica, sans-serif' }}
    >
      <div className="mx-auto w-full text-[12px] leading-[1.25]">
        <p className="text-[13px] font-medium">{formatLongDate(receipt.receiptDate)}</p>

        <h1 className="mt-10 text-[15px] font-bold">
          Acknowledgement Receipt for Fund Release:
        </h1>

        {receipt.isConsolidatedSummary ? (
          <p className="mt-3 rounded border border-[#888] p-2 text-[11px] font-bold uppercase">
            Consolidated summary of existing Company Profit releases — not a replacement for individual signed receipts.
          </p>
        ) : null}
        <table className="mt-6 w-full table-fixed border-collapse text-[12px]">
          <colgroup>
            <col className="w-[25%]" />
            <col className="w-[26%]" />
            <col className="w-[25%]" />
            <col className="w-[24%]" />
          </colgroup>
          <thead>
            <tr className="bg-[#d9d9d9] text-[13px] font-bold">
              <th className="border border-[#8a8a8a] px-2 py-2 text-left">PAYEE</th>
              <th className="border border-[#8a8a8a] px-2 py-2 text-left">Description</th>
              <th className="border border-[#8a8a8a] px-2 py-2 text-left">Date</th>
              <th className="border border-[#8a8a8a] px-2 py-2 text-center">TOTAL</th>
            </tr>
          </thead>
          <tbody>
            <tr className="h-[61mm] align-top">
              <td className="border border-[#8a8a8a] px-2 py-3">
                <p className="text-[13px] font-bold uppercase leading-tight">
                  {isCompanyProfit ? <>COMPANY PROFIT<br />RELEASE</> : <>COMMISSION<br />RELEASE</>}
                </p>
                <p className="mt-14 text-[13px] font-medium uppercase">
                  {payeeName}
                </p>
              </td>

              <td className="border border-[#8a8a8a] px-2 py-3">
                <p className="text-[13px] font-bold underline">TOTAL:</p>
                <p className="text-[13px] font-bold">{amountText}</p>

                <div className="mt-7 text-[13px] font-bold uppercase leading-[1.25]">
                  <p>PHP {amountText}</p>
                  <p>{receipt.unitId || '-'}</p>
                  <p>{receipt.buyerName || '-'}</p>
                  {releaseStages && !receipt.isConsolidatedSummary ? <p>{releaseStages}</p> : null}
                  {receipt.isConsolidatedSummary ? releases.map((release, index) => (
                    <p key={index} className="mt-1 text-[10px] font-normal normal-case">
                      {release.stage}: {formatLongDate(release.actualReleaseDate)} · {release.referenceNumber || '-'} · PHP {amountNumber(release.amount)}
                    </p>
                  )) : null}
                  {tranchePercent > 0 ? (
                    <p>{formatPercent(tranchePercent)}% TRANCHE RELEASE</p>
                  ) : null}
                  {cumulativeTargetPercent > 0 ? (
                    <p>({formatPercent(cumulativeTargetPercent)}% CUMULATIVE OF 100%)</p>
                  ) : null}
                  {cumulativeGrossTarget > 0 ? (
                    <p className="mt-1 text-[10px]">CUMULATIVE GROSS TARGET: PHP {amountNumber(cumulativeGrossTarget)}</p>
                  ) : null}
                  <p>{roleLabels[role] || String(role || '-').replaceAll('_', ' ').toUpperCase()}</p>

                </div>
              </td>

              <td className="border border-[#8a8a8a] px-2 py-3 text-[13px] font-medium">
                {formatLongDate(receipt.receiptDate)}
              </td>

              <td className="border border-[#8a8a8a] px-2 py-3 text-right text-[13px] font-medium">
                {amountText}
              </td>
            </tr>
          </tbody>
        </table>

        <p className="mt-6 text-[14px] font-medium uppercase leading-6">
          TOTAL AMOUNT: {amountInWords(totalAmount)} ({amountText}).
        </p>
        {!receipt.isConsolidatedSummary && receipt.referenceNumber ? (
          <p className="mt-2 text-[11px] font-semibold text-slate-600">
            {String(receipt.bankName || '').toLowerCase().includes('not applicable (cash)') ? 'Cash Reference' : 'Payment Reference'}: {receipt.referenceNumber}
          </p>
        ) : null}

        {!receipt.isConsolidatedSummary ? (
          <>
            <div className="mt-12">
              <p className="text-[14px]">Payee:</p>
              <div className="mt-10 w-[78mm] border-b border-[#555]" />
              <p className="mt-1 text-[13px] font-bold uppercase">
                {payeeName}
              </p>
              {representativeName ? <p className="text-[11px] uppercase">Representative: {representativeName}</p> : null}
              <p className="text-[12px]">Signature and Date</p>
            </div>

            <div className="mt-12">
              <p className="text-[14px]">Witness:</p>
              <div className="mt-10 w-[78mm] border-b border-[#555]" />
              <p className="mt-1 text-[13px] font-bold uppercase">
                {receipt.witnessName || '-'}
              </p>
              <p className="text-[12px]">Signature and Date</p>
            </div>
          </>
        ) : null}

        {receipt.isConsolidatedSummary ? <p className="mt-10 text-[12px] font-medium">This summary combines the selected existing payments only. Refer to each original release acknowledgement for payment instructions, witness and signatures.</p> : null}
        <div className="mt-12 border-t border-dashed border-slate-300 pt-3 text-[9px] text-slate-500 print:hidden">
          {String(receipt.bankName || '').toLowerCase().includes('not applicable (cash)')
            ? <p>Cash Reference: {receipt.referenceNumber || '-'}</p>
            : <p>Bank: {receipt.bankName || '-'} · Account No.: {receipt.accountNumber || '-'} · Reference No.: {receipt.referenceNumber || '-'}</p>}
        </div>
      </div>
    </section>
  )
}

const AccreditedSellerProofOfIncomePrintPage = () => {
  const payload = readProofPayload()
  const receiptId = payload.receiptId || payload.receipt?.receiptId
  const { seller, receipts: [receipt], message } = useScopedProofOfIncomePrint(payload, receiptId ? [receiptId] : [])

  return (
    <PrintPageShell title="Acknowledgement Receipt for Fund Release" printDisabled={!receipt} printDisabledMessage={message}>
      {receipt ? (
        <CommissionReceiptPrint seller={seller} receipt={receipt} />
      ) : (
        <section className="print-page mx-auto min-h-[297mm] w-[210mm] bg-white p-[20mm] text-center text-sm text-slate-600 shadow-lg print:shadow-none">
          {message}
        </section>
      )}
    </PrintPageShell>
  )
}

export default AccreditedSellerProofOfIncomePrintPage






