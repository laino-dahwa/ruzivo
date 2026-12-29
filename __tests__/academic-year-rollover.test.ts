import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runner } from "node-pg-migrate";
import path from "node:path";
import { Pool } from "pg";
import {
  addYears,
  defaultAction,
  nextClassMap,
  nextYearName,
  parseRolloverRequest,
  targetClassFor,
  type RolloverRequest,
} from "../lib/rollover/rules";
import { periodHasStarted, periodStartDate } from "../lib/periods/periodStart";
import { validateExpenses } from "../lib/validation/entities";
import type { ExpectedFeeFilters, ExpectedFeeRow } from "../types/expected-fees";
import type { RolloverPreview, RolloverResult } from "../types/rollover";

/**
 * Moving a school from 2026 into 2027: classes promoted in their order with
 * learners kept back or completed, payments credited to the year they name,
 * nothing owed for months that have not started, and no expenses dated in
 * the future.
 *
 * Own throwaway database, like expected-fees.api.test.ts.
 */
const TEST_DATABASE = "ruzivo_rollover_test";
const migrationsDir = path.join(__dirname, "..", "migrations");
const SCHOOL = "ROL";

function adminConfig() {
  return {
    host: process.env.PGHOST,
    port: Number(process.env.PGPORT || 5432),
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    database: process.env.PGADMINDB || "postgres",
  };
}

type Actor = { employee_id: number; label: string };

let query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
let getRolloverPreview: (school: string, source: number | null) => Promise<RolloverPreview>;
let rollOverAcademicYear: (school: string, request: RolloverRequest, actor: Actor) => Promise<RolloverResult>;
let createChargesWithPayments: (input: unknown) => Promise<{ charge: { enrolment_id: string; academic_year_id: string } }[]>;
let getBalances: (...args: unknown[]) => Promise<Record<string, unknown>[]>;
let getExpectedFees: (school: string, filters: ExpectedFeeFilters, today?: string) => Promise<ExpectedFeeRow[]>;
let runPayroll: (input: unknown, today?: string) => Promise<unknown>;

const ids: Record<string, number> = {};
const actor: Actor = { employee_id: 0, label: "Test" };
let year2026 = 0;
let methodId = 0;
let counter = 0;

async function enrol(classId: number) {
  const { createLearners } = await import("../repositories/learner/create/addLearner");
  counter += 1;
  const [learner] = await createLearners([{
    school_id: SCHOOL, first_name: `L${counter}`, last_name: "Test", gender_id: ids.gender,
    date_of_birth: "2020-01-01", class_category_id: classId, academic_year_id: year2026,
  }]);
  return String(learner.learner_id);
}

async function enrolmentIn(learnerId: string, yearId: number) {
  const result = await query(
    `SELECT class_category_id::int AS class_id, outcome FROM enrolments WHERE learner_id = $1 AND academic_year_id = $2`,
    [learnerId, yearId],
  );
  return result.rows[0] as { class_id: number; outcome: string | null } | undefined;
}

const request = (decisions: RolloverRequest["decisions"]): RolloverRequest => ({
  source_academic_year_id: year2026,
  target: { academic_year_name: "2027", start_date: "2027-01-01", end_date: "2027-12-31" },
  decisions,
});

