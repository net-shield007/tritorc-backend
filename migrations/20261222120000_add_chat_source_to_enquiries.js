/**
 * Marks which enquiries came from the website chat, so the sales team (and the leads dashboard, later) can tell
 * them apart from the contact and product forms. Adds two nullable columns to each of the two enquiry tables the
 * chat writes to; nothing existing changes. Safe to run twice.
 *
 *   source           'chatbot' for chat enquiries, empty for the website forms
 *   chat_session_id  the chat it came from, so an agent can open the conversation
 *
 * @param { import("knex").Knex } knex
 */
const TABLES = ['contact_submissions', 'product_contact_submissions'];

exports.up = async function (knex) {
    for (const table of TABLES) {
        if (!(await knex.schema.hasTable(table))) continue;
        if (!(await knex.schema.hasColumn(table, 'source'))) {
            await knex.schema.alterTable(table, (t) => t.string('source', 30));
        }
        if (!(await knex.schema.hasColumn(table, 'chat_session_id'))) {
            await knex.schema.alterTable(table, (t) => t.integer('chat_session_id'));
        }
    }
};

exports.down = async function (knex) {
    for (const table of TABLES) {
        if (!(await knex.schema.hasTable(table))) continue;
        for (const column of ['chat_session_id', 'source']) {
            if (await knex.schema.hasColumn(table, column)) await knex.schema.alterTable(table, (t) => t.dropColumn(column));
        }
    }
};
