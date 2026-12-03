import { NextResponse } from "next/server";
import { guardSchool } from "../../../../../../lib/auth/guard";
import { actorLabel } from "../../../../../../lib/auth/session";
import { parseRolloverRequest, RolloverInputError } from "../../../../../../lib/rollover/rules";
import {
    getRolloverPreview,
    rollOverAcademicYear,
} from "../../../../../../repositories/school/rollover/rollOverAcademicYear";

export const runtime = "nodejs";

type Params = {
    params: Promise<{ school_id: string }>;
};

/**
 * What "Start new academic year" shows: the learners of the year being
 * closed, class by class in promotion order, each with a proposed action.
 * `?source_academic_year_id=` picks the year to close; without it, the most
 * recent year with learners.
 */
export async function GET(request: Request, { params }: Params) {
    try {
        const { school_id: requested } = await params;
        const auth = await guardSchool(request, "school.manage", requested);
        if (!auth.ok) return auth.response;

        const raw = new URL(request.url).searchParams.get("source_academic_year_id");
        const source = raw ? Number(raw) : null;
        if (source !== null && (!Number.isInteger(source) || source <= 0)) {
            return NextResponse.json({ error: "source_academic_year_id must be a positive whole number." }, { status: 400 });
        }

        return NextResponse.json(await getRolloverPreview(auth.school_id, source));
    } catch (error) {
        console.error("Academic year rollover preview error: ", error);
        return NextResponse.json({ error: "Could not prepare the new academic year" }, { status: 500 });
    }
}

/**
 * Moves the school into the new year in one transaction. Body: see
 * RolloverRequest in lib/rollover/rules.ts. Safe to send again.
 */
export async function POST(request: Request, { params }: Params) {
    try {
        const { school_id: requested } = await params;
        const auth = await guardSchool(request, "school.manage", requested);
        if (!auth.ok) return auth.response;

        const parsed = parseRolloverRequest(await request.json().catch(() => null));
        if (!parsed.ok) {
            return NextResponse.json({ error: parsed.error }, { status: 400 });
        }

        const result = await rollOverAcademicYear(auth.school_id, parsed.request, {
            employee_id: auth.actor.employee_id,
            label: actorLabel(auth.actor),
        });
        return NextResponse.json(result);
    } catch (error) {
        if (error instanceof RolloverInputError) {
            return NextResponse.json({ error: error.message }, { status: 400 });
        }
        console.error("Academic year rollover error: ", error);
        return NextResponse.json({ error: "Could not start the new academic year" }, { status: 500 });
    }
}
