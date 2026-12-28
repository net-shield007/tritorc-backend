/**
 * What the chat bot knows: text chunks copied from the CMS (products, categories, industries, blog posts, FAQs)
 * and the website's tool pages, plus the questions it could not answer.
 *
 * The bot searches these chunks inside the server (a small in-memory index built from this table, see
 * utils/chatSearch.js), so no search service or Postgres extension is needed. A catalogue of a few thousand
 * chunks is a few megabytes. `chat_kb_meta` holds a version number that every instance checks, so all of them
 * reload when the content is re-indexed, and a short lease so two instances never index at the same time.
 * Only adds tables; safe to run twice.
 *
 * @param { import("knex").Knex } knex
 */
exports.up = async function (knex) {
    const make = async (name, build) => {
        if (!(await knex.schema.hasTable(name))) await knex.schema.createTable(name, build);
    };

    await make('chat_kb_chunks', (t) => {
        t.increments('id').primary();
        t.string('locale', 10).notNullable().defaultTo('en');
        t.string('source_type', 30).notNullable(); // product, category, industry, blog, tool, page
        t.string('source_key', 200).notNullable(); // the CMS record key or the page path, one source = several chunks
        t.string('kind', 10).notNullable().defaultTo('page'); // page, faq
        t.string('title', 300).notNullable();
        t.string('url', 400).notNullable(); // site path, e.g. /torque-wrenches/some-product
        t.string('heading', 300); // which part of the source this chunk is (Features, Specifications, a question ...)
        t.text('body').notNullable();
        t.text('answer'); // faq only: the answer, so a close match can be answered without the model
        t.timestamp('updated_at').defaultTo(knex.fn.now());
        t.index(['locale', 'source_type']);
        t.index(['source_key']);
    });

    await make('chat_kb_meta', (t) => {
        t.string('key', 60).primary();
        t.text('value').notNullable();
        t.timestamp('updated_at').defaultTo(knex.fn.now());
    });

    // Questions the bot could not answer from the knowledge base, so the team can add the missing content.
    await make('chat_unanswered', (t) => {
        t.increments('id').primary();
        t.integer('session_id').references('id').inTable('chat_sessions').onDelete('SET NULL');
        t.string('question', 400).notNullable();
        t.string('reason', 30).notNullable(); // no_results, refused, error
        t.string('locale', 20);
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.index(['created_at']);
    });
};

exports.down = async function (knex) {
    for (const name of ['chat_unanswered', 'chat_kb_meta', 'chat_kb_chunks']) await knex.schema.dropTableIfExists(name);
};
