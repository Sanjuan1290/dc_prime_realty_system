import { useState } from 'react'
import { FiPrinter } from 'react-icons/fi'
import { useFetch } from '../../../utils/useFetch'
import StatusAlert from '../../Shared/StatusAlert'
import { buildNetworkProfitAcknowledgment } from './NetworkCompanyProfitPanel'
import BulkAcknowledgmentPreview from './BulkAcknowledgmentPreview'
import ReleaseAllCommissionsModal, { getBatchReleaseRecipients, releaseAllBlockedReason } from './ReleaseAllCommissionsModal'

const stageNames = ['1st Release', '2nd Release', '3rd Release', '4th Release', 'Retention']

function getNetworkBatches(sellers, profits) {
  const networks = new Map()
  for (const seller of sellers) {
    if (seller.sellerGroupType !== 'in_house' || !seller.sellerGroupId) continue
    const networkId = Number(seller.sellerGroupId)
    if (!networks.has(networkId)) {
      networks.set(networkId, { key: `network:${networkId}`, networkId, network: seller.sellerGroup, sellers: [] })
    }
    networks.get(networkId).sellers.push(seller)
  }
  const batches = profits.map(profit => ({
    key: `profit:${profit.id}`, networkId: Number(profit.networkId), network: profit.network, profit,
    sellers: sellers.filter(seller => Number(seller.sellerGroupId) === Number(profit.networkId)
      || Number(seller.commissionId || seller.id) === Number(profit.sourceCommissionId)),
  }))
  const networksWithProfit = new Set(batches.flatMap(batch => [batch.networkId, ...batch.sellers.map(seller => Number(seller.sellerGroupId))]))
  return batches.concat([...networks.values()].filter(batch => !networksWithProfit.has(batch.networkId)))
}

export default function CommissionBatchActionsPanel({ commissionGroup, sellers, profits, projectSlug, canRelease, profitUnavailable }) {
  const [notice, setNotice] = useState(null)
  const [releaseChoice, setReleaseChoice] = useState(null)
  const [printChoice, setPrintChoice] = useState(null)
  const [printing, setPrinting] = useState(false)
  const batches = getNetworkBatches(sellers, profits)
  const unit = commissionGroup.unit

  const printAll = async (batch, stageName) => {
    setPrinting(true)
    setNotice(null)
    try {
      const companyStage = batch.profit?.stages.find(stage => stage.stage === stageName)
      const receipts = companyStage?.status === 'Released'
        ? [{ key: `company:${companyStage.id}`, ...buildNetworkProfitAcknowledgment(batch.profit, companyStage) }]
        : []
      for (const seller of batch.sellers) {
        const saved = seller.releaseMilestones?.find(stage => stage.stage === stageName)
        if (saved?.status !== 'Released') continue
        const commissionId = seller.commissionId || seller.id
        const response = await useFetch(`/projects/lot-projects/${projectSlug}/commissions/${commissionId}/releases/${saved.releaseId}/receipt`)
        const receipt = response?.data?.receipt
        if (!receipt?.receiptId) throw new Error(`${seller.seller}: link the missing receipt in the seller’s commission details first.`)
        receipts.push({
          key: `seller:${commissionId}`, receipt,
          seller: response.data.payee || { full_name: seller.seller, role: seller.rawRole, seller_group_name: seller.sellerGroup,
            seller_group_type: seller.sellerGroupType },
        })
      }
      if (!receipts.length) throw new Error('No acknowledgments are available for this milestone.')
      setPrintChoice({ receipts, stage: stageName, unit })
    } catch (error) {
      setNotice({ type: 'error', message: error.message || 'Could not prepare the acknowledgments.' })
    } finally {
      setPrinting(false)
    }
  }

  return (
    <section aria-label="Release All / Print All" className="space-y-3">
      <h3 className="text-sm font-black text-slate-950">Release All / Print All</h3>
      {notice && <StatusAlert type={notice.type} message={notice.message} onClose={() => setNotice(null)} />}
      {batches.map(batch => {
        const releaseDay = (batch.profit?.releaseDateInfo ?? batch.sellers[0]?.releaseDateInfo)?.isReleaseDate
        const historical = commissionGroup.isHistoricalAccount
        return (
          <section key={batch.key} className="overflow-hidden rounded-xl border border-slate-200">
            <h4 className="bg-slate-50 px-4 py-2 text-sm font-bold">{batch.network}</h4>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[550px] text-left text-xs">
                <thead className="border-y border-slate-200 text-slate-600">
                  <tr><th scope="col" className="p-3">Milestone</th><th scope="col" className="p-3">Released</th><th scope="col" className="p-3">Actions</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {stageNames.map(stageName => {
                    const recipients = getBatchReleaseRecipients(batch.profit, batch.sellers, stageName)
                    const released = recipients.filter(row => row.stage?.status === 'Released').length
                    const pending = recipients.length - released
                    const blocked = profitUnavailable ? 'Refresh Company Profit before continuing.'
                      : historical ? (recipients.some(row => !row.stage) ? 'At least one recipient has no matching milestone.' : '')
                        : releaseAllBlockedReason(recipients, releaseDay)
                    return (
                      <tr key={stageName}>
                        <th scope="row" className="p-3 font-bold text-slate-950">{stageName}</th>
                        <td className="p-3 text-slate-600">{released} of {recipients.length}</td>
                        <td className="p-3">
                          <div className="flex flex-wrap gap-2">
                            {canRelease && pending > 0 && (
                              <button type="button" disabled={Boolean(blocked)} title={blocked || undefined}
                                onClick={() => setReleaseChoice({ batch, stageName, releaseDay })}
                                className="rounded-lg bg-emerald-700 px-3 py-1.5 font-black text-white disabled:cursor-not-allowed disabled:bg-slate-300">
                                {historical ? 'Record Historical Release All' : 'Release All'}
                              </button>
                            )}
                            {released > 0 && (
                              <button type="button" disabled={printing || profitUnavailable} onClick={() => printAll(batch, stageName)}
                                className="rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 font-black text-blue-800 disabled:opacity-40">
                                <FiPrinter className="mr-1 inline" />Print All Acknowledgments
                              </button>
                            )}
                          </div>
                          {canRelease && pending > 0 && blocked && <p className="mt-1 text-slate-600">{blocked}</p>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )
      })}
      {releaseChoice && (
        <ReleaseAllCommissionsModal key={releaseChoice.batch.key} stageName={releaseChoice.stageName}
          profit={releaseChoice.batch.profit} sellers={releaseChoice.batch.sellers}
          network={releaseChoice.batch.network} networkId={releaseChoice.batch.networkId}
          releaseDay={releaseChoice.releaseDay} historical={commissionGroup.isHistoricalAccount}
          projectSlug={projectSlug} accountId={commissionGroup.accountId}
          unit={unit} onClose={() => setReleaseChoice(null)}
          onSuccess={result => setNotice({ type: 'success', message: result.message || 'Commission batch recorded.' })} />
      )}
      {printChoice && <BulkAcknowledgmentPreview {...printChoice} onClose={() => setPrintChoice(null)} />}
    </section>
  )
}
