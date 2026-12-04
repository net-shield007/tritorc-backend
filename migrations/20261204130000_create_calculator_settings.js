/**
 * Settings for the website's four calculators (torque, tension, expander, reference), edited from the
 * leads dashboard (Calculators). One draft per calculator, every published version kept, an activity
 * log, and the pictures staff upload.
 *
 * Only adds tables; safe to run twice.
 *
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.up = async function (knex) {
    if (!(await knex.schema.hasTable('calculator_config_versions'))) {
        await knex.schema.createTable('calculator_config_versions', function (table) {
            table.increments('id').primary();
            table.string('product', 20).notNullable(); // torque | tension | expander | reference
            table.integer('version').notNullable();
            table.jsonb('config').notNullable();
            table.string('note', 300).notNullable();
            table.string('created_by', 254).notNullable();
            table.integer('changes').notNullable().defaultTo(0);
            table.timestamp('created_at').defaultTo(knex.fn.now());
            table.unique(['product', 'version']);
        });
    }

    if (!(await knex.schema.hasTable('calculator_config_drafts'))) {
        await knex.schema.createTable('calculator_config_drafts', function (table) {
            table.string('product', 20).primary();
            table.jsonb('config').notNullable();
            table.string('updated_by', 254).notNullable();
            table.timestamp('updated_at').defaultTo(knex.fn.now());
        });
    }

    if (!(await knex.schema.hasTable('calculator_audit'))) {
        await knex.schema.createTable('calculator_audit', function (table) {
            table.increments('id').primary();
            table.string('user_email', 254).notNullable();
            table.string('action', 60).notNullable();
            table.text('detail');
            table.timestamp('created_at').defaultTo(knex.fn.now());
            table.index('created_at');
        });
    }

    if (!(await knex.schema.hasTable('calculator_images'))) {
        await knex.schema.createTable('calculator_images', function (table) {
            table.string('id', 32).primary();
            table.string('content_type', 40).notNullable();
            table.binary('data').notNullable();
            table.string('uploaded_by', 254).notNullable();
            table.timestamp('created_at').defaultTo(knex.fn.now());
        });
    }
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.down = async function (knex) {
    await knex.schema.dropTableIfExists('calculator_images');
    await knex.schema.dropTableIfExists('calculator_audit');
    await knex.schema.dropTableIfExists('calculator_config_drafts');
    await knex.schema.dropTableIfExists('calculator_config_versions');
};
