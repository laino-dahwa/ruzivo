-- Academic year rollover (desktop migration 016_academic_year_rollover).
--
-- class_categories.sort_order is the promotion order; enrolments.outcome is
-- what happened to an enrolment when its year was closed (PROMOTED |
-- REPEATED | COMPLETED, NULL until then).
--
-- The balance views follow the desktop's getBalances again:
--  - a month that has not started owes nothing. What was paid toward it is
--    credit ("paid ahead"); an unpaid future month is not listed at all.
--    The rule is lib/periods/periodStart.ts: a month-named period starts on
--    the 1st of that month inside its academic year (a month before the
--    year's starting month falls in the next calendar year); other periods
--    have always started. "Today" is the Worker's UTC date.
--  - once a school has rolled over, a learner has an enrolment per year, so
--    v_learner_balances is one row per learner (their latest class), not one
--    per class they have ever been in.
--
-- Apply this and deploy BEFORE desktop computers upgrade to the version with
-- migration 016: until then the Worker refuses rows carrying these columns
-- (409, "The website needs updating"), and the desktop keeps them queued and
-- retries.

ALTER TABLE class_categories ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE enrolments ADD COLUMN outcome TEXT;

DROP VIEW IF EXISTS v_learner_balances;
DROP VIEW IF EXISTS v_balances;

CREATE VIEW v_balances AS
SELECT
  b.school_id, b.learner_id, b.first_name, b.last_name,
  b.class_category_id, b.class_name,
  b.income_category_id, b.income_name, b.priority,
  b.payment_period_id, b.period_name,
  b.academic_year_id, b.academic_year_name,
  b.expected_cents, b.paid_cents,
  CASE WHEN b.started THEN b.expected_cents - b.paid_cents ELSE 0 END AS balance_cents,
  CASE
    WHEN NOT b.started THEN 'PAID_AHEAD'
    WHEN b.paid_cents <= 0 THEN 'NO_PAYMENT'
    WHEN b.paid_cents < b.expected_cents THEN 'PARTIALLY_PAID'
    ELSE 'FULLY_PAID'
  END AS status
FROM (
  SELECT
    m.*,
    (m.month_number IS NULL OR printf('%04d-%02d-01',
        CAST(substr(m.year_start, 1, 4) AS INTEGER)
          + (m.month_number < CAST(substr(m.year_start, 6, 2) AS INTEGER)),
        m.month_number) <= date('now')) AS started
  FROM (
    SELECT
      fd.school_id, l.learner_id, l.first_name, l.last_name,
      ca.class_category_id, ca.class_name,
      ic.income_category_id, ic.income_name, ic.priority,
      pp.payment_period_id, pp.period_name,
      ay.academic_year_id, ay.academic_year_name, ay.start_date AS year_start,
      CASE lower(trim(pp.period_name))
        WHEN 'january' THEN 1 WHEN 'february' THEN 2 WHEN 'march' THEN 3
        WHEN 'april' THEN 4 WHEN 'may' THEN 5 WHEN 'june' THEN 6
        WHEN 'july' THEN 7 WHEN 'august' THEN 8 WHEN 'september' THEN 9
        WHEN 'october' THEN 10 WHEN 'november' THEN 11 WHEN 'december' THEN 12
      END AS month_number,
      COALESCE(fd.amount_cents, ic.income_limit_cents) AS expected_cents,
      COALESCE((
        SELECT SUM(p.amount_cents)
        FROM charges c
        JOIN payment_allocations pa ON pa.charge_id = c.charge_id
        JOIN payments p ON p.payment_id = pa.payment_id
        WHERE c.learner_id = fd.learner_id
          AND c.income_category_id = fd.income_category_id
          AND c.payment_period_id = fd.payment_period_id
          AND c.academic_year_id = fd.academic_year_id
      ), 0) AS paid_cents
    FROM fee_decisions fd
    JOIN learners l ON l.learner_id = fd.learner_id
    JOIN income_categories ic ON ic.income_category_id = fd.income_category_id
    JOIN payment_periods pp ON pp.payment_period_id = fd.payment_period_id
    JOIN academic_years ay ON ay.academic_year_id = fd.academic_year_id
    LEFT JOIN enrolments e ON e.learner_id = fd.learner_id AND e.academic_year_id = fd.academic_year_id
    LEFT JOIN class_categories ca ON ca.class_category_id = e.class_category_id
    WHERE fd.decision = 'ACCEPTED'
      AND l.deleted_at IS NULL
  ) m
) b
WHERE b.expected_cents IS NOT NULL
  -- Future months only once something has been paid toward them.
  AND (b.started OR b.paid_cents > 0);

-- Each learner's totals across v_balances (the desktop Balances page), one
-- row per learner whatever years they span; class_name is their latest.
CREATE VIEW v_learner_balances AS
SELECT v.school_id, v.learner_id, v.first_name, v.last_name,
       (SELECT ca.class_name
          FROM enrolments e
          JOIN academic_years ay ON ay.academic_year_id = e.academic_year_id
          JOIN class_categories ca ON ca.class_category_id = e.class_category_id
         WHERE e.learner_id = v.learner_id
         ORDER BY ay.start_date DESC
         LIMIT 1) AS class_name,
       SUM(CASE WHEN v.priority = 'MANDATORY' AND v.balance_cents > 0 THEN v.balance_cents ELSE 0 END) AS mandatory_owing_cents,
       SUM(CASE WHEN v.priority <> 'MANDATORY' AND v.balance_cents > 0 THEN v.balance_cents ELSE 0 END) AS optional_owing_cents,
       SUM(CASE WHEN v.balance_cents > 0 THEN v.balance_cents ELSE 0 END) AS total_owing_cents,
       SUM(v.paid_cents) AS paid_cents,
       SUM(v.paid_cents) + SUM(CASE WHEN v.balance_cents > 0 THEN v.balance_cents ELSE 0 END) AS billed_cents
FROM v_balances v
GROUP BY v.school_id, v.learner_id, v.first_name, v.last_name;
