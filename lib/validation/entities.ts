// Per-entity validation for the bulk create endpoints. Deliberately mirrors
// the constraints the database already enforces (amount > 0, required FKs,
// real dates) so a bad record is rejected with a clear, per-record message
// instead of surfacing as a raw constraint violation.

import { isoDate, positiveAmount, positiveId, requiredText, type RecordError } from './bulk';
import { localDateKey } from '../dates';

export function validateLearners(records: Record<string, unknown>[]): RecordError[] {
  const errors: RecordError[] = [];
  records.forEach((record, index) => {
    requiredText(record.school_id, 'school_id', index, errors);
    requiredText(record.first_name, 'first_name', index, errors);
    requiredText(record.last_name, 'last_name', index, errors);
    positiveId(record.gender_id, 'gender_id', index, errors);
    positiveId(record.class_category_id, 'class_category_id', index, errors);
    positiveId(record.academic_year_id, 'academic_year_id', index, errors);
    isoDate(record.date_of_birth, 'date_of_birth', index, errors);
  });
  return errors;
}

/**
 * Validation for the learner edit endpoint. `learner_id` and `enrolment_id`
 * identify the record and are always required; every other field is optional
 * and only checked when supplied, so a partial edit stays valid.
 */
export function validateLearnerUpdates(records: Record<string, unknown>[]): RecordError[] {
  const errors: RecordError[] = [];
  const seen = new Map<string, number>();

  const EDITABLE = [
    'first_name',
    'last_name',
    'gender_id',
    'date_of_birth',
    'class_category_id',
    'academic_year_id',
  ];

  records.forEach((record, index) => {
    requiredText(record.learner_id, 'learner_id', index, errors);
    positiveId(record.enrolment_id, 'enrolment_id', index, errors);

    // UPDATE ... FROM (VALUES ...) matches each target row against the values
    // list, so the same learner twice in one batch has no defined winner.
    if (typeof record.learner_id === 'string') {
      const previous = seen.get(record.learner_id);
      if (previous !== undefined) {
        errors.push({
          index,
          field: 'learner_id',
          message: `Duplicate of learner ${previous + 1} in the same request`,
        });
      } else {
        seen.set(record.learner_id, index);
      }
    }

    if (present(record.first_name)) requiredText(record.first_name, 'first_name', index, errors);
    if (present(record.last_name)) requiredText(record.last_name, 'last_name', index, errors);
    if (present(record.gender_id)) positiveId(record.gender_id, 'gender_id', index, errors);
    if (present(record.class_category_id)) positiveId(record.class_category_id, 'class_category_id', index, errors);
    if (present(record.academic_year_id)) positiveId(record.academic_year_id, 'academic_year_id', index, errors);
    if (present(record.date_of_birth)) isoDate(record.date_of_birth, 'date_of_birth', index, errors);

    // Without at least one editable field the request would report success
    // while changing nothing, which reads as a silently ignored edit.
    if (!EDITABLE.some((field) => present(record[field]))) {
      errors.push({ index, field: 'first_name', message: 'No fields to update' });
    }
  });

  return errors;
}

function present(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

export function validateEmployees(records: Record<string, unknown>[]): RecordError[] {
  const errors: RecordError[] = [];
  records.forEach((record, index) => {
    requiredText(record.school_id, 'school_id', index, errors);
    requiredText(record.first_name, 'first_name', index, errors);
    requiredText(record.last_name, 'last_name', index, errors);
    positiveId(record.role_id, 'role_id', index, errors);
  });
  return errors;
}

/**
 * `today` is 'YYYY-MM-DD' in the school's time. An expense belongs to the
 * period it was incurred in, so it may be dated today or earlier but never in
 * the future — December's expenses are recorded in December, not in April.
 */
export function validateExpenses(records: Record<string, unknown>[], today: string = localDateKey()): RecordError[] {
  const errors: RecordError[] = [];
  records.forEach((record, index) => {
    positiveId(record.expense_category_id, 'expense_category_id', index, errors);
    positiveAmount(record.amount, 'amount', index, errors);
    const before = errors.length;
    isoDate(record.expense_date, 'expense_date', index, errors);
    if (errors.length === before && String(record.expense_date).slice(0, 10) > today) {
      errors.push({ index, field: 'expense_date', message: 'An expense cannot be dated in the future' });
    }
    // description is nullable in the schema, so it is not required here.
  });
  return errors;
}

export function validatePayments(records: Record<string, unknown>[]): RecordError[] {
  const errors: RecordError[] = [];
  records.forEach((record, index) => {
    requiredText(record.learner_id, 'learner_id', index, errors);
    // Optional: the server works the enrolment out from the learner and the
    // academic year (see resolveEnrolments in createNewPayment.ts).
    if (record.enrolment_id !== undefined && record.enrolment_id !== null && record.enrolment_id !== '') {
      positiveId(record.enrolment_id, 'enrolment_id', index, errors);
    }
    positiveId(record.payment_period_id, 'payment_period_id', index, errors);
    positiveId(record.academic_year_id, 'academic_year_id', index, errors);
    positiveId(record.payment_method_id, 'payment_method_id', index, errors);

    const incomeCategories = record.income_categories;
    if (!Array.isArray(incomeCategories) || incomeCategories.length === 0) {
      errors.push({ index, field: 'income_categories', message: 'At least one income category is required' });
      return;
    }

    // A payment can cover several fees for the same learner, so each line is
    // validated separately. With more than one line the message names which
    // line failed; with a single line it stays as-is.
    incomeCategories.forEach((line: unknown, lineIndex: number) => {
      const entry = (line ?? {}) as Record<string, unknown>;
      const lineErrors: RecordError[] = [];
      positiveId(entry.income_category_id, 'income_category_id', index, lineErrors);
      positiveAmount(entry.amount, 'amount', index, lineErrors);

      for (const lineError of lineErrors) {
        errors.push(
          incomeCategories.length > 1
            ? { ...lineError, message: `Payment line ${lineIndex + 1}: ${lineError.message}` }
            : lineError,
        );
      }
    });
  });
  return errors;
}
