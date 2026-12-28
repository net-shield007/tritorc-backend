/**
 * Packaging page (/tools/packaging): the quote requests customers send, and the catalogue of boxes, tool sizes,
 * packing rules and stickers the team keeps on the dashboard's Packaging page.
 *
 * Only adds tables; safe to run twice.
 *
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.up = async function (knex) {
    if (!(await knex.schema.hasTable('packaging_requests'))) {
        await knex.schema.createTable('packaging_requests', function (table) {
            table.increments('id').primary();
            table.string('status', 20).notNullable().defaultTo('new'); // new | sales | quoted | closed
            table.string('outcome', 10); // won | lost, once closed
            table.string('assignee', 80); // the sales region
            table.string('erp_quote', 80);
            table.string('reason', 500);
            table.string('company', 200).notNullable();
            table.string('contact_name', 200).notNullable();
            table.string('email', 254).notNullable();
            table.jsonb('details').notNullable(); // customer, delivery, notes, selection, lines, shipment
            table.jsonb('history').notNullable();
            table.integer('rev').notNullable().defaultTo(1); // goes up with each change, so two people cannot overwrite each other
            table.binary('snapshot'); // JPEG of the packed boxes
            table.string('ip', 64);
            table.timestamp('created_at').defaultTo(knex.fn.now());
            table.timestamp('updated_at').defaultTo(knex.fn.now());
            table.index('created_at');
        });
    }

    // One row (id 1). No row yet means the page uses its built-in lists.
    if (!(await knex.schema.hasTable('packaging_catalog'))) {
        await knex.schema.createTable('packaging_catalog', function (table) {
            table.integer('id').primary();
            table.integer('rev').notNullable();
            table.jsonb('data').notNullable(); // { packages, tools, rules, stickers }
            table.string('updated_by', 254);
            table.timestamp('updated_at').defaultTo(knex.fn.now());
        });
    }
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.down = async function (knex) {
    await knex.schema.dropTableIfExists('packaging_catalog');
    await knex.schema.dropTableIfExists('packaging_requests');
};
