/**
 * Careers portal: HR staff, jobs, candidates, applications, CV files, messages, interviews, offers,
 * scorecards, job alerts, message templates, email log and audit log.
 *
 * HR staff live in their own table (hr_users), not in `users`, so an HR login can never reach the leads
 * endpoints and a leads login can never reach HR data. Candidates are in careers_candidates.
 * Only adds tables; safe to run twice.
 *
 * @param { import("knex").Knex } knex
 */
exports.up = async function (knex) {
    const make = async (name, build) => {
        if (!(await knex.schema.hasTable(name))) await knex.schema.createTable(name, build);
    };

    await make('hr_users', (t) => {
        t.increments('id').primary();
        t.string('name', 200).notNullable();
        t.string('email', 254).notNullable().unique();
        t.string('password', 100).notNullable();
        t.string('role', 30).notNullable().defaultTo('hr_admin');
        t.boolean('active').notNullable().defaultTo(knex.raw('true'));
        t.timestamp('created_at').defaultTo(knex.fn.now());
    });

    await make('careers_jobs', (t) => {
        t.increments('id').primary();
        t.string('slug', 160).notNullable().unique();
        t.string('title', 200).notNullable();
        t.string('department', 100).notNullable();
        t.string('location', 100).notNullable();
        t.string('job_type', 30).notNullable().defaultTo('full-time');
        t.string('experience', 60);
        t.integer('openings').notNullable().defaultTo(1);
        t.integer('hires').notNullable().defaultTo(0);
        t.date('apply_by');
        t.string('status', 20).notNullable().defaultTo('draft'); // draft, open, on_hold, closed
        t.text('about');
        t.text('responsibilities');
        t.text('requirements');
        t.jsonb('skills').notNullable().defaultTo('[]');
        t.integer('salary_min');
        t.integer('salary_max');
        t.string('salary_currency', 8);
        t.boolean('show_salary').notNullable().defaultTo(knex.raw('false'));
        t.jsonb('questions').notNullable().defaultTo('[]'); // screening questions
        t.timestamp('published_at');
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.timestamp('updated_at').defaultTo(knex.fn.now());
        t.index(['status', 'apply_by']);
    });

    await make('careers_candidates', (t) => {
        t.increments('id').primary();
        t.string('name', 200).notNullable();
        t.string('email', 254).notNullable().unique();
        t.string('phone', 40);
        t.string('location', 120);
        t.string('password', 100).notNullable();
        t.boolean('talent_pool').notNullable().defaultTo(knex.raw('false'));
        t.timestamp('consent_at');
        t.string('headline', 200);
        t.jsonb('profile').notNullable().defaultTo('{}');
        t.timestamp('created_at').defaultTo(knex.fn.now());
    });

    await make('careers_documents', (t) => {
        t.increments('id').primary();
        t.integer('candidate_id').notNullable().references('id').inTable('careers_candidates').onDelete('CASCADE');
        t.string('kind', 20).notNullable().defaultTo('cv'); // cv, cover_letter, other
        t.string('file_name', 200).notNullable();
        t.string('content_type', 100).notNullable();
        t.integer('size_bytes').notNullable();
        t.binary('data').notNullable();
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.index('candidate_id');
    });

    // One-time email codes. A quick apply waits here (payload) until the code is confirmed.
    await make('careers_email_codes', (t) => {
        t.increments('id').primary();
        t.string('email', 254).notNullable();
        t.string('purpose', 30).notNullable(); // quick_apply, signup, reset
        t.string('code_hash', 100).notNullable();
        t.jsonb('payload');
        t.integer('attempts').notNullable().defaultTo(0);
        t.timestamp('expires_at').notNullable();
        t.timestamp('used_at');
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.index(['email', 'purpose']);
    });

    await make('careers_applications', (t) => {
        t.increments('id').primary();
        t.integer('job_id').notNullable().references('id').inTable('careers_jobs').onDelete('CASCADE');
        t.integer('candidate_id').notNullable().references('id').inTable('careers_candidates').onDelete('CASCADE');
        // applied, under_review, shortlisted, interview, offer, hired, not_selected, withdrawn
        t.string('stage', 20).notNullable().defaultTo('applied');
        t.string('source', 30).notNullable().defaultTo('portal');
        t.integer('cv_document_id').references('id').inTable('careers_documents').onDelete('SET NULL');
        t.integer('cover_letter_document_id').references('id').inTable('careers_documents').onDelete('SET NULL');
        t.text('cover_note');
        t.jsonb('links').notNullable().defaultTo('{}');
        t.date('start_date');
        t.jsonb('answers').notNullable().defaultTo('[]');
        t.string('reject_reason', 80);
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.timestamp('updated_at').defaultTo(knex.fn.now());
        t.index('job_id');
        t.index('candidate_id');
    });
    // One live application per candidate and role; withdrawing frees the slot.
    await knex.raw(
        `CREATE UNIQUE INDEX IF NOT EXISTS careers_applications_one_active
         ON careers_applications (job_id, candidate_id) WHERE stage <> 'withdrawn'`
    );

    await make('careers_messages', (t) => {
        t.increments('id').primary();
        t.integer('application_id').notNullable().references('id').inTable('careers_applications').onDelete('CASCADE');
        t.string('kind', 12).notNullable(); // candidate, hr, status, internal
        t.string('author', 200);
        t.text('body').notNullable();
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.index('application_id');
    });

    await make('careers_interviews', (t) => {
        t.increments('id').primary();
        t.integer('application_id').notNullable().references('id').inTable('careers_applications').onDelete('CASCADE');
        t.timestamp('starts_at').notNullable();
        t.string('mode', 12).notNullable().defaultTo('video'); // video, in_person, phone
        t.string('place', 300);
        t.string('panel', 300);
        t.string('status', 24).notNullable().defaultTo('scheduled'); // scheduled, accepted, reschedule_requested, done
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.index('application_id');
    });

    await make('careers_offers', (t) => {
        t.increments('id').primary();
        t.integer('application_id').notNullable().references('id').inTable('careers_applications').onDelete('CASCADE');
        t.string('position', 200).notNullable();
        t.date('start_date');
        t.text('note');
        t.string('status', 12).notNullable().defaultTo('offered'); // offered, accepted, declined
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.index('application_id');
    });

    await make('careers_scorecards', (t) => {
        t.increments('id').primary();
        t.integer('application_id').notNullable().references('id').inTable('careers_applications').onDelete('CASCADE');
        t.integer('reviewer_id').references('id').inTable('hr_users').onDelete('SET NULL');
        t.integer('rating').notNullable();
        t.string('recommendation', 12).notNullable(); // strong_yes, yes, no, strong_no
        t.text('comments');
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.index('application_id');
    });

    await make('careers_job_alerts', (t) => {
        t.increments('id').primary();
        t.string('email', 254).notNullable();
        t.string('department', 100);
        t.string('location', 100);
        t.string('token', 64).notNullable().unique(); // confirm and unsubscribe links
        t.timestamp('confirmed_at');
        t.timestamp('unsubscribed_at');
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.index('email');
    });

    await make('careers_templates', (t) => {
        t.string('stage', 30).primary();
        t.string('subject', 200).notNullable();
        t.text('body').notNullable();
        t.timestamp('updated_at').defaultTo(knex.fn.now());
    });

    await make('careers_email_log', (t) => {
        t.increments('id').primary();
        t.string('to_email', 254).notNullable();
        t.string('subject', 300).notNullable();
        t.string('kind', 30).notNullable();
        t.boolean('sent').notNullable().defaultTo(knex.raw('false'));
        t.string('error', 300);
        t.integer('application_id');
        t.timestamp('created_at').defaultTo(knex.fn.now());
        t.index('created_at');
    });

    await make('careers_audit', (t) => {
        t.increments('id').primary();
        t.integer('hr_user_id');
        t.string('action', 40).notNullable(); // e.g. cv_view, cv_download, stage_change
        t.integer('application_id');
        t.string('detail', 300);
        t.timestamp('created_at').defaultTo(knex.fn.now());
    });
};

/** @param { import("knex").Knex } knex */
exports.down = async function (knex) {
    for (const name of [
        'careers_audit', 'careers_email_log', 'careers_templates', 'careers_job_alerts', 'careers_scorecards',
        'careers_offers', 'careers_interviews', 'careers_messages', 'careers_applications', 'careers_email_codes',
        'careers_documents', 'careers_candidates', 'careers_jobs', 'hr_users',
    ]) {
        await knex.schema.dropTableIfExists(name);
    }
};
