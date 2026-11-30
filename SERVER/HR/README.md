# HR & Payroll API

Render root: SERVER/HR. Build: npm install. Start: npm start. Readiness: /api/v1/health. Liveness: /api/v1/live.

Audit history accepts `page` and `page_size` (1–100; default 50), returns an available last page when a requested page is beyond the results, and includes `filter_options.modules` / `filter_options.actions` for the dropdowns. Existing audit permissions and date filters still apply.

Production is supported. Set NODE_ENV=production, HR_DB_HOST, HR_DB_PORT, HR_DB_USER, HR_DB_PASSWORD, HR_DB_NAME=dc_prime_hr_db, HR_DB_TLS=true, HR_JWT_SECRET (32+ random characters), HR_COOKIE_SECURE=true, and HR_CORS_ORIGIN=https://dc-prime-realty.pages.dev. See [.env.example](.env.example).

The service binds its port before checking the database. The connection, initial query and additive access grants share a bounded startup deadline (HR_DB_STARTUP_TIMEOUT_MS, default 30000). Hosted database connections require verified TLS. Startup idempotently registers the new audit and finalized receipt permissions for existing HR administrator/payroll manager roles. The equivalent SQL is [20261116_live_reports.sql](migrations/20261116_live_reports.sql).

HR writes are enabled by default. HR_READ_ONLY=true pauses business mutations. Old HR_STAGING_ONLY, HR_ENABLE_WRITES and HR_ALLOW_PAYROLL_RELEASE flags no longer gate live work. All employee, attendance and payroll actions retain authentication, permissions, immutable finalization, audit records and release validation.

Attendance background jobs run after readiness unless HR_ENABLE_JOBS=false or HR_READ_ONLY=true. Configure ATTENDANCE_PINCODE and ATTENDANCE_KIOSK_SECRET to use the authenticated kiosk. Never expose these in the frontend.

Every positive payroll release atomically creates a salary event. Optional automatic delivery requires REALTY_FINANCE_SALARY_ENDPOINT and HR_TO_REALTY_INTEGRATION_TOKEN (32+ characters), with the matching token on Realty. HR_ENABLE_SALARY_DELIVERY=false explicitly pauses delivery. Manual Finance exports remain available even without automatic delivery. Released payments lacking a matching event require record review before export.

GET /api/v1/employee-payroll/finance-export?from=YYYY-MM-DD&to=YYYY-MM-DD&format=csv exports at most 500 immutable salary release/reversal events as a signed Finance CSV. Drafts and unpaid payroll are excluded. Export the original release period and reversal date when undo spans different dates. GET /api/v1/audit-logs supports page, from/to, module and action filters. Access is permissioned; audit metadata is redacted at write time. Signed receipt uploads remain a separate secured-storage feature.

HR administrators can undo finalized or released payroll using their current password and a single-use emailed code. Configure RESEND_API_KEY and EMAIL_FROM on HR, then restart the HR API. HR loads SERVER/HR/.env regardless of the launch directory; hosted environment variables take precedence. HR_PUBLIC_URL is required for password reset links, not payroll undo codes. With Resend's test sender, the administrator's current hr_login_identities.login_email must be the email registered with Resend; other recipients require a verified sender domain. Delivery failures report the applicable sender, key, limit or timeout problem without exposing provider details. Failed deliveries invalidate their code and leave payroll unchanged.

Run `node tools/qa/check-hr-email-config.mjs` from the repository root for an offline check of the saved local HR email settings. It does not send email, contact a database or display secrets. Restart the local HR API after changing its `.env`; the saved file does not change a running or deployed server's environment.

Codes expire in 10 minutes; request and failed-code attempts are limited. Startup applies the additive [undo migration](migrations/20261118_payroll_undo.sql), preserving original approval and receipt evidence. Undo creates a separate cash reversal, returns payroll to Draft and requires recalculation. It does not initiate a bank transfer. [Implementation and verification](../../QA_REPORTS/2026-11-18-payroll-undo-and-connected-fixes.md).

Run npm test and npm run check. [Release evidence](../../QA_REPORTS/2026-11-16-pdf-features-live-operation.md).

## Philippine payroll upgrade

The standalone HR app uses the existing Employees, Attendance, Employee Salary, Payroll Settings, and Finance export screens. Select an employee card to open the profile. Government IDs & Documents is also available in Edit Employee and in the saved step of Add Employee. Choose the ID type and upload a JPG, PNG, or PDF. Payroll rules that specifically require an agency number use the separately stored statutory identifier. The Compensation & Salary History tab opens the existing compensation timeline and provides recurring earnings and authorized installment plans.

