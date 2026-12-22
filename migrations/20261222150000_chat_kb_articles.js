/**
 * The knowledge the Tritorc team writes for the website assistant, next to what is read from the website's CMS.
 *
 *   chat_kb_articles   an article (a page of know-how), a Q&A (a question with its answer) or guidance (always given
 *                      to the assistant: tone, policies, how to handle certain situations). Edited in the dashboard.
 *   chat_unanswered    gets a status and a link to the article written in answer, so the team can work through the
 *                      questions the assistant could not answer.
 *
 * Only adds; safe to run twice.
 *
 * @param { import("knex").Knex } knex
 */
exports.up = async function (knex) {
    if (!(await knex.schema.hasTable('chat_kb_articles'))) {
        await knex.schema.createTable('chat_kb_articles', (t) => {
            t.increments('id').primary();
            t.string('kind', 10).notNullable().defaultTo('article'); // article, faq, guidance
            t.string('title', 300).notNullable();
            t.string('question', 400); // faq only
            t.text('body').notNullable(); // the article text, the faq answer, or the guidance
            t.string('category', 60);
            t.string('url', 400); // a website page the assistant may link to for this topic
            t.string('locale', 10).notNullable().defaultTo('en');
            t.boolean('active').notNullable().defaultTo(knex.raw('true'));
            t.integer('created_by');
            t.integer('updated_by');
            t.timestamp('created_at').defaultTo(knex.fn.now());
            t.timestamp('updated_at').defaultTo(knex.fn.now());
            t.index(['active', 'locale']);
        });
    }
    if (await knex.schema.hasTable('chat_unanswered')) {
        if (!(await knex.schema.hasColumn('chat_unanswered', 'status'))) await knex.schema.alterTable('chat_unanswered', (t) => t.string('status', 12).notNullable().defaultTo('open')); // open, answered, dismissed
        if (!(await knex.schema.hasColumn('chat_unanswered', 'article_id'))) await knex.schema.alterTable('chat_unanswered', (t) => t.integer('article_id'));
    }
};

exports.down = async function (knex) {
    if (await knex.schema.hasTable('chat_unanswered')) {
        for (const c of ['article_id', 'status']) if (await knex.schema.hasColumn('chat_unanswered', c)) await knex.schema.alterTable('chat_unanswered', (t) => t.dropColumn(c));
    }
    await knex.schema.dropTableIfExists('chat_kb_articles');
};
