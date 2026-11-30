import { FiInfo } from 'react-icons/fi'
import { explainPayrollRates } from './payrollRateExplanation'
import { money } from './payrollFormatters'

const formatNumber = (value) => Number(value).toLocaleString('en-PH', { maximumFractionDigits: 2 })

const PayrollRateExplanation = ({ payroll }) => {
  const details = explainPayrollRates(payroll)
  if (!details) return null

  return <section aria-label="How pay rates and deductions are calculated" className="rounded-2xl border border-blue-200 bg-blue-50/70 p-4 sm:p-5">
    <div className="flex items-start gap-2 text-blue-900">
      <FiInfo aria-hidden="true" className="mt-0.5 shrink-0" />
      <div>
        <h3 className="text-sm font-black">How your pay and deductions were calculated</h3>
        <p className="mt-1 text-xs font-semibold leading-5 text-blue-800">These numbers come from this pay period. Viewing them does not change the salary.</p>
      </div>
    </div>

    <div className="mt-3 grid gap-2 lg:grid-cols-3">
      <div className="rounded-xl border border-blue-100 bg-white p-3">
        <p className="text-xs font-black text-slate-700">Daily Rate</p>
        <p className="mt-1 text-xs leading-5 text-slate-600">{details.annualDays ? <>{money(details.monthly)} × 12 months ÷ {details.annualDays} days</> : <>Saved daily rate for this payroll</>}</p>
        <p className="mt-2 text-sm font-black text-slate-950">= {money(details.daily)}</p>
      </div>
      <div className="rounded-xl border border-blue-100 bg-white p-3">
        <p className="text-xs font-black text-slate-700">Hourly Rate</p>
        <p className="mt-1 text-xs leading-5 text-slate-600">{details.hourlyMatchesDaily ? <>{money(details.daily)} ÷ {formatNumber(details.hourlyBasisHours)} rate-basis hours</> : <>Saved hourly rate for this payroll</>}</p>
        <p className="mt-2 text-sm font-black text-slate-950">= {money(details.hourly)} per hour</p>
        {details.workHours > details.hourlyBasisHours ? <p className="mt-1 text-[11px] font-semibold text-blue-800">Attendance shift: {formatNumber(details.workHours)} hours/day (compressed schedule). The hourly pay divisor remains {formatNumber(details.hourlyBasisHours)} hours.</p> : null}
      </div>
      <div className="rounded-xl border border-blue-100 bg-white p-3">
        <p className="text-xs font-black text-slate-700">Attendance Deductions</p>
        <p className="mt-1 text-xs leading-5 text-slate-600">Pay for {formatNumber(details.missedMinutes)} missed minutes at {money(details.hourly)} per hour is {money(details.deductionFromSavedRate)}.</p>
        <p className="mt-2 text-sm font-black text-slate-950">Applied deduction {money(details.recordedDeduction)}</p>
      </div>
    </div>
  </section>
}

export default PayrollRateExplanation


