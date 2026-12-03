/**
 * Log of the reply mails sent from the dashboard to contact, product and distribution leads
 * (the PPC leads have their own ppc_email_log). One row per send attempt.
 *
 * Only adds a table; safe to run twice. No foreign key, because the log covers three lead tables.
 *
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.up = async function (knex) {
    if (await knex.schema.hasTable('lead_email_log')) return;
    await knex.schema.createTable('lead_email_log', function (table) {
        table.increments('id').primary();
        table.string('lead_type', 20).notNullable(); // contact | product | distribution
        table.integer('submission_id').notNullable();
        table.string('template', 50).notNullable();
        table.string('to_email').notNullable();
        table.string('status', 20).notNullable(); // sent | failed
        table.string('message_id');
        table.text('error');
        table.string('sent_by');
        table.timestamp('created_at').defaultTo(knex.fn.now());
        table.index(['lead_type', 'submission_id', 'template']);
    });
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.down = async function (knex) {
    await knex.schema.dropTableIfExists('lead_email_log');
};
