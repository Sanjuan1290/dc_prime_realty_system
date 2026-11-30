import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useParams } from 'react-router-dom'
import { FiDownload } from 'react-icons/fi'
import PrintPageShell from './PrintPageShell'
import { money, formatDate } from './printUtils'
import { sanitizePdfFileName } from './pdfExportUtils'
import { useFetch as fetchJson, useFetchBlob } from '../../../../utils/useFetch'

const DEFAULT_STRAIGHT_PAYMENT_MONTHS = 20

const normalizeStraightPaymentMonths = (value) => {
  const months = Number(value || DEFAULT_STRAIGHT_PAYMENT_MONTHS)
  return Number.isInteger(months) && months >= 1 && months <= 120
    ? months
    : DEFAULT_STRAIGHT_PAYMENT_MONTHS
}

const areaFormatter = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 2 })

const todayDateOnly = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())

const getPriceListValues = (listing = {}, straightPaymentMonths = DEFAULT_STRAIGHT_PAYMENT_MONTHS) => {
  const area = Number(listing.area || 0)
  const cashPricePerSqm = Number(listing.cashPricePerSqm ?? listing.pricePerSqm ?? 0)
  const installmentPricePerSqm = Number(
    listing.installmentPricePerSqm ?? listing.pricePerSqm ?? 0
  )
  const cashSellingPrice = Number(
    listing.cashNetSellingPrice ?? area * cashPricePerSqm
  )
  const installmentSellingPrice = Number(
    listing.installmentNetSellingPrice ?? area * installmentPricePerSqm
  )
  const reservationFee = Number(listing.reservationFee || 0)
  const netAfterReservation = Math.max(installmentSellingPrice - reservationFee, 0)
  const straightPaymentMonthly =
    straightPaymentMonths > 0
      ? netAfterReservation / straightPaymentMonths
      : 0

  return {
    area,
    cashPricePerSqm,
    cashSellingPrice,
    installmentPricePerSqm,
    installmentSellingPrice,
    reservationFee,
    netAfterReservation,
    straightPaymentMonthly,
  }
}

const PRICE_LIST_STATUS_LABELS = {
  available: 'Available Only',
  all: 'All Statuses',
  hold: 'Hold',
  sold: 'Sold / Active',
  fully_paid: 'Fully Paid',
  pending_for_cancellation: 'Pending Cancellation',
  cancelled: 'Cancelled',
}

