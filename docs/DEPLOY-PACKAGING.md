# Packaging page: how to put it live

Three repositories, in this order:

1. **tritorc-backend** (`feat/packaging`)
   - Run the migration `20261228100000_create_packaging` (`npm run migrate`). It only adds two tables:
     `packaging_requests` and `packaging_catalog`.
   - Optional setting `PACKAGING_NOTIFY_TO`: who gets an email for each quote request. Without it the email goes to
     `QUESTIONNAIRE_NOTIFY_TO`, then `LEAD_NOTIFY_TO`; with none of them set, requests only show in the dashboard.
   - Deploy.
2. **tritorc-leads-frontend** (`feat/packaging`): adds the Packaging tab (`/admin/packaging`).
3. **tritorc-website** (`vinay/packaging-tool-20261228`): adds `/tools/packaging`. If it goes live before the backend,
   the page works but "Send request" shows an error.

Everyone with a dashboard login can read requests and the catalogue; superadmin, admin and editor can change them.
Cost, supplier and weight limits in the catalogue are never sent to the website.

Tests: `node --test test/packaging.test.js` (in memory), or with `PACKAGING_TEST_PG=<url of an empty throwaway database>`
on a real Postgres. That database's packaging tables are dropped first.
