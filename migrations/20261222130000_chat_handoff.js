/**
 * Human handoff: what an agent needs so the queue knows who is really online and how many chats one agent may
 * hold. Only adds two nullable/defaulted columns to chat_agents; safe to run twice.
 *
 *   last_seen_at  refreshed while the agent's portal is open; "online" means seen in the last 90 seconds
 *   max_chats     how many chats one agent may hold at once
 *
 * @param { import("knex").Knex } knex
 */
exports.up = async function (knex) {
    if (!(await knex.schema.hasTable('chat_agents'))) return;
    if (!(await knex.schema.hasColumn('chat_agents', 'last_seen_at'))) {
        await knex.schema.alterTable('chat_agents', (t) => t.timestamp('last_seen_at'));
    }
    if (!(await knex.schema.hasColumn('chat_agents', 'max_chats'))) {
        await knex.schema.alterTable('chat_agents', (t) => t.integer('max_chats').notNullable().defaultTo(3));
    }
};

exports.down = async function (knex) {
    if (!(await knex.schema.hasTable('chat_agents'))) return;
    for (const column of ['max_chats', 'last_seen_at']) {
        if (await knex.schema.hasColumn('chat_agents', column)) await knex.schema.alterTable('chat_agents', (t) => t.dropColumn(column));
    }
};
