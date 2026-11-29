import { findUnsupportedHolidayOvertime } from './payrollHolidayOvertimeGuard.service.js';
import { getPayrollAttendanceReviewDays, validateAttendanceFinalReview } from './payrollAttendanceReview.service.js';
import { createHash } from 'node:crypto';
import { getPayrollAttendanceSummary } from './payrollAttendance.service.js';
import { PAYROLL_PAID_WORK_MINUTES } from './payrollCalculation.service.js';
import { getEffectiveCompensationForPeriod } from './payrollCompensation.service.js';
import { clampPayrollAttendanceThrough } from './payrollPeriod.service.js';
import { getPayrollSettingsSnapshot, payrollSettingsEqual } from './payrollSettings.service.js';
import { calculateStatutoryDetail, latestPayrollTaxAssessment, payrollRuleContext } from './payrollStatutory.service.js';

const payrollError = (message, code = 'PAYROLL_FINALIZATION_ERROR', statusCode = 409, data = null) => Object.assign(
  new Error(message),
  { code, statusCode, data }
);

const n = (value) => Number(value || 0);
const text = (value) => value === null || value === undefined ? null : String(value);

const attendanceRowSnapshot = (row = {}, includeStatutoryRows = false) => ({
  date: text(row.date),
  state: text(row.state),
  day_type: text(row.day_type ?? row.dayType),
  time_in: text(row.time_in ?? row.timeIn),
  time_out: text(row.time_out ?? row.timeOut),
  scheduled_day: Boolean(row.scheduled_day ?? row.scheduledDay),
  absence: Boolean(row.absence),
  regular_attended_minutes: n(row.regular_attended_minutes ?? Math.round(n(row.regularAttendedSeconds) / 60)),
  late_minutes: n(row.late_minutes ?? Math.round(n(row.lateSeconds) / 60)),
  overtime_minutes: n(row.overtime_minutes ?? Math.round(n(row.overtimeSeconds) / 60)),
  rest_day_overtime_minutes: n(row.rest_day_overtime_minutes ?? Math.round(n(row.restDayOvertimeSeconds) / 60)),
  regular_holiday_minutes: n(row.regular_holiday_minutes ?? Math.round(n(row.regularHolidaySeconds) / 60)),
  special_holiday_minutes: n(row.special_holiday_minutes ?? Math.round(n(row.specialHolidaySeconds) / 60)),
  ...(includeStatutoryRows ? {
    attendance_id: row.attendance_id ?? row.attendanceId ?? null,
    time_out_source: row.time_out_source ?? row.timeOutSource ?? null,
    undertime_minutes: n(row.undertime_minutes ?? Math.round(n(row.undertimeSeconds) / 60)),
    paid_leave_minutes: n(row.paid_leave_minutes ?? Math.round(n(row.paidLeaveSeconds) / 60)),
    night_differential_minutes: n(row.night_differential_minutes ?? Math.round(n(row.nightDifferentialSeconds) / 60)),
    holiday_on_rest_day: Boolean(row.holiday_on_rest_day ?? row.holidayOnRestDay),
    holiday_overtime_minutes: n(row.holiday_overtime_minutes ?? Math.round(n(row.holidayOvertimeSeconds) / 60)),
    rest_day_beyond_ordinary_minutes: n(row.rest_day_beyond_ordinary_minutes ?? Math.round(n(row.restDayBeyondOrdinarySeconds) / 60)),
  } : {}),
});

