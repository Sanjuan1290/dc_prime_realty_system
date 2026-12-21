import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as filters from '../services/reviewQueueFilters.service.js'
import { PERMISSIONS, roleHasPermission } from '../config/permissions.js'

const read = (relativePath) => readFileSync(new URL(`../../../${relativePath}`, import.meta.url), 'utf8')
const source = read('SERVER/SYSTEM/controllers/System/workflow.controller.js')
const client = read('CLIENT/SYSTEM/src/pages/System/ReviewCenter.jsx')

// Exercise the actual production SQL-building code with an isolated database stub.
// We deliberately don't need a real database to verify the same queue exclusion
// applies to BOTH count and rows queries, before pagination.
const roles = {
  operations_staff: { id: 41, role: 'operations_staff' },
  operations_head: { id: 42, role: 'operations_head', all_projects_access: 1 },
  marketing_head: { id: 46, role: 'marketing_head', all_projects_access: 0 },
  sales_head: { id: 47, role: 'sales_head', all_projects_access: 1 },
  accounting_head: { id: 48, role: 'accounting_head', all_projects_access: 0 },
  marketing_staff: { id: 49, role: 'marketing_staff' },
  sales_staff: { id: 50, role: 'sales_staff' },
  accounting_staff: { id: 51, role: 'accounting_staff' },
  auditor: { id: 43, role: 'auditor', permissions: [PERMISSIONS.SOA_RESTRUCTURING_HISTORY, PERMISSIONS.SOA_RESTRUCTURING_AUDIT] },
  system_admin: { id: 44, role: 'system_admin' },
  super_admin: { id: 45, role: 'super_admin' },
}
const departmentHeads = { operations: 'operations_head', marketing: 'marketing_head', sales: 'sales_head', accounting: 'accounting_head' }
const getRoleDepartment = (actor) => String(actor?.role || '').split('_').slice(0, -1).join('_') || null

function extractBlock(start, end) {
  const a = source.indexOf(start)
  const b = source.indexOf(end, a + start.length)
  assert.ok(a >= 0 && b > a, `Could not locate ${start} -> ${end}`)
  return source.slice(a, b)
}

const makeFunctions = new Function('DEPARTMENT_STAFF_ROLES', 'DEPARTMENT_HEAD_ROLE', 'getRoleDepartment', 'db', 'pageValues', 'getReviewActionLabel', 'errorMessage', 'PERMISSIONS', 'roleHasPermission', 'SOA_RESTRUCTURING_ACTION', ...Object.keys(filters), `
  ${extractBlock('const hideRestrictedAudit =', 'const pageValues =')}
  ${extractBlock('const reviewQueueWhere =', 'const canActorOpenReview =')}
  ${extractBlock('const AUDIT_STAGE_STATUSES =', '// Internal Notifications shown')}
  ${extractBlock('const affectedRecordsSql =', 'export const getReviewCenterSummary =').replace('export const listOperationalReviews =', 'const listOperationalReviews =')}
  return { reviewQueueWhere, reviewHistoryWhere, listOperationalReviews }
`)

const pageValues = (query = {}) => ({ page: Math.max(Number(query.page || 1), 1), limit: Math.min(Math.max(Number(query.limit || 25), 1), 100) })

function setup() {
  const queries = []
  const db = { async query(sql, params) {
    queries.push({ sql, params })
    if (/SELECT COUNT\(\*\) total,.* FROM operational_reviews/.test(sql)) return [[{ total: 2 }]]
    return [[{ operational_review_id: 1, action_key: 'network.create', needs_my_action: 0 }]]
  } }
  const fns = makeFunctions(['operations_staff', 'marketing_staff', 'sales_staff', 'accounting_staff'], departmentHeads, getRoleDepartment, db, pageValues, (action) => action, (e) => e.message, PERMISSIONS, roleHasPermission, 'soa.restructure', ...Object.values(filters))
  const respond = () => {
    let status = 200
    let body
    return { res: { status(value) { status = value; return this }, json(value) { body = value; return this } }, result: () => ({ status, body }) }
  }
  return { ...fns, queries, respond }
}

