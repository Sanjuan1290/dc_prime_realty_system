const currency = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' })
const percent = new Intl.NumberFormat('en-PH', { style: 'percent', maximumFractionDigits: 4 })
const money = value => value == null ? 'Unavailable' : currency.format(value)

export default function SOAContractBreakdown({ contract, combination, print = false }) {
  if (!contract) return null
  const installment = contract.modeOfPayment === 'installment'
  const fields = [
    ['Payment Mode', installment ? 'Installment' : 'Cash'],
    ...(combination ? [['Package', combination.reservation?.combinationReference || combination.reference], ['Combined Unit IDs', (combination.reservation?.members || combination.members).map(member => member.unitId).join(', ') || 'Original package snapshot unavailable']] : []),
    ['Base Selling Price', money(contract.baseSellingPrice)],
    ['Selling-Price Discount', money(contract.saleDiscount)],
    ['Net Selling Price', money(contract.netSellingPrice)],
    ['Legal / Misc. Fees', `${money(contract.legalMiscFee)} · ${contract.legalMiscFeeMode === 'separate_soa_row' ? 'Separate SOA charge' : installment ? 'Included in financing' : 'Included in contract price'}`],
    ['Total Contract Price', money(contract.tcp)],
    ['Reservation Fee', `${money(contract.reservationFee)} · ${installment && contract.reservationFeeAppliedToDownpayment ? 'Credited toward downpayment' : 'Separate credit toward contract price'}`],
    ...(installment ? [
      ['Required Downpayment', money(contract.downpaymentRequired)],
      ['Downpayment Discount', money(contract.downpaymentDiscount)],
      ['Reservation Credit Toward Downpayment', money(contract.reservationCredit)],
      ['Additional Downpayment Payable', money(contract.additionalDownpayment)],
      ['Original Financed Balance', money(contract.originalFinancedBalance)],
      ['Annual Interest Rate', percent.format(contract.annualInterestRate / 100)],
      ['Monthly Interest Rate (annual ÷ 12)', percent.format(contract.monthlyInterestRate / 100)],
      ['Payment Term', `${contract.monthlyTerms} months`],
      ['Monthly Amortization', money(contract.monthlyAmortization)],
    ] : []),
  ]
  return (
    <section className={print ? 'break-inside-avoid border border-black p-2' : 'border-b border-slate-200 bg-white px-5 py-4'}>
      <h4 className={print ? 'text-[10px] font-black' : 'text-sm font-black text-slate-950'}>Original Contract Breakdown</h4>
      <dl className={print ? 'mt-1 grid grid-cols-3 gap-x-4 gap-y-1 text-[8px]' : 'mt-3 grid gap-x-6 gap-y-3 text-xs sm:grid-cols-2 xl:grid-cols-4'}>
        {fields.map(([label, value]) => <div key={label}>
          <dt className={print ? 'font-semibold' : 'font-semibold text-slate-600'}>{label}</dt>
          <dd className="font-black">{value}</dd>
        </div>)}
      </dl>
    </section>
  )
}
