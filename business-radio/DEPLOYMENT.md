# Deploy Business Radio with GitHub and Vercel

This project needs a Supabase database before the admin and business workspaces can use live data. The Vercel setup page is intentional: it replaces the old preview dashboard so sample accounts cannot look like real customer records.

## 1. Publish the project to GitHub

1. Download and extract `Business-Radio.zip`. Open the `Business-Radio` folder and confirm that `package.json`, `src`, and `supabase` are directly inside it.
2. Install GitHub Desktop and sign in to the GitHub account that owns the repository.
3. In GitHub Desktop, choose **File → Add Local Repository**. If the extracted folder is not a Git repository yet, choose the option to create a repository there.
4. Keep the project folder as the repository root. The checked-in `.gitignore` excludes `.env` files, `node_modules`, and build output.
5. Commit the project and choose **Publish repository**. Choose private or public visibility as you prefer.

Do not upload `.env.local`, Supabase keys, payment receipts, or customer data to GitHub.

## 2. Create the Supabase project and database

1. Create a Supabase project and save its database password somewhere secure.
2. Open **SQL Editor** in Supabase.
3. Open each migration file from the repository, paste its full contents into a new SQL query, and run them in this order:
   - `supabase/migrations/202611290001_initial_schema.sql`
   - `supabase/migrations/202611290002_audio_storage.sql`
   - `supabase/migrations/202611290003_campaigns_announcements_reports.sql`
   - `supabase/migrations/202611290004_security_sync_retention.sql`
4. Confirm that all four queries complete successfully. The last migration enables the heartbeat cleanup schedule through `pg_cron`.
5. In Supabase **Authentication → URL Configuration**, set the Site URL to `https://business-radio.vercel.app` and add that production URL to the allowed redirect URLs. Add your Vercel preview URL pattern there too if you plan to test preview deployments.

The migrations create private storage buckets for audio and payment receipts. Keep them private.

## 3. Connect Vercel to GitHub

1. In Vercel, choose **Add New → Project** and import the GitHub repository.
2. Keep the project root at the folder containing `package.json`. Vercel should detect Next.js automatically.
3. In **Project Settings → Environment Variables**, add these for Production and Preview:
   - `NEXT_PUBLIC_SUPABASE_URL` — the Supabase project URL.
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — the Supabase publishable key. The legacy `NEXT_PUBLIC_SUPABASE_ANON_KEY` also works.
   - `SUPABASE_SERVICE_ROLE_KEY` — the server-only service role secret. Never prefix it with `NEXT_PUBLIC_` and never put it in GitHub.
4. Deploy the project. Whenever you add or change environment variables, redeploy so the build receives the new values.

The `/admin` and `/business` routes stay on the setup page until all three variables are present. If that page remains after deployment, check the Vercel variable names, environment scopes, and latest deployment logs.

## 4. Create the first administrator

1. Open `https://business-radio.vercel.app/register` and create an account with an email you control.
2. In Supabase SQL Editor, promote that user to platform administrator. Replace the email below:

   ```sql
   update public.profiles
   set platform_role = 'super_admin'
   where id = (select id from auth.users where email = 'admin@example.com');
   ```

3. Sign in at `https://business-radio.vercel.app/login` and open `/admin`.
4. In **System settings**, add your real bank transfer details before accepting payments.

## 5. Prepare a branch and player

1. From Admin, create a subscription plan and business, then create the business owner account/membership as prompted.
2. Sign in as the business owner and create a branch. Complete a subscription activation if the player is expected to play live audio.
3. In Admin, upload a licensed audio track and assign it to a playlist for the branch.
4. In **Devices**, pair a device with that branch. Copy the one-time credential shown after pairing.
5. Open the device player URL and enter the credential. The player stores it in that browser and caches authorized audio for offline use.

For an end-to-end payment test, submit a bank transfer from the business account, review it in Admin, approve it, and confirm that the activation code is returned once. Use a test account and staging bank instructions before processing a real payment.

## 6. Check the deployment

- `/admin` redirects signed-out visitors to login; the signed-in super-admin can load platform pages.
- `/business` shows only the signed-in user's business or assigned branches.
- Music library uploads and private receipt uploads work; signed audio URLs expire as configured.
- A paired device downloads its assigned playlist, heartbeats update device status, and playback events synchronize in batches of at most 100.
- A rejected playback event appears in the player’s “need review” list and stays on that device instead of blocking later records.
- Admin payment approval issues a one-time code; business redemption activates the permitted branches.
- Campaigns and announcements targeted to a branch appear in that branch player.
- Browser developer tools show a nonce-based Content Security Policy and no service-role key in client requests or JavaScript bundles.

This release uses Supabase Storage for audio and receipts. The separate Cloudflare R2 storage option from the original product specification still needs an R2 account, server signing integration, and deployment secrets before it can be used.
