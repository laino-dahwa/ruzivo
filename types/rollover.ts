import type { EnrolmentOutcome, RolloverAction, RolloverRequest } from '../lib/rollover/rules';

export type { EnrolmentOutcome, RolloverAction, RolloverRequest };

export type RolloverYear = {
  academic_year_id: number;
  academic_year_name: string;
  start_date: string;
  end_date: string;
};

export type RolloverPreviewLearner = {
  learner_id: string;
  first_name: string;
  last_name: string;
  enrolment_id: number;
  /** What the last rollover recorded on the old enrolment, if one has run. */
  outcome: EnrolmentOutcome | null;
  /** Class in the target year, when already enrolled there. */
  target_class_category_id: number | null;
  /** True when the target-year enrolment already has payments or fee decisions, so the rollover will not move it. */
  target_locked: boolean;
  default_action: RolloverAction;
};

export type RolloverPreviewClass = {
  class_category_id: number;
  class_name: string;
  sort_order: number;
  next_class_category_id: number | null;
  next_class_name: string | null;
  learners: RolloverPreviewLearner[];
};

export type RolloverPreview = {
  years: RolloverYear[];
  source: RolloverYear | null;
  /** The year the wizard proposes: an existing one with the suggested name, or a new one. */
  target: {
    academic_year_id: number | null;
    academic_year_name: string;
    start_date: string;
    end_date: string;
  } | null;
  classes: RolloverPreviewClass[];
};

export type RolloverResult = {
  academic_year: RolloverYear;
  created_year: boolean;
  promoted: number;
  repeated: number;
  completed: number;
  /** Learners already in the new year whose class was corrected by this run. */
  corrected: number;
  /** Learners left as they were, with why. */
  unchanged: { learner_id: string; name: string; reason: string }[];
};