The employee directory cards show the profile photo, full name, position, department, employee code, and status. Add Employee and Edit Employee accept an optional JPG, PNG, or WebP profile photo. HR serves the resized image through the authenticated employee route. Initials come from the first and last names when there is no photo.

### Migrations and access

- [Government IDs and document versions](migrations/20261129_government_ids.sql) adds ID records, file history, and scoped HR permissions. The initial grants are confined to `hr_admin`. The four permissions cover masked record and document access, management, full-number disclosure, and review.
- [Philippine payroll calculations](migrations/20261129_payroll_calculation.sql) adds effective-dated rules, calculation details, recurring earnings, one-time adjustments, assessments, installment authorizations and ledger links, separation dates, and actual payment details. It reuses the existing employee, attendance, employment history, payroll, cash advance, HR audit, undo, and Finance outbox records.
- [Employee profile photos](migrations/20261130_employee_profile_photos.sql) stores one resized image per employee in the HR database. Viewing requires `employees.view` and uploads and removal require `employees.manage`.
- HR startup applies the additive migrations. Use the schema of the independent HR database for rollout. Finalized and released records retain their original data and receipts. Recalculate older drafts under the approved rules before finalization.

### Rules and calculation

Approve a company policy and a schedule for each agency in **Payroll Settings → Effective-Dated Payroll, Contribution and Tax Rules**. For each period, the calculation saves the matched version, source, approver, and effective date. The applicable contribution month comes from the pay period. The BIR schedule is selected using the expected payment date. Release checks the actual payment date against the approved tax schedule and year.

The live register uses first and second semi-monthly cutoffs. The company sets the annual workday divisor and ordinary minutes separately from the attendance clock and unpaid break. Approved premium rates apply to overtime, worked rest days and holidays, and night time. Rest-day and holiday overtime rates have separate fields. A recorded attendance correction after draft creation appears in salary details and final review. Finalization saves the actual attendance references, time sources, and calculation inputs.