beforeAll(async () => {
  const admin = new Pool(adminConfig());
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE}`);
    await admin.query(`CREATE DATABASE ${TEST_DATABASE}`);
  } finally {
    await admin.end();
  }
  process.env.PGDATABASE = TEST_DATABASE;
  await runner({ databaseUrl: { ...adminConfig(), database: TEST_DATABASE }, dir: migrationsDir, direction: "up", migrationsTable: "pgmigrations", log: () => {} });

  ({ query } = (await import("../lib/db")) as unknown as { query: typeof query });
  ({ getRolloverPreview, rollOverAcademicYear } = (await import("../repositories/school/rollover/rollOverAcademicYear")) as unknown as { getRolloverPreview: typeof getRolloverPreview; rollOverAcademicYear: typeof rollOverAcademicYear });
  ({ createChargesWithPayments } = (await import("../repositories/payment/create/createNewPayment")) as unknown as { createChargesWithPayments: typeof createChargesWithPayments });
  ({ getBalances } = (await import("../repositories/payment/read/getBalances")) as unknown as { getBalances: typeof getBalances });
  ({ getExpectedFees } = (await import("../repositories/expected-fees/getExpectedFees")) as unknown as { getExpectedFees: typeof getExpectedFees });
  ({ runPayroll } = (await import("../repositories/payroll/payrollRuns")) as unknown as { runPayroll: typeof runPayroll });

  await query(`INSERT INTO schools (school_id, school_name, school_contact) VALUES ($1, 'Rollover Test', 'n/a')`, [SCHOOL]);

  const { createGender } = await import("../repositories/school/create/createGenderCategory");
  const { createClassCategory } = await import("../repositories/school/create/createClassCategory");
  const { createAcademicYear } = await import("../repositories/school/create/createAcademicYear");
  const { createPaymentPeriod } = await import("../repositories/school/create/createPaymentPeriod");
  const { createPaymentMethod } = await import("../repositories/school/create/createPaymentMethod");
  const { createIncomeCategory } = await import("../repositories/school/create/createIncomeCategory");

  ids.gender = Number((await createGender([{ school_id: SCHOOL, gender_name: "Female" }]))[0].gender_id);
  // Entered in this order, so this is the promotion order.
  const classes = await createClassCategory([
    { school_id: SCHOOL, class_name: "ECD A" },
    { school_id: SCHOOL, class_name: "ECD B" },
    { school_id: SCHOOL, class_name: "Grade 1" },
  ]);
  [ids.ecdA, ids.ecdB, ids.grade1] = classes.map((c) => Number(c.class_category_id));
  year2026 = Number((await createAcademicYear([{ school_id: SCHOOL, academic_year_name: "2026", start_date: "2026-01-01", end_date: "2026-12-31" }]))[0].academic_year_id);
  for (const name of ["January", "February", "May", "December"]) {
    ids[name] = Number((await createPaymentPeriod([{ school_id: SCHOOL, period_name: name }]))[0].payment_period_id);
  }
  methodId = Number((await createPaymentMethod([{ school_id: SCHOOL, method_name: "Cash" }]))[0].payment_method_id);
  const fee = async (input: Record<string, unknown>) =>
    Number((await createIncomeCategory([{ school_id: SCHOOL, ...input } as never]))[0].income_category_id);
  ids.tuition = await fee({ income_name: "Tuition", income_limit: "100" });
  ids.transport = await fee({ income_name: "Transport", income_limit: "25", priority: "OPTIONAL" });

  // The audit log needs a real employee to attribute the rollover to.
  const { POST: POST_BOOTSTRAP } = (await import("../app/api/auth/bootstrap/route")) as unknown as { POST: (r: Request) => Promise<Response> };
  await POST_BOOTSTRAP(new Request("http://localhost/api/auth/bootstrap", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ first_name: "Ada", last_name: "Admin", password: "a-good-long-passphrase", school_id: SCHOOL }),
  }));
  actor.employee_id = Number((await query(`SELECT employee_id FROM employees WHERE school_id = $1 LIMIT 1`, [SCHOOL])).rows[0].employee_id);
});

afterAll(async () => {
  const { getPool } = await import("../lib/db");
  await (await getPool()).end();
  const admin = new Pool(adminConfig());
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE}`);
  } finally {
    await admin.end();
  }
});

