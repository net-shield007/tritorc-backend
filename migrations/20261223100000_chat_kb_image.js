/**
 * A picture for each product and category the assistant can show next to its answer (the CMS "hero" image).
 * Nullable text on chat_kb_chunks; only adds; safe to run twice.
 *
 * @param { import("knex").Knex } knex
 */
exports.up = async function (knex) {
    if (!(await knex.schema.hasColumn('chat_kb_chunks', 'image'))) {
        await knex.schema.alterTable('chat_kb_chunks', (t) => { t.string('image', 500); });
    }
};

exports.down = async function (knex) {
    if (await knex.schema.hasColumn('chat_kb_chunks', 'image')) {
        await knex.schema.alterTable('chat_kb_chunks', (t) => { t.dropColumn('image'); });
    }
};
