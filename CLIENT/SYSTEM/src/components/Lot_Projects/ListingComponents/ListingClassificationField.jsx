import { LISTING_CLASSIFICATIONS } from '../../../utils/listingClassification.js'

const fieldClass = 'h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-50'

export default function ListingClassificationField({ value, onChange }) {
  if (value.choice === 'Other') {
    return (
      <div className="flex flex-col gap-1.5">
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-black text-slate-700">Custom Classification <span aria-hidden="true" className="text-red-500">*</span></span>
          <input value={value.customValue} onChange={(event) => onChange({ ...value, customValue: event.target.value })} placeholder="Enter classification" maxLength={100} aria-required="true" className={fieldClass} />
        </label>
        <button type="button" onClick={() => onChange({ ...value, choice: '' })} className="self-start text-xs font-bold text-blue-700 hover:underline">
          Back to classification options
        </button>
      </div>
    )
  }

  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-black text-slate-700">Classification</span>
      <select value={value.choice} onChange={(event) => onChange({ ...value, choice: event.target.value })} className={fieldClass}>
        <option value="">Select classification</option>
        {LISTING_CLASSIFICATIONS.map((classification) => <option key={classification}>{classification}</option>)}
      </select>
    </label>
  )
}
