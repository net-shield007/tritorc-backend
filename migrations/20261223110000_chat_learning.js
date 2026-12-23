/**
 * The learning loop. chat_unanswered already lists questions the assistant could not answer; it now also collects the
 * answers visitors marked as not helpful (thumbs down, "No, not yet") and the answers our own agents wrote in a chat,
 * each with what the assistant said and a suggested better answer. The team reviews a suggestion in the dashboard and
 * publishes it as a question and answer: only then does the assistant use it. Nothing is learned without a person's OK.
 *
 * Only adds; safe to run twice.
 *
 * @param { import("knex").Knex } knex
 */
exports.up = async function (knex) {
    if (!(await knex.schema.hasTable('chat_unanswered'))) return;
    const add = async (name, fn) => { if (!(await knex.schema.hasColumn('chat_unanswered', name))) await knex.schema.alterTable('chat_unanswered', fn); };
    await add('bot_answer', (t) => t.text('bot_answer'));                    // what the assistant said (for a not-helpful answer)
    await add('suggested_answer', (t) => t.text('suggested_answer'));        // an agent's reply, or a draft written from the knowledge base
    await add('suggestion_source', (t) => t.string('suggestion_source', 12)); // agent, draft
    await add('answer_message_id', (t) => t.integer('answer_message_id'));   // the message this row is about, so it is recorded once
};

exports.down = async function (knex) {
    if (!(await knex.schema.hasTable('chat_unanswered'))) return;
    for (const c of ['answer_message_id', 'suggestion_source', 'suggested_answer', 'bot_answer']) {
        if (await knex.schema.hasColumn('chat_unanswered', c)) await knex.schema.alterTable('chat_unanswered', (t) => t.dropColumn(c));
    }
};
