/**
 * The rules of moving a school from one academic year to the next, kept free
 * of the database so they can be tested on their own and shared with the
 * wizard in the browser.
 *
 *  - PROMOTE:  enrol in the next class of the promotion order (sort_order).
 *  - REPEAT:   enrol in the same class again ("keep in class").
 *  - COMPLETE: no enrolment in the new year — finished the highest class or
 *              left the school. History and arrears stay where they are.
 */

export type RolloverAction = "PROMOTE" | "REPEAT" | "COMPLETE";
export type EnrolmentOutcome = "PROMOTED" | "REPEATED" | "COMPLETED";

export const ROLLOVER_ACTIONS: readonly RolloverAction[] = ["PROMOTE", "REPEAT", "COMPLETE"];

export const OUTCOME_FOR_ACTION: Record<RolloverAction, EnrolmentOutcome> = {
  PROMOTE: "PROMOTED",
  REPEAT: "REPEATED",
  COMPLETE: "COMPLETED",
};

export type OrderedClass = { class_category_id: number; class_name: string; sort_order: number };

/** Classes in promotion order: sort_order, then the order they were entered. */
export function orderClasses<T extends OrderedClass>(classes: T[]): T[] {
  return [...classes].sort(
    (a, b) => a.sort_order - b.sort_order || a.class_category_id - b.class_category_id,
  );
}

/** class_category_id -> the class a promoted learner moves into, or null for the highest class. */
export function nextClassMap(classes: OrderedClass[]): Map<number, number | null> {
  const ordered = orderClasses(classes);
  return new Map(
    ordered.map((c, index) => [c.class_category_id, ordered[index + 1]?.class_category_id ?? null]),
  );
}

/** What the wizard proposes before anyone changes anything: promote, unless there is nowhere to go. */
export function defaultAction(nextClassId: number | null): RolloverAction {
  return nextClassId === null ? "COMPLETE" : "PROMOTE";
}

/**
 * The class a learner is enrolled in for the new year, or null for no
 * enrolment. Throws when asked to promote out of the highest class, which the
 * wizard never offers — it means the class order changed under the request.
 */
export function targetClassFor(
  action: RolloverAction,
  currentClassId: number,
  next: Map<number, number | null>,
): number | null {
  if (action === "COMPLETE") return null;
  if (action === "REPEAT") return currentClassId;
  const target = next.get(currentClassId);
  if (target === undefined || target === null) {
    throw new RolloverInputError("A learner in the highest class cannot be promoted; mark them completed or keep them in class.");
  }
  return target;
}

/**
 * The year after `name`: "2026" -> "2027", "2026/2027" -> "2027/2028".
 * Anything else is returned unchanged for the admin to edit.
 */
export function nextYearName(name: string): string {
  const trimmed = name.trim();
  if (/^\d{4}$/.test(trimmed)) return String(Number(trimmed) + 1);
  const span = trimmed.match(/^(\d{4})(\s*[/-]\s*)(\d{2}|\d{4})$/);
  if (span) {
    const second = Number(span[3]) + 1;
    const secondText = span[3].length === 2 ? String(second % 100).padStart(2, "0") : String(second);
    return `${Number(span[1]) + 1}${span[2]}${secondText}`;
  }
  return trimmed;
}

/** Shifts a 'YYYY-MM-DD' date by whole years (29 Feb becomes 28 Feb). */
export function addYears(date: string, years: number): string {
  const year = Number(date.slice(0, 4)) + years;
  const month = date.slice(5, 7);
  let day = date.slice(8, 10);
  if (month === "02" && day === "29") {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    if (!leap) day = "28";
  }
  return `${year}-${month}-${day}`;
}

export class RolloverInputError extends Error {}

export type RolloverRequest = {
  source_academic_year_id: number;
  target: { academic_year_name: string; start_date: string; end_date: string };
  decisions: { learner_id: string; action: RolloverAction }[];
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Validates the wizard's POST body. */
export function parseRolloverRequest(body: unknown): { ok: true; request: RolloverRequest } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Request body must be an object." };
  const raw = body as Record<string, unknown>;

  const source = Number(raw.source_academic_year_id);
  if (!Number.isInteger(source) || source <= 0) return { ok: false, error: "Choose the academic year being closed." };

  const target = raw.target as Record<string, unknown> | undefined;
  const name = typeof target?.academic_year_name === "string" ? target.academic_year_name.trim() : "";
  const start = typeof target?.start_date === "string" ? target.start_date : "";
  const end = typeof target?.end_date === "string" ? target.end_date : "";
  if (!name) return { ok: false, error: "Name the new academic year." };
  if (name.length > 20) return { ok: false, error: "The academic year name must be 20 characters or fewer." };
  if (!DATE.test(start) || !DATE.test(end)) return { ok: false, error: "The new year needs a start and an end date." };
  if (end <= start) return { ok: false, error: "The new year must end after it starts." };

  if (!Array.isArray(raw.decisions) || raw.decisions.length === 0) {
    return { ok: false, error: "There are no learners to move into the new year." };
  }
  const seen = new Set<string>();
  const decisions: RolloverRequest["decisions"] = [];
  for (const item of raw.decisions) {
    const entry = item as Record<string, unknown> | null;
    const learner_id = typeof entry?.learner_id === "string" ? entry.learner_id : "";
    const action = entry?.action as RolloverAction;
    if (!learner_id) return { ok: false, error: "Every decision needs a learner." };
    if (!ROLLOVER_ACTIONS.includes(action)) return { ok: false, error: `Unknown action for learner ${learner_id}.` };
    if (seen.has(learner_id)) return { ok: false, error: `Learner ${learner_id} appears more than once.` };
    seen.add(learner_id);
    decisions.push({ learner_id, action });
  }

  return {
    ok: true,
    request: {
      source_academic_year_id: source,
      target: { academic_year_name: name, start_date: start, end_date: end },
      decisions,
    },
  };
}