describe("rollover rules", () => {
  const classes = [
    { class_category_id: 7, class_name: "Grade 1", sort_order: 3 },
    { class_category_id: 5, class_name: "ECD A", sort_order: 1 },
    { class_category_id: 6, class_name: "ECD B", sort_order: 2 },
  ];

  it("promotes along sort_order, and the highest class has nowhere to go", () => {
    const next = nextClassMap(classes);
    expect(next.get(5)).toBe(6);
    expect(next.get(6)).toBe(7);
    expect(next.get(7)).toBeNull();
    expect(defaultAction(next.get(7)!)).toBe("COMPLETE");
    expect(defaultAction(next.get(5)!)).toBe("PROMOTE");
  });

  it("maps each action to the new year's class", () => {
    const next = nextClassMap(classes);
    expect(targetClassFor("PROMOTE", 5, next)).toBe(6);
    expect(targetClassFor("REPEAT", 5, next)).toBe(5);
    expect(targetClassFor("COMPLETE", 5, next)).toBeNull();
    expect(() => targetClassFor("PROMOTE", 7, next)).toThrow(/highest class/);
  });

  it("names and dates the following year", () => {
    expect(nextYearName("2026")).toBe("2027");
    expect(nextYearName("2026/27")).toBe("2027/28");
    expect(nextYearName("2026-2027")).toBe("2027-2028");
    expect(addYears("2026-01-01", 1)).toBe("2027-01-01");
    expect(addYears("2028-02-29", 1)).toBe("2029-02-28");
  });

  it("validates the wizard's request", () => {
    expect(parseRolloverRequest(request([{ learner_id: "X", action: "PROMOTE" }])).ok).toBe(true);
    expect(parseRolloverRequest({ ...request([]), decisions: [] }).ok).toBe(false);
    expect(parseRolloverRequest(request([{ learner_id: "X", action: "FLY" as never }])).ok).toBe(false);
    expect(parseRolloverRequest(request([{ learner_id: "X", action: "PROMOTE" }, { learner_id: "X", action: "REPEAT" }])).ok).toBe(false);
    expect(parseRolloverRequest({ ...request([{ learner_id: "X", action: "PROMOTE" }]), target: { academic_year_name: "2027", start_date: "2027-12-31", end_date: "2027-01-01" } }).ok).toBe(false);
  });
});

describe("when a period starts", () => {
  it("dates months inside the academic year, including years that straddle two calendar years", () => {
    expect(periodStartDate("December", "2026-01-01")).toBe("2026-12-01");
    expect(periodStartDate("January", "2026-09-01")).toBe("2027-01-01");
    expect(periodStartDate("Term 1", "2026-01-01")).toBeNull();
    expect(periodHasStarted("May", "2026-01-01", "2026-04-30")).toBe(false);
    expect(periodHasStarted("May", "2026-01-01", "2026-05-01")).toBe(true);
    expect(periodHasStarted("Term 1", "2027-01-01", "2026-12-31")).toBe(false);
    expect(periodHasStarted("Term 1", "2027-01-01", "2027-01-01")).toBe(true);
  });
});

