const round = (value, decimals = 2) => {
  const factor = 10 ** decimals;
  return Math.round((Number(value || 0) + Number.EPSILON) * factor) / factor;
};

const nullableRate = (value) => value === null || value === undefined || value === '' ? null : Number(value);
const roundedRatio = (numerator, denominator) => Number((numerator + BigInt(Math.floor(denominator / 2))) / BigInt(denominator));
const moneyCents = value => {
  const [integer, cents] = Number(value || 0).toFixed(2).split('.');
  return BigInt(integer) * 100n + BigInt(cents);
};
const paidMinutesAtMultiplier = (minutes, hourlyRate, multiplier) => {
  if (!minutes || multiplier == null) return 0;
  const scale = Math.round(Number(multiplier) * 10_000);
  return roundedRatio(moneyCents(hourlyRate) * BigInt(minutes) * BigInt(scale), 60 * 10_000);
};

// D&C Prime's signed salary sample: 52 weeks × 5 workdays and 8 paid hours.
export const PAYROLL_ANNUAL_WORKDAYS = 52 * 5;
export const PAYROLL_PAID_WORK_MINUTES = 8 * 60;

export const calculatePayrollRates = ({ monthlyBasicSalary, regularWorkingMinutes, ratePolicy = null }) => {
  const monthly = Number(monthlyBasicSalary || 0);
  const regularMinutes = Number(regularWorkingMinutes || 0);
  if (!Number.isFinite(monthly) || monthly < 0) {
    throw Object.assign(new Error('Monthly Basic Salary must be a non-negative amount.'), { statusCode: 400, code: 'INVALID_MONTHLY_BASIC' });
  }
  if (!Number.isFinite(regularMinutes) || regularMinutes <= 0) {
    throw Object.assign(new Error('Attendance Settings must define Regular Working Minutes greater than zero.'), { statusCode: 409, code: 'INVALID_REGULAR_WORKING_MINUTES' });
  }

  const halfMonthBasic = round(monthly / 2, 2);
  const dailyRate = round((monthly * 12) / (ratePolicy?.annualWorkdays ?? PAYROLL_ANNUAL_WORKDAYS), 6);
  // Legacy drafts retain the signed sample until the company rate policy is approved.
  const regularHoursPerDay = (ratePolicy?.ordinaryMinutes ?? PAYROLL_PAID_WORK_MINUTES) / 60;
  // The signed payroll sample rounds the hourly rate to 2 decimal places before
  // computing the late/absence deduction (86.54 × 1,830 / 60 = 2,639.47).
  const hourlyRate = round(dailyRate / regularHoursPerDay, 2);
  const minuteRate = round(hourlyRate / 60, 6);

  return { halfMonthBasic, dailyRate, hourlyRate, minuteRate, regularHoursPerDay };
};

export const calculateAttendanceDeduction = ({ tardinessAbsenceMinutes, hourlyRate }) =>
  paidMinutesAtMultiplier(Number(tardinessAbsenceMinutes || 0), hourlyRate, 1) / 100;

// Attendance Bonus rules are company-controlled. Unconfigured rules never pay silently.
export const evaluateAttendanceBonus = ({ rule = 'not_configured', amount = 0, attendance = {}, rows = [], attendanceThrough, periodEnd } = {}) => {
  const configured = Math.max(0, Number(amount || 0));
  if (!configured) return { eligible: false, note: 'No attendance bonus configured for this employee.' };
  if (rule === 'disabled') return { eligible: false, note: 'Attendance bonus is disabled by company policy.' };
  if (rule !== 'perfect_attendance_per_period') return { eligible: false, note: 'Attendance bonus has no approved rule; it is not included.' };
  if (!periodEnd || !attendanceThrough || attendanceThrough < periodEnd) return { eligible: false, note: 'Attendance bonus waits until the pay period is complete.' };
  if (Number(attendance.scheduledDays || 0) < 1) return { eligible: false, note: 'No scheduled working days in the period.' };
  if (!rows.some((r) => Boolean(r.timeIn || r.time_in) && Boolean(r.timeOut || r.time_out))) return { eligible: false, note: 'No completed Attendance entries were recorded for this pay period.' };
  if (rows.some((r) => Boolean(r.timeIn || r.time_in) && !Boolean(r.timeOut || r.time_out))) return { eligible: false, note: 'Some Attendance entries have no Time Out.' };
  if (Number(attendance.tardinessAbsenceMinutes || 0) > 0) return { eligible: false, note: 'Attendance bonus not earned: late or absent time was recorded.' };
  return { eligible: true, note: 'Full bonus earned for a completed pay period with no late or absent time.' };
};

export const resolvePayrollAllowances = ({ periodType, riceAllowance, transportationAllowance, attendanceBonusAmount = 0, attendanceBonusEligible = false }) => ({
  riceAllowance: periodType === 'second_half' ? round(riceAllowance, 2) : 0,
  transportationAllowance: periodType === 'second_half' ? round(transportationAllowance, 2) : 0,
  attendanceBonus: attendanceBonusEligible ? round(attendanceBonusAmount, 2) : 0,
});

