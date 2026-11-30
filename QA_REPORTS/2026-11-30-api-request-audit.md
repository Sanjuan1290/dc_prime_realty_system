# API request audit

Pre-change revision `0fe61c3`. Scope includes System, HR, the HR kiosk, Finance, their Pages Functions, and each Render API. Production request samples described by the operator establish the affected URLs and results. They do not identify every client or account for the entire spike.

## Request sources before changes

| Surface | Verified request behavior |
| --- | --- |
| System session and status | Session observers share `['currentUser']` within a tab. Session lookup already opts out of retries. It can refetch on focus outside Login. Login starts `/user/me` and `/system-status` independently. Navigation to Login or an availability screen can bring another observer or timer into play. |
| System workflow and notifications | Role and permission checks gate sidebar queries. Workflow queue count polls every 30 seconds. Payment and document badges each poll every 60 seconds and explicitly refetch on focus. Filtered notification lists and Review Center queries have separate keys when their data differs. System's global QueryClient has browser defaults including three retries for queries without overrides, focus and reconnect refetching, and failed-query reattempts on mount. Two profile queries explicitly retry once. |
| System recovery | Server Down and Maintenance each schedule `/system-status` independently every 30 seconds. A request can last 75 seconds and overlap the next tick. Each tab has independent timers. Availability lookups read cached System settings or query the database on expiry. Recovery navigation can remount session and status queries. |
| System optional checks | Review Center summary and Data Integrity session use 30-second intervals. Pending review proofs use five seconds. The upload center and payment-proof modal have their own pending-file checks. An on-screen countdown or input focus timer alone makes no network request. |
| HR | The global query client already disables retries. Session lookup is shared by the layout and guards through the same query key. Reconnect, some focus events and remounts can still request it. Before `/auth/me` or `/auth/login`, HR runs a per-tab readiness loop for up to three minutes. Government ID transfer uses XHR for progress. Kiosk-password settings polls once per minute while mounted. |
| HR kiosk | Public kiosk session polls once per second in foreground and background, even when locked. The local clock uses a separate browser timer. Unlock, lock, and an invalid scan already trigger direct refreshes. Scan authorization is verified on the server. The sampled kiosk requests were healthy while the System sample returned 503. |
| Finance | Uses fetch, component effects and explicit refreshes. No React Query or recurring business polling. Initial session uses the same per-tab readiness loop as HR. Finance login, imports and transaction writes have no automatic replay. The sign-in cooldown uses a local display timer. |
| Pages | One upstream `fetch` per proxy request, with no automatic retry and manual redirect handling. System, HR, Finance use separate origins and cookie rules. There is no explicit generated route allowlist in the project checkout. A same-origin or another Pages origin configured accidentally can send proxy traffic back through Pages. A successful HTML fallback can be interpreted as healthy by clients that check HTTP status alone. |
| Render | The three `/api/v1/health` endpoints expose startup readiness without a new query on each request. Existing database, jobs, external email and Cloudinary operations are separate from browser poll schedules. Login, password reset, public buyer form, kiosk unlock and sensitive financial actions have protections with different keys and windows. No shared Redis configuration was found. Some limits are process-local, while certain business actions use database-backed accounting rules. |

Inventory search materialized 95 System and 27 HR files containing Query/mutation calls, 7 System/1 HR/2 Finance source files with direct fetch or XHR, and 25 System/12 HR/2 Finance files with timers. The audit classified recurring sources, query keys, authorization gating, manual actions, lifecycle effects, focus/reconnect and navigation behavior. React StrictMode can replay effects in development. Production builds do not exhibit that development replay. Separate tabs have separate query caches.

## Pre-change two-hour replay

`tools/qa/api-request-baseline.mjs` ran against the original sources before edits. It extracts polling intervals and invokes the original readiness helper with virtual time and a synthetic transport. It models a System outage page reached after the first two reads, one HR session observer, one kiosk session observer and one Finance session observer. Healthy System includes the three sidebar polls. This is a controlled workload, with a fixed `< 7200 seconds` boundary, rather than a measurement of production clients. It does not count routes that only an authenticated user might additionally open, badge retries before navigation, or other navigation sequences. Baseline timeouts use 60 seconds for the kiosk and readiness checks. System's 75-second status requests can overlap. The startup status code shape is explicit.