describe("starting 2027", () => {
  it("promotes, keeps back and completes learners, then can be run again safely", async () => {
    const a1 = await enrol(ids.ecdA);
    const a2 = await enrol(ids.ecdA);
    const b1 = await enrol(ids.ecdB);
    const top = await enrol(ids.grade1);

    const preview = await getRolloverPreview(SCHOOL, null);
    expect(preview.source?.academic_year_name).toBe("2026");
    expect(preview.target).toMatchObject({ academic_year_id: null, academic_year_name: "2027", start_date: "2027-01-01", end_date: "2027-12-31" });
    expect(preview.classes.map((c) => [c.class_name, c.next_class_name])).toEqual([["ECD A", "ECD B"], ["ECD B", "Grade 1"], ["Grade 1", null]]);
    expect(preview.classes[2].learners[0].default_action).toBe("COMPLETE");

    const decisions: RolloverRequest["decisions"] = [
      { learner_id: a1, action: "PROMOTE" },
      { learner_id: a2, action: "REPEAT" },
      { learner_id: b1, action: "PROMOTE" },
      { learner_id: top, action: "COMPLETE" },
    ];
    const first = await rollOverAcademicYear(SCHOOL, request(decisions), actor);
    expect(first).toMatchObject({ created_year: true, promoted: 2, repeated: 1, completed: 1, corrected: 0, unchanged: [] });
    ids.year2027 = first.academic_year.academic_year_id;

    expect(await enrolmentIn(a1, ids.year2027)).toMatchObject({ class_id: ids.ecdB });
    expect(await enrolmentIn(a2, ids.year2027)).toMatchObject({ class_id: ids.ecdA });
    expect(await enrolmentIn(b1, ids.year2027)).toMatchObject({ class_id: ids.grade1 });
    expect(await enrolmentIn(top, ids.year2027)).toBeUndefined();
    expect(await enrolmentIn(a1, year2026)).toMatchObject({ class_id: ids.ecdA, outcome: "PROMOTED" });
    expect(await enrolmentIn(top, year2026)).toMatchObject({ outcome: "COMPLETED" });

    // The same request again changes nothing.
    const again = await rollOverAcademicYear(SCHOOL, request(decisions), actor);
    expect(again).toMatchObject({ created_year: false, corrected: 0 });
    const count = await query(`SELECT count(*)::int AS n FROM enrolments WHERE academic_year_id = $1`, [ids.year2027]);
    expect(count.rows[0].n).toBe(3);

    // A mistake is corrected by running it again: a2 is promoted after all.
    const fixed = await rollOverAcademicYear(SCHOOL, request([{ learner_id: a2, action: "PROMOTE" }]), actor);
    expect(fixed.corrected).toBe(1);
    expect(await enrolmentIn(a2, ids.year2027)).toMatchObject({ class_id: ids.ecdB });

    ids.a1 = a1 as unknown as number;
    ids.top = top as unknown as number;
  });

  it("will not move a learner whose new-year enrolment already has payments", async () => {
    const learner = await enrol(ids.ecdA);
    await rollOverAcademicYear(SCHOOL, request([{ learner_id: learner, action: "PROMOTE" }]), actor);
    await createChargesWithPayments({
      learner_id: learner, payment_period_id: ids.January, academic_year_id: ids.year2027,
      payment_method_id: methodId, income_categories: [{ income_category_id: ids.tuition, amount: 10 }],
    });
    const result = await rollOverAcademicYear(SCHOOL, request([{ learner_id: learner, action: "REPEAT" }]), actor);
    expect(result.unchanged).toHaveLength(1);
    expect(await enrolmentIn(learner, ids.year2027)).toMatchObject({ class_id: ids.ecdB });
  });

  it("refuses to promote out of the highest class", async () => {
    const learner = await enrol(ids.grade1);
    await expect(rollOverAcademicYear(SCHOOL, request([{ learner_id: learner, action: "PROMOTE" }]), actor)).rejects.toThrow(/highest class/);
  });
});

describe("payments are credited to the year they name", () => {
  it("uses the learner's enrolment in that year, whatever enrolment the client sends", async () => {
    const learner = String(ids.a1);
    const wrongEnrolment = Number((await query(`SELECT enrolment_id FROM enrolments WHERE learner_id = $1 AND academic_year_id = $2`, [learner, ids.year2027])).rows[0].enrolment_id);

    // December 2026 arrears, paid after the rollover.
    const [arrears] = await createChargesWithPayments({
      learner_id: learner, enrolment_id: wrongEnrolment, payment_period_id: ids.December, academic_year_id: year2026,
      payment_method_id: methodId, income_categories: [{ income_category_id: ids.tuition, amount: 40 }],
    });
    const enrolment2026 = (await query(`SELECT enrolment_id FROM enrolments WHERE learner_id = $1 AND academic_year_id = $2`, [learner, year2026])).rows[0].enrolment_id;
    expect(String(arrears.charge.enrolment_id)).toBe(String(enrolment2026));
    expect(String(arrears.charge.academic_year_id)).toBe(String(year2026));

    const balances = await getBalances(SCHOOL, learner, null, null, null, null, null, false, "2027-01-10");
    expect(balances.map((b) => [b.academic_year_name, b.period_name, Number(b.balance)])).toContainEqual(["2026", "December", 60]);
  });

  it("refuses a year the learner was not enrolled in", async () => {
    await expect(createChargesWithPayments({
      learner_id: String(ids.top), payment_period_id: ids.January, academic_year_id: ids.year2027,
      payment_method_id: methodId, income_categories: [{ income_category_id: ids.tuition, amount: 10 }],
    })).rejects.toThrow(/not enrolled in 2027/);
  });
});

