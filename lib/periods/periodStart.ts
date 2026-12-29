/**
 * When a payment period starts — the one rule shared by expected fees,
 * Balances, Owing and payments, so "is this month in the future?" is answered
 * the same way everywhere.
 *
 * A month-named period (January, February, ...) starts on the 1st of that
 * month inside its academic year. A year may straddle two calendar years
 * (e.g. September–August): a month before the year's starting month falls in
 * the following calendar year. Periods named anything else (terms, quarters)
 * carry no dates, so they start when the academic year opens.
 *
 * These return SQL fragments; the arguments are SQL expressions, never values.
 */

const MONTHS_ARRAY = `ARRAY['january','february','march','april','may','june','july','august','september','october','november','december']`;

/** 1–12 for a month-named period, NULL otherwise. */
export function periodMonthSql(periodNameExpr: string): string {
  return `array_position(${MONTHS_ARRAY}, lower(trim(${periodNameExpr})))`;
}

/** The DATE a month-numbered period starts in the year beginning on `yearStartExpr`; NULL when `monthExpr` is NULL. */
export function periodStartSql(monthExpr: string, yearStartExpr: string): string {
  return `
    CASE WHEN ${monthExpr} IS NULL THEN NULL ELSE make_date(
      EXTRACT(YEAR FROM ${yearStartExpr})::int
        + CASE WHEN ${monthExpr} < EXTRACT(MONTH FROM ${yearStartExpr})::int THEN 1 ELSE 0 END,
      ${monthExpr},
      1
    ) END`;
}

/** TRUE when the period has started on or before `todayExpr` (never before the year opens). */
export function periodStartedSql(monthExpr: string, yearStartExpr: string, todayExpr: string): string {
  return `(${yearStartExpr} <= ${todayExpr}::date AND (${monthExpr} IS NULL OR ${periodStartSql(monthExpr, yearStartExpr)} <= ${todayExpr}::date))`;
}

/**
 * For queries that already join a payment period (`ppAlias`) and an academic
 * year (`ayAlias`): TRUE when that period has started by `todayExpr`. Owing
 * and Balances use it so a month that has not begun is never owed — even
 * when it was accepted early by someone paying ahead.
 */
export function periodRowStartedSql(ppAlias: string, ayAlias: string, todayExpr: string): string {
  return periodStartedSql(periodMonthSql(`${ppAlias}.period_name`), `${ayAlias}.start_date`, todayExpr);
}

/** Today in the school's reporting timezone, for queries that bind the timezone name as `tzParam`. */
export function todayInTimezoneSql(tzParam: string): string {
  return `(now() AT TIME ZONE ${tzParam})::date`;
}

const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

/**
 * The same rule in TypeScript, for the browser (labelling a month as "paid
 * ahead") and for tests. Returns 'YYYY-MM-DD', or null for a period that is
 * not a month.
 */
export function periodStartDate(periodName: string, academicYearStart: string): string | null {
  const month = MONTHS.indexOf(periodName.trim().toLowerCase()) + 1;
  if (month === 0) return null;
  const startYear = Number(academicYearStart.slice(0, 4));
  const startMonth = Number(academicYearStart.slice(5, 7));
  if (!Number.isFinite(startYear) || !Number.isFinite(startMonth)) return null;
  const year = startYear + (month < startMonth ? 1 : 0);
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

/** True when the period has started on or before `today` ('YYYY-MM-DD'). */
export function periodHasStarted(periodName: string, academicYearStart: string, today: string): boolean {
  const start = periodStartDate(periodName, academicYearStart);
  return academicYearStart <= today && (start === null || start <= today);
}
