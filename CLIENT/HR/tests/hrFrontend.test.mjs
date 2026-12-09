import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import XLSX from 'xlsx-js-style'
import { buildAttendanceWorkbook } from '../src/utils/attendanceExcelExport.js'
import { hourlyRateFactor, hourlyRatePercent } from '../src/components/System/employeeSalaryComponents/payrollFormatters.js'
const get=(rel)=>fs.readFileSync(new URL('../'+rel,import.meta.url),'utf8')
test('attendance export is a named, scrollable modal with keyboard focus management',()=>{
 const modal=get('src/components/System/employeeComponents/AttendanceExportModal.jsx')
 assert.match(modal,/items-start justify-center overflow-y-auto/)
 assert.match(modal,/role="dialog" aria-modal="true" aria-labelledby="attendance-export-title"/)
 assert.match(modal,/useModalFocus\(onClose, \{busy:isExporting\}\)/)
 assert.match(modal,/data-dialog-close/)
})

test('attendance workbook displays the selected cutoff and records the export date separately', () => {
  const common = {
    employees: [
      { employee_id: 1, first_name: 'Test', last_name: 'Employee', rest_days: ['sunday'] },
      { employee_id: 2, first_name: 'Second', last_name: 'Employee', rest_days: ['sunday'] },
    ],
    attendance: [], restDayAssignments: [], daySettings: [],
    schedule: { scheduledTimeIn: '09:00:00', scheduledTimeOut: '18:00:00', regularWorkingMinutes: 480 },
    generatedAt: '2026-12-09 15:29:00',
  }
  for (const [dateFrom, dateTo, heading] of [
    ['2026-11-16', '2026-11-30', /November 16\s*–\s*30, 2026/],
    ['2026-11-30', '2026-12-02', /November 30\s*–\s*December 2, 2026/],
    ['2026-02-16', '2026-02-28', /February 16\s*–\s*28, 2026/],
    ['2026-11-16', '2026-11-16', /^November 16, 2026$/],
  ]) {
    const dates = []
    const cursor = new Date(`${dateFrom}T00:00:00Z`)
    while (cursor.toISOString().slice(0, 10) <= dateTo) {
      dates.push(cursor.toISOString().slice(0, 10))
      cursor.setUTCDate(cursor.getUTCDate() + 1)
    }
    const original = buildAttendanceWorkbook({ ...common, dateFrom, dateTo, dates })
    const workbook = XLSX.read(XLSX.write(original, { bookType: 'xlsx', type: 'buffer' }), { type: 'buffer', cellDates: true })
    assert.equal(workbook.SheetNames.length, 2)
    for (const sheet of Object.values(workbook.Sheets)) {
      assert.match(sheet.A2.v, heading)
      assert.equal(sheet.B4.v.toISOString().slice(0, 10), dateFrom)
      const exportDateRow = Object.keys(sheet).find(cell => sheet[cell].v === 'Export Date').slice(1)
      assert.equal(sheet[`C${exportDateRow}`].v.toISOString().slice(0, 10), '2026-12-09')
    }
  }
})

test('payroll hourly percentages round-trip to the stored rates without losing decimal precision', () => {
  for (const [factor, percent] of [[1, '100'], [1.2, '120'], [2, '200'], [1.3333, '133.33'], [9999.9999, '999999.99'], [0, '0'], [null, '']]) {
    assert.equal(hourlyRatePercent(factor), percent)
    assert.equal(hourlyRateFactor(percent), factor)
  }
})
test('HR application has permission-scoped employee, attendance, payroll and audit modules',()=>{
 const app=get('src/App.jsx')
 for(const route of ['employees','attendance-records','payroll','audit-logs'])assert.ok(app.includes("path:'"+route+"'"))
 assert.match(app,/ProtectedPage permission=/)
})
test('HR session is isolated from Realty session',()=>{
 assert.match(get('src/utils/useCurrentUser.js'),/\/auth\/me/)
 assert.doesNotMatch(get('src/utils/useCurrentUser.js'),/\/user\/me/)
 assert.match(get('src/auth/HrLogin.jsx'),/\/auth\/login/)
})
test('live mutations are enabled with an explicit read-only override',()=>{
 const flags=get('src/config/featureFlags.js')
 assert.match(flags,/VITE_HR_READ_ONLY !== 'true'/)
 assert.match(get('src/utils/apiClient.js'),/HR_READ_ONLY/)
 assert.match(get('src/utils/apiClient.js'),/credentials:'include'/)
})
test('salary releases are live; signed storage remains a separate feature',()=>{
 const flags=get('src/config/featureFlags.js')
 assert.match(flags,/payrollRelease: import\.meta\.env\.VITE_HR_READ_ONLY !== 'true'/)
 assert.match(flags,/signedReceipts: false/)
 assert.match(get('src/utils/apiClient.js'),/HR_PAYROLL_RELEASE_DISABLED/)
 assert.match(get('src/utils/apiClient.js'),/HR_SIGNED_RECEIPTS_DISABLED/)
 assert.match(get('src/components/System/employeeSalaryComponents/SignedSalaryReceiptsModal.jsx'),/Batch 9/)
})
test('attendance kiosk remains configurable',()=>{
 assert.match(get('src/App.jsx'),/HR_FEATURE_FLAGS.kiosk/)
 assert.match(get('src/utils/apiClient.js'),/HR_KIOSK_DISABLED/)
})
test('HR app only uses its own API env key',()=>{
 assert.match(get('src/utils/apiClient.js'),/VITE_HR_API_URL/)
 assert.doesNotMatch(get('src/utils/apiClient.js'),/VITE_API_URL[^A-Z]/)
 assert.match(get('.env.example'),/VITE_HR_READ_ONLY=false/)
})


test('Cloudflare production bundle defaults to live HR operations',()=>{
 const flags=get('src/config/featureFlags.js')
 assert.doesNotMatch(flags,/import\.meta\.env\.DEV\s*&&\s*import\.meta\.env\.VITE_HR_STAGING_WRITES/)
 const combined=fs.readFileSync(new URL('../../scripts/build-all.mjs',import.meta.url),'utf8')
 assert.match(combined,/process\.env\.VITE_HR_READ_ONLY === 'true'/)
 assert.match(combined,/process\.env\.VITE_HR_KIOSK_ENABLED === 'false'/)
})
