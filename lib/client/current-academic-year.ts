import type { AcademicYear } from '../../types/reference-data';

/**
 * The school default, or the academic year covering today when automatic.
 *
 * Reference data arrives in insertion order, so `academicYears[0]` is the
 * oldest year a school ever created — reaching for it silently attributed
 * payments, and dated period reports, to a year that closed long ago.
 *
 * Falls back to a record simply named for the current year (a year whose
 * end_date has passed still has to accept payments), then to the first record
 * so a school that has not dated its years behaves as it always did.
 */
export function currentAcademicYear(years: AcademicYear[] | undefined): AcademicYear | undefined {
  if (!years?.length) return undefined;

  const selected = years.find(year => year.is_default);
  if (selected) return selected;
  const today = new Date();
  const date = [today.getFullYear(), String(today.getMonth()+1).padStart(2,'0'), String(today.getDate()).padStart(2,'0')].join('-');
  const covering = years.find((year) => {
    return year.start_date.slice(0,10) <= date && date <= year.end_date.slice(0,10);
  });
  const named = years.find((year) => String(year.academic_year_name ?? '').trim() === String(today.getFullYear()));

  return covering ?? named ?? years[0];
}