| Combination SHKF | System | HR including kiosk | Finance | Kiosk | Health | Readiness retries | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Healthy | 482 | 7,202 | 2 | 7,200 | 2 | 0 | 7,686 |
| 503 | 241 | 7,206 | 6 | 7,200 | 12 | 10 | 7,453 |
| 502 | 241 | 7,206 | 6 | 7,200 | 12 | 10 | 7,453 |
| Timeout | 241 | 122 | 3 | 119 | 6 | 4 | 366 |
| 429 | 2 | 7,201 | 1 | 7,200 | 2 | 0 | 7,204 |
| Recovery at one hour | 122 | 7,206 | 6 | 7,200 | 12 | 10 | 7,334 |

The all-down 503 model sent 67 requests in the first minute and 3,733 in the first hour. The model was executed for all eight requested tab combinations and six conditions. Actual production traffic remains unresolved without retained URL-level requests.

## Implementation

### A. Incident findings

At about 12:47 PM Philippine time on November 30, the reported System logs show HTTP 503 for `/api/v1/user/me`, `/api/v1/system-status`, `/api/v1/workflow/reviews`, `/api/v1/notifications/payment-dues`, and `/api/v1/notifications/documents`. The kiosk `/hr-api/api/v1/attendance-kiosk/session` returned 200 in separate samples. Its one-second timer could account for 3,600 requests per hour per open tab. The System sidebar timers, inherited query retries, focus refreshes, navigation and separate recovery timer could add traffic independently. React Query deduplicated observers with the same key within a tab. Each tab could start its own polling and recovery sequence.

