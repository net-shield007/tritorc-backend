# Deploying questionnaires and calculator settings

Nothing here moves old data: the new features only **add four new tables plus two for questionnaires**. Existing tables are not touched. There is no old data to copy; the calculators start on built-in version 1 and the first publish becomes version 2.

## What the migrations create

| Migration | Tables |
|---|---|
| `20261204120000_create_questionnaire_submissions.js` | `questionnaire_submissions`, `questionnaire_attachments` |
| `20261204130000_create_calculator_settings.js` | `calculator_config_versions`, `calculator_config_drafts`, `calculator_audit`, `calculator_images` |

Both check `hasTable` first, so running them twice is safe. This branch is built on `feat/legacy-lead-replies`, so `migrate:latest` also applies any of its migrations (`lead_email_log`, `visits`, ...) that the database has not seen yet.

## Steps

1. **Back up the database** (RDS snapshot, or `pg_dump`).
2. **Merge the three branches**
   - tritorc-backend: `feat/questionnaire-submissions` (merge `feat/legacy-lead-replies` first if it is not on main)
   - tritorc-leads-frontend: `feat/questionnaires-and-calculator-settings`
   - tritorc-website: `vinay/questionnaires-flange-viewer-20261204` (also contains the unmerged tube-tools-removal commits)
3. **Run the migration against the production database**, from a machine that can reach it, with the production DB values in `.env` (`DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_SSL=true` for RDS):
   ```
   cd tritorc-backend
   npm ci
   npx knex migrate:status     # lists what is pending
   npm run migrate             # knex migrate:latest
   npx knex migrate:status     # all should be "Completed"
   ```
   Check the tables: `\dt questionnaire_* calculator_*` in psql (6 tables).
4. **Deploy the backend** (App Runner). Set these environment variables:
   - `QUESTIONNAIRE_NOTIFY_TO`: who gets an email for each questionnaire (falls back to `LEAD_NOTIFY_TO`)
   - the existing `SMTP_*`, `MAIL_FROM`, `JWT_SECRET`, `DB_*`
5. **Deploy the website**: `LEAD_API_URL` must point at the backend (the rewrites for `/api/questionnaire`, `/api/config`, `/api/image` use it). Restore `.env.local` Strapi values in the hosting environment as before.
6. **Deploy the leads dashboard**: set `NEXT_PUBLIC_API_BASE_URL` (backend) and `NEXT_PUBLIC_SITE_URL` (website address, used by the Preview button).

## Check it worked

- Website: open `/tools/hot-tap-questionnaire`, fill the company name, submit. You should see "Questionnaire sent to TRITORC", and an email arrives.
- Dashboard → **Questionnaires**: the submission is listed with all answers.
- Dashboard → **Calculators** → Torquing: change a value, Save draft, Preview, then Review and publish with a note. Version 2 appears in History, and `/tools/bolt-torquing-calculator` shows the new value.

## Rollback

- Calculator values: in the dashboard, History → restore an earlier version (admin only). This is the normal way to undo.
- Remove the tables completely: `npx knex migrate:rollback` (undoes the last batch, dropping the new tables and their data; take a backup first). Older backend code ignores the extra tables, so rolling back the app does not require rolling back the database.

## Common problems

- `relation "questionnaire_submissions" does not exist`: step 3 was not run against this database.
- Dashboard says "signed out": log in again; the classic and new dashboards share the same backend token.
- Submissions fail with 413: attachments are limited to 5 files, 5 MB each, 15 MB total.