test('History excludes the exact actionable-queue predicate for all 11 workflow roles in BOTH SQL queries', async () => {
  for (const [label, actor] of Object.entries(roles)) {
    const { reviewQueueWhere, reviewHistoryWhere, listOperationalReviews, queries, respond } = setup()
    const queue = reviewQueueWhere(actor)
    const history = reviewHistoryWhere(actor)
    const { res, result } = respond()
    await listOperationalReviews({ query: { scope: 'history', page: '2', limit: '10' }, authUser: actor }, res)
    assert.equal(result().status, 200, label)
    assert.equal(result().body.scope, 'history')
    assert.equal(result().body.pagination.total, 2)
    assert.equal(queries.length, 2)
    const expectedWhere = `WHERE (${history.sql}) AND NOT (${queue.sql})`
    assert.ok(queries[0].sql.includes(expectedWhere), `${label}: count must exclude queue before pagination`)
    assert.ok(queries[1].sql.includes(expectedWhere), `${label}: list must exclude queue before pagination`)
    assert.deepEqual(queries[0].params, [...history.params, ...queue.params], `${label}: count bindings`)
    assert.deepEqual(queries[1].params, [...queue.params, ...history.params, ...queue.params, 10, 10], `${label}: rows bindings`)
    assert.match(queries[1].sql, /ORDER BY CASE r\.priority .* END DESC,r\.created_at ASC,r\.operational_review_id ASC LIMIT \? OFFSET \?$/)
    assert.equal(result().body.data[0].needs_my_action, false)
  }
})

test('Queue remains unchanged, and filtering History by status operates before pagination', async () => {
  const actor = roles.operations_head
  const { reviewQueueWhere, reviewHistoryWhere, listOperationalReviews, queries, respond } = setup()
  const queue = reviewQueueWhere(actor)
  const history = reviewHistoryWhere(actor)
  await listOperationalReviews({ query: { scope: 'queue', page: '1', limit: '10' }, authUser: actor }, respond().res)
  assert.ok(queries[0].sql.includes(`WHERE ${queue.sql}`))
  assert.ok(!queries[0].sql.includes('AND NOT ('))
  queries.length = 0
  const { res, result } = respond()
  await listOperationalReviews({ query: { scope: 'history', status: 'closed', page: '1', limit: '10' }, authUser: actor }, res)
  assert.equal(result().status, 200)
  assert.ok(queries[0].sql.includes(`WHERE (${history.sql}) AND NOT (${queue.sql}) AND r.status IN (?)`))
  assert.deepEqual(queries[0].params, [...history.params, ...queue.params, 'closed'])
  assert.deepEqual(queries[1].params, [...queue.params, ...history.params, ...queue.params, 'closed', 10, 0])
})

test('Auditor queue joins the latest case using column comparisons supported by TiDB', async () => {
  const { listOperationalReviews, queries, respond } = setup()
  const { res, result } = respond()
  await listOperationalReviews({ query: { context: 'review_queue', page: '1', limit: '1' }, authUser: roles.auditor }, res)
  assert.equal(result().status, 200)
  const sql = queries[1].sql
  assert.match(sql, /SELECT operational_review_id, MAX\(audit_case_id\) AS latest_case_id\s+FROM audit_cases\s+GROUP BY operational_review_id/)
  assert.match(sql, /LEFT JOIN audit_cases audit_case ON audit_case\.audit_case_id=latest_case\.latest_case_id/)
  assert.doesNotMatch(sql, /\bON\b[^\r\n]*\(\s*SELECT\b/i)
})

test('submission order is applied before pagination in every operational review scope', async () => {
  for (const scope of ['queue', 'cases', 'history']) {
    for (const [sort, direction] of [['newest', 'DESC'], ['oldest', 'ASC']]) {
      const { listOperationalReviews, queries, respond } = setup()
      const { res, result } = respond()
      await listOperationalReviews({ query: { scope, sort, page: '2', limit: '1' }, authUser: roles.auditor }, res)
      assert.equal(result().status, 200)
      assert.ok(queries[1].sql.endsWith(`ORDER BY r.created_at ${direction},r.operational_review_id ${direction} LIMIT ? OFFSET ?`))
      assert.deepEqual(queries[1].params.slice(-2), [1, 1])
    }
  }
})

test("Role history uses a separate account-aware query without previous queue rows", ()=>{const client=read('CLIENT/SYSTEM/src/pages/System/ReviewCenter.jsx');assert.ok(client.includes("['history','Review History']"));assert.ok(client.includes("params.set('scope','history')"));assert.ok(client.includes("['workflow-reviews',actor.id,actor.role,params.toString()]"));assert.ok(!client.includes('placeholderData:'))});
