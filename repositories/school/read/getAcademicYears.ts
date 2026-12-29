import { query, transaction } from "../../../lib/db";

export async function getAcademicYears(school_id:string) {
    const result = await query(`
        SELECT *, start_date::text AS start_date, end_date::text AS end_date
        FROM academic_years
        WHERE school_id =$1 ORDER BY academic_year_id`,
        [school_id]
    );

    return result.rows;
}

export async function setDefaultYear(school: string, id: number | null) {
    return transaction(async client => {
        const years = await client.query(
            'SELECT academic_year_id FROM academic_years WHERE school_id = $1 ORDER BY academic_year_id FOR UPDATE', [school]);
        if (id !== null && !years.rows.some(row => Number(row.academic_year_id) === id)) return false;
        await client.query('UPDATE academic_years SET is_default = false WHERE school_id = $1 AND is_default', [school]);
        if (id !== null) await client.query('UPDATE academic_years SET is_default = true WHERE school_id = $1 AND academic_year_id = $2', [school, id]);
        return true;
    });
}
