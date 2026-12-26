import { getListingPricingForMode } from '../../../utils/listingPricing.js'

const money = value => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(value)

export default function CombinedListingDetails({ combination }) {
  return (
    <div className="space-y-3">
      <dl className="grid gap-2 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-2">
        <div><dt className="text-slate-500">Total area</dt><dd className="font-bold">{combination.area} sqm</dd></div>
        <div><dt className="text-slate-500">Package reservation fee</dt><dd className="font-bold">{combination.reservationFee == null ? 'Set one fee at reservation' : money(combination.reservationFee)}</dd></div>
        <div><dt className="text-slate-500">Installment TCP</dt><dd className="font-bold">{money(combination.installmentTcp)}</dd></div>
        <div><dt className="text-slate-500">Cash TCP</dt><dd className="font-bold">{money(combination.cashTcp)}</dd></div>
      </dl>
      <div className="max-h-64 overflow-auto">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              {[
                'Unit', 'Lot type', 'Classification', 'Area', 'Cadastral lots',
                'Installment Price / sqm', 'Cash Price / sqm', 'Installment NSP', 'Cash NSP', 'Reservation Fee',
              ].map(label => <th key={label} scope="col" className="p-2">{label}</th>)}
              {combination.reservation ? <th scope="col" className="p-2">Seller</th> : null}
            </tr>
          </thead>
          <tbody>
            {combination.members.map(member => {
              const installment = getListingPricingForMode(member, 'installment')
              const cash = getListingPricingForMode(member, 'cash')
              return (
                <tr key={member.id} className="border-t border-slate-200">
                  <th scope="row" className="p-2 font-bold">{member.unitId}</th>
                  <td className="p-2">{member.lotType || '—'}</td>
                  <td className="p-2">{member.classification || '—'}</td>
                  <td className="whitespace-nowrap p-2">{member.area} sqm</td>
                  <td className="p-2">{member.cadastralLots.join(', ') || '—'}</td>
                  <td className="whitespace-nowrap p-2">{money(installment.pricePerSqm)}</td>
                  <td className="whitespace-nowrap p-2">{money(cash.pricePerSqm)}</td>
                  <td className="p-2">{money(installment.baseSellingPrice)}</td>
                  <td className="p-2">{money(cash.baseSellingPrice)}</td>
                  <td className="p-2">{money(member.reservationFee)}</td>
                  {combination.reservation ? <td className="p-2">{combination.reservation.assignedSellerName || '—'}</td> : null}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