describe("nothing is owed for the future", () => {
  it("credits a future academic year without making the remainder due early", async () => {
    const learner = await enrol(ids.ecdA);
    const next = await rollOverAcademicYear(SCHOOL, request([{ learner_id: learner, action: "PROMOTE" }]), actor);
    await createChargesWithPayments({
      learner_id: learner, payment_period_id: ids.May, academic_year_id: next.academic_year.academic_year_id,
      payment_method_id: methodId, income_categories: [{ income_category_id: ids.tuition, amount: 30 }],
    });
    const balances = (date: string) => getBalances(SCHOOL, learner, null, null, "2027", null, null, false, date);
    for (const date of ["2026-12-29", "2027-04-30"]) {
      const [credit] = await balances(date);
      expect(credit.paid_ahead).toBe(true);
      expect(Number(credit.paid)).toBe(30);
      expect(Number(credit.balance)).toBe(0);
    }
    expect(Number((await balances("2027-05-01"))[0].balance)).toBe(70);
  });

  it("shows a month paid ahead as credit, and owes the rest only once it starts", async () => {
    const learner = await enrol(ids.ecdA);
    await createChargesWithPayments({
      learner_id: learner, payment_period_id: ids.May, academic_year_id: year2026,
      payment_method_id: methodId, income_categories: [{ income_category_id: ids.tuition, amount: 30 }],
    });

    const april = await getBalances(SCHOOL, learner, null, null, null, null, null, false, "2026-04-15");
    expect(april).toHaveLength(1);
    expect(april[0]).toMatchObject({ period_name: "May", paid_ahead: true });
    expect(Number(april[0].balance)).toBe(0);
    expect(await getBalances(SCHOOL, learner, null, null, null, null, null, true, "2026-04-15")).toHaveLength(0);

    const may = await getBalances(SCHOOL, learner, null, null, null, null, null, true, "2026-05-01");
    expect(may.map((b) => [b.period_name, Number(b.balance), b.paid_ahead])).toEqual([["May", 70, false]]);
  });

  it("does not carry an optional fee taken up in 2026 into 2027", async () => {
    const learner = await enrol(ids.ecdA);
    await rollOverAcademicYear(SCHOOL, request([{ learner_id: learner, action: "PROMOTE" }]), actor);
    // Taking an optional fee up is paying it.
    await createChargesWithPayments({
      learner_id: learner, payment_period_id: ids.January, academic_year_id: year2026,
      payment_method_id: methodId, income_categories: [{ income_category_id: ids.transport, amount: 25 }],
    });

    const pending = (yearId: number, today: string) =>
      getExpectedFees(SCHOOL, { decision: "PENDING", learner_id: learner, income_category_id: ids.transport, academic_year_id: yearId }, today);

    // Still carried forward within 2026...
    expect((await pending(year2026, "2026-02-15")).map((r) => r.period_name)).toContain("February");
    // ...but 2027 starts afresh.
    expect(await pending(ids.year2027, "2027-02-15")).toHaveLength(0);
  });
});

describe("expenses are never dated ahead", () => {
  it("rejects a future expense date", () => {
    const base = { expense_category_id: 1, amount: 10 };
    expect(validateExpenses([{ ...base, expense_date: "2026-12-03" }], "2026-12-03")).toEqual([]);
    expect(validateExpenses([{ ...base, expense_date: "2026-12-04" }], "2026-12-03")[0]?.message).toMatch(/future/);
  });

  it("will not run payroll for a month that has not started, and dates the current month today", async () => {
    await query(`UPDATE employees SET basic_salary = 500 WHERE employee_id = $1`, [actor.employee_id]);
    const input = { school_id: SCHOOL, period_year: 2027, period_month: 1, generated_by_employee_id: actor.employee_id, generated_by_label: "Ada Admin" };
    await expect(runPayroll(input, "2026-12-03")).rejects.toThrow(/has not started/);

    await runPayroll({ ...input, period_year: 2026, period_month: 12 }, "2026-12-03");
    const booked = await query(
      `SELECT e.expense_date::text AS d FROM payroll_runs p JOIN expenses e ON e.expense_id = p.expense_id WHERE p.period_year = 2026 AND p.period_month = 12`,
    );
    expect(booked.rows[0].d).toBe("2026-12-03");
  });
});