export const calculateConfiguredPayrollEarnings = ({
  hourlyRate,
  overtimeMinutes = 0,
  restDayOvertimeMinutes = 0,
  regularHolidayMinutes = 0,
  specialHolidayMinutes = 0,
  nightDifferentialMinutes = 0,
  payrollSettings = {},
  holidayClassification = null,
  restDayHolidayRates = {},
  restDayBeyondOrdinaryMinutes = 0,
  restDayOvertimeRate = null,
}) => {
  const regularOtMultiplier = nullableRate(payrollSettings.regular_ot_multiplier);
  const restDayOtMultiplier = nullableRate(payrollSettings.rest_day_ot_multiplier);
  const regularHolidayMultiplier = nullableRate(payrollSettings.regular_holiday_multiplier);
  const specialHolidayMultiplier = nullableRate(payrollSettings.special_holiday_multiplier);
  const nightDifferentialPercentage = nullableRate(payrollSettings.night_differential_percentage);
  const holidayCents = (type, minutes, standardMultiplier) => {
    const overtime = holidayClassification?.[`${type}HolidayOvertimeMinutes`] || 0;
    const rest = holidayClassification?.[`${type}HolidayRestMinutes`] || 0;
    const restOvertime = holidayClassification?.[`${type}HolidayRestOvertimeMinutes`] || 0;
    return paidMinutesAtMultiplier(Math.max(0, minutes - overtime - rest - restOvertime), hourlyRate, standardMultiplier)
      + paidMinutesAtMultiplier(overtime, hourlyRate, nullableRate(payrollSettings[`${type}_holiday_ot_multiplier`]))
      + paidMinutesAtMultiplier(rest, hourlyRate, restDayHolidayRates[type])
      + paidMinutesAtMultiplier(restOvertime, hourlyRate, restDayHolidayRates[`${type}_overtime`]);
  };

  return {
    overtimePay: paidMinutesAtMultiplier(overtimeMinutes, hourlyRate, regularOtMultiplier) / 100,
    restDayOvertimePay: (
      paidMinutesAtMultiplier(Math.max(0, restDayOvertimeMinutes - restDayBeyondOrdinaryMinutes), hourlyRate, restDayOtMultiplier)
      + paidMinutesAtMultiplier(restDayBeyondOrdinaryMinutes, hourlyRate, restDayOvertimeRate)
    ) / 100,
    regularHolidayPay: holidayCents('regular', regularHolidayMinutes, regularHolidayMultiplier) / 100,
    specialHolidayPay: holidayCents('special', specialHolidayMinutes, specialHolidayMultiplier) / 100,
    nightDifferentialPay: paidMinutesAtMultiplier(nightDifferentialMinutes, hourlyRate, nightDifferentialPercentage === null ? null : nightDifferentialPercentage / 100) / 100,
  };
};

export const calculateDraftPayrollMoney = ({
  monthlyBasicSalary,
  regularWorkingMinutes,
  tardinessAbsenceMinutes,
  periodType,
  riceAllowance,
  transportationAllowance,
  attendanceBonusAmount = 0,
  attendanceBonusEligible = false,
  overtimeMinutes = 0,
  restDayOvertimeMinutes = 0,
  regularHolidayMinutes = 0,
  specialHolidayMinutes = 0,
  nightDifferentialMinutes = 0,
  payrollSettings = {},
  prorationFraction = 1,
  ratePolicy = null,
  holidayClassification = null,
  restDayBeyondOrdinaryMinutes = 0,
}) => {
  const rates = calculatePayrollRates({ monthlyBasicSalary, regularWorkingMinutes, ratePolicy });
  if (!Number.isFinite(prorationFraction) || prorationFraction < 0 || prorationFraction > 1) {
    throw Object.assign(new Error('Invalid new-hire proration fraction.'), { code: 'INVALID_PRORATION_FRACTION', statusCode: 409 });
  }
  const halfMonthBasic = round(rates.halfMonthBasic * prorationFraction, 2);
  const attendanceDeduction = calculateAttendanceDeduction({
    tardinessAbsenceMinutes,
    hourlyRate: rates.hourlyRate,
  });
  const allowances = resolvePayrollAllowances({ periodType, riceAllowance, transportationAllowance, attendanceBonusAmount, attendanceBonusEligible });
  const proratedAllowances = {
    riceAllowance: round(allowances.riceAllowance * prorationFraction, 2),
    transportationAllowance: round(allowances.transportationAllowance * prorationFraction, 2),
    attendanceBonus: round(allowances.attendanceBonus * prorationFraction, 2),
  };
  const configuredEarnings = calculateConfiguredPayrollEarnings({
    hourlyRate: rates.hourlyRate,
    overtimeMinutes,
    restDayOvertimeMinutes,
    regularHolidayMinutes,
    specialHolidayMinutes,
    nightDifferentialMinutes,
    payrollSettings,
    holidayClassification,
    restDayHolidayRates: ratePolicy?.restDayHolidayRates,
    restDayBeyondOrdinaryMinutes,
    restDayOvertimeRate: ratePolicy?.restDayOvertimeRate,
  });
  const manualAdditionsTotal = 0;
  const manualDeductionsTotal = 0;

  const netFundRelease = round(
    halfMonthBasic
      - attendanceDeduction
      + configuredEarnings.overtimePay
      + configuredEarnings.restDayOvertimePay
      + configuredEarnings.regularHolidayPay
      + configuredEarnings.specialHolidayPay
      + configuredEarnings.nightDifferentialPay
      + proratedAllowances.riceAllowance
      + proratedAllowances.transportationAllowance
      + proratedAllowances.attendanceBonus
      + manualAdditionsTotal
      - manualDeductionsTotal,
    2
  );

  return {
    ...rates,
    halfMonthBasic,
    prorationFraction,
    attendanceDeduction,
    ...proratedAllowances,
    ...configuredEarnings,
    manualAdditionsTotal,
    manualDeductionsTotal,
    netFundRelease,
  };
};







