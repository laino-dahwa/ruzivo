# Changing academic year

Moving a school from one academic year to the next (for example 2026 to 2027). Every per-year record (enrolments, fee decisions, charges and payments) already carries its `academic_year_id`, so starting a new year only adds rows. Nothing from the old year is changed or moved.

## Choosing the working year

In School Setup, choose a default academic year for the school. Automatic follows today's date. An explicit choice stays in place through rollover until an administrator changes it. The header selector temporarily switches the year across pages until a reload or sign-out. Changing years resets open forms, so save edits first.

Payments, balances and annual reports follow the year credited, including arrears. Expenses follow their dates and payroll follows its month. New documents remember the selected year. Older documents appear under their issue date. Explicit date and all-time report filters remain available.

## For the school

1. **Check the promotion order (mid-December).** Go to School Setup, then *New academic year*. Learners move up one class in this order, which starts as the order the classes were entered (ECD A → ECD B → Grade 1 …). Use the arrows to fix it. Learners in the last class are marked completed.
2. **Start the new year (31 December or the first school day).** Click *Start new academic year*. The new year's name and dates are filled in for you (2027, 1 Jan to 31 Dec). Each class card promotes the whole class by default. Change any learner to *Keep in class* (repeating) or *Completed / left*. Review, then confirm.
3. **From 1 January** in Automatic mode the app treats 2027 as the current year, because it covers today's date. Payments default to 2027. Once a learner is enrolled in 2027, you can select 2027 in Record Payment even before January. The payment is credit until the year and fee period start. To pay off 2026 arrears, choose **2026** in the *Academic year* box on the payment form.

You can run the wizard again safely, for example to add a learner you forgot or to correct one. A learner who already has payments or accepted fees in the new year isn't moved. The wizard lists them, and their class is changed on the Learners page instead.

## Rules the app enforces

| Rule | Where |
| --- | --- |
| A payment uses the learner's enrolment *in the year it is credited to*, whatever the client sends. A learner who isn't enrolled in that year is refused. | `repositories/payment/create/createNewPayment.ts` (`resolveEnrolments`) |
| A month that hasn't started is never owed. Paying ahead is allowed and shows as **Paid ahead** (credit). The rest becomes owed when the month begins. | `lib/periods/periodStart.ts`, used by Balances, the Owing report, the report summary and expected fees |
| Optional fees taken up in one year don't carry into the next. | `repositories/expected-fees/pendingFeesQuery.ts` |
| Expenses can't be dated in the future. Payroll can't run for a month that hasn't started, and the current month's payroll is dated today. | `lib/validation/entities.ts`, `repositories/payroll/payrollRuns.ts` |
| Each rollover writes one audit entry (`academic_year.rollover`) and records `enrolments.outcome` (PROMOTED, REPEATED or COMPLETED) on the old year's enrolment. | `repositories/school/rollover/rollOverAcademicYear.ts` |

## Deploying

For v0.6.0, apply D1 migrations through `0005_advance_payments.sql` and deploy the Worker accepting `017_academic_year_selection` before releasing the desktop app. The default year and document year fields remain local to the school database.

Migration `016_academic_year_rollover` adds `class_categories.sort_order` and `enrolments.outcome`. Apply `cloud/d1/migrations/0004_academic_year_rollover.sql` and deploy the Worker **before** desktops upgrade. Until then the Worker refuses the new columns (409), and desktops queue their changes and retry.

## Tests

`__tests__/academic-year-rollover.test.ts`. On Windows, run vitest from a shell whose working directory starts with an upper-case drive letter (`C:\…`). With `c:\…`, vitest loads twice and every suite fails with "Vitest failed to find the runner".