const attendanceSummarySnapshot = ({ source = {}, regularWorkingMinutes = 0, attendanceCalculatedThrough = null }) => ({
  attendance_calculated_through: text(attendanceCalculatedThrough),
  regular_working_minutes: n(regularWorkingMinutes),
  expected_regular_minutes: n(source.expectedRegularMinutes ?? source.expected_regular_minutes),
  regular_attended_minutes: n(source.regularAttendedMinutes ?? source.regular_attended_minutes),
  pto_minutes: n(source.ptoMinutes ?? source.pto_minutes),
  regular_holiday_minutes: n(source.regularHolidayMinutes ?? source.regular_holiday_minutes),
  special_holiday_minutes: n(source.specialHolidayMinutes ?? source.special_holiday_minutes),
  late_minutes: n(source.lateMinutes ?? source.late_minutes),
  absence_minutes: n(source.absenceMinutes ?? source.absence_minutes),
  tardiness_absence_minutes: n(source.tardinessAbsenceMinutes ?? source.tardiness_absence_minutes),
  overtime_minutes: n(source.overtimeMinutes ?? source.overtime_minutes),
  rest_day_overtime_minutes: n(source.restDayOvertimeMinutes ?? source.rest_day_overtime_minutes),
  night_differential_minutes: n(source.nightDifferentialMinutes ?? source.night_differential_minutes),
});

export const buildPayrollAttendanceFingerprintPayload = ({
  attendanceCalculatedThrough,
  regularWorkingMinutes,
  summary,
  rows = [],
  includeStatutoryRows = false,
}) => ({
  summary: attendanceSummarySnapshot({
    source: summary,
    regularWorkingMinutes,
    attendanceCalculatedThrough,
  }),
  rows: rows.map(row => attendanceRowSnapshot(row, includeStatutoryRows)),
});

export const hashPayrollAttendanceFingerprint = (payload) => createHash('sha256')
  .update(JSON.stringify(payload))
  .digest('hex');

export const buildStoredPayrollAttendanceFingerprint = (payroll) => hashPayrollAttendanceFingerprint(
  buildPayrollAttendanceFingerprintPayload({
    attendanceCalculatedThrough: payroll.attendance_calculated_through,
    regularWorkingMinutes: payroll.regular_working_minutes_snapshot,
    summary: payroll,
    rows: payroll.attendance_breakdown || [],
    includeStatutoryRows: payroll.calculation_version === 'philippine-payroll-v1',
  })
);

const buildLiveAttendance = async (connection, payroll, today) => {
  const statutory = payroll.calculation_version === 'philippine-payroll-v1';
  const ordinaryMinutes = statutory && payroll.statutory_calculation?.ruleVersions?.company?.approved_by
    ? payroll.statutory_calculation.ruleVersions.company.rules.ordinaryMinutes : null;
  const hireDate = text(payroll.employee_hire_date)?.slice(0, 10);
  const calendarThrough = clampPayrollAttendanceThrough({
    periodStart: payroll.period_start,
    periodEnd: payroll.period_end,
    today,
  });
  const end = statutory && text(payroll.employee_separation_date)?.slice(0, 10);
  const attendanceThrough = end && end < calendarThrough ? (end < payroll.period_start ? payroll.period_start : end) : calendarThrough;
  const attendance = await getPayrollAttendanceSummary(connection, {
    employeeId: payroll.employee_id,
    dateFrom: statutory && hireDate && hireDate > payroll.period_start && hireDate <= attendanceThrough ? hireDate : payroll.period_start,
    dateTo: attendanceThrough,
    // Only legacy 8-hour-capped records use the old clock basis when verifying
    // their original fingerprint. New compressed-shift records use the full shift.
    paidWorkMinutesOverride: /^employee-salary-260days-8hours-/.test(String(payroll.calculation_version || '')) ? PAYROLL_PAID_WORK_MINUTES : ordinaryMinutes,
    useOrdinaryPolicy: Boolean(ordinaryMinutes),
    // Previous payroll versions used the saved night seconds; do not make
    // unchanged attendance appear edited merely because this engine was upgraded.
    nightDifferentialMode: statutory || /^(employee-salary-260days-8hours-night-|employee-salary-260days-compressed-shift-)/.test(String(payroll.calculation_version || '')) ? 'automatic' : 'legacy',
  });
  const payload = buildPayrollAttendanceFingerprintPayload({
    attendanceCalculatedThrough: attendanceThrough,
    regularWorkingMinutes: attendance.schedule.regularWorkingMinutes,
    summary: attendance.summary,
    rows: attendance.rows,
    includeStatutoryRows: statutory,
  });
  return {
    attendanceThrough,
    attendance,
    payload,
    fingerprint: hashPayrollAttendanceFingerprint(payload),
  };
};

