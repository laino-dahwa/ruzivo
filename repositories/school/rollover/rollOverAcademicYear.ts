import { query, transaction } from "../../../lib/db";
import { logAuditWithin } from "../../audit/writeAuditLog";
import {
  addYears,
  defaultAction,
  nextClassMap,
  nextYearName,
  orderClasses,
  OUTCOME_FOR_ACTION,
  RolloverInputError,
  targetClassFor,
  type EnrolmentOutcome,
  type OrderedClass,
  type RolloverRequest,
} from "../../../lib/rollover/rules";
import type {
  RolloverPreview,
  RolloverPreviewLearner,
  RolloverResult,
  RolloverYear,
} from "../../../types/rollover";

/**
 * Moving a school into its next academic year.
 *
 * Every learner enrolled in the year being closed gets one decision: promote
 * to the next class (by class_categories.sort_order), keep in the same class,
 * or mark completed (no enrolment in the new year). The new year's
 * enrolments are ordinary enrolment rows, so fees, payments and balances for
 * the new year attach to them exactly as they did for the old one, and the
 * old year's charges, decisions and arrears are untouched.
 *
 * Re-running is safe and is how mistakes are corrected: a learner who already
 * has a new-year enrolment is moved to the newly chosen class (or their
 * new-year enrolment removed, for COMPLETE) — but only while nothing in the
 * new year depends on it yet: no payment and no accepted or skipped fee.
 * After that, the learner is reported as unchanged and their class is
 * changed from the Learners page like any other edit.
 */

const YEAR_COLUMNS = `academic_year_id::int AS academic_year_id, academic_year_name,
  start_date::text AS start_date, end_date::text AS end_date`;

type Run = (text: string, values: unknown[]) => Promise<{ rows: OrderedClass[] }>;

async function readClasses(run: Run, school_id: string): Promise<OrderedClass[]> {
  const result = await run(
    `SELECT class_category_id::int AS class_category_id, trim(class_name) AS class_name, sort_order
     FROM class_categories WHERE school_id = $1
     ORDER BY sort_order, class_category_id`,
    [school_id],
  );
  return result.rows;
}

/**
 * What the wizard shows: the learners of the year being closed, class by
 * class in promotion order, with the action each would get by default.
 *
 * `source_academic_year_id` null picks the most recent year (by start date)
 * that has learners enrolled.
 */
export async function getRolloverPreview(
  school_id: string,
  source_academic_year_id: number | null,
): Promise<RolloverPreview> {
  const yearsResult = await query(
    `SELECT ${YEAR_COLUMNS} FROM academic_years WHERE school_id = $1 ORDER BY start_date`,
    [school_id],
  );
  const years: RolloverYear[] = yearsResult.rows;

  let source: RolloverYear | null = null;
  if (source_academic_year_id !== null) {
    source = years.find((y) => y.academic_year_id === source_academic_year_id) ?? null;
  } else {
    const latest = await query(
      `SELECT ay.academic_year_id::int AS academic_year_id
       FROM academic_years ay
       WHERE ay.school_id = $1
         AND EXISTS (SELECT 1 FROM enrolments e JOIN learners l ON l.learner_id = e.learner_id
                     WHERE e.academic_year_id = ay.academic_year_id AND l.deleted_at IS NULL)
       ORDER BY ay.start_date DESC
       LIMIT 1`,
      [school_id],
    );
    const id = latest.rows[0]?.academic_year_id as number | undefined;
    source = years.find((y) => y.academic_year_id === id) ?? years[years.length - 1] ?? null;
  }

  if (!source) {
    return { years, source: null, target: null, classes: [] };
  }

  const suggestedName = nextYearName(source.academic_year_name);
  const existingTarget = years.find(
    (y) => y.academic_year_name.trim() === suggestedName && y.academic_year_id !== source.academic_year_id,
  );
  const target = existingTarget
    ? { ...existingTarget }
    : {
        academic_year_id: null,
        academic_year_name: suggestedName,
        start_date: addYears(source.start_date, 1),
        end_date: addYears(source.end_date, 1),
      };

  const classes = await readClasses(query, school_id);
  const next = nextClassMap(classes);
  const byId = new Map(classes.map((c) => [c.class_category_id, c]));

  const learners = await query(
    `
    SELECT l.learner_id, l.first_name, l.last_name,
           e.enrolment_id::int AS enrolment_id,
           e.class_category_id::int AS class_category_id,
           e.outcome,
           te.class_category_id::int AS target_class_category_id,
           (te.enrolment_id IS NOT NULL AND (
              EXISTS (SELECT 1 FROM charges c WHERE c.enrolment_id = te.enrolment_id)
              OR EXISTS (SELECT 1 FROM fee_decisions fd
                         WHERE fd.learner_id = l.learner_id AND fd.academic_year_id = te.academic_year_id)
           )) AS target_locked
    FROM enrolments e
    JOIN learners l ON l.learner_id = e.learner_id
    LEFT JOIN enrolments te ON te.learner_id = e.learner_id AND te.academic_year_id = $3::bigint
    WHERE l.school_id = $1
      AND l.deleted_at IS NULL
      AND e.academic_year_id = $2
    ORDER BY l.last_name, l.first_name, l.learner_id
    `,
    [school_id, source.academic_year_id, target.academic_year_id],
  );

  const grouped = new Map<number, RolloverPreviewLearner[]>();
  for (const row of learners.rows) {
    const list = grouped.get(row.class_category_id) ?? [];
    list.push({
      learner_id: row.learner_id,
      first_name: row.first_name,
      last_name: row.last_name,
      enrolment_id: row.enrolment_id,
      outcome: row.outcome ?? null,
      target_class_category_id: row.target_class_category_id ?? null,
      target_locked: Boolean(row.target_locked),
      default_action: defaultAction(next.get(row.class_category_id) ?? null),
    });
    grouped.set(row.class_category_id, list);
  }

  return {
    years,
    source,
    target,
    classes: orderClasses(classes)
      .filter((c) => grouped.has(c.class_category_id))
      .map((c) => {
        const nextId = next.get(c.class_category_id) ?? null;
        return {
          class_category_id: c.class_category_id,
          class_name: c.class_name,
          sort_order: c.sort_order,
          next_class_category_id: nextId,
          next_class_name: nextId === null ? null : byId.get(nextId)?.class_name ?? null,
          learners: grouped.get(c.class_category_id) ?? [],
        };
      }),
  };
}

