import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(dirname, '..', '..', '..')
const dashboard = fs.readFileSync(path.join(root, 'CLIENT/SYSTEM/src/pages/System/Reports.jsx'), 'utf8')

test('System Reports combines refunded and discontinued amounts from every loaded project', () => {
  assert.match(dashboard, /total\.totalRefundedAmount \+= Number\(stats\.totalRefundedAmount \|\| 0\)/)
  assert.match(dashboard, /total\.totalDiscontinuedAmount \+= Number\(stats\.totalDiscontinuedAmount \|\| 0\)/)
  assert.match(dashboard, /totalRefundedAmount: 0/)
  assert.match(dashboard, /totalDiscontinuedAmount: 0/)
  assert.match(dashboard, /label="Refunded Amount"[\s\S]*summary\.totalRefundedAmount/)
  assert.match(dashboard, /label="Discontinued Amount"[\s\S]*summary\.totalDiscontinuedAmount/)
})


test('System Reports aggregates and charts commission comparison totals from every loaded project', () => {
  assert.match(dashboard, /total\.totalCommission \+= Number\(stats\.totalCommission \|\| 0\)/)
  assert.match(dashboard, /total\.eligibleCommission \+= Number\(stats\.eligibleCommission \|\| 0\)/)
  assert.match(dashboard, /total\.releasedCommission \+= Number\(stats\.releasedCommission \|\| 0\)/)
  assert.match(dashboard, /total\.netRemainingCommission \+= Number\(stats\.netRemainingCommission \|\| 0\)/)
  assert.match(dashboard, /const commissionChartData = \[/)
  assert.match(dashboard, /title="Commission Comparison"/)
  assert.match(dashboard, /label: 'Gross Commission', value: Number\(summary\.totalCommission/)
  assert.match(dashboard, /label: 'Eligible to Release', value: Number\(summary\.eligibleCommission/)
  assert.match(dashboard, /label: 'Released', value: Number\(summary\.releasedCommission/)
  assert.match(dashboard, /label: 'Net Remaining', value: Number\(summary\.netRemainingCommission/)
  assert.match(dashboard, /label: 'Forfeited on Cancellation', value: Number\(summary\.forfeitedCommission/)
})