const compensationSnapshot = (row = {}) => ({
  employment_history_id: n(row.employee_employment_history_id ?? row.employment_history_id),
  position: text(row.position ?? row.position_snapshot),
  department: text(row.department ?? row.department_snapshot),
  employment_status: text(row.employment_type ?? row.employment_status_snapshot),
  monthly_basic: n(row.monthly_basic_salary ?? row.monthly_salary_snapshot),
  rice_allowance: n(row.rice_allowance),
  transportation_allowance: n(row.transportation_allowance),
  attendance_bonus: n(row.attendance_bonus),
});

// Payroll's rice/transport amounts are paid only in the second half and Attendance Bonus
// may be unpaid under policy. Compare the effective compensation history revision and
// stable profile values, not the payout amounts, to avoid false "compensation changed" alarms.
// Approved compensation changes create a new immutable employment-history record.
export const sameEffectiveCompensation = (left, right) => {
  const a = compensationSnapshot(left);
  const b = compensationSnapshot(right);
  return ['employment_history_id', 'position', 'department', 'employment_status', 'monthly_basic']
    .every((key) => a[key] === b[key]);
};

const ATTENDANCE_DIFF_FIELDS = [
  ['attendance_calculated_through', 'Attendance Calculated Through'],
  ['regular_working_minutes', 'Regular Working Minutes'],
  ['expected_regular_minutes', 'Expected Regular Minutes'],
  ['regular_attended_minutes', 'Regular Attended Minutes'],
  ['pto_minutes', 'Paid Time Off Minutes'],
  ['regular_holiday_minutes', 'Regular Holiday Minutes'],
  ['special_holiday_minutes', 'Special Holiday Minutes'],
  ['late_minutes', 'Late Minutes'],
  ['absence_minutes', 'Absence Minutes'],
  ['tardiness_absence_minutes', 'Tardiness / Absence Minutes'],
  ['overtime_minutes', 'Overtime Minutes'],
  ['rest_day_overtime_minutes', 'Rest Day Overtime Minutes'],
  ['night_differential_minutes', 'Night Differential Minutes'],
];

export const compareAttendanceFingerprints = ({ finalizedPayload, currentPayload }) => {
  const before = finalizedPayload?.summary || {};
  const after = currentPayload?.summary || {};
  const differences = ATTENDANCE_DIFF_FIELDS
    .filter(([field]) => String(before[field] ?? '') !== String(after[field] ?? ''))
    .map(([field, label]) => ({ field, label, before: before[field] ?? null, after: after[field] ?? null }));

  const beforeRowsHash = hashPayrollAttendanceFingerprint({ rows: finalizedPayload?.rows || [] });
  const afterRowsHash = hashPayrollAttendanceFingerprint({ rows: currentPayload?.rows || [] });
  const statutoryRows = (currentPayload?.rows || []).some(row => Object.hasOwn(row, 'attendance_id'));
  if (beforeRowsHash !== afterRowsHash && statutoryRows) {
    const oldRows = new Map((finalizedPayload.rows || []).map(row => [row.date, row]));
    const dates = new Set([...oldRows.keys(), ...(currentPayload.rows || []).map(row => row.date)]);
    const liveRows = new Map((currentPayload.rows || []).map(row => [row.date, row]));
    const describe = row => row ? [row.state?.replaceAll('_', ' '), [row.time_in, row.time_out].filter(Boolean).join('–'),
      `${row.regular_attended_minutes} ordinary minutes`, `${row.overtime_minutes} overtime minutes`].filter(Boolean).join(' · ') : 'No saved row';
    for (const date of dates) {
      const beforeRow = oldRows.get(date);
      const afterRow = liveRows.get(date);
      if (JSON.stringify(beforeRow) !== JSON.stringify(afterRow)) {
        differences.push({ field: `attendance:${date}`, label: date, before: describe(beforeRow), after: describe(afterRow) });
      }
    }
  }
  if (beforeRowsHash !== afterRowsHash && !differences.length) {
    differences.push({
      field: 'attendance_breakdown',
      label: 'Date-level Attendance Records',
      before: 'Finalized attendance snapshot',
      after: 'Current attendance records differ',
    });
  }
  return differences;
};