- Basic pay, attendance premiums, fixed allowances and other earnings make up gross earnings. Authorized one-time adjustments carry a payroll reference. Recurring earnings carry an effective range and cutoff. Late, undertime, unpaid leave and absence deductions come from attendance. Current salary and compensation changes are resolved from the existing employment timeline.
- SSS uses the approved monthly compensation bracket and applicable salary credit. Employee and employer SSS amounts can include the mandated provident fund share. Employees’ Compensation is recorded separately as an employer amount. [SSS Circular 2024-006 and business employer contribution table](https://www.sss.gov.ph/wp-content/uploads/2024/12/2025-SSS-Contribution-Table-rev.pdf)
- PhilHealth applies the approved premium to monthly basic salary within the applicable floor and ceiling. It splits the premium into employee and employer shares. The official 2025 advisory is a dated reference for the fixture. Confirm the applicable issuance for the production contribution period. [PhilHealth Advisory 2025-0002](https://www.philhealth.gov.ph/advisories/2025/PA2025-0002.pdf)
- Pag-IBIG applies the approved employee tier and employer rate to fund salary subject to the configured cap. [Pag-IBIG Circulars, including Circular 460](https://pagibigfund.gov.ph/about_publication_circulars_memberservices.html)
- Withholding separates regular, supplementary, and approved exempt compensation and accounts for employee statutory shares. The BIR engine supports daily, weekly, semi-monthly, and monthly tax tables. The periodic formula selects the bracket from regular taxable pay after mandatory contributions and applies its rate to the applicable excess and supplementary compensation. The verified tax assessment handles cumulative averaging, annual settlement, previous-employer totals, verified minimum-wage treatment, and de minimis and qualifying-benefit amounts. The approved 13th-month and other-benefits ceiling applies to qualifying benefits over the year. [BIR RR 11-2018](https://bir-cdn.bir.gov.ph/local/pdf/RR%20No.%2011-2018.pdf), [Annex E](https://bir-cdn.bir.gov.ph/local/pdf/Annex%20E%20RR%2011-2018.pdf), [RR 29-2025 on de minimis benefits](https://bir-cdn.bir.gov.ph/BIR/pdf/RR%20No.%2029-2025.pdf)
- Standard semi-monthly processing establishes actual monthly SSS and Pag-IBIG bases from the two cutoffs and collects contributions at the second cutoff. The first cutoff can collect contributions when it is the employee’s final cutoff for the month. The company must verify this collection and cutover treatment. Final review requires both the applicable schedule and any earlier cutoff used as a calculation source.
- Employee statutory shares, withholding, attendance deductions, and authorized deductions determine net pay. Employer shares and Employees’ Compensation are added to gross for employer payroll cost. Statutory amounts and totals use integer centavos and are persisted alongside DECIMAL payroll totals. Installment deductions are capped at the outstanding balance and posted atomically with release. Undo restores the balance with an audited reversal entry.

### Receipts, release, and Finance

The Payroll Statement & Acknowledgement Receipt for Fund Release uses the approved snapshot and the actual payment record. Its sections show earnings, employee statutory deductions, other deductions, reimbursement or withholding adjustments when applicable, employer contributions, net amount in words, and acknowledgment signatures. The print layout supports A4 pagination with repeating table headers.

Actual release requires method, date, reference, and an amount matching approved net pay. The signed Finance CSV uses the existing accepted cash release and reversal identities. The **Finance Payroll Reconciliation** report supplies the gross, payable components, employer cost and release dates for Finance review. That report has no ledger account mapping. Use the signed **Export to Finance (CSV)** action for Finance Imports. Payroll Reports also offers monthly and employee history, earnings, contributions, withholding, deductions, employer cost and release history. Reports export as CSV or through the A4 PDF print dialog.

### Private storage and retention

`HR_ID_PRIVATE_STORAGE_DIR` must point to a writable private persistent volume outside the application directory. Set this variable and `HR_ID_ENCRYPTION_KEY`, a 32-byte key encoded as 64 hexadecimal characters, on the standalone HR API service. Grant the HR service identity access to the volume and configure backup access with the same restrictions. The API uses authenticated encryption for complete ID numbers and a separate wrapped key per uploaded document. Authorized delivery uses authenticated requests and private browser previews. The audit trail records viewing, downloading, revealing full numbers and reviewing, replacing, retiring, or disposing of a document. An upload that fails during private storage setup rolls back the new ID record.

`HR_ID_UPLOAD_MAX_BYTES` defaults to 10 MiB. The server validates MIME, decodes single-frame JPEG and PNG, and checks PDF structure and passive content. PDF uploads are limited to 50 pages. The retention policy must cover active documents, retired versions, records under preservation, and backups. Configure the approved retired-file duration and policy reference with `HR_ID_DOCUMENT_RETENTION_DAYS` and `HR_ID_RETENTION_POLICY_REFERENCE`. The purge command defaults to an eligibility count. `--apply` destroys eligible document keys, deletes the ciphertext files and records completion. Scope it to a storage volume and database covered by the approved policy. Coordinate expiration of backup copies containing wrapped keys.

```powershell
node scripts/purge-retired-government-id-documents.mjs
node scripts/purge-retired-government-id-documents.mjs --apply
```

Support staff need the company’s data-protection approval before storing employee documents. [NPC Circular 2023-06 on security of personal data](https://privacy.gov.ph/wp-content/uploads/2024/03/NPC-Circular-Repeal-16-01-Signed.pdf)

### Permissioned API changes

Paths below are relative to `/api/v1`.

| Method and route | Purpose |
| --- | --- |
| `GET /employees/:employeeId` | Profile contact, separation and work schedule details |
| `GET /employees/:employeeId/photo` | Authenticated profile photo preview |
| `GET /attendance?employeeId=...` | Employee-specific attendance history |
| `GET /employees/:employeeId/government-ids` | Masked details and document history |
| `PUT /employees/:employeeId/government-ids/types/:type` | Save ID metadata and optional number |
| `POST /employees/:employeeId/government-ids/types/:type/documents` | Upload a binary file and create the selected ID type during the same transaction, or add it to the existing type |
| `GET /employees/:employeeId/government-ids/:recordId/number` | Authorized, audited full-number disclosure |
| `PATCH /employees/:employeeId/government-ids/:recordId/review` | Record a review and reason |
| `POST /employees/:employeeId/government-ids/:recordId/documents` | Upload binary file, with optional replacement reference |
| `GET/DELETE /employees/:employeeId/government-ids/:recordId/documents/:documentId` | Preview, download with `?download=1`, or retire with reason |
| `GET/POST /employees/:employeeId/installment-plans` | Read balances or record an authorized loan or advance |
| `POST /employees/:employeeId/installment-plans/:advanceId/approve` | Record authorization for an existing plan |
| `GET/POST /employees/:employeeId/recurring-earnings` | View or record effective-dated recurring earnings |
| `PATCH /employees/:employeeId/recurring-earnings/:earningId` | Record its cutoff end date |
| `GET/POST /employee-payroll/rule-versions` | Read or register effective-dated rule versions |
| `POST /employee-payroll/rule-versions/:ruleId/approve` | Approve a rule version |
| `POST /employee-payroll/drafts/:payrollId/adjustments` | Record a one-time earning or authorized deduction |
| `DELETE /employee-payroll/drafts/:payrollId/adjustments/:adjustmentId` | Audit and void a draft adjustment |
| `POST /employee-payroll/drafts/:payrollId/tax-assessments` | Record a verified exceptional tax assessment |
| `GET /employee-payroll/reports` | Filter reports, with optional `format=csv` |
| Existing draft, review, receipt, and release routes | Calculation details, validation blocks, snapshot receipt, and actual payment data |

### Confirm with accountant/DOLE/BIR

- Approve the actual shift, workday divisor, ordinary time, and premiums. The supplied backup records a 9:00 AM–8:00 PM shift, a noon break of 60 minutes, and a saved regular-work setting of 600 minutes. A company may need documented authority for a compressed workweek. Verify treatment of night hours that overlap other premiums and any double-pay day. Double-pay days require calculation review. [DOLE compressed workweek guidance](https://dole.gov.ph/news/compressed-workweek-voluntary-no-cuts-in-benefits-dole/)
- Load the effective agency schedules and verify any later issuance for the intended cutoff. Confirm the applicable PhilHealth period, published BIR bracket transcriptions including the highest daily bracket, contribution collection, tax treatment by earning, minimum-wage eligibility, de minimis ceilings, and prior-employer records.
- Confirm boundary dates for salary changes, mid-cutoff separation proration, authorized deduction and installment terms, and Finance ledger mappings. Salary changes within a cutoff require a separately approved proration rule. The current automatic salary-change workflow uses the 1st and 16th.
- Production requires approved rules and configured private storage. The payroll period workflow schedules semi-monthly runs. The separate daily, weekly, and monthly BIR tables are available to the withholding calculator. Manual tax assessment evidence is required for qualifying benefits and exceptional withholding. Signed employee receipt uploads remain an independent storage workflow.

### Verification and changed areas

Run the HR API tests with `npm test` and the HR frontend tests and production build from `CLIENT/HR`. The optional lifecycle test uses an empty loopback MySQL instance on port 33376 with a data directory named `HRPayrollQaLocal`. Set `HR_QA_MYSQL_PORT=33376` to enable it. With the repository QA dependencies installed, set `HR_QA_CHROME` to a local Chromium executable to test the employee modal, document upload and preview, tax tab, and paginated A4 receipt. It creates its own synthetic HR database and fixture files.

The implementation passed 48 HR backend tests, including the isolated MySQL and Chrome lifecycle, 9 HR frontend tests, and 118 Finance backend tests. HR source isolation, the workspace layout check, and the production frontend build passed. The build reported the existing large Attendance chunk. The server dependency audit reported two moderate findings in the existing ExcelJS and UUID dependency chain.

The changed areas are HR server migrations, startup, environment, permissions, employee and payroll controllers and routers, document storage and audit, payroll/attendance/receipt/release/undo services, reports, and tests. The HR client changes cover Employees and Employee Salary pages, the profile and employee modals, government ID and compensation panels, payroll settings, review, release, tax and adjustment panels, receipts, reports, and authorized file transfer. The signed Finance import contract remains compatible with the Finance test suite.

<details>
<summary>Modified file list (57 files)</summary>

| Directory | Files |
| --- | --- |
| `CLIENT/HR/src/components/System/employeeComponents` | [EmployeeInstallmentPlans.jsx](../../CLIENT/HR/src/components/System/employeeComponents/EmployeeInstallmentPlans.jsx), [EmployeeModal.jsx](../../CLIENT/HR/src/components/System/employeeComponents/EmployeeModal.jsx), [EmployeeProfileModal.jsx](../../CLIENT/HR/src/components/System/employeeComponents/EmployeeProfileModal.jsx), [EmployeeRecurringEarnings.jsx](../../CLIENT/HR/src/components/System/employeeComponents/EmployeeRecurringEarnings.jsx), [GovernmentIds.jsx](../../CLIENT/HR/src/components/System/employeeComponents/GovernmentIds.jsx) |
| `CLIENT/HR/src/components/System/employeeSalaryComponents` | [FinalizePayrollModal.jsx](../../CLIENT/HR/src/components/System/employeeSalaryComponents/FinalizePayrollModal.jsx), [FundReleaseReceipt.jsx](../../CLIENT/HR/src/components/System/employeeSalaryComponents/FundReleaseReceipt.jsx), [FundReleaseReceiptModal.jsx](../../CLIENT/HR/src/components/System/employeeSalaryComponents/FundReleaseReceiptModal.jsx), [PayrollAdjustments.jsx](../../CLIENT/HR/src/components/System/employeeSalaryComponents/PayrollAdjustments.jsx), [PayrollReportsModal.jsx](../../CLIENT/HR/src/components/System/employeeSalaryComponents/PayrollReportsModal.jsx), [PayrollRuleVersions.jsx](../../CLIENT/HR/src/components/System/employeeSalaryComponents/PayrollRuleVersions.jsx), [PayrollSettingsModal.jsx](../../CLIENT/HR/src/components/System/employeeSalaryComponents/PayrollSettingsModal.jsx), [PayrollTaxAssessment.jsx](../../CLIENT/HR/src/components/System/employeeSalaryComponents/PayrollTaxAssessment.jsx), [ReleasePayrollModal.jsx](../../CLIENT/HR/src/components/System/employeeSalaryComponents/ReleasePayrollModal.jsx), [SalaryDetailModal.jsx](../../CLIENT/HR/src/components/System/employeeSalaryComponents/SalaryDetailModal.jsx), [StatutoryBreakdown.jsx](../../CLIENT/HR/src/components/System/employeeSalaryComponents/StatutoryBreakdown.jsx) |
| `CLIENT/HR/src/config` | [permissions.js](../../CLIENT/HR/src/config/permissions.js) |
| `CLIENT/HR/src/pages/System` | [EmployeeSalary.jsx](../../CLIENT/HR/src/pages/System/EmployeeSalary.jsx), [Employees.jsx](../../CLIENT/HR/src/pages/System/Employees.jsx) |
| `CLIENT/HR/src/utils` | [apiClient.js](../../CLIENT/HR/src/utils/apiClient.js) |
| `SERVER/HR` | [.env.example](.env.example), [README.md](README.md), [package-lock.json](package-lock.json), [package.json](package.json) |
| `SERVER/HR/config` | [permissions.js](config/permissions.js) |
| `SERVER/HR/controllers/System/Employees` | [AttendanceSimple.controller.js](controllers/System/Employees/AttendanceSimple.controller.js), [EmployeePayroll.controller.js](controllers/System/Employees/EmployeePayroll.controller.js), [EmployeesSimple.controller.js](controllers/System/Employees/EmployeesSimple.controller.js) |
| `SERVER/HR/controllers/System` | [hrReports.controller.js](controllers/System/hrReports.controller.js) |
| `SERVER/HR/migrations` | [20261129_government_ids.sql](migrations/20261129_government_ids.sql), [20261129_payroll_calculation.sql](migrations/20261129_payroll_calculation.sql) |
| `SERVER/HR/routers/System` | [employeePayroll.routers.js](routers/System/employeePayroll.routers.js), [employees.routers.js](routers/System/employees.routers.js), [governmentIds.router.js](routers/System/governmentIds.router.js) |
| `SERVER/HR/scripts` | [purge-retired-government-id-documents.mjs](scripts/purge-retired-government-id-documents.mjs) |
| `SERVER/HR/services` | [employeePayroll.service.js](services/employeePayroll.service.js), [governmentIdStorage.service.js](services/governmentIdStorage.service.js), [governmentIds.service.js](services/governmentIds.service.js), [liveAccess.service.js](services/liveAccess.service.js), [payrollAttendance.service.js](services/payrollAttendance.service.js), [payrollAttendanceSnapshot.service.js](services/payrollAttendanceSnapshot.service.js), [payrollCalculation.service.js](services/payrollCalculation.service.js), [payrollCorrection.service.js](services/payrollCorrection.service.js), [payrollEmploymentPeriod.service.js](services/payrollEmploymentPeriod.service.js), [payrollFinalization.service.js](services/payrollFinalization.service.js), [payrollInstallment.service.js](services/payrollInstallment.service.js), [payrollNewHireProration.service.js](services/payrollNewHireProration.service.js), [payrollReadiness.service.js](services/payrollReadiness.service.js), [payrollReceipt.service.js](services/payrollReceipt.service.js), [payrollRelease.service.js](services/payrollRelease.service.js), [payrollReporting.service.js](services/payrollReporting.service.js), [payrollStatutory.service.js](services/payrollStatutory.service.js), [payrollStatutoryCalculation.service.js](services/payrollStatutoryCalculation.service.js), [payrollUndo.service.js](services/payrollUndo.service.js) |
| `SERVER/HR/tests` | [payrollUpgrade.integration.test.mjs](tests/payrollUpgrade.integration.test.mjs), [payrollUpgradeFixtures.mjs](tests/payrollUpgradeFixtures.mjs), [philippinePayroll.test.mjs](tests/philippinePayroll.test.mjs) |

</details>
