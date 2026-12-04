/**
 * Answers sent from the website's questionnaires (/tools/hot-tap-questionnaire and
 * /tools/pipe-freezing-questionnaire), with any attached drawings or documents.
 *
 * Only adds tables; safe to run twice.
 *
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.up = async function (knex) {
    if (!(await knex.schema.hasTable('questionnaire_submissions'))) {
        await knex.schema.createTable('questionnaire_submissions', function (table) {
            table.increments('id').primary();
            table.string('questionnaire', 40).notNullable(); // hot-tap | pipe-freezing
            table.string('company', 200).notNullable();
            table.string('contact_name', 200);
            table.string('email', 254);
            table.string('phone', 40);
            table.jsonb('answers').notNullable(); // every field the visitor filled in
            table.string('ip', 64);
            table.timestamp('created_at').defaultTo(knex.fn.now());
            table.index(['questionnaire', 'created_at']);
        });
    }

    if (!(await knex.schema.hasTable('questionnaire_attachments'))) {
        await knex.schema.createTable('questionnaire_attachments', function (table) {
            table.increments('id').primary();
            table
                .integer('submission_id')
                .notNullable()
                .references('id')
                .inTable('questionnaire_submissions')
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
    await knex.schema.dropTableIfExists('questionnaire_attachments');
    await knex.schema.dropTableIfExists('questionnaire_submissions');
};
