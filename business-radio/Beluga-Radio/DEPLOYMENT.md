# Beluga Radio deployment

Use this guide to publish Beluga Radio from GitHub to Vercel, connect Supabase and Cloudflare R2, and test a real music upload. The deployed app is `https://business-radio.vercel.app`.

## 1. Push the project to GitHub

1. Open the project folder that contains `package.json`, `src`, and `supabase`.
2. In GitHub Desktop, choose **File → Add Local Repository**. If it is not a repository yet, create one in this folder.
3. Commit the project and choose **Publish repository**. Keep `.env.local` out of GitHub; `.gitignore` excludes it.
4. In Vercel, import that GitHub repository. Set the project root to the folder containing `package.json` and keep the build command as `npm run build`.

## 2. Configure Supabase

Create a Supabase project and open its **SQL Editor**. For a new database, run these migrations once, in order:

1. `supabase/migrations/202611290001_initial_schema.sql`
2. `supabase/migrations/202611290002_audio_storage.sql`
3. `supabase/migrations/202611290003_campaigns_announcements_reports.sql`
4. `supabase/migrations/202611290004_security_sync_retention.sql`

If this is the existing Supabase project, do not rerun migrations that have already succeeded. Check the migration file and database state first; migration 004 is designed to replace its policies, but a policy that was added manually may need to be removed or reconciled before rerunning.

In Supabase **Authentication → URL Configuration**, set the Site URL to `https://business-radio.vercel.app` and add that URL to the allowed redirect URLs. Add the exact Vercel preview domains you use for testing.

## 3. Create the Cloudflare R2 bucket

1. In Cloudflare, open **R2 Object Storage** and create a private bucket named `beluga-radio-audio` (or choose another name and use it consistently below).
2. Create an R2 API token with **Object Read & Write** permission scoped to this bucket only. Copy the Access Key ID and Secret Access Key when Cloudflare shows them; the secret is shown once.
3. Open the bucket's **Settings → CORS Policy** and add this policy. Replace the origins with the production domain and any exact preview or local origins you will use:

   ```json
   [
     {
       "AllowedOrigins": [
         "https://business-radio.vercel.app",
         "http://localhost:3000"
       ],
       "AllowedMethods": ["GET", "PUT", "HEAD"],
       "AllowedHeaders": ["Content-Type", "Range"],
       "ExposeHeaders": ["ETag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

   Add the exact Vercel preview URL as an allowed origin when testing a preview deployment. R2 browser uploads and playback need CORS; a blocked CORS request appears as a browser network error.

## 4. Add environment variables in Vercel

In Vercel open **Project → Settings → Environment Variables**. Add these for **Production** and **Preview**, then redeploy. The R2 credentials are private server secrets; do not add the `NEXT_PUBLIC_` prefix.

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Project URL from Supabase → Project Settings → API |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Publishable key from Supabase → Project Settings → API (legacy anon key also works) |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role secret; server only |
| `R2_ACCOUNT_ID` | Cloudflare account ID |
| `R2_ACCESS_KEY_ID` | Access Key ID from the bucket-scoped R2 token |
| `R2_SECRET_ACCESS_KEY` | Secret Access Key from the R2 token |
| `R2_BUCKET_NAME` | `beluga-radio-audio` or your chosen bucket name |

After adding or changing variables, open **Deployments** and redeploy the latest commit. The R2 signing code creates short-lived upload links and private playback links. Music, ad recordings and announcement recordings are stored in R2. Bank-payment receipts remain in the private Supabase Storage bucket.

## 5. Create the first platform administrator

1. Visit `https://business-radio.vercel.app/register` and create an account using an email you control.
2. In Supabase SQL Editor, promote that account (replace the example email):

   ```sql
   update public.profiles
   set platform_role = 'super_admin'
   where id = (select id from auth.users where email = 'admin@example.com');
   ```

3. Sign in at `https://business-radio.vercel.app/login`, then open `/admin`.
4. In **System settings**, enter the bank transfer information you want business owners to see.

## 6. Upload and test music

1. In Admin, open **Categories** and add a category such as “Sinhala Pop”.
2. Open **Music library → Upload audio**, choose an MP3 or other supported audio file up to 100 MB, and enter its artist and category. The upload dialog is part of the app; it should not open a browser prompt.
3. Confirm the track appears in **Music library** and the object appears in the R2 bucket under `audio/`.
4. Create a playlist, add the track, create a business and branch, and assign the playlist.
5. Open **Devices**, pair a player to the active branch, copy the one-time credential, and open the player link on the device. Enter the credential and confirm the assigned track plays.

If upload fails, check the latest Vercel function log for missing R2 variables, check that the token can read and write the selected bucket, and confirm the R2 CORS origin exactly matches the URL in the browser. If the player cannot fetch audio, allow `GET` in the bucket CORS policy and redeploy the latest build.

## 7. Verify the production app

- `/admin` opens for the signed-in platform administrator; `/business` shows only the signed-in user's assigned workspace.
- Adding a business opens the designed Beluga dialog rather than a browser prompt.
- A music upload creates an object in R2 and a matching `audio_assets` and `tracks` record in Supabase.
- The paired player downloads its assigned audio and plays while online; playback and heartbeat events synchronize after reconnecting.
- Business members cannot access another business's records or a player's audio without an authorized device credential.
- A payment review issues an activation code only after approval; test this with a test business before using real bank details.

## Troubleshooting

- **“Your account is waiting for an invitation”**: the email is valid but is not assigned to a business. To enter `/admin`, promote your account to `super_admin` in Supabase and sign in again.
- **Upload says R2 is not configured**: check the exact four `R2_...` variable names in Vercel and redeploy.
- **Upload gets a network/CORS error**: add the exact site origin and `PUT`/`GET` methods to the R2 CORS policy. Do not include a trailing slash in an origin.
- **No audio plays after upload**: check that the track has an active category/playlist assignment and that the device is paired to an active branch with an active subscription.
- **Vercel still shows the old interface**: confirm the latest commit is on the connected deployment branch and that the production deployment completed successfully. Then hard-refresh the page.

Official Cloudflare references: [R2 S3 API credentials and endpoint](https://developers.cloudflare.com/r2/get-started/s3/), [R2 bucket CORS](https://developers.cloudflare.com/r2/buckets/cors/), and [R2 presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/).
