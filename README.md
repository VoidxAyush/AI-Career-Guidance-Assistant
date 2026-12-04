# AI-Career-Guidance-Assistant

## Supabase sign-in and saved data

CareerBuddy is a static HTML app. Its sign-in uses Supabase Auth; account-owned data is stored in Supabase Postgres and protected by row-level security (RLS). The browser receives only the project's public publishable/anon key. Never put a Supabase service-role key in this repository or in browser code.

### One-time setup

1. Create a Supabase project. In `supabase-config.js`, replace `YOUR_PROJECT_ID` and `YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY` with the project URL and public client key from the Supabase project's API settings. This key is intentionally public; RLS is the security boundary.
2. From the repository root, link the Supabase CLI to your project and apply the database migration:

   ```sh
   supabase login
   supabase link --project-ref YOUR_PROJECT_ID
   supabase db push
   ```

3. In Supabase Authentication settings, enable Google, email/password, and email OTP (magic-link) sign-in. Configure Google OAuth with Supabase's callback URL (`https://YOUR_PROJECT_ID.supabase.co/auth/v1/callback`). Set the Supabase Site URL and allowed redirect URLs to the actual page URL, including its path (for GitHub Pages project sites, that includes `/<repository>/`); add your local development URL while testing. Email links and confirmation emails must redirect to an allowed URL.
4. Deploy the three authenticated Edge Functions:

   ```sh
   supabase functions deploy record-activity
   supabase functions deploy admin-metrics
   supabase functions deploy delete-account
   ```

   They use Supabase's server-side `SUPABASE_SERVICE_ROLE_KEY` and verify the caller's session. Do not copy that key into `supabase-config.js`.
5. To see the in-app metrics panel, sign up with your own account, find its user ID in Supabase Authentication, then add it as a site administrator in the SQL Editor:

   ```sql
   insert into public.admin_users (user_id)
   values ('YOUR_AUTH_USER_UUID');
   ```

   The panel reports registered accounts, total sign-ins, sign-ins today (UTC) and over 7 days, and unique active users over 7 days. Activity is stored as one aggregate row per account per day; sign-in increments are throttled to one per account every 10 minutes.

### Data and privacy

- Google and email authentication credentials are managed by Supabase Auth; CareerBuddy never stores passwords.
- Quiz history contains the stream and recommended career/course summaries, not quiz answers or chat transcripts.
- Saved items and feedback are account-scoped by RLS. Sign-in/activity metrics and the protected admin panel are restricted to the configured site administrator.
- Existing browser-saved items and the latest local quiz result are not uploaded automatically. A signed-in user can explicitly import them from the Dashboard.
- Deleting an account removes its profile, quiz history, saved items, feedback, and activity rows through foreign-key cascades.
- Theme and accessibility preferences remain local to the browser.

For local testing, serve the repository over HTTP (for example `python -m http.server 8000`) and add that origin to Supabase's allowed redirect URLs. Opening `index.html` directly as a `file://` URL is not supported for OAuth.