const ProjectPriceListPrintPage = () => {
  const { projectSlug } = useParams()
  const searchParams = new URLSearchParams(window.location.search)
  const requestedStatus = String(searchParams.get('status') || 'available').trim().toLowerCase()
  const statusFilter = PRICE_LIST_STATUS_LABELS[requestedStatus] ? requestedStatus : 'available'
  const priceListPath = `/projects/lot-projects/${projectSlug}/price-list`
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState('')

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['lot-project-price-list', projectSlug, statusFilter],
    queryFn: () => fetchJson(`${priceListPath}?status=${encodeURIComponent(statusFilter)}`),
    enabled: Boolean(projectSlug),
  })

  const payload = data?.data || {}
  const project = payload.project || {}
  const listings = payload.listings || []
  const priceListDate = payload.printedAt || todayDateOnly()
  const straightPaymentMonths = normalizeStraightPaymentMonths(searchParams.get('straightPaymentMonths'))
  const statusLabel = PRICE_LIST_STATUS_LABELS[payload.statusFilter || statusFilter] || 'Available Only'

  useEffect(() => {
    if (project?.name) document.title = `${project.name} Price Inventory`
  }, [project?.name])

  const downloadPdf = async () => {
    if (downloading) return
    setDownloading(true)
    setDownloadError('')
    try {
      const params = new URLSearchParams({ format: 'pdf', status: statusFilter, straightPaymentMonths })
      const { blob, contentType } = await useFetchBlob(`${priceListPath}?${params}`, { redirectOnUnavailable: false })
      if (!contentType.includes('application/pdf')) throw new Error('The server did not return a PDF. Please try again.')
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${sanitizePdfFileName(`${project.name || 'Project'}-Price-List-${formatDate(priceListDate)}`)}.pdf`
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (downloadFailure) {
      setDownloadError(downloadFailure?.message || 'Could not download the price list PDF.')
    } finally {
      setDownloading(false)
    }
  }

  if (isLoading) {
    return <PrintPageShell title="Project Unit Price List" pageOrientation="landscape" printDisabled printDisabledMessage="Loading price list…" />
  }

  if (isError) {
    return <PrintPageShell title="Project Unit Price List" pageOrientation="landscape" printDisabled printDisabledMessage="Price list unavailable."><div role="alert" className="p-6 text-sm font-semibold text-red-700">{error?.message || 'Failed to load price list.'}</div></PrintPageShell>
  }

  return (
    <PrintPageShell
      title="Project Unit Price List" pageOrientation="landscape"
      printHint="Download a PDF or print on A4 landscape."
      toolbarActions={<button type="button" onClick={downloadPdf} disabled={downloading} className="inline-flex h-10 items-center gap-2 rounded-xl border border-blue-200 bg-white px-4 text-sm font-black text-blue-700 hover:bg-blue-50 disabled:opacity-60">
        <FiDownload />{downloading ? 'Downloading…' : 'Download PDF'}
      </button>}
    >
      {downloadError && <p role="alert" className="print-hidden mx-auto mb-3 max-w-[297mm] rounded-lg bg-red-50 p-3 text-sm font-semibold text-red-800">{downloadError}</p>}
      <style>{`
        .project-price-list-table {
          overflow-wrap: anywhere;
        }

        @media print {
          .project-price-list-page,
          .project-price-list-page * {
            font-family: Arial, Helvetica, sans-serif;
          }

          .project-price-list-page {
            max-width: 100%;
            min-height: 0;
          }

          .project-price-list-table thead {
            display: table-header-group;
          }

          .project-price-list-table tr {
            break-inside: avoid;
            page-break-inside: avoid;
          }

          .project-price-list-table :is(th, td) {
            padding-block: 2px;
          }
        }
      `}</style>

      <section className="project-price-list-page print-page mx-auto min-h-[210mm] w-[297mm] bg-white p-[8mm] text-black shadow-lg print:shadow-none">
        <div className="border-b-2 border-black pb-3 text-center">
          <p className="text-[10px] font-black uppercase tracking-[0.22em]">D&amp;C Prime Realty</p>
          <h1 className="mt-1 text-xl font-black uppercase">
            {project.name || 'Lot Project'} Price Inventory
          </h1>
          <p className="mt-1 text-xs font-bold">
            As of {formatDate(priceListDate)}
          </p>
          <p className="text-[10px] font-semibold">
            {project.location || '-'} · Project Code: {project.locationCode || '-'} · Units: {statusLabel} · Records: {listings.length}
          </p>
        </div>

        <div className="mt-4">
          <table className="project-price-list-table w-full table-fixed border-collapse text-[7px] leading-tight">
            <colgroup>
              <col className="w-[3%]" />
              <col className="w-[11%]" />
              <col className="w-[7%]" />
              <col className="w-[6%]" />
              <col className="w-[6%]" />
              <col className="w-[7%]" />
              <col className="w-[9%]" />
              <col className="w-[8%]" />
              <col className="w-[10%]" />
              <col className="w-[8%]" />
              <col className="w-[8%]" />
              <col className="w-[7%]" />
              <col className="w-[10%]" />
            </colgroup>
            <thead>
              <tr className="bg-slate-200 text-center font-black uppercase">
                <th className="border border-black px-1 py-1">No.</th>
                <th className="border border-black px-1 py-1">ID</th>
                <th className="border border-black px-1 py-1">Status</th>
                <th className="border border-black px-1 py-1">Orientation</th>
                <th className="border border-black px-1 py-1">Lot Area</th>
                <th className="border border-black px-1 py-1">Cash Price per SQM</th>
                <th className="border border-black px-1 py-1">Cash Selling Price (w/o LMF)</th>
                <th className="border border-black px-1 py-1">Installment Price per SQM</th>
                <th className="border border-black px-1 py-1">Installment Selling Price (w/o LMF)</th>
                <th className="border border-black px-1 py-1">Reservation Fee</th>
                <th className="border border-black px-1 py-1">Net After Reservation</th>
                <th className="border border-black px-1 py-1">Straight Payment (Months)</th>
                <th className="border border-black px-1 py-1">Straight Payment (Monthly)</th>
              </tr>
            </thead>
            <tbody>
              {listings.length ? listings.map((listing, index) => {
                const values = getPriceListValues(listing, straightPaymentMonths)

                return (
                  <tr key={listing.id || listing.unitCode}>
                    <td className="border border-black px-1 py-1 text-center font-bold">{index + 1}</td>
                    <td className="border border-black px-1 py-1 text-center font-black">{listing.unitCode || '-'}</td>
                    <td className="border border-black px-1 py-1 text-center font-bold">{listing.status || '-'}</td>
                    <td className="border border-black px-1 py-1 text-center uppercase">{listing.lotType || '-'}</td>
                    <td className="border border-black px-1 py-1 text-right">{areaFormatter.format(values.area)}</td>
                    <td className="border border-black px-1 py-1 text-right font-bold">{money(values.cashPricePerSqm)}</td>
                    <td className="border border-black px-1 py-1 text-right">{money(values.cashSellingPrice)}</td>
                    <td className="border border-black px-1 py-1 text-right font-bold">{money(values.installmentPricePerSqm)}</td>
                    <td className="border border-black px-1 py-1 text-right">{money(values.installmentSellingPrice)}</td>
                    <td className="border border-black px-1 py-1 text-right font-bold">{money(values.reservationFee)}</td>
                    <td className="border border-black px-1 py-1 text-right">{money(values.netAfterReservation)}</td>
                    <td className="border border-black px-1 py-1 text-center">{straightPaymentMonths}</td>
                    <td className="border border-black px-1 py-1 text-right font-black">{money(values.straightPaymentMonthly)}</td>
                  </tr>
                )
              }) : (
                <tr>
                  <td colSpan={13} className="border border-black px-2 py-8 text-center text-sm font-bold">No listings found for the selected status.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <p className="mt-2 text-[9px] font-semibold italic">
          Note: Prices are subject to change without prior notice. Straight-payment figures use the installment selling price without LMF, less the reservation fee, divided into {straightPaymentMonths} months.
        </p>
      </section>
    </PrintPageShell>
  )
}

export default ProjectPriceListPrintPage



