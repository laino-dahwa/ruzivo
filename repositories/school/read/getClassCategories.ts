import { query } from "../../../lib/db";

export async function getClassCategories(school_id:string) {
    const result = await query(`
        SELECT *
        FROM class_categories
        WHERE school_id =$1
        -- Promotion order: the year rollover moves learners down this list.
        ORDER BY sort_order, class_category_id`,
        [school_id]
    );

    return result.rows;
}
