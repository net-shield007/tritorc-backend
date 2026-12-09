/**
 * Files (drawings, specifications, images) sent with a lead from POST /api/lead. Each file belongs to a row
 * in product_contact_submissions and is removed with it.
 *
 * Only adds a table; safe to run twice.
 *
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.up = async function (knex) {
    if (!(await knex.schema.hasTable('lead_attachments'))) {
        await knex.schema.createTable('lead_attachments', function (table) {
            table.increments('id').primary();
            table
                .integer('submission_id')
                .notNullable()
                .references('id')
                .inTable('product_contact_submissions')
                .onDelete('CASCADE');
            table.string('file_name', 200).notNullable();
            table.string('content_type', 100).notNullable();
            table.integer('size_bytes').notNullable();
            table.binary('data').notNullable();
            table.timestamp('created_at').defaultTo(knex.fn.now());
            table.index('submission_id');
        });
    }
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.down = async function (knex) {
    await knex.schema.dropTableIfExists('lead_attachments');
};
