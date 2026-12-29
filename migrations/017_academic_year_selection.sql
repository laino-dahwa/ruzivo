-- Up Migration
ALTER TABLE academic_years ADD COLUMN is_default boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX one_default_year_per_school ON academic_years(school_id) WHERE is_default;
ALTER TABLE documents ADD COLUMN academic_year_id bigint REFERENCES academic_years(academic_year_id) ON DELETE SET NULL;

-- Down Migration
ALTER TABLE documents DROP COLUMN academic_year_id;
ALTER TABLE academic_years DROP COLUMN is_default;
