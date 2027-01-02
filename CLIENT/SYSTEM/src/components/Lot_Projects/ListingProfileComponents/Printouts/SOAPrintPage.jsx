import { useQuery } from '@tanstack/react-query'
import { useParams, useSearchParams } from 'react-router-dom'
import { useFetch } from '../../../../utils/useFetch'
import PrintPageShell from './PrintPageShell'
import SOAContractBreakdown from '../PaymentsSOA/SOAContractBreakdown'
import {
  cleanMoney,
  formatDate,
  getNormalizedSoaRows,
  getValue,
  money,
  readPrintPayload,
} from './printUtils'

const SOAInfoRow = ({ label, value }) => (
  <div className="grid grid-cols-[115px_1fr] border-b border-black text-[10px]">
    <div className="border-r border-black px-1.5 py-0.5 font-black">{label}</div>
    <div className="px-1.5 py-0.5 font-bold">{value}</div>
  </div>
)

const AmountRow = ({ label, value }) => (
  <div className="grid grid-cols-[170px_1fr] border-b border-black text-[10px] last:border-b-0">
    <div className="border-r border-black px-1.5 py-0.5 font-black">{label}</div>
    <div className="px-1.5 py-0.5 text-right font-black">{value}</div>
  </div>
)

const SOAPrintPage = () => {
  const { projectSlug } = useParams()
  const [params] = useSearchParams()
  const oldPayload = params.has('listingId') ? {} : readPrintPayload()
  const listingId = params.get('listingId') ?? getValue(oldPayload.listing, ['id', 'listingId', 'lot_project_listing_id', 'unitCode', 'unit_id'], '')
  const accountId = params.get('accountId') ?? oldPayload.account?.id
  const profileUrl = `/projects/lot-projects/${encodeURIComponent(projectSlug)}/listings/${encodeURIComponent(listingId)}${accountId ? `/accounts/${encodeURIComponent(accountId)}` : ''}`
  const { data, isFetching, isSuccess } = useQuery({
    queryKey: ['statement-of-account', projectSlug, listingId, accountId || 'current'],
    queryFn: () => useFetch(profileUrl),
    enabled: Boolean(projectSlug && listingId),
    refetchOnMount: 'always',
    retry: false,
  })
  const { listing = {}, client = {}, soaRows = [], financialSnapshot, contractBreakdown, combination } = data?.data || {}
  const message = isFetching ? 'Loading the statement of account…'
    : !isSuccess || !financialSnapshot ? 'The statement could not be loaded. Reopen it from the buyer account’s Printouts tab.' : ''
  if (message) {
    return <PrintPageShell title="Statement of Account" printDisabled printDisabledMessage={message}>
      <p role={isFetching ? 'status' : 'alert'} className="p-6 text-center">{message}</p>
    </PrintPageShell>
  }

  const unitNo = listing.combinationLabel?.replace(/^COMB-\d+\s*·\s*/i, '') || getValue(listing, ['unit_id', 'unitCode'], '-')
  const rows = getNormalizedSoaRows(soaRows)
  const tcp = cleanMoney(getValue(listing, ['tcpAmount', 'tcp'], 0))
  const legalMisc = cleanMoney(getValue(listing, ['lmfAmount', 'legalMiscAmount'], 0))
  const totalAmount = tcp
  const { remainingLotPrincipal, remainingMonthlyPayments, regularMonthlyPayment, expectedFinishDate, originalMaturityDate } = financialSnapshot.receivable

  return (
    <PrintPageShell title="Statement of Account">
      <div className="mx-auto w-[920px] bg-white p-5 text-black shadow-lg print:shadow-none">
        <div className="border-2 border-black p-4">
          <div className="grid grid-cols-[1fr_345px] gap-5">
            <div className="flex items-start gap-3">
              <img
                src="/logo.png"
                alt="D&amp;C Prime Realty"
                className="h-16 w-16 shrink-0 object-contain"
              />
              <div>
                <h1 className="text-lg font-black tracking-wide">D&amp;C PRIME REALTY</h1>
                <p className="mt-1 text-[10px] font-semibold leading-tight">
                  Magsaysay St., Indang, Cavite.
                </p>
                <p className="text-[10px] font-semibold leading-tight">
                  4122 Philippines
                </p>
                <p className="text-[10px] font-semibold leading-tight">
                  (046) 866-0616
                </p>
              </div>
            </div>

            <div className="border-2 border-black">
              <h2 className="border-b-2 border-black py-1 text-center text-lg font-black">
                STATEMENT OF ACCOUNT
              </h2>

              <SOAInfoRow
                label="Statement Date:"
                value={financialSnapshot.asOfDate}
              />
              <SOAInfoRow
                label="Property Address:"
                value={getValue(listing, ['project_location', 'location'], '-')}
              />
              <SOAInfoRow
                label="Buyer’s Name:"
                value={getValue(client, ['buyerName'], getValue(listing, ['buyer_name'], '-'))}
              />
              <SOAInfoRow
                label="Unit No:"
                value={unitNo}
              />

              <h3 className="border-b-2 border-black py-1 text-center text-base font-black">
                AMOUNT DETAILS
              </h3>

              <AmountRow label="Total Contract Price:" value={money(tcp)} />
              <AmountRow label={contractBreakdown?.legalMiscFeeMode === 'separate_soa_row' ? 'Legal Miscellaneous (separate SOA charge)' : 'Legal Miscellaneous (included)'} value={money(legalMisc)} />
              <AmountRow label="Total Amount:" value={money(totalAmount)} />
            </div>
          </div>

          <div className="mt-4">
            <SOAContractBreakdown contract={contractBreakdown} combination={combination} print />
          </div>
          <div className="mt-4">
            <table className="w-full border-collapse text-[9px]">
              <thead>
                <tr>
                  {[
                    'Due Date',
                    'Description',
                    'Monthly Due',
                    'Penalty',
                    'Date Paid',
                    'Amount Paid',
                    'Reference',
                    'Running Balance',
                  ].map((head) => (
                    <th
                      key={head}
                      className="border-2 border-black px-2 py-2 text-center font-black"
                    >
                      {head}
                    </th>
                  ))}
                </tr>
              </thead>

              <tbody>
                {rows.length ? rows.map((row) => (
                  <tr key={row.id}>
                    <td className="border border-black px-2 py-1 text-center font-bold">
                      {formatDate(row.dueDate)}
                    </td>

                    <td className="border border-black px-2 py-1 font-bold">
                      {row.description}
                      {row.scheduleType === 'extra_principal' && row.appliedToDues > 0 ? (
                        <div>{money(row.appliedToDues)} applied to scheduled dues under this receipt</div>
                      ) : null}
                    </td>

                    <td className="border border-black px-2 py-1 text-right font-black">
                      {row.scheduleType === 'extra_principal' ? '—' : money(row.dueAmount)}
                    </td>

                    <td className="border border-black px-2 py-1 text-right font-bold">
                      {Number(row.penalty || 0) > 0 ? money(row.penalty) : '0.00'}
                    </td>

                    <td className="border border-black px-2 py-1 text-center font-bold">
                      {formatDate(row.datePaid)}
                    </td>

                    <td className="border border-black px-2 py-1 text-right font-bold">
                      {Number(row.amountPaid || 0) > 0 ? money(row.amountPaid) : ''}
                    </td>

                    <td className="border border-black px-2 py-1 text-center font-bold">
                      {row.referenceId || '-'}
                    </td>

                    <td className="border border-black px-2 py-1 text-right font-black">
                      {money(row.remainingBalance)}
                    </td>
                  </tr>
                )) : (
                  <tr>
                    <td colSpan={8} className="border border-black px-2 py-8 text-center font-bold">
                      No statement of account rows available yet. Reserve the unit first.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="mt-8 flex justify-end">
            <div className="grid grid-cols-[300px_150px] text-[12px]">
              <p className="px-2 text-right font-semibold">
                Remaining principal balance as of statement date
              </p>
              <p className="px-2 text-right font-black">{money(remainingLotPrincipal)}</p>
            </div>
          </div>
          {originalMaturityDate ? (
            <div className="mt-2 text-right text-[10px] font-semibold">
              <p>{remainingMonthlyPayments} monthly payments remaining · Regular installment {money(regularMonthlyPayment)}</p>
              {expectedFinishDate ? <p>Expected finish {expectedFinishDate}</p> : null}
              <p>Original maturity {originalMaturityDate}</p>
            </div>
          ) : null}

          <div className="mt-8 grid grid-cols-2 gap-20 text-[11px] font-semibold">
            <div>
              <div className="grid grid-cols-[90px_1fr] items-end gap-3">
                <p>Prepared by:</p>
                <div className="border-b border-black">&nbsp;</div>
              </div>
              <p className="mt-3 text-center">Administration Head</p>
            </div>

            <div>
              <div className="grid grid-cols-[115px_1fr] items-end gap-3">
                <p>Acknowledged by:</p>
                <div className="border-b border-black">&nbsp;</div>
              </div>
              <p className="mt-3 text-center">Client/ Representative&apos;s Name and Signature</p>
            </div>
          </div>
        </div>
      </div>
    </PrintPageShell>
  )
}

export default SOAPrintPage



