import { useQuery } from '@tanstack/react-query'
import { useParams, useSearchParams } from 'react-router-dom'
import { getAcknowledgementBuyers, getAcknowledgementPayerName, isVerifiedAcknowledgementPayment } from '../../../../../../shared/paymentAcknowledgement.js'
import { useFetch } from '../../../../utils/useFetch'
import PrintPageShell from './PrintPageShell'
import { cleanMoney, getValue, readPrintPayload } from './printUtils'

const numberFormatter = new Intl.NumberFormat('en-PH', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

const wholeNumberFormatter = new Intl.NumberFormat('en-PH', {
  maximumFractionDigits: 2,
})

const ones = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
]

const tens = [
  '',
  '',
  'twenty',
  'thirty',
  'forty',
  'fifty',
  'sixty',
  'seventy',
  'eighty',
  'ninety',
]

const integerToWords = (rawValue) => {
  const value = Math.max(0, Math.trunc(Number(rawValue || 0)))

  if (value < 20) return ones[value]
  if (value < 100) {
    const remainder = value % 10
    return `${tens[Math.floor(value / 10)]}${remainder ? ` ${ones[remainder]}` : ''}`
  }
  if (value < 1000) {
    const remainder = value % 100
    return `${ones[Math.floor(value / 100)]} hundred${remainder ? ` ${integerToWords(remainder)}` : ''}`
  }

  const scales = [
    [1_000_000_000, 'billion'],
    [1_000_000, 'million'],
    [1_000, 'thousand'],
  ]

  for (const [scale, label] of scales) {
    if (value >= scale) {
      const remainder = value % scale
      return `${integerToWords(Math.floor(value / scale))} ${label}${remainder ? ` ${integerToWords(remainder)}` : ''}`
    }
  }

  return String(value)
}

const amountToWords = (rawAmount) => {
  const amount = Math.max(cleanMoney(rawAmount), 0)
  const roundedCentavos = Math.round(amount * 100)
  const pesos = Math.floor(roundedCentavos / 100)
  const centavos = roundedCentavos % 100

  const pesoWords = `${integerToWords(pesos)} peso${pesos === 1 ? '' : 's'}`

  if (!centavos) return pesoWords.toUpperCase()

  return `${pesoWords} and ${integerToWords(centavos)} centavo${centavos === 1 ? '' : 's'}`.toUpperCase()
}

const formatTableDate = (value) => {
  const dateText = String(value || '').slice(0, 10)
  const match = dateText.match(/^(\d{4})-(\d{2})-(\d{2})$/)

  if (!match) return value || '-'

  return `${match[2]} / ${match[3]} / ${match[1]}`
}

const formatLongDate = (value) => {
  const dateText = String(value || '').slice(0, 10)
  const match = dateText.match(/^(\d{4})-(\d{2})-(\d{2})$/)

  if (!match) return value || '-'

  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))

  return new Intl.DateTimeFormat('en-PH', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date)
}

const cleanDisplay = (value, fallback = '-') => {
  const text = String(value ?? '').trim()
  return text && text !== '-' ? text : fallback
}

const getPaymentPurpose = (payment = {}) => {
  if (payment.principalPayment) return 'Extra Payment to Principal'
  const scheduleDescription = cleanDisplay(
    payment.scheduleDescription || payment.schedule_description,
    ''
  )

  if (scheduleDescription) {
    return scheduleDescription
      .replace(/monthly payment/gi, 'Monthly Amortization')
      .replace(/\s+/g, ' ')
      .trim()
  }

  return cleanDisplay(
    payment.paymentType || payment.type || payment.paymentTypeValue,
    'Payment'
  )
}

const getPaymentBankLabel = (payment = {}) => {
  const explicitBank = cleanDisplay(
    payment.bankName ||
      payment.bank_name ||
      payment.paymentBank ||
      payment.payment_bank,
    ''
  )

  if (explicitBank) return explicitBank

  return cleanDisplay(payment.method, 'Payment')
}