type Actor = { employee_id: number; label: string };

export async function rollOverAcademicYear(
  school_id: string,
  request: RolloverRequest,
  actor: Actor,
): Promise<RolloverResult> {
  return transaction(async (client) => {
    // One rollover per school at a time; a double-clicked Confirm waits for
    // the first and then finds everything already done.
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('ruzivo:rollover:' || $1, 0))`, [school_id]);

    const sourceResult = await client.query(
      `SELECT ${YEAR_COLUMNS} FROM academic_years WHERE school_id = $1 AND academic_year_id = $2`,
      [school_id, request.source_academic_year_id],
    );
    const source: RolloverYear | undefined = sourceResult.rows[0];
    if (!source) throw new RolloverInputError("The academic year being closed does not belong to this school.");

    const { target: wanted } = request;
    if (wanted.start_date <= source.start_date) {
      throw new RolloverInputError(`The new year must start after ${source.academic_year_name} starts.`);
    }

    // Reuse a year that already exists under this name (created by hand, or
    // by an earlier run), otherwise create it.
    const existing = await client.query(
      `SELECT ${YEAR_COLUMNS} FROM academic_years WHERE school_id = $1 AND trim(academic_year_name) = $2`,
      [school_id, wanted.academic_year_name],
    );
    let target: RolloverYear | undefined = existing.rows[0];
    let created_year = false;
    if (target) {
      if (target.academic_year_id === source.academic_year_id) {
        throw new RolloverInputError("The new year must be different from the year being closed.");
      }
    } else {
      const inserted = await client.query(
        `INSERT INTO academic_years (school_id, academic_year_name, start_date, end_date)
         VALUES ($1, $2, $3, $4)
         RETURNING ${YEAR_COLUMNS}`,
        [school_id, wanted.academic_year_name, wanted.start_date, wanted.end_date],
      );
      target = inserted.rows[0] as RolloverYear;
      created_year = true;
    }

    const next = nextClassMap(await readClasses((text, values) => client.query(text, values), school_id));

    const learnerIds = request.decisions.map((d) => d.learner_id);
    const enrolled = await client.query(
      `
      SELECT l.learner_id, trim(l.first_name || ' ' || l.last_name) AS name,
             e.enrolment_id::int AS enrolment_id,
             e.class_category_id::int AS class_category_id,
             te.enrolment_id::int AS target_enrolment_id,
             te.class_category_id::int AS target_class_category_id,
             (te.enrolment_id IS NOT NULL AND (
                EXISTS (SELECT 1 FROM charges c WHERE c.enrolment_id = te.enrolment_id)
                OR EXISTS (SELECT 1 FROM fee_decisions fd
                           WHERE fd.learner_id = l.learner_id AND fd.academic_year_id = te.academic_year_id)
             )) AS target_locked
      FROM enrolments e
      JOIN learners l ON l.learner_id = e.learner_id
      LEFT JOIN enrolments te ON te.learner_id = e.learner_id AND te.academic_year_id = $3
      WHERE l.school_id = $1
        AND l.deleted_at IS NULL
        AND e.academic_year_id = $2
        AND e.learner_id = ANY($4::text[])
      `,
      [school_id, source.academic_year_id, target.academic_year_id, learnerIds],
    );
    const rows = new Map(enrolled.rows.map((r) => [r.learner_id as string, r]));
    const missing = learnerIds.filter((id) => !rows.has(id));
    if (missing.length > 0) {
      throw new RolloverInputError(
        `Not enrolled in ${source.academic_year_name}: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? "…" : ""}.`,
      );
    }

    const toInsert: { learner_id: string; class_category_id: number }[] = [];
    const toMove: { enrolment_id: number; class_category_id: number }[] = [];
    const toRemove: number[] = [];
    const outcomes: { enrolment_id: number; outcome: EnrolmentOutcome }[] = [];
    const unchanged: RolloverResult["unchanged"] = [];
    const counts = { promoted: 0, repeated: 0, completed: 0, corrected: 0 };

    for (const decision of request.decisions) {
      const row = rows.get(decision.learner_id)!;
      const targetClass = targetClassFor(decision.action, row.class_category_id, next);
      const current: number | null = row.target_enrolment_id === null ? null : row.target_class_category_id;

      if (current !== targetClass) {
        if (row.target_enrolment_id !== null && row.target_locked) {
          unchanged.push({
            learner_id: row.learner_id,
            name: row.name,
            reason: `Already has payments or fees in ${target.academic_year_name}; change their class on the Learners page.`,
          });
          continue;
        }
        if (row.target_enrolment_id === null) {
          toInsert.push({ learner_id: row.learner_id, class_category_id: targetClass! });
        } else if (targetClass === null) {
          toRemove.push(row.target_enrolment_id);
          counts.corrected += 1;
        } else {
          toMove.push({ enrolment_id: row.target_enrolment_id, class_category_id: targetClass });
          counts.corrected += 1;
        }
      }

      outcomes.push({ enrolment_id: row.enrolment_id, outcome: OUTCOME_FOR_ACTION[decision.action] });
      if (decision.action === "PROMOTE") counts.promoted += 1;
      else if (decision.action === "REPEAT") counts.repeated += 1;
      else counts.completed += 1;
    }

    if (toInsert.length > 0) {
      await client.query(
        `INSERT INTO enrolments (learner_id, class_category_id, academic_year_id)
         SELECT k.learner_id, k.class_category_id, $3
         FROM unnest($1::text[], $2::bigint[]) AS k(learner_id, class_category_id)
         ON CONFLICT (learner_id, academic_year_id) DO NOTHING`,
        [toInsert.map((r) => r.learner_id), toInsert.map((r) => r.class_category_id), target.academic_year_id],
      );
    }
    if (toMove.length > 0) {
      await client.query(
        `UPDATE enrolments e SET class_category_id = k.class_category_id
         FROM unnest($1::bigint[], $2::bigint[]) AS k(enrolment_id, class_category_id)
         WHERE e.enrolment_id = k.enrolment_id`,
        [toMove.map((r) => r.enrolment_id), toMove.map((r) => r.class_category_id)],
      );
    }
    if (toRemove.length > 0) {
      await client.query(`DELETE FROM enrolments WHERE enrolment_id = ANY($1::bigint[])`, [toRemove]);
    }
    if (outcomes.length > 0) {
      await client.query(
        `UPDATE enrolments e SET outcome = k.outcome
         FROM unnest($1::bigint[], $2::text[]) AS k(enrolment_id, outcome)
         WHERE e.enrolment_id = k.enrolment_id AND e.outcome IS DISTINCT FROM k.outcome`,
        [outcomes.map((o) => o.enrolment_id), outcomes.map((o) => o.outcome)],
      );
    }

    await logAuditWithin(client, {
      employee_id: actor.employee_id,
      actor_label: actor.label,
      school_id,
      action: "academic_year.rollover",
      entity_type: "academic_year",
      entity_id: String(target.academic_year_id),
      summary:
        `Moved learners from ${source.academic_year_name} to ${target.academic_year_name}: ` +
        `${counts.promoted} promoted, ${counts.repeated} kept in class, ${counts.completed} completed` +
        (unchanged.length ? `, ${unchanged.length} left unchanged` : ""),
      detail: {
        source_academic_year_id: source.academic_year_id,
        target_academic_year_id: target.academic_year_id,
        created_year,
        decisions: request.decisions,
        unchanged,
      },
    });

    return { academic_year: target, created_year, ...counts, unchanged };
  });
}
