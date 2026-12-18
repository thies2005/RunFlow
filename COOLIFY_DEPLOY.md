# Deploying RunFlow on Coolify

This guide walks you through deploying RunFlow (frontend + PostgreSQL database + Redis + automated backups) on [Coolify](https://coolify.io) using the included `Web/docker-compose.coolify.yml`.

> **Existing deployment not affected.** The original `Web/docker-compose.yml` remains available for standalone Docker Compose / Cloudflare Tunnel setups. `Web/docker-compose.coolify.yml` is tailored for Coolify.

---

## What gets deployed

| Service | Description |
|---|---|
| `app` | Next.js standalone server (port 3000, proxied by Coolify); runs `prisma migrate deploy` on boot before starting `server.js` |
| `db` | PostgreSQL 16 database (internal network only) |
| `redis` | Redis 7 with password auth (`REDIS_PASSWORD`, internal network only) |
| `backup` | Automated `pg_dump` every 6 hours, keeps 4 weeks / 6 months (in-app backup scheduler is disabled via `DISABLE_IN_APP_BACKUP=true`) |
| `reminder-cron` | Polls `/api/cron/reminders` on a schedule (read-only root FS) |
| `feedback-queue-cron` | Polls `/api/internal/process-feedback-queue` on a schedule (read-only root FS) |

---

## Prerequisites

- A running Coolify instance (v4.x or later)
- Your GitHub repository connected as a Source in Coolify
- A server added to Coolify with Docker installed

---

## Step 1 — Create a new resource

1. In the Coolify sidebar, click **Projects** and open (or create) your project.
2. Click **+ New Resource**.
3. Select **Docker Compose**.
4. When asked for the source, choose **Git Repository** and pick your GitHub repo (`thies2005/run-flow` or your fork).
5. Set the **branch** to your target deployment branch (e.g. `master` or `coolify`).

---

## Step 2 — General configuration

After the resource is created you land on the **Configuration → General** page.

| Field | Value |
|---|---|
| **Build Pack** | `Docker Compose` |
| **Base Directory** | `/Web` |
| **Docker Compose Location** | `/docker-compose.coolify.yml` |
| **Domains** | Set your desired domain, e.g. `https://runflow.yourdomain.com` — or click **Generate Domain** for a free `*.sslip.io` subdomain |

> `SERVICE_FQDN_APP` in the compose file tells Coolify that the `app` service on port 3000 is the container to attach your domain to. You do **not** need to configure host ports manually.

---

## Step 3 — Environment Variables

Go to **Configuration → Environment Variables** and add the following. Required fields are marked with `*`.

### Database & Redis (required)

| Variable | Example / Notes |
|---|---|
| `POSTGRES_USER` | `runflow` (superuser / migration role) |
| `POSTGRES_PASSWORD` `*` | Generate a strong password — e.g. `openssl rand -base64 32` |
| `POSTGRES_DB` | `runflow` |
| `REDIS_PASSWORD` `*` | Required by `redis` and `app` — e.g. `openssl rand -base64 32` |

> `DATABASE_URL` and `REDIS_URL` are assembled automatically inside the compose file.

#### Optional least-privilege (`NOSUPERUSER`) app DB role

By default, `app` connects with `POSTGRES_USER` / `POSTGRES_PASSWORD` for backwards compatibility with existing volumes. For hardened installs, create a dedicated `NOSUPERUSER` role in PostgreSQL and set `APP_DB_USER` and `APP_DB_PASSWORD`:

```sql
CREATE ROLE runflow_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD 'strong-app-password';
GRANT CONNECT ON DATABASE runflow TO runflow_app;
GRANT USAGE, CREATE ON SCHEMA public TO runflow_app;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO runflow_app;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO runflow_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO runflow_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO runflow_app;
```

| Variable | Default / Notes |
|---|---|
| `APP_DB_USER` | Falls back to `POSTGRES_USER` (`runflow`) when unset |
| `APP_DB_PASSWORD` | Falls back to `POSTGRES_PASSWORD` when unset |

### Application (required)

| Variable | How to generate / Notes |
|---|---|
| `NEXTAUTH_SECRET` `*` | `openssl rand -base64 32` |
| `NEXTAUTH_URL` `*` | Your full public URL — e.g. `https://runflow.yourdomain.com` |
| `AUTH_TRUST_HOST` | Set to `true` in compose by default so Auth.js trusts Coolify's Traefik proxy headers |
| `ENCRYPTION_KEY` `*` | 32-byte base64 key: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `JWT_SECRET` `*` | `openssl rand -base64 32` (min 32 chars) |
| `CRON_SECRET` `*` | `openssl rand -hex 20` |
| `ADMIN_USERNAME` `*` | e.g. `admin` |
| `ADMIN_PASSWORD_HASH` `*` | Preferred bcrypt hash of your admin password (e.g. `node -e "console.log(require('bcryptjs').hashSync('YOUR_PASSWORD', 12))"`). Escape `$` as `$$` if pasting directly into compose; in Coolify's UI enter the literal hash. (`ADMIN_PASSWORD` is still accepted for legacy compatibility, but `ADMIN_PASSWORD_HASH` is strongly recommended.) |
| `DISABLE_IN_APP_BACKUP` | Set to `true` in compose by default because the dedicated `backup` sidecar handles scheduled `pg_dump` runs |

> Compatibility note: Auth.js v5 also understands `AUTH_URL` / `AUTH_SECRET`, while RunFlow's compose and validation flow use `NEXTAUTH_URL` / `NEXTAUTH_SECRET` alongside `AUTH_TRUST_HOST=true`.

### Memory & Build Tuning (optional — defaults shown)

Default limits are tuned for modest VPS nodes and can be overridden via environment variables:

| Variable | Default | Scope | Notes |
|---|---|---|---|
| `NODE_MAX_OLD_SPACE_SIZE` | `2048` | Runtime (`app`) | Node.js heap ceiling in MB (`NODE_OPTIONS=--max-old-space-size=...`) |
| `APP_MEMORY_LIMIT` | `3G` | Runtime (`app`) | Docker `deploy.resources.limits.memory` |
| `APP_MEMORY_RESERVATION` | `512M` | Runtime (`app`) | Docker `deploy.resources.reservations.memory` |
| `BUILD_MAX_OLD_SPACE_SIZE` | `4096` | Build (`Dockerfile` ARG) | Node.js heap ceiling in MB during `npm ci` and `npm run build` |
| `NEXT_BUILD_CPUS` | `2` | Build (`next.config.mjs`) | Next.js parallel build worker count |

### JWT token expiry (optional — defaults shown)

| Variable | Default |
|---|---|
| `JWT_ACCESS_EXPIRY` | `24h` |
| `JWT_REFRESH_EXPIRY` | `30d` |

### Strava integration (optional)

Create an app at [strava.com/settings/api](https://www.strava.com/settings/api) first.

| Variable | Notes |
|---|---|
| `STRAVA_CLIENT_ID` | Numeric App ID from Strava |
| `STRAVA_CLIENT_SECRET` | Client Secret from Strava |
| `STRAVA_VERIFY_TOKEN` | Any random string — used to verify the callback when the subscription is created |
| `STRAVA_WEBHOOK_SECRET` | `openssl rand -hex 32`. Required for webhooks: Strava does not sign its event POSTs, so the secret travels in the callback URL (see below) |
| `STRAVA_WEBHOOK_SUBSCRIPTION_ID` | Optional. Extra check that rejects events from another push subscription |

### Push notifications / VAPID (optional)

Generate a VAPID key pair once:

```bash
npx web-push generate-vapid-keys
```

| Variable | Notes |
|---|---|
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | The public key output |
| `VAPID_PRIVATE_KEY` | The private key output |

### Email / SMTP (optional)

| Variable | Example |
|---|---|
| `SMTP_HOST` | `smtp.gmail.com` |
| `SMTP_PORT` | `587` |
| `SMTP_SECURE` | `false` (for STARTTLS) or `true` (for SSL/465) |
| `SMTP_USER` | Your email address |
| `SMTP_PASS` | App password (not your login password) |
| `SMTP_FROM` | `RunFlow <no-reply@yourdomain.com>` |

### Nutrition API — FatSecret (optional)

Register at [platform.fatsecret.com](https://platform.fatsecret.com/api/).

| Variable | Notes |
|---|---|
| `FATSECRET_CLIENT_ID` | From FatSecret developer portal |
| `FATSECRET_CLIENT_SECRET` | From FatSecret developer portal |

### Error tracking — Sentry (optional)

| Variable | Notes |
|---|---|
| `SENTRY_DSN` | From your Sentry project settings |
| `NEXT_PUBLIC_SENTRY_DSN` | Same DSN (needed at build time for client-side Sentry) |

> If using Sentry, also set `NEXT_PUBLIC_SENTRY_DSN` as a **Build Variable** (not just a runtime env var) so it gets baked into the Next.js client bundle during the Docker build.

---

## Step 4 — Persistent Storage

Coolify manages volumes declared in the compose file automatically. The following named volumes will be created:

| Volume | Used by |
|---|---|
| `postgres_data` | PostgreSQL data directory |
| `backups` | Automated database backups (shared by `backup` and `app`) |
| `redis_data` | Redis persistence (`appendonly yes`) |

No additional action needed — Coolify handles these on first deploy.

---

## Step 5 — Deploy

Click **Deploy** (top-right). Coolify will:

1. Clone your repository from the configured branch.
2. Build the Docker images (`Web/Dockerfile` and `Web/Dockerfile.sidecars`).
3. Start `db` and `redis` and wait for both to be healthy.
4. Start `app` (which runs `prisma migrate deploy` safely on boot, then launches `node server.js`), `backup`, `reminder-cron`, and `feedback-queue-cron`.
5. Assign your domain and provision a TLS certificate automatically.

Build notes:
- Docker build uses Next.js standalone output with BuildKit cache mounts.
- Prisma client generation runs in the builder stage and is cache-mounted.
- On low-memory servers, lower `BUILD_MAX_OLD_SPACE_SIZE` (e.g. `2048`) and `NEXT_BUILD_CPUS` (e.g. `1`).

You can watch progress under the **Deployments** tab and live logs under **Logs**.

---

## Step 6 — Verify

Once the deploy shows as **Running**, open your domain in a browser. You should see the RunFlow login page.

To confirm the database migrations applied successfully, check the `app` container startup logs in Coolify's **Logs** tab — look for Prisma's migration confirmation before the Next.js server starts listening on port `3000`.

---

## Strava webhook setup (after first deploy)

If you enabled Strava, register the webhook callback with Strava's API once your domain is live. Put the `STRAVA_WEBHOOK_SECRET` value in the callback URL: Strava does not sign its event POSTs, and RunFlow answers HTTP 403 to any event that arrives without it.

```bash
curl -X POST https://www.strava.com/api/v3/push_subscriptions \
  -F client_id=YOUR_STRAVA_CLIENT_ID \
  -F client_secret=YOUR_STRAVA_CLIENT_SECRET \
  -F "callback_url=https://runflow.yourdomain.com/api/webhooks/strava?token=YOUR_STRAVA_WEBHOOK_SECRET" \
  -F verify_token=YOUR_STRAVA_VERIFY_TOKEN
```

Strava allows one subscription per app, so changing the callback URL (for example after rotating the secret) means deleting the existing subscription and creating it again:

```bash
curl -X DELETE "https://www.strava.com/api/v3/push_subscriptions/SUBSCRIPTION_ID?client_id=YOUR_STRAVA_CLIENT_ID&client_secret=YOUR_STRAVA_CLIENT_SECRET"
```

A new subscription gets a new ID. If `STRAVA_WEBHOOK_SUBSCRIPTION_ID` is set, update it to that ID or remove the variable, otherwise every event is rejected.

---

## Redeploying

Every push to your configured branch can trigger an automatic redeploy. Enable this in Coolify under **Configuration → Git Source → Auto Deploy on Push**.

On each redeploy, `app` runs `prisma migrate deploy` before starting `server.js` to apply any new migrations automatically.

---

## Differences between this and the original docker-compose.yml

| Feature | `docker-compose.yml` (original) | `docker-compose.coolify.yml` |
|---|---|---|
| Reverse proxy | Cloudflare Tunnel (`tunnel` service) | Coolify's built-in Traefik proxy |
| Migrations | Separate `migrator` one-shot service | Runs `prisma migrate deploy` on `app` boot |
| Host port mappings | Loopback-only: `127.0.0.1:3000:3000`, `127.0.0.1:5434:5432` | None (all internal) |
| HTTPS / TLS | Via Cloudflare | Auto-provisioned by Coolify |
| Backup volume | Bind mount `./backups` (with `permissions-fixer`) | Named volume `backups` |
| `container_name` | Explicit names | Omitted (Coolify manages naming) |

The `Dockerfile` is **identical** for both deployments.
