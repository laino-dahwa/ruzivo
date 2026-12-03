import { query } from "../../../lib/db";

type class_category ={
    school_id :string
    class_name :string,

}

/**
 * Adds classes at the end of each school's promotion order (sort_order), in
 * the order they are given, so a new class sits after every class the school
 * already has. School Setup can move it afterwards.
 */
export async function createClassCategory(class_categories:class_category[]){
    const result = await query(
        `
        INSERT INTO class_categories(
         school_id,
         class_name,
         sort_order
        )
        SELECT v.school_id, v.class_name,
               COALESCE((SELECT MAX(cc.sort_order) FROM class_categories cc WHERE cc.school_id = v.school_id), 0)
                 + ROW_NUMBER() OVER (PARTITION BY v.school_id ORDER BY v.position)
        FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS v(school_id, class_name, position)
        ORDER BY v.position
        RETURNING*
        `,
        [
            class_categories.map((c) => c.school_id),
            class_categories.map((c) => c.class_name),
        ]
    );
    return result.rows;
}
