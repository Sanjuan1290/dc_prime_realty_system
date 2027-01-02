import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { commissionComparisonRows } from '../../../CLIENT/SYSTEM/src/utils/reportPerformance.js'
import { filterCommissionNetwork } from '../../../CLIENT/SYSTEM/src/utils/commissionRecords.js'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(dirname, '..', '..', '..')
const dashboard = fs.readFileSync(path.join(root, 'CLIENT/SYSTEM/src/pages/System/Reports.jsx'), 'utf8')

test('mixed buyer accounts are counted once and commission amounts follow saved network type', () => {
  const records = [
    { accountId: 1, seller: 'Agent', networkType: 'in_house', sellerGroupType: 'external', commissionType: 'Direct', grossCommission: 1000 },
    { accountId: 1, seller: 'Network', networkType: 'external', commissionType: 'Direct', grossCommission: 400 },
  ]
  const profits = [{ id: 7, accountId: 1, totalProfit: 100, released: 20 }]
  assert.deepEqual(['all', 'in_house', 'external'].map(type => filterCommissionNetwork(records, profits, type).map(row => [row.id, row.grossCommission])),
    [[['account-1', 1500]], [['account-1', 1100]], [['account-1', 400]]])
})

test('System Reports combines refunded and discontinued amounts from every loaded project', () => {
  assert.match(dashboard, /total\.totalRefundedAmount \+= Number\(stats\.totalRefundedAmount \|\| 0\)/)
  assert.match(dashboard, /total\.totalDiscontinuedAmount \+= Number\(stats\.totalDiscontinuedAmount \|\| 0\)/)
  assert.match(dashboard, /totalRefundedAmount: 0/)
  assert.match(dashboard, /totalDiscontinuedAmount: 0/)
  assert.match(dashboard, /label="Refunded Amount"[\s\S]*summary\.totalRefundedAmount/)
  assert.match(dashboard, /label="Discontinued Amount"[\s\S]*summary\.totalDiscontinuedAmount/)
})


test('System Reports aggregates and charts commission comparison totals from every loaded project', () => {
  assert.match(dashboard, /title="Commission Comparison"/)
  assert.match(dashboard, /CommissionComparisonChart projectStats=\{projectReports\.map/)
  const rows = commissionComparisonRows([
    { totalCommission: 33600, eligibleCommission: 0, releasedCommission: 6720, netRemainingCommission: 26880,
      companyProfit: { gross: 4200, eligible: 0, released: 840, remaining: 3360, forfeited: 0 } },
    { totalCommission: 7000, eligibleCommission: 700, releasedCommission: 1400, netRemainingCommission: 2100, forfeitedCommission: 3500,
      companyProfit: { gross: 1000, eligible: 100, released: 200, remaining: 300, forfeited: 500 } },
    { totalCommission: 100 },
  ])
  assert.deepEqual(rows, [
    { label: 'Gross Commission', sellers: 40700, profit: 5200, total: 45900 },
    { label: 'Eligible to Release', sellers: 700, profit: 100, total: 800 },
    { label: 'Released', sellers: 8120, profit: 1040, total: 9160 },
    { label: 'Net Remaining', sellers: 28980, profit: 3660, total: 32640 },
    { label: 'Forfeited on Cancellation', sellers: 3500, profit: 500, total: 4000 },
  ])
})



