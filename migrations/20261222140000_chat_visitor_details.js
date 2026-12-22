/**
 * What the chat knows about the visitor, and how the chat went, so the agent can see who they are before saying hello.
 * Adds four nullable columns to chat_sessions; nothing existing changes. Safe to run twice.
 *
 *   visitor_company  the company the visitor gave when starting the chat
 *   resolution       'resolved' or 'unresolved': the visitor's answer to "has that resolved your question?"
 *   resolved_at      when they answered
 *   lead_ref         the enquiry reference (TR-C12, TR-P7) if the chat produced a lead, so it is created only once
 *
 * @param { import("knex").Knex } knex
 */
const COLUMNS = {
    visitor_company: (t) => t.string('visitor_company', 200),
    resolution: (t) => t.string('resolution', 20),
    resolved_at: (t) => t.timestamp('resolved_at'),
    lead_ref: (t) => t.string('lead_ref', 40),
};

exports.up = async function (knex) {
    for (const [name, add] of Object.entries(COLUMNS)) {
        if (!(await knex.schema.hasColumn('chat_sessions', name))) await knex.schema.alterTable('chat_sessions', add);
    }
};

exports.down = async function (knex) {
    for (const name of Object.keys(COLUMNS).reverse()) {
        if (await knex.schema.hasColumn('chat_sessions', name)) await knex.schema.alterTable('chat_sessions', (t) => t.dropColumn(name));
    }
};
