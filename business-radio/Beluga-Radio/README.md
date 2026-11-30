# Beluga Radio

Beluga Radio is a multi-tenant web platform for centrally managed music, branch playback, advertising campaigns, scheduled announcements, manual bank-transfer subscriptions and playback reports. The browser player runs independently at `/player/[deviceId]` and caches authorized audio for offline use.

This repository implements the first web release. It does not include the planned Windows/Tauri or Android players.

## Run locally

Use Node.js 20.9 or newer.

```powershell
npm install
Copy-Item .env.example .env.local
npm run dev
```

Run `npm run build` to check the production build. GitHub Actions runs this check on pushes and pull requests to `main`.

With Supabase configured, `/admin` and `/business` require a signed-in account and live database access. Without configuration, those routes show a setup page instead of fake records. `/player/demo-device` is a clearly labeled, non-persistent preview.

## Configure Supabase

Set these values in `.env.local`:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (or `NEXT_PUBLIC_SUPABASE_ANON_KEY`)
- `SUPABASE_SERVICE_ROLE_KEY` for server-side device authentication, signed audio delivery, heartbeats and playback-event synchronization
- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET_NAME` for private music, campaign and announcement audio storage. These values are server-only; never use the `NEXT_PUBLIC_` prefix.

The service-role key is read by the server route only. Never add it to a `NEXT_PUBLIC_` variable or commit it.

Apply the migrations in order to a new Supabase project:

1. `supabase/migrations/202611290001_initial_schema.sql`
2. `supabase/migrations/202611290002_audio_storage.sql`
3. `supabase/migrations/202611290003_campaigns_announcements_reports.sql`
4. `supabase/migrations/202611290004_security_sync_retention.sql`

Register the first administrator account, then promote it through the trusted Supabase SQL editor:

```sql
update public.profiles
set platform_role = 'super_admin'
where id = (select id from auth.users where email = 'admin@example.com');
```

Business owners must register before an administrator can create their business. Create the business using the owner's sign-in email, then add branches. Pair a player to an active branch from Admin → Devices and enter its one-time credential at `/player/[deviceId]`. Only a SHA-256 hash is stored in the database.

The migrations create private Supabase storage for payment receipts and include legacy audio bucket policies. The current audio upload and player delivery flows use Cloudflare R2 for music, ad recordings and announcement recordings. Migration 004 also installs the `pg_cron` retention job for heartbeat history. Configure Supabase Auth email delivery and production storage limits before inviting customers.

Create a private R2 bucket, scope an R2 API token to that bucket, and configure bucket CORS for your production site. The full Vercel, Supabase and R2 setup steps are in [DEPLOYMENT.md](DEPLOYMENT.md).

For GitHub and Vercel setup, follow [DEPLOYMENT.md](DEPLOYMENT.md).

## Web features implemented

- Email/password authentication, role-checked admin/business routes, tenant-scoped database access and sign-out.
- Admin management for businesses, branches, devices, music, categories, global playlists and smart rules, campaign schedules, announcement schedules, subscription plans, platform settings and bank-payment review.
- Campaign creation with business/branch targeting, start/end times, priority, daily limits, weekday and operating-window rules, song/minute/fixed-time schedules, pause/resume and completed-playback proof.
- Hourly, special and emergency announcements with branch targets, language/voice metadata, date bounds, weekday and hourly/interval/selected-hour/custom-time schedules, interruption choice, recording uploads and browser-generated time speech.
- Branch setup, branch editing, registered-user manager assignment, playlist creation/editing/copying/assignment, volume and offline settings, payment submission, receipt upload and activation-code redemption.
- Manual payment approval with audit history and one-time activation-code issue/redeem flows. Active subscription entitlements and branch limits are checked in database functions/triggers and again by the player service.
- Device-specific hashed credentials, authorization against active branch/business/subscription status, signed private audio URLs, heartbeat/cache reporting and idempotent event synchronization.
- Browser playback with playlist order/shuffle/repeat, volume, song-boundary fades, campaign scheduling, announcement priority, local event history and recovery after network loss.
- Device-namespaced IndexedDB audio cache, SHA-256 validation, a 250 MiB download budget (music before ads before announcement recordings), expiry clamping to subscription and campaign dates, and cleanup of expired/obsolete device assets after a successful configuration sync.
- Live admin summaries and playback reports, business/branch reports, completed advertisement proof, heartbeat-aware device online/offline status and CSV/print-to-PDF exports.

## Known web-release limits

- Smart playlist rules select global playlists by one condition at a time: local time, business type, category, or a dated occasion/season. The highest-priority match takes precedence over the branch assignment.
- The browser player fades the end and start of tracks using the saved transition duration; it does not overlap audio streams for a true crossfade.
- Branch managers must register before an owner can assign or remove them by sign-in email. Invitation emails and a searchable member list are not included.
- Browser speech availability and voice quality depend on the device. Pre-recorded audio is the dependable choice for Sinhala and Tamil. Generated speech uses the browser's installed voices.
- Reports use synchronized playback events and heartbeat snapshots; historical uptime/offline hours and billing notifications are not calculated. Admin system-wide summaries are available on the Reports page.
- The web player must remain open in a browser. Background startup/service behavior belongs to the future desktop/mobile players.

## Before commercial launch

This workspace is not connected to the live Supabase or Cloudflare accounts behind the existing Vercel URL. Configure the Vercel environment values, apply any migrations missing from the database, create the R2 bucket and CORS policy, then complete the upload and deployment checks in [DEPLOYMENT.md](DEPLOYMENT.md). The source includes R2 signing and browser-upload support; a successful live upload still depends on your Cloudflare credentials and bucket policy.
