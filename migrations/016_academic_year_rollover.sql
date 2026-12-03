-- Up Migration
--
-- Academic year rollover (2026 -> 2027 and every year after).
--
-- class_categories.sort_order: the order classes are promoted through
-- (ECD A -> ECD B -> Grade 1 ...). Backfilled from the order the classes were
-- entered, which is what schools already think of as "the order"; School
-- Setup can change it afterwards. The highest class has nowhere to go, so its
-- learners are marked COMPLETED instead of promoted.
--
-- enrolments.outcome: what became of an enrolment when its year was closed,
-- written on the OLD year's enrolment by the rollover. NULL means the year
-- has not been rolled over for that learner yet. The new year's enrolment is
-- an ordinary enrolment row; no new tables are needed, since enrolments,
-- charges and fee_decisions are already per academic year.
--
-- Both tables already have sync_capture triggers (014), so the new columns
-- reach the website once cloud/d1/migrations/0004_academic_year_rollover.sql
-- is applied — apply that BEFORE desktops upgrade.

ALTER TABLE class_categories ADD COLUMN sort_order INTEGER;

UPDATE class_categories cc
SET sort_order = ordered.position
FROM (
    SELECT class_category_id,
           ROW_NUMBER() OVER (PARTITION BY school_id ORDER BY class_category_id) AS position
    FROM class_categories
) ordered
WHERE ordered.class_category_id = cc.class_category_id;

ALTER TABLE class_categories ALTER COLUMN sort_order SET NOT NULL;
ALTER TABLE class_categories ALTER COLUMN sort_order SET DEFAULT 0;

CREATE INDEX idx_class_categories_order ON class_categories (school_id, sort_order, class_category_id);

ALTER TABLE enrolments
    ADD COLUMN outcome VARCHAR(10),
    ADD CONSTRAINT chk_enrolment_outcome
        CHECK (outcome IS NULL OR outcome IN ('PROMOTED', 'REPEATED', 'COMPLETED'));

-- Down Migration

ALTER TABLE enrolments DROP CONSTRAINT IF EXISTS chk_enrolment_outcome;
ALTER TABLE enrolments DROP COLUMN IF EXISTS outcome;
DROP INDEX IF EXISTS idx_class_categories_order;
ALTER TABLE class_categories DROP COLUMN IF EXISTS sort_order;