export const getDraftAttendanceChangeStatus = async (connection, payroll, today) => {
  if (payroll.payroll_status !== 'draft' || !payroll.statutory_calculation) return null;
  const stored = buildPayrollAttendanceFingerprintPayload({
    attendanceCalculatedThrough: payroll.attendance_calculated_through,
    regularWorkingMinutes: payroll.regular_working_minutes_snapshot,
    summary: payroll, rows: payroll.attendance_breakdown, includeStatutoryRows: true,
  });
  const current = await buildLiveAttendance(connection, payroll, today);
  const changed = hashPayrollAttendanceFingerprint(stored) !== current.fingerprint;
  return { changed, differences: changed ? compareAttendanceFingerprints({ finalizedPayload: stored, currentPayload: current.payload }) : [] };
};

export const buildFinalizedPayrollSnapshot = (payroll) => ({
  employee_payroll_id: n(payroll.employee_payroll_id),
  employee_id: n(payroll.employee_id),
  employment_history_id: n(payroll.employment_history_id),
  period: {
    label: text(payroll.period_label),
    start: text(payroll.period_start),
    end: text(payroll.period_end),
    type: text(payroll.period_type),
  },
  employee: {
    name: text(payroll.employee_name_snapshot),
    ...(payroll.statutory_calculation ? { code: text(payroll.employee_code) } : {}),
    position: text(payroll.position_snapshot),
    department: text(payroll.department_snapshot),
    employment_status: text(payroll.employment_status_snapshot),
  },
  compensation: {
    monthly_basic: n(payroll.monthly_salary_snapshot),
    half_month_basic: n(payroll.half_month_basic),
    daily_rate: n(payroll.daily_rate),
    hourly_rate: n(payroll.hourly_rate_snapshot),
    minute_rate: n(payroll.minute_rate),
    ...(payroll.statutory_calculation ? { effective_from: text(payroll.compensation_effective_from) } : {}),
  },
  attendance_settings: {
    regular_working_minutes: n(payroll.regular_working_minutes_snapshot),
  },
  attendance: attendanceSummarySnapshot({
    source: payroll,
    regularWorkingMinutes: payroll.regular_working_minutes_snapshot,
    attendanceCalculatedThrough: payroll.attendance_calculated_through,
  }),
  // Keep legacy fingerprint rows unchanged; persist night minutes in new official snapshots only.
  attendance_breakdown: (payroll.attendance_breakdown || []).map((row) => ({
    ...attendanceRowSnapshot(row, Boolean(payroll.statutory_calculation)),
    ...(row.night_differential_minutes !== undefined ? { night_differential_minutes: n(row.night_differential_minutes) } : {}),
    // Additional receipt metrics are frozen with the original payroll snapshot.
    ...(row.total_worked_minutes !== undefined ? { total_worked_minutes: n(row.total_worked_minutes) } : {}),
    ...(row.scheduled_attendance_minutes !== undefined ? { scheduled_attendance_minutes: n(row.scheduled_attendance_minutes) } : {}),
    ...(row.unclassified_extra_minutes !== undefined ? { unclassified_extra_minutes: n(row.unclassified_extra_minutes) } : {}),
  })),
  payroll_multipliers: payroll.payroll_settings_snapshot || {
    settings_revision: null,
    regular_ot_multiplier: null,
    rest_day_ot_multiplier: null,
    regular_holiday_multiplier: null,
    regular_holiday_ot_multiplier: null,
    special_holiday_multiplier: null,
    special_holiday_ot_multiplier: null,
    night_differential_percentage: null,
    mid_period_change_rule: 'period_boundary_only',
  },
  earnings: {
    overtime_pay: n(payroll.overtime_pay),
    rest_day_overtime_pay: n(payroll.rest_day_overtime_pay),
    regular_holiday_pay: n(payroll.regular_holiday_pay),
    special_holiday_pay: n(payroll.special_holiday_pay),
    night_differential_pay: n(payroll.night_differential_pay),
  },
  allowances: {
    rice_allowance: n(payroll.rice_allowance),
    transportation_allowance: n(payroll.transportation_allowance),
    attendance_bonus: n(payroll.attendance_bonus),
  },
  adjustments: {
    manual_additions_total: n(payroll.manual_additions_total),
    manual_deductions_total: n(payroll.manual_deductions_total),
  },
  deductions: {
    attendance_deduction: n(payroll.attendance_deduction),
  },
  net_fund_release: n(payroll.net_fund_release),
  calculation_version: text(payroll.calculation_version),
  calculation_warnings: payroll.calculation_warnings || [],
  ...(payroll.statutory_calculation ? { statutory_calculation: payroll.statutory_calculation } : {}),
});