The Pages proxy contained one upstream fetch per request and used manual redirect handling. The checkout contained no evidence that it retried the traffic in the incident. It now rejects a configured Pages or same-host upstream and stops recursive entry through a custom alias. The observed combination of a successful API GET carrying HTML and a login POST returning 405 is consistent with static fallback. An incorrect route can also produce that pattern. A successful Pages deployment and a healthy Render endpoint can coexist with a failed request through Pages. The screenshots and sampled logs cannot identify all contributing tabs or establish whether the account exhausted its allowance. [Cloudflare Pages routing](https://developers.cloudflare.com/pages/functions/routing/)

### C. Recovery and polling

- Each service owns a closed, open, or half-open circuit. Two consecutive availability failures within 30 seconds open the circuit. Confirmed System maintenance opens it immediately. A lone availability failure schedules one confirmation when there is no healthy response to resolve it. Ordinary 4xx errors do not trigger recovery. HTTP 429 throttles that browser endpoint separately for the advertised wait.
- The nominal recovery delays are 15, 30, 60, 120, and 300 seconds with jitter and a 300-second backoff cap. The server's Retry-After can extend the delay. Hidden pages pause probes. A visible page can probe once the delay has elapsed. A validated JSON readiness result closes the circuit.
- Readiness uses `/api/v1/health?availability=1` for System, `/hr-api/api/v1/health` for HR, and `/finance-api/api/v1/health` for Finance. System shares an in-flight maintenance lookup and caches it under the existing settings policy. Each Render readiness check retains its database-startup semantics.
- BroadcastChannel sends the service state and timing only. Web Locks elect one same-origin recovery caller per service. HR and the kiosk share that lease. Browsers without these APIs use bounded per-tab recovery. Recovery refreshes eligible reads. Payment, payroll, transfers, listing imports, and other mutations stay tied to their original user action. System and HR do not queue mutations for automatic dispatch on reconnection.
- Workflow and document/payment badges keep their 30- and 60-second intervals in an active tab. Review, Data Integrity, and scan checks pause during outages or when the page is hidden. The kiosk reads its session on entry, after unlock/lock, after a rejected session on scan, or when an eligible stale tab returns to view. It keeps a local clock and uses the signed session expiry for local locking. The server checks expiry and credential generation on every protected scan.

### D. Rate limits and monitoring

New limits start in **observation mode** across all three APIs. Existing throttles stay active. Observe output shows `would-block` when traffic exceeds a proposed limit. Measure legitimate office usage before switching a service to `API_RATE_LIMIT_MODE=enforce`. Each row below uses a 60-second window.

| Budget | Starting value | Scope | Environment override |
| --- | ---: | --- | --- |
| Authenticated read | 300 | Per authenticated user and service | `API_RATE_LIMIT_AUTH_READ` |
| Authenticated write | 60 | Per authenticated user and service | `API_RATE_LIMIT_AUTH_WRITE` |
| Reports and exports | 5 | Per authenticated user and service, designated report/export routes | `API_RATE_LIMIT_REPORT` |
| Authenticated aggregate | 1,800 | Per verified client address and service | `API_RATE_LIMIT_AUTH_IP` |
| Public read | 60 | Per verified client address, System public status/buyer forms and HR kiosk session | `API_RATE_LIMIT_PUBLIC_READ` |
| Public submission | 10 | Per verified client address, System public form submissions and HR kiosk unlock | `API_RATE_LIMIT_PUBLIC_WRITE` |
| Kiosk session | 30 | Per verified kiosk session | `API_RATE_LIMIT_KIOSK_SESSION` |

System retains 10 sign-in attempts per IP per 15 minutes. HR retains the five-failure IP lockout with a 15-minute cooldown. Finance retains eight attempts per IP per 10 minutes with the existing success reset. The proposed email-plus-IP limit uses the same service windows. System buyer forms retain their existing 40 reads and eight submissions per IP per 15 minutes. Kiosk PIN lockout and dedicated password-reset and verification protections remain active. Logout, health, and internal callbacks are outside the new authenticated budgets. A bulk import counts as one request per submitted API call.

Set the same server-side `API_PROXY_SHARED_SECRET` of at least 32 characters in Pages and the relevant Render services to verify the signed Cloudflare client address. Without it, new IP enforcement stays inactive unless a service explicitly sets `API_RATE_LIMIT_TRUST_EXPRESS_IP=true` after its Express trust configuration is verified. Direct traffic falls back to the configured Express address or socket. The counters are process-local. Different Render instances and restarts have independent counters. [Cloudflare connecting IP headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-connecting-ip)

Search Render Logs for `api.request.summary` on each service. The minute summaries list the ten highest-count route templates, methods, statuses, aggregate durations, limits, and marked recovery probes. Watch `would-block` during payroll, reports, imports, and shared-office use. A sample of errors has an `X-Request-ID` in both layers. Find `api.request.sample` in Render and `api.proxy.error` in the Pages deployment stream. Full gateway failures can occur before a request reaches Render. Request contents, credentials, query parameters, and raw IPs are excluded from these logs. The browser suppresses requests locally while open, so the server can observe the half-open probe and actual traffic, while suppressed requests have no server event. The production top-ten ranking will be available after the instrumentation receives live traffic. [Cloudflare Pages runtime logs](https://developers.cloudflare.com/pages/functions/debugging-and-logging/)

### E. Two-hour request replay

Counts use a test transport and virtual time. The pre-change model measures original schedules and readiness retry code; the after model executes the new circuit implementation with test timers, BroadcastChannel, and locks. The hourly screenshot was not used as a baseline. The kiosk count in this table is included in the HR total.

| Four tabs during HTTP 503 | Before | After |
| --- | ---: | ---: |
| System API requests | 241 | 29 |
| HR API requests including kiosk | 7,206 | 30 |
| Finance API requests | 6 | 29 |
| Kiosk session requests | 7,200 | 1 |
| Readiness-route requests | 12 | 83 |
| Readiness and System status requests combined | 252 | 84 |
| Automatic retries of the old readiness loop | 10 | 0 |
| Repeated HTTP 503 responses | 7,453 | 88 |
| First minute | 67 | 11 |
| First hour | 3,733 | 52 |
| Total over two hours | 7,453 | 88 |

Finance tries recovery throughout the outage. The old Finance and HR startup loops stopped after their initial bounded window. This explains the increase in Finance requests and the shift from System status calls to proper health probes. Those probes do not retry payments, payroll, or imports.

Per-tab HTTP 503 counts were System 241 ? 29, HR admin 6 ? 15, kiosk tab 7,200 ? 15, Finance 6 ? 29. The kiosk tab's after count includes the HR recovery checks it owned. The mock held the same backend down throughout two hours in each row except Healthy and Recovery. Recovery changes the server to healthy at one hour. In the all-tabs timeout test, overlapping requests to the same endpoint dropped from 238 to zero.

| Open tabs | Healthy | 503 | 502 | Timeout | 429 | Recovery after one hour |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| System | 482 ? 482 | 241 ? 29 | 241 ? 29 | 241 ? 27 | 2 ? 2 | 122 ? 20 |
| HR | 2 ? 1 | 6 ? 29 | 6 ? 29 | 3 ? 27 | 1 ? 1 | 6 ? 19 |
| Kiosk | 7,200 ? 1 | 7,200 ? 29 | 7,200 ? 29 | 119 ? 27 | 7,200 ? 1 | 7,200 ? 19 |
| System + HR | 484 ? 483 | 247 ? 58 | 247 ? 58 | 244 ? 54 | 3 ? 3 | 128 ? 39 |
| System + Kiosk | 7,682 ? 483 | 7,441 ? 58 | 7,441 ? 58 | 360 ? 54 | 7,202 ? 3 | 7,322 ? 39 |
| HR + Kiosk | 7,202 ? 2 | 7,206 ? 30 | 7,206 ? 30 | 122 ? 28 | 7,201 ? 2 | 7,206 ? 21 |
| System + HR + Kiosk | 7,684 ? 484 | 7,447 ? 59 | 7,447 ? 59 | 363 ? 55 | 7,203 ? 4 | 7,328 ? 41 |
| System + HR + Kiosk + Finance | 7,686 ? 485 | 7,453 ? 88 | 7,453 ? 88 | 366 ? 82 | 7,204 ? 5 | 7,334 ? 60 |

Run `node tools/qa/api-request-baseline.mjs` and `node tools/qa/api-load-control.mjs` to reproduce all 48 pairs and view hourly counts, retries and per-service totals.

### F. Test results

| Check | Result |
| --- | --- |
| System backend and frontend architecture suite | PASS, 1,857 tests |
| HR backend | PASS, 48 unit tests, plus the separate disposable MySQL and Chromium integration for employee IDs, payroll approval, release and reversal |
| HR frontend suite | PASS, 9 tests |
| Finance backend and functional suites | PASS, 118 tests |
| Request control suite | PASS, 11 tests covering status classification, 429, service isolation, mutation replay and reconnect queuing, maintenance, visibility, cross-tab election, limits, sanitized logging, request IDs and cookie forwarding |
| Production Chromium test with the real proxy | PASS, System, HR and Finance recovery and safe session refresh across four tabs, one HR lease shared with the kiosk, System Server Down and Maintenance, kiosk unlock/lock, invalid scan, local expiry and no periodic session reads |
| HR and Finance backend startup | PASS, 10 local readiness scenarios covering healthy, connection/query stalls, and production TLS checks |
| Startup and sign-in browser regressions | PASS, 22 scenarios across System, HR and Finance, including provider limits and cold startup beyond four probes |
| Original and updated two-hour replays | PASS, 48 matched tab and response combinations |
| System, HR, Finance Vite releases and combined Cloudflare build | PASS, combined build included the generated `_routes.json` |
| Repo layout and HR client isolation check | PASS |
| System ESLint | Existing failure. The same configuration reports 422 errors at both the original and final code, with warnings down from 26 to 24. HR and Finance have no standalone ESLint scripts. |

The Chromium tests use a loopback Pages proxy and a simulated API transport. The HR integration uses an isolated MySQL instance with test data and exercises the existing attendance/payroll flow and receipt output. These checks do not exercise real production accounts, the hosting-provider outage, or provider plan limits.

### G. Deployment and remaining risks

1. Deploy the three Render services and confirm that their regular `/api/v1/health` routes return the expected readiness JSON. Then deploy the combined Pages build with the correct three origin variables. Validate the equivalent same-origin Pages health routes and check that API responses have `X-Request-ID` and the expected proxy marker.
2. Leave the new limits in observation mode through normal office, payroll, reporting and import activity. Configure and verify the signed edge client address, then review `would-block` by route and service before enforcing any new budget.
3. Locate Pages failure behavior under **Workers & Pages ? dc-prime-realty ? Settings ? Runtime ? Fail open / closed**. Review Workers quota and retained traffic for the original hour where available. A fail-closed setting returns an error when the Functions quota is exhausted. It makes proxy failure explicit but cannot restore an exhausted quota. [Cloudflare Pages failure modes](https://developers.cloudflare.com/pages/functions/routing/)
4. If per-client abuse still reaches Pages, evaluate route-specific Cloudflare WAF rate limiting on a custom domain in a zone you control. Suggested candidates are login and public submissions, using thresholds informed by the observed office traffic. Avoid applying a restrictive shared-IP rule to all API traffic. The process-local limits continue to protect Render per instance; scaling across instances would need deliberate edge or distributed storage configuration. [Cloudflare WAF rate limiting](https://developers.cloudflare.com/waf/rate-limiting-rules/)
5. During a recurrence, compare the minute summaries and Cloudflare Functions stream at the same local time. The initial burst can still include legitimate mounted reads and requests already in flight. Same-origin tabs with Web Locks consolidate recovery. Separate profiles, devices, and origins recover independently.

The changes and database fixtures are local. Production deployment remains pending. The implementation uses the existing schemas and services.

### B. Modified files appendix

#### Frontend

- `CLIENT/FINANCE/src/App.jsx`
- `CLIENT/FINANCE/src/api.js`
- `CLIENT/HR/scripts/check-hr-client.mjs`
- `CLIENT/HR/src/auth/HrLogin.jsx`
- `CLIENT/HR/src/components/System/employeeComponents/KioskPasswordSettings.jsx`
- `CLIENT/HR/src/layout/HrLayout.jsx`
- `CLIENT/HR/src/main.jsx`
- `CLIENT/HR/src/pages/Public/AttendanceKiosk.jsx`
- `CLIENT/HR/src/utils/apiClient.js`
- `CLIENT/HR/src/utils/useCurrentUser.js`
- `CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/PaymentsSOA/PaymentProofModal.jsx`
- `CLIENT/SYSTEM/src/components/Shared/ReviewExtraRecordModal.jsx`
- `CLIENT/SYSTEM/src/components/Shared/UploadSecurityCenter/UploadSecurityProvider.jsx`
- `CLIENT/SYSTEM/src/main.jsx`
- `CLIENT/SYSTEM/src/pages/System/AccreditedSellerProfile.jsx`
- `CLIENT/SYSTEM/src/pages/System/DataIntegrityAccess.jsx`
- `CLIENT/SYSTEM/src/pages/System/InHouseMemberProfile.jsx`
- `CLIENT/SYSTEM/src/pages/System/Maintenance.jsx`
- `CLIENT/SYSTEM/src/pages/System/ReviewCenter.jsx`
- `CLIENT/SYSTEM/src/pages/System/ServerDown.jsx`
- `CLIENT/SYSTEM/src/utils/apiClient.js`
- `CLIENT/SYSTEM/src/utils/useCurrentUser.js`
- `CLIENT/SYSTEM/src/utils/useNotificationBadge.js`
- `CLIENT/SYSTEM/src/utils/useSystemRecovery.js`
- `CLIENT/SYSTEM/src/utils/useWorkflowBadge.js`
- `CLIENT/shared/apiCircuit.js`
- `CLIENT/shared/useApiAvailability.js`

#### Cloudflare Pages and build

- `CLIENT/SYSTEM/functions/api/[[path]].js`
- `CLIENT/_routes.json`
- `CLIENT/scripts/build-all.mjs`
- `CLIENT/shared/proxy.js`

#### Backend

- `SERVER/FINANCE/src/auth.js`
- `SERVER/FINANCE/src/requestControl.js`
- `SERVER/FINANCE/src/server.js`
- `SERVER/HR/middleware/attendanceKiosk.middleware.js`
- `SERVER/HR/middleware/auth.middleware.js`
- `SERVER/HR/middleware/requestControl.js`
- `SERVER/HR/routers/attendanceKiosk.router.js`
- `SERVER/HR/routers/hrAuth.router.js`
- `SERVER/HR/server.js`
- `SERVER/SYSTEM/controllers/System/users.controllers.js`
- `SERVER/SYSTEM/middleware/auth.middleware.js`
- `SERVER/SYSTEM/middleware/loginRateLimit.middleware.js`
- `SERVER/SYSTEM/middleware/publicBuyerFormRateLimit.middleware.js`
- `SERVER/SYSTEM/routers/System/users.routers.js`
- `SERVER/SYSTEM/server.js`
- `SERVER/SYSTEM/services/systemAvailability.service.js`
- `SERVER/SYSTEM/utils/requestControl.js`

#### Verification and report

- `SERVER/FINANCE/tests/isolation.test.mjs`
- `SERVER/SYSTEM/tests/dataIntegrity.test.js`
- `SERVER/SYSTEM/tests/doubleCheckArchitecture.test.js`
- `SERVER/SYSTEM/tests/loginRateLimit.test.js`
- `SERVER/SYSTEM/tests/notificationReadAllConfirmationPolicy20261011.test.js`
- `SERVER/SYSTEM/tests/notificationSidebarBadge.test.js`
- `SERVER/SYSTEM/tests/paymentProofScanAutoRefresh.test.js`
- `SERVER/SYSTEM/tests/paymentReviewClarity20261011.test.mjs`
- `SERVER/SYSTEM/tests/reviewCenterSidebarQueueBadge20261010.test.js`
- `SERVER/SYSTEM/tests/reviewVisibilityNetworkCleanup20261006.test.js`
- `SERVER/SYSTEM/tests/uploadSecurityCenter.test.js`
- `tools/qa/api-load-control.mjs`
- `tools/qa/api-request-baseline.mjs`
- `tools/qa/api-request-browser.mjs`
- `tools/qa/api-request-control.test.mjs`
- `tools/qa/hr-finance-recovery-browser.mjs`
- `tools/qa/hr-finance-startup.mjs`
- `tools/qa/startup-recovery-browser.mjs`
- `QA_REPORTS/2026-11-30-api-request-audit.md`
