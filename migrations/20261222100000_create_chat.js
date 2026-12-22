/**
 * Website chat: visitor sessions, messages, human handoffs, form drafts the bot fills in, agents (staff who
 * take over a chat), canned replies, feedback, an audit log and a daily usage counter.
 *
 * Chat agents live in their own table (chat_agents), not in `users` or `hr_users`, so an agent login can
 * never reach the leads or HR endpoints and the other way round. The IP address is never stored: only the
 * country the edge reports.
 *
 * The searchable knowledge index (chat_kb_chunks) comes with the bot work, in its own migration, because it
 * uses Postgres full-text search. Only adds tables; safe to run twice.
 *
 * @param { import("knex").Knex } knex
 */
exports.up = async function (knex) {
    const make = async (name, build) => {
        if (!(await knex.schema.hasTable(name))) await knex.schema.createTable(name, build);
    };

    await make('chat_agents', (t) => {
        t.increments('id').primary();
        t.string('name', 200).notNullable();
        t.string('email', 254).notNullable().unique();
        t.string('password', 100).notNullable();
        t.string('role', 30).notNullable().defaultTo('agent'); // agent, supervisor
        t.string('team', 60).notNullable().defaultTo('sales');
        t.string('presence', 20).notNullable().defaultTo('offline'); // online, away, offline
        t.boolean('active').notNullable().defaultTo(knex.raw('true'));
        t.timestamp('created_at').defaultTo(knex.fn.now());
    });

    await make('chat_sessions', (t) => {
        t.increments('id').primary();
        t.string('mode', 20).notNullable().defaultTo('bot'); // bot, waiting, human, closed
        t.string('locale', 20);
        t.string('region', 40);
        t.string('country', 2);
        t.string('page_url', 500);
        t.string('product_slug', 200);
        t.string('user_agent', 200);
        t.string('visitor_name', 200);
        t.string('visitor_email', 254);
        t.string('visitor_phone', 60);
        t.integer('assigned_agent_id').references('id').inTable('chat_agents');
        t.text('summary'); // AI-written summary for the agent, filled at handoff
        t.timestamp('consent_at');
        t.timestamp('last_message_at').defaultTo(knex.fn.now());
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.timestamp('closed_at');
        t.index(['mode', 'last_message_at']);
        t.index(['visitor_email']);
    });

    await make('chat_messages', (t) => {
        t.increments('id').primary();
        t.integer('session_id').notNullable().references('id').inTable('chat_sessions').onDelete('CASCADE');
        t.string('sender', 20).notNullable(); // visitor, bot, agent, system
        t.integer('agent_id').references('id').inTable('chat_agents');
        t.text('body').notNullable();
        t.jsonb('meta').notNullable().defaultTo('{}'); // stream id, sources, form card, internal-note flag ...
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.index(['session_id', 'id']);
    });

    await make('chat_handoffs', (t) => {
        t.increments('id').primary();
        t.integer('session_id').notNullable().references('id').inTable('chat_sessions').onDelete('CASCADE');
        t.string('reason', 40).notNullable(); // asked, complaint, low_confidence, pricing, custom, other
        t.string('status', 20).notNullable().defaultTo('waiting'); // waiting, active, done, callback
        t.string('team', 60).notNullable().defaultTo('sales');
        t.integer('agent_id').references('id').inTable('chat_agents');
        t.jsonb('callback').notNullable().defaultTo('{}'); // name, contact, preferred time when nobody was online
        t.timestamp('requested_at').defaultTo(knex.fn.now());
        t.timestamp('accepted_at');
        t.timestamp('first_reply_at');
        t.timestamp('closed_at');
        t.index(['status', 'requested_at']);
    });

    await make('chat_form_drafts', (t) => {
        t.increments('id').primary();
        t.integer('session_id').notNullable().references('id').inTable('chat_sessions').onDelete('CASCADE');
        t.string('form_type', 40).notNullable(); // product, contact
        t.jsonb('fields').notNullable().defaultTo('{}');
        t.string('status', 20).notNullable().defaultTo('collecting'); // collecting, review, submitted, abandoned
        t.string('submitted_ref', 60);
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.timestamp('updated_at').defaultTo(knex.fn.now());
        t.index(['session_id']);
    });

    await make('chat_canned_replies', (t) => {
        t.increments('id').primary();
        t.string('shortcut', 40).notNullable().unique(); // typed as /shortcut by the agent
        t.string('title', 120).notNullable();
        t.text('body').notNullable();
        t.timestamp('created_at').defaultTo(knex.fn.now());
    });

    await make('chat_feedback', (t) => {
        t.increments('id').primary();
        t.integer('session_id').notNullable().references('id').inTable('chat_sessions').onDelete('CASCADE');
        t.integer('message_id');
        t.integer('rating').notNullable(); // 1 = helpful, -1 = not helpful (or a 1-5 chat rating)
        t.string('comment', 500);
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.index(['session_id']);
    });

    await make('chat_audit', (t) => {
        t.increments('id').primary();
        t.integer('agent_id').references('id').inTable('chat_agents');
        t.string('action', 60).notNullable();
        t.integer('session_id');
        t.jsonb('detail').notNullable().defaultTo('{}');
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.index(['created_at']);
    });

    // One row per day: how many bot answers and tokens were used, so a daily cap can stop runaway cost.
    await make('chat_usage', (t) => {
        t.string('day', 10).primary(); // YYYY-MM-DD, UTC
        t.integer('messages').notNullable().defaultTo(0);
        t.integer('input_tokens').notNullable().defaultTo(0);
        t.integer('output_tokens').notNullable().defaultTo(0);
        t.timestamp('updated_at').defaultTo(knex.fn.now());
    });
};

exports.down = async function (knex) {
    for (const name of ['chat_usage', 'chat_audit', 'chat_feedback', 'chat_canned_replies', 'chat_form_drafts',
        'chat_handoffs', 'chat_messages', 'chat_sessions', 'chat_agents']) {
        await knex.schema.dropTableIfExists(name);
    }
};
