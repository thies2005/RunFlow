<p align="center">
  <img src="Web/public/icons/app-icon-192.png" width="96" height="96" alt="RunFlow app icon">
</p>

<h1 align="center">RunFlow</h1>

<p align="center"><strong>Train with a plan. Understand your progress.</strong><br>An offline-first Android training app with an optional self-hosted Next.js web platform.</p>

<p align="center">
  <a href="https://github.com/thies2005/RunFlow/releases/latest"><strong>Download stable</strong></a> ·
  <a href="https://github.com/thies2005/RunFlow/releases/tag/development">Latest beta</a> ·
  <a href="#get-started">Self-host web</a> ·
  <a href="android/README.md">Android app</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="https://github.com/thies2005/RunFlow/issues">Report an issue</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPLv3-blue" alt="License: GPLv3"></a>
  <a href="https://github.com/thies2005/RunFlow/releases/latest"><img src="https://img.shields.io/github/v/release/thies2005/RunFlow" alt="Latest stable release"></a>
  <a href="https://github.com/thies2005/RunFlow/actions/workflows/android.yml"><img src="https://github.com/thies2005/RunFlow/actions/workflows/android.yml/badge.svg" alt="Android CI"></a>
</p>

> [!NOTE]
> **Help test RunFlow on Google Play**
>
> RunFlow for Android is currently in **Google Play Testing** on the way to a public Play Store release (Google requires 12 testers opted in for 14 days during Closed Testing before unlocking the public listing). To test it on Google Play:
>
> 1. Join the [testing Google Group](https://groups.google.com/g/thies2005) (or comment on a [GitHub issue](https://github.com/thies2005/RunFlow/issues) to be added to the internal test list).
> 2. Open the [Google Play opt-in page](https://play.google.com/apps/internaltest/4699566186721833992) and click **Become a tester**.
> 3. Install RunFlow from Google Play, try out offline planning, GPS recording, and Health Connect sync, and [report bugs or feedback](https://github.com/thies2005/RunFlow/issues).
>
> Use the same Google account for the group, the opt-in page, and the Play Store app on your Android device (if you use multiple Google accounts in your browser, open the opt-in link in an Incognito tab). Prefer direct APKs? Signed releases are always available on [GitHub Releases](https://github.com/thies2005/RunFlow/releases/latest) (and trackable via Obtainium — see [docs/releases/README.md](docs/releases/README.md)).

RunFlow brings training plans, GPS workout recording, performance analytics, and recovery tracking together for runners, cyclists, swimmers, and triathletes. The native Kotlin/Compose Android app works **fully offline** (on-device plan engine, Health Connect import & workout export, local BYOK AI Coach, and local backups) and optionally syncs with your self-hosted Next.js web platform.

**Android 10+ · Open source (GPLv3) · Material 3 · Offline-first · Self-hosted web optional**

## What you can do

| | Features |
|---|---|
| **Plan your training** | Build and adapt plans for 17 race types on-device or on the web, organize a training calendar, and edit structured workouts. |
| **Record and export** | Follow guided GPS workouts with voice cues, auto-pause, `.fit`/`.zwo` export, and opt-in **Health Connect workout export** (syncs to Strava without a server). |
| **Analyze fitness** | Track VDOT, race predictions, CTL/ATL/TSB (PMC), TRIMP, cycling eFTP/MMP power curves, and synchronized telemetry streams. |
| **Track recovery** | Sync sleep, HRV, and resting HR via Health Connect (or log manually) with a daily readiness engine and adapted-workout guidance. |
| **Coach & automate** | Use the **on-device BYOK AI Coach** (OpenAI, Anthropic, Gemini, or custom OpenAI-compatible endpoints), optional Strava / Intervals.icu sync, and private or public MCP tools. |

## A look inside

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/screenshots/android-dashboard.png" width="220" alt="RunFlow Android dashboard with weekly volume, fitness score, form status, and marathon goal progress"><br><strong>Your day</strong></td>
    <td align="center" width="33%"><img src="docs/screenshots/android-plan.png" width="220" alt="RunFlow Android training plan showing marathon countdown, adherence, and weekly workouts"><br><strong>Your plan</strong></td>
    <td align="center" width="33%"><img src="docs/screenshots/android-analytics.png" width="220" alt="RunFlow Android analytics showing run and bike volume with CTL/ATL/TSB PMC chart"><br><strong>Fitness &amp; PMC</strong></td>
  </tr>
</table>

<details>
<summary>More screenshots: GPS recording, athlete profile &amp; web health dashboard</summary>

<p align="center">
  <img src="docs/screenshots/android-record.png" width="220" alt="RunFlow Android GPS workout recorder with sport selector, auto-pause, and voice coach">
  <img src="docs/screenshots/android-athlete.png" width="220" alt="RunFlow Android athlete profile showing VDOT, heart rate thresholds, cycling FTP, and personal records">
</p>

<p align="center">
  <img src="docs/screenshots/web-health.png" width="760" alt="RunFlow web health and readiness dashboard showing daily readiness score, HRV, sleep, steps, water, and nutrition">
</p>

</details>

## Planning, analytics and coaching

**Planning & coaching**
- AI-generated training plans for **17 race types** — 5K to 24-hour and backyard ultras, plus sprint→Ironman triathlons — with a multi-race season timeline and conflict engine.
- **Structured Workouts v2**: nested step/repeat blocks with per-step pace / HR / power / RPE targets, planned TSS, `.zwo` export for Zwift/MyWhoosh (with MyWhoosh catalog matching), FIT export on Android, and **Intervals.icu** workout sync (including Huawei watch sync).
- Day-to-day **`/calendar`** view for executing plans, and **`/plan-advanced` studio** for hands-on editing: drag-and-drop weeks, phase blocks, week copy/paste, interactive plan-change preview/apply/undo, and live PMC projection.
- Plan adaptation after races, workout execution compliance badges, and threshold recalibration.

**Analytics**
- Running: VDOT & race predictions, **two-metric VO2max calibration** (best-effort VDOT from activities vs. Swain HR-based estimate), TRIMP load, CTL/ATL/TSB (PMC), grade-adjusted pace, 7-zone HR model, and synchronized stacked telemetry streams.
- Cycling: power-stream sync from Strava, **eFTP**, MMP power curves, NP/IF/VI, bike TSS, efficiency factor & decoupling, split run/ride/combined PMC.

**Health & recovery**
- Health data (resting HR, HRV, sleep, body composition, nutrition, supplements, fasting) with a **daily readiness engine** (including partial readiness scoring and split-sleep coalescing on Android) and adapted-workout recommendations.
- Health Connect integration on Android; manual logging everywhere else.

**AI & automation**
- Multi-provider AI coach chat and activity feedback with tier routing, fallback chains, **bring-your-own-key**, token metering, and daily quotas.
- Strava OAuth + webhook sync (including watts streams), Intervals.icu sync, push notifications, reminder e-mails.

**MCP — use RunFlow from Claude, Gemini or any MCP client**
- **Private MCP at `/mcp`** (Paid-Premium users): 36 coaching tools (read fitness/analytics/season compliance, create & mutate plans and structured workouts, preview/apply/undo plan changes) behind OAuth 2.1 with PKCE and dynamic client registration.
- **Public MCP at `/mcp/public`**: stateless plan generation, VDOT pace calculation and plan export URLs — no account needed, rate-limited to 10 requests/hour.

Full details: [docs/MCP_API.md](docs/MCP_API.md).

## Architecture

| Layer | Technology |
|---|---|
| Web app + API | Next.js 15 (App Router) + React 19, server components + service-layer architecture |
| Database | PostgreSQL 16 + Prisma 7 (72 models) |
| Auth | NextAuth v5 (credentials + Strava OAuth); JWT for the mobile API; OAuth 2.1/PKCE for MCP |
| Caching / rate limiting | Redis 7 (optional — degrades gracefully without it) |
| Styling | Tailwind CSS 4 |
| Monitoring | Sentry |
| Android app | Kotlin 2.2, Jetpack Compose, Room v22 (offline-first), WorkManager, Health Connect (import & export) |

The **plan engine is the web engine only** (server-side when signed in, on-device port otherwise). The classic on-device Daniels engine was removed in v2.3.0.

## Repository layout

```
Web/          Next.js app: UI (src/app), API routes (src/app/api), engines (src/lib),
              Prisma schema & migrations (prisma/), Docker & deploy files
android/      Native Kotlin/Compose Android app (Gradle, Room, Health Connect)
docs/         Project documentation — start at docs/README.md for the index
```

## Get started

```bash
cd Web
cp .env.example .env      # then set at minimum:
                          #   NEXTAUTH_URL, NEXTAUTH_SECRET, JWT_SECRET, ENCRYPTION_KEY,
                          #   POSTGRES_PASSWORD and SMTP settings for email login
docker compose up -d --build
docker compose exec app npx prisma migrate deploy
```

Set `NEXTAUTH_URL` to your public HTTPS origin (for example `https://training.example.com`), with no path, query, or credentials. Configure your reverse proxy's TLS certificate and forward requests to the app; the Android server URL must use the same origin. Plain HTTP is supported only for localhost development. Configure SMTP for email sign-in; it does not require Strava. Strava is optional: register your own application and set its callback to `https://training.example.com/api/auth/strava/callback`, then provide `STRAVA_CLIENT_ID` and `STRAVA_CLIENT_SECRET`. AI features require separately configured providers and network access.

The optional Cloudflare tunnel can be started with `docker compose --profile tunnel up -d` after setting `TUNNEL_TOKEN`; it is not needed when using a reverse proxy.

- The compose file publishes `127.0.0.1:3000` (app) and `127.0.0.1:5434` (Postgres) on loopback only — put a reverse proxy or Cloudflare Tunnel in front.
- Optional Redis (rate limiting + caches) and automated `pg_dump` backups are configured in the compose file.
- For Coolify deployments see [COOLIFY_DEPLOY.md](COOLIFY_DEPLOY.md) (adds a one-shot migrator, reminder and feedback-queue cron services).
- Full environment-variable reference and operations guide: [Web/DOCUMENTATION.md](Web/DOCUMENTATION.md).

## Development

### Web (from `Web/`)

```bash
npm ci --legacy-peer-deps
npx prisma generate && npx prisma db push   # local Postgres via DATABASE_URL
npm run dev                                  # next dev --turbo on :3000
npm test                                     # Jest unit tests
npm run test:integration                     # API integration tests
npx tsc --noEmit                             # TypeScript typecheck
npm run lint
npm run build
```

### Android (from `android/`)

Requires JDK 17; SDK path comes from local `android/local.properties` or SDK environment variables (`ANDROID_HOME` / `ANDROID_SDK_ROOT`).

```bash
./gradlew assembleRelease                                                  # release APK (signing via gitignored key.properties)
./gradlew :app:compileDebugKotlin testDebugUnitTest lintDebug              # compile, unit tests, and lint
```

Pre-push checklist for Android changes: compile check, unit tests, and lint all green.

## Documentation

| Document | Contents |
|---|---|
| [docs/README.md](docs/README.md) | **Index of all documentation** (current vs. archived) |
| [Web/DOCUMENTATION.md](Web/DOCUMENTATION.md) | Full web reference: architecture, data models, metrics formulas, API, deployment |
| [docs/MCP_API.md](docs/MCP_API.md) | MCP servers: tools, OAuth 2.1 flow, client setup for Claude/Gemini |
| [Web/MOBILE_API.md](Web/MOBILE_API.md) | Native Android app ↔ server protocol (JWT, sync, App Links) |
| [android/README.md](android/README.md) | Android app: features, architecture, build & signing |
| [docs/android-offline.md](docs/android-offline.md) | Offline-first Android design and optional self-hosted sync |
| [docs/releases/README.md](docs/releases/README.md) | Android release channels, signing verification, and Obtainium setup |
| [Privacy Policy](https://thies2005.github.io/RunFlow/privacy-policy.html) | Android, Health Connect, and BYOK AI privacy policy ([source](docs/privacy-policy.html)) |
| [COOLIFY_DEPLOY.md](COOLIFY_DEPLOY.md) | Production deployment on Coolify |
| [CODING_STANDARDS.md](CODING_STANDARDS.md) | Code conventions for web and Android |
| [AGENTS.md](AGENTS.md) | Notes for coding agents working in this repo |

## License

SPDX-License-Identifier: GPL-3.0-or-later

RunFlow is licensed under the GNU General Public License, version 3 or (at your
option) any later version. See [LICENSE](LICENSE). Existing third-party code
retains its respective notices and licenses.
