import PrintPageShell from './PrintPageShell'
import { CommissionReceiptPrint } from './AccreditedSellerProofOfIncomePrintPage'
import { useScopedProofOfIncomePrint } from './useScopedProofOfIncomePrint'

const readIncomeRangePayload = () => {
  try {
    const saved = localStorage.getItem('accredited_seller_income_range_payload')
    if (!saved) return {}
    return JSON.parse(saved)
  } catch {
    return {}
  }
}

const AccreditedSellerIncomeRangePrintPage = () => {
  const payload = readIncomeRangePayload()
  const ids = payload.receiptIds || (payload.receipts || []).map(receipt => receipt.receiptId)
  const { seller, receipts, message } = useScopedProofOfIncomePrint(payload, ids)

  return (
    <PrintPageShell
      title={`Acknowledgement Receipts for Fund Release${receipts.length ? ` (${receipts.length})` : ''}`}
      printDisabled={!receipts.length}
      printDisabledMessage={message}
    >
      {receipts.length ? (
        receipts.map((receipt) => (
          <CommissionReceiptPrint
            key={receipt.receiptId || `${receipt.referenceNumber}-${receipt.receiptDate}`}
            seller={seller}
            receipt={receipt}
          />
        ))
      ) : (
        <section className="print-page mx-auto min-h-[297mm] w-[210mm] bg-white p-[20mm] text-center text-sm text-slate-600 shadow-lg print:shadow-none">
          {message}
        </section>
      )}
    </PrintPageShell>
  )
}

export default AccreditedSellerIncomeRangePrintPage