const getPaymentAccountNumber = (payment = {}) =>
  cleanDisplay(
    payment.accountNumber ||
      payment.account_number ||
      payment.accountNo ||
      payment.account_no ||
      payment.bankAccountNumber ||
      payment.bank_account_number,
    '-'
  )

const AcknowledgementReceiptPage = ({
  payment = {},
  project = {},
  listing = {},
  combination,
  buyers,
}) => {
  const payerName = getAcknowledgementPayerName(payment, buyers[0].name)
  const registeredBuyerNames = buyers.map((buyer) => buyer.name).join(' and ')
  const packageMembers = combination?.members || []
  const packageUnits = packageMembers.map(member => member.unitId).filter(Boolean)
  const unitLabel = packageUnits.length > 1 ? 'Unit IDs' : 'Unit ID'
  const units = cleanDisplay(
    packageUnits.join(', ') || getValue(listing, ['unit_id', 'unitCode', 'lot_project_listing_unit_id'], ''),
    '-'
  )
  const projectName = cleanDisplay(
    getValue(project, ['name', 'lot_project_name'], '') ||
      getValue(listing, ['projectName', 'project_name'], ''),
    '-'
  )
  const projectLocation = cleanDisplay(
    getValue(project, ['location', 'lot_project_location'], '') ||
      getValue(listing, ['project_location', 'location'], ''),
    '-'
  )
  const companyAddress = cleanDisplay(
    getValue(project, ['companyAddress', 'company_address'], ''),
    ''
  )
  const lotArea = cleanMoney(
    combination?.area ?? getValue(listing, ['lotAreaSqm', 'area', 'lot_project_listing_area_sqm'], 0)
  )
  const packageCadastralLots = [...new Set(packageMembers.flatMap(member => member.cadastralLots || []))]
  const lotNumber = cleanDisplay(
    packageCadastralLots.join(', ') || getValue(listing, ['cadastral_lot_no', 'cadastralLots'], '') ||
      (Array.isArray(project.cadastralLots) ? project.cadastralLots.join(', ') : ''),
    '-'
  )
  const taxDeclaration = cleanDisplay(
    getValue(project, ['taxDeclarationNo', 'lot_project_tax_declaration_no'], ''),
    '-'
  )
  const pin = cleanDisplay(
    getValue(project, ['pin', 'lot_project_pin'], ''),
    '-'
  )
  const administrator = cleanDisplay(
    getValue(project, ['administrator', 'lot_project_administrator_name'], '') ||
      getValue(listing, ['administrator'], ''),
    '-'
  )
  const paymentAmount = cleanMoney(payment.amount)
  const paymentPurpose = getPaymentPurpose(payment)
  const paymentDate = payment.paymentDate || payment.payment_date
  const referenceId = cleanDisplay(
    payment.referenceId || payment.reference_id,
    '-'
  )

  const areaWords = lotArea > 0
    ? `${integerToWords(lotArea).toUpperCase()} SQUARE METER${lotArea === 1 ? '' : 'S'}`
    : 'THE STATED LOT AREA'

  return (
    <section
      className="print-page mx-auto h-[297mm] w-[210mm] overflow-hidden bg-white px-[17mm] py-[17mm] text-[#4b5563] shadow-lg print:shadow-none"
      style={{ fontFamily: 'Arial, Helvetica, sans-serif' }}
    >
      <div className="mx-auto flex h-full w-full flex-col text-[11px] leading-[1.45]">
        <h1 className="mt-[17mm] text-center text-[14px] font-bold tracking-wide text-[#4b5563]">
          ACKNOWLEDGEMENT RECEIPT
        </h1>

        <p className="mt-[16mm] text-[12px]">
          This is to acknowledge receiving from{' '}
          <span className="break-words font-bold uppercase">{payerName}</span>{' '}
          the amount of:
        </p>

        <table className="mt-4 w-full table-fixed border-collapse text-[11px]">
          <colgroup>
            <col className="w-[17%]" />
            <col className="w-[21%]" />
            <col className="w-[18%]" />
            <col className="w-[27%]" />
            <col className="w-[17%]" />
          </colgroup>

          <thead>
            <tr className="h-12 text-center font-bold">
              <th className="border border-[#6b7280] px-2">BANK</th>
              <th className="border border-[#6b7280] px-2">ACCOUNT NO.</th>
              <th className="border border-[#6b7280] px-2">DATE</th>
              <th className="border border-[#6b7280] px-2">REFERENCE NUMBER</th>
              <th className="border border-[#6b7280] px-2">AMOUNT</th>
            </tr>
          </thead>

          <tbody>
            <tr className="h-12 text-center">
              <td className="border border-[#6b7280] px-2 uppercase">
                {getPaymentBankLabel(payment)}
              </td>
              <td className="border border-[#6b7280] px-2">
                {getPaymentAccountNumber(payment)}
              </td>
              <td className="border border-[#6b7280] px-2">
                {formatTableDate(paymentDate)}
              </td>
              <td className="border border-[#6b7280] px-2 font-semibold">
                {referenceId}
              </td>
              <td className="border border-[#6b7280] px-2 text-right">
                {numberFormatter.format(paymentAmount)}
              </td>
            </tr>

            <tr className="h-11">
              <td className="border border-[#6b7280]" />
              <td className="border border-[#6b7280]" />
              <td className="border border-[#6b7280]" />
              <td className="border border-[#6b7280] px-3 text-right font-semibold">
                TOTAL:
              </td>
              <td className="border border-[#6b7280] px-2 text-right font-bold">
                {numberFormatter.format(paymentAmount)}
              </td>
            </tr>
          </tbody>
        </table>

        <p className="mt-4 text-justify text-[11.5px] leading-[1.6]">
          <span className="font-bold">{amountToWords(paymentAmount)}</span>{' '}
          <span className="font-bold">(Php {numberFormatter.format(paymentAmount)})</span>{' '}
          as payment for{' '}
          <span className="font-bold uppercase">{paymentPurpose}</span>{' '}
          for {unitLabel}: <span className="break-words font-bold">{units}</span> in Project:{' '}
          <span className="font-bold uppercase">{projectName}</span>, under the purchase account of{' '}
          <span className="break-words font-bold">{registeredBuyerNames}</span>, with the total
          lot area of <span className="font-bold">{areaWords} ({wholeNumberFormatter.format(lotArea)} SQM)</span>{' '}
          that is a portion of the property located at {projectLocation}, Lot No.{' '}
          {lotNumber}, with Tax Declaration No. {taxDeclaration} and PIN {pin},
          represented by <span className="font-semibold uppercase">{administrator}</span>,
          Attorney-in-Fact/Administrator.
        </p>
        {payment.principalPayment ? (
          <p className="mt-2 text-[11.5px]">
            Applied to current and overdue dues <strong>Php {numberFormatter.format(payment.principalPayment.appliedToDues)}</strong>
            {' · '}Applied directly to principal <strong>Php {numberFormatter.format(payment.principalPayment.appliedToPrincipal)}</strong>
            {' · '}Principal after payment <strong>Php {numberFormatter.format(payment.principalPayment.principalAfter)}</strong>
          </p>
        ) : null}

        <div className="mt-6 ml-auto w-[47%] text-center">
          <p>Broker:</p>
          <div className="mt-7 min-h-[18px] border-b border-[#4b5563] px-2 pb-1">&nbsp;</div>
          <p className="mt-2">PRC No. __________________</p>

          <div className="mt-10 min-h-[18px] border-b border-[#4b5563] px-2 pb-1">&nbsp;</div>
          <p className="mt-2">Witness</p>
        </div>

        <div className="mt-auto pb-[9mm]">
          <div className={`grid items-end ${buyers.length === 2 ? 'grid-cols-[43%_47%] justify-between' : 'grid-cols-[43%]'}`}>
            {buyers.map(({ name, role }) => (
              <div className="min-w-0" key={role}>
                <div className="break-words border-b border-[#4b5563] px-2 pb-1 font-bold uppercase">{name}</div>
                <p className="mt-2 text-center">{role}</p>
              </div>
            ))}
          </div>

          <div className="mt-6 w-[43%]">
            <p className="break-words">{unitLabel}: {units}</p>
            <p className="mt-5">{formatLongDate(paymentDate)}</p>
            <p className="mt-5">{projectLocation}</p>
            {companyAddress ? (
              <p className="mt-2 whitespace-pre-line break-words">Company Address: {companyAddress}</p>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  )
}

const PaymentAcknowledgementReceiptsPrintPage = () => {
  const { projectSlug } = useParams()
  const [params] = useSearchParams()
  const legacyPayload = params.has('listingId') ? {} : readPrintPayload()
  const listingId = params.get('listingId') ?? getValue(legacyPayload.listing, ['id', 'listingId', 'lot_project_listing_id', 'unitId', 'unitCode', 'unit_id'], '')
  const accountId = params.get('accountId') ?? legacyPayload.account?.id
  const selectedPaymentId = params.get('paymentId') ?? (legacyPayload.selectedPaymentId || null)
  const profileUrl = `/projects/lot-projects/${encodeURIComponent(projectSlug)}/listings/${encodeURIComponent(listingId)}${accountId ? `/accounts/${encodeURIComponent(accountId)}` : ''}`
  const profileQuery = useQuery({
    queryKey: ['payment-acknowledgement-receipts', projectSlug, listingId, accountId || 'current'],
    queryFn: () => useFetch(profileUrl),
    enabled: Boolean(projectSlug && listingId),
    retry: false,
  })
  const { project = {}, listing = {}, combination, client, payments = [] } = profileQuery.data?.data || {}
  const { principal, second, requiresSecondBuyer } = getAcknowledgementBuyers(client, listing)
  const buyers = second ? [principal, second] : [principal]

  const verifiedPayments = [...payments]
    .filter(
      (payment) => selectedPaymentId === null || String(payment.paymentId || payment.id) === String(selectedPaymentId)
    )
    .filter(isVerifiedAcknowledgementPayment)
    .sort(
      (left, right) =>
        String(left.paymentDate || '').localeCompare(
          String(right.paymentDate || '')
        ) ||
        Number(left.paymentId || left.id || 0) -
          Number(right.paymentId || right.id || 0)
    )

  let message = ''
  if (profileQuery.isFetching) {
    message = 'Loading verified payments and buyer details…'
  } else if (!profileQuery.isSuccess) {
    message = 'Receipt details could not be loaded. Reopen the preview from the listing’s Printouts tab.'
  } else if (!verifiedPayments.length) {
    message = 'No verified payments are available for this receipt preview.'
  } else if (!principal.name) {
    message = 'Add the principal buyer’s full name in Client Profile before printing an acknowledgement receipt.'
  } else if (requiresSecondBuyer && !second) {
    message = `Complete the ${client.buyerType === 'spouses' ? 'spouse’s' : 'second buyer’s'} first and last names in Client Profile before printing an acknowledgement receipt.`
  }

  return (
    <PrintPageShell
      title={selectedPaymentId !== null ? 'Acknowledgement Receipt' : `Acknowledgement Receipts${verifiedPayments.length ? ` (${verifiedPayments.length})` : ''}`}
      printDisabled={Boolean(message)}
      printDisabledMessage={message}
    >
      {!message ? (
        <div className="mx-auto w-[210mm] bg-white">
          {verifiedPayments.map((payment) => (
            <AcknowledgementReceiptPage
              key={payment.paymentId || payment.id || payment.referenceId}
              payment={payment}
              project={project}
              listing={listing}
              combination={combination}
              buyers={buyers}
            />
          ))}
        </div>
      ) : (
        <section role={profileQuery.isFetching ? 'status' : 'alert'} className="print-hidden mx-auto max-w-xl rounded-xl border border-slate-200 bg-white px-6 py-8 text-center text-sm font-semibold text-slate-700 shadow-sm">
          {message}
        </section>
      )}
    </PrintPageShell>
  )
}

export default PaymentAcknowledgementReceiptsPrintPage