const keyOrder = (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value;
const equalDetail = (left, right) => JSON.stringify(left, keyOrder) === JSON.stringify(right, keyOrder);

export const getPayrollFinalizationReview = async (connection, payroll, today, { lock = false } = {}) => {
  if(payroll.calculation_version==='undo-recalculation-required')throw payrollError('Recalculate this Draft after undo before finalizing it again.','PAYROLL_UNDO_RECALCULATION_REQUIRED',409);
  if (payroll.payroll_status !== 'draft') {
    throw payrollError('Only Draft payroll can proceed to Final Review.', 'EMPLOYEE_PAYROLL_NOT_DRAFT', 409);
  }

  const liveAttendance = await buildLiveAttendance(connection, payroll, today);
  const storedAttendancePayload = buildPayrollAttendanceFingerprintPayload({
    attendanceCalculatedThrough: payroll.attendance_calculated_through,
    regularWorkingMinutes: payroll.regular_working_minutes_snapshot,
    summary: payroll,
    rows: payroll.attendance_breakdown || [],
    includeStatutoryRows: payroll.calculation_version === 'philippine-payroll-v1',
  });
  const storedAttendanceFingerprint = hashPayrollAttendanceFingerprint(storedAttendancePayload);
  const attendanceChanged = storedAttendanceFingerprint !== liveAttendance.fingerprint;
  const savedRows = payroll.attendance_breakdown || [];
  const hasSavedClockHours = savedRows.length > 0 && savedRows.every(row => row.scheduled_attendance_minutes !== undefined && Number.isFinite(Number(row.scheduled_attendance_minutes)));
  const draftScheduledMinutes = hasSavedClockHours ? savedRows.reduce((total,row) => total + Number(row.scheduled_attendance_minutes), 0) : null;
  const currentScheduledMinutes = liveAttendance.attendance.rows.filter(row => row.scheduledDay).length * liveAttendance.attendance.schedule.attendanceWorkingMinutes;
  const scheduledHoursChanged = hasSavedClockHours && draftScheduledMinutes !== currentScheduledMinutes;

  const currentPayrollSettings = await getPayrollSettingsSnapshot(connection);
  const draftPayrollSettings = payroll.payroll_settings_snapshot || {};
  const payrollSettingsChanged = !payrollSettingsEqual(draftPayrollSettings, currentPayrollSettings);

  const effectiveCompensation = await getEffectiveCompensationForPeriod(connection, {
    employeeId: payroll.employee_id,
    periodStart: payroll.period_start,
    periodEnd: payroll.period_end,
    midPeriodChangeRule: currentPayrollSettings.mid_period_change_rule,
    hireDate: text(payroll.employee_hire_date)?.slice(0, 10),
    newHireProrationRule: currentPayrollSettings.new_hire_proration_rule,
  });
  const compensationChanged = !sameEffectiveCompensation(payroll, effectiveCompensation);

  const holidayOvertimeDays = payroll.statutory_calculation ? [] : findUnsupportedHolidayOvertime(payroll.attendance_breakdown || []);
  const attendanceReviewDays = getPayrollAttendanceReviewDays(liveAttendance.attendance.rows);
  const incompletePunchDays = attendanceReviewDays.filter((day) => day.issue === 'incomplete');
  let statutoryIssues = [{ dependency: 'recalculation', message: 'Recalculate this Draft with the Philippine payroll rules before finalizing.' }];
  let statutoryChanged = false;
  const storedStatutory = payroll.statutory_calculation;
  if (storedStatutory && payroll.calculation_version === 'philippine-payroll-v1') {
    const assessment = await latestPayrollTaxAssessment(connection, payroll.employee_payroll_id, { lock });
    const taxDate = assessment?.plannedPaymentDate || payroll.scheduled_release_date || storedStatutory.tax.date;
    const context = await payrollRuleContext(connection, { periodStart: payroll.period_start, periodEnd: payroll.period_end, taxDate, lock });
    const policy = context.versions.company?.approved_by ? context.versions.company.rules : null;
    if (policy && policy.ordinaryMinutes > liveAttendance.attendance.schedule.attendanceWorkingMinutes) {
      context.issues.push({ dependency: 'company', message: 'Ordinary working minutes exceed scheduled paid time. Confirm with accountant/DOLE/BIR.' });
    }
    const current = await calculateStatutoryDetail(connection, {
      context, employeeId: payroll.employee_id, payrollId: payroll.employee_payroll_id,
      periodStart: payroll.period_start, periodEnd: payroll.period_end, hireDate: text(payroll.employee_hire_date)?.slice(0, 10),
      separationDate: text(payroll.employee_separation_date)?.slice(0, 10),
      taxDate, monthlyBasic: payroll.monthly_salary_snapshot, money: payroll, attendance: liveAttendance.attendance.summary,
      payrollSettings: currentPayrollSettings, assessment, lock,
    });
    statutoryIssues = current.issues;
    statutoryChanged = !equalDetail(current, storedStatutory);
    if (current.net !== null && current.net !== Math.round(Number(payroll.net_fund_release) * 100)) {
      statutoryIssues = [...statutoryIssues, { dependency: 'reconciliation', message: 'Saved net pay differs from the verified gross-to-net calculation. Recalculate this draft.' }];
    }
  }
  if (today < payroll.period_end) statutoryIssues = [...statutoryIssues, { dependency: 'period', message: 'Complete the pay period and recalculate attendance before finalizing.' }];
  return {
    payroll,
    can_finalize: !attendanceChanged && !scheduledHoursChanged && !compensationChanged && !payrollSettingsChanged
      && holidayOvertimeDays.length === 0 && incompletePunchDays.length === 0 && statutoryIssues.length === 0 && !statutoryChanged,
    statutory_issues: statutoryIssues,
    statutory_calculation_changed: statutoryChanged,
    scheduled_hours_changed_since_draft: scheduledHoursChanged,
    draft_scheduled_attendance_minutes: draftScheduledMinutes,
    current_scheduled_attendance_minutes: currentScheduledMinutes,
    attendance_review_required: false,
    attendance_review_days: incompletePunchDays,
    incomplete_punches_require_correction: incompletePunchDays.length > 0,
    holiday_overtime_requires_review: holidayOvertimeDays.length > 0,
    holiday_overtime_days: holidayOvertimeDays,
    attendance_changed_since_draft: attendanceChanged,
    compensation_changed_since_draft: compensationChanged,
    payroll_settings_changed_since_draft: payrollSettingsChanged,
    draft_attendance_fingerprint: storedAttendanceFingerprint,
    current_attendance_fingerprint: liveAttendance.fingerprint,
    attendance_differences: compareAttendanceFingerprints({
      finalizedPayload: storedAttendancePayload,
      currentPayload: liveAttendance.payload,
    }),
    draft_compensation: compensationSnapshot(payroll),
    current_compensation: compensationSnapshot(effectiveCompensation),
    draft_payroll_settings: draftPayrollSettings,
    current_payroll_settings: currentPayrollSettings,
  };
};

export const finalizePayroll = async (connection, { payroll, finalizedByUserId, today, attendanceReviewConfirmed = false, reviewedMissingDates = [] }) => {
  const review = await getPayrollFinalizationReview(connection, payroll, today, { lock: true });
  if (!review.can_finalize) {
    if (review.incomplete_punches_require_correction) {
      validateAttendanceFinalReview({ review, attendanceReviewConfirmed, reviewedMissingDates });
    }
    if (review.holiday_overtime_requires_review) {
      throw payrollError('Holiday overtime needs review. Separate holiday overtime pay is not available yet, so this Draft cannot be finalized.', 'PAYROLL_HOLIDAY_OVERTIME_REVIEW_REQUIRED', 409, review);
    }
    if (review.statutory_issues.length) throw payrollError(review.statutory_issues[0].message, 'PAYROLL_STATUTORY_REVIEW_REQUIRED', 409, review);
    throw payrollError(
      'This Draft changed since its last calculation. Recalculate the Draft and review it again before Finalization.',
      'PAYROLL_FINAL_REVIEW_STALE',
      409,
      review
    );
  }

  validateAttendanceFinalReview({ review, attendanceReviewConfirmed, reviewedMissingDates });

  const snapshot = buildFinalizedPayrollSnapshot(payroll);
  if (snapshot.statutory_calculation) snapshot.approval = { user_id: finalizedByUserId, at: new Date().toISOString() };
  await connection.query(`
    UPDATE employee_payrolls
    SET payroll_status = 'finalized',
        finalized_snapshot_json = ?,
        finalized_attendance_fingerprint = ?,
        finalized_by_user_id = ?,
        finalized_at = CURRENT_TIMESTAMP
    WHERE employee_payroll_id = ? AND payroll_status = 'draft'
  `, [
    JSON.stringify(snapshot),
    review.current_attendance_fingerprint,
    finalizedByUserId || null,
    payroll.employee_payroll_id,
  ]);

  return { snapshot, review };
};

export const getFinalizedAttendanceChangeStatus = async (connection, payroll, today) => {
  if (!['finalized', 'corrected', 'released'].includes(String(payroll.payroll_status || '').toLowerCase())) return null;
  const finalizedPayload = buildPayrollAttendanceFingerprintPayload({
    attendanceCalculatedThrough: payroll.finalized_snapshot?.attendance?.attendance_calculated_through ?? payroll.attendance_calculated_through,
    regularWorkingMinutes: payroll.finalized_snapshot?.attendance_settings?.regular_working_minutes ?? payroll.regular_working_minutes_snapshot,
    summary: payroll.finalized_snapshot?.attendance ?? payroll,
    rows: payroll.finalized_snapshot?.attendance_breakdown ?? payroll.attendance_breakdown ?? [],
    includeStatutoryRows: payroll.calculation_version === 'philippine-payroll-v1',
  });
  const finalizedFingerprint = payroll.finalized_attendance_fingerprint || hashPayrollAttendanceFingerprint(finalizedPayload);
  const current = await buildLiveAttendance(connection, payroll, today);
  const changed = finalizedFingerprint !== current.fingerprint;
  return {
    changed,
    message: changed ? 'Attendance changed after this payroll was finalized.' : 'Attendance still matches the finalized payroll snapshot.',
    finalized_attendance_fingerprint: finalizedFingerprint,
    current_attendance_fingerprint: current.fingerprint,
    checked_through: current.attendanceThrough,
    differences: changed ? compareAttendanceFingerprints({ finalizedPayload, currentPayload: current.payload }) : [],
    finalized: finalizedPayload.summary,
    current: current.payload.summary,
  };
};







