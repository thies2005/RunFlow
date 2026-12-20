# Reproduce the training week checks

These scripts create and delete synthetic accounts, add an insert constraint temporarily and populate thousands of rows. Use a disposable machine-local cluster with no external integrations, secrets or production configuration. The commands below run from Web on Linux. Use a private, empty /tmp/week and a separate PostgreSQL-owned /tmp/week-pg. Do not reuse existing directories or an existing database.

1. Use Node 24 (tested 24.24.0), npm ci --legacy-peer-deps and Chromium (156.0.8078.149 here). Install playwright 1.66.1, axe-core 4.11.0 and smtp-server 3.22.0 under a temporary prefix. Set NODE_PATH to that prefix's node_modules and CHROMIUM_PATH to the local Chromium executable.
2. As an unprivileged PostgreSQL user, initdb a new UTF-8 cluster and start PostgreSQL 15.20 listening only on 127.0.0.1 port 56429 with shared_preload_libraries=pg_stat_statements. Use private authentication, UTC and database runflow_qa. Enable pg_stat_statements in that database. Set DATABASE_URL to its loopback PostgreSQL URL including port, with no query parameters. The local role needs to read data_directory and own the fixtures.
3. Set the following in a private shell. Use freshly generated temporary passwords for QA_PASSWORD, SMTP_USER and SMTP_PASS. SMTP_HOST is 127.0.0.1, SMTP_PORT is 2549, SMTP_SECURE is false and SMTP_FROM is a synthetic sender. The sink consumes and discards all messages.

```sh
set -eu
umask 077
export QA_PGDATA=/tmp/week-pg QA_OUT=/tmp/week/results
export NEXTAUTH_URL=https://127.0.0.1:3449 AUTH_TRUST_HOST=true NEXT_TELEMETRY_DISABLED=1
export AUTH_URL="$NEXTAUTH_URL"
export AUTH_SECRET="$(openssl rand -base64 32)"
export NEXTAUTH_SECRET="$AUTH_SECRET"
export ENCRYPTION_KEY="$(openssl rand -base64 32)"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=127.0.0.1' \
  -addext 'subjectAltName=IP:127.0.0.1' -keyout /tmp/week/key -out /tmp/week/cert
export QA_CERT_SPKI="$(openssl x509 -in /tmp/week/cert -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256 -binary | openssl base64 -A)"
mkdir -p "$QA_OUT"
verify_week_database() {
  test "$(psql "$DATABASE_URL" -XAtc "select current_database(),inet_server_addr(),inet_server_port(),current_setting('data_directory')")" = 'runflow_qa|127.0.0.1|56429|/tmp/week-pg' || exit 1
}
verify_week_database
npx prisma db push
npx prisma generate
verify_week_database
npx tsx scripts/seed-design-qa.ts
# db push installs the schema but skips the SQL triggers. Run once on this fresh cluster.
verify_week_database
{ echo 'BEGIN;'; sed -n '/^UPDATE "Goal"/,$p' prisma/migrations/20261205010000_plan_workout_revisions_and_local_dates/migration.sql; } | psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1
verify_week_database
{ echo 'BEGIN;'; sed -n '/^CREATE FUNCTION/,$p' prisma/migrations/20261104100000_activity_change_feed/migration.sql; } | psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1
```

4. Build 3c364a87 with its own generated Prisma client and save its public directory contents under /tmp/week/prior with .next/static copied to /tmp/week/prior/_next/static. Keep those files for the installed worker test. For a comparison run, use the same local setup for each build. Start the server from the matching standalone directory with public and .next/static included. Regenerate Prisma before building the branch. Never copy a real environment file. Use the same environment in the TLS process, server and test shells.

```sh
verify_week_database
npm run build
cp -r public .next/standalone/
cp -r .next/static .next/standalone/.next/
node scripts/week-loopback.cjs &
HOSTNAME=127.0.0.1 PORT=3419 node .next/standalone/server.js &
```

5. Wait for /login on the loopback HTTPS origin. Run each scenario separately. Use the existing journey first for the baseline. The new scripts live on this branch. Coach starts another copy of the current production .next build on ports 3478/3479 with a Node preload that intercepts provider calls and rejects nonlocal sockets. Its restart kills only that subprocess. The proposal scenario intercepts the streamed assistant card and AI settings. It exercises the real plan endpoints. The privacy script supplies its own worker upgrade proxy and deliberately breaks the post-commit response. It can fall back to navigating to /login after verifying sign-out when the redirect host is outside the browser allowlist.

```sh
verify_week_database && node scripts/athlete-e2e.cjs --journey
verify_week_database && node scripts/week-coach.cjs
verify_week_database && node scripts/athlete-e2e.cjs --proposal
verify_week_database && node scripts/week-history.cjs
verify_week_database && node scripts/week-plan.cjs
verify_week_database && node scripts/week-privacy.cjs
verify_week_database && node scripts/athlete-e2e.cjs --controls
verify_week_database && node scripts/athlete-e2e.cjs --axe
verify_week_database && node scripts/athlete-e2e.cjs --profile
```

The history and plan fixtures target Saturday 2026-12-19 UTC. Use that date in a disposable environment for exact replay. The Sunday December 20 rerun also accepts the same long run as today’s prescription. The history fixture mixes relative activity dates with fixed US DST and New Year sentinels. A different date can reorder the sample or put entries outside the current Calendar view. The profile uses a separate 10,000-activity mix with five sports and temporary historical rows. Leave the database idle for the counter deltas. Profile output contains one JSON record per observation and separate geometry lines. Use the median by path and phase. The scripts intentionally leave synthetic accounts in this disposable database for investigation. Stop the local processes, retire the cluster and discard the temporary keys when finished.
