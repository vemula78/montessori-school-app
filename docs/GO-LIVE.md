# Go-live handoff: from the demo to the real school app

This is a click-by-click guide for the person who will switch the real app on. You do not need to be a
developer, but you will paste a few commands into the Terminal on a Mac. Allow about two hours.
Do the steps **in order**. Work on **test settings first** (no real money, no real parents) and only do step 12
when the school is ready.

Companion documents: [OWNERSHIP.md](OWNERSHIP.md) (who owns which account, and the school's own web address),
[COST-CASE.md](COST-CASE.md) (what the Pro plan costs against the current vendor) and
[RUNBOOK-BREACH.md](RUNBOOK-BREACH.md) (what to do if data may have leaked or a key was exposed).

The public demo at the site root keeps working the whole time. The real app lives in the `app/` folder and
opens at the same address with `/app/` added.

## Read this first: what is secret and what is not

| Value | Public or secret | Where it goes |
|---|---|---|
| Supabase **Project URL** | public | `app/config.js` |
| Supabase **anon public** key (long text starting `eyJ...`, or `sb_publishable_...`) | public | `app/config.js` |
| VAPID **public** key | public | `app/config.js` |
| Supabase **service_role** key (or any key starting `sb_secret_`) | **SECRET - never copy it anywhere** | nowhere. You will never need it. |
| Supabase **database password** | secret | your password manager only |
| Razorpay **Key ID** | semi-public (it is shown to the payer's browser) | step 8 secrets |
| Razorpay **Key Secret** | **secret** (shown once) | step 8 secrets, password manager |
| Razorpay **webhook secret** | **secret** | step 6 and step 8, password manager |
| VAPID **private** key | **secret** | step 8 secrets, password manager |
| `CRON_SECRET` | **secret** | steps 5 and 8, password manager |
| Gmail **app password** (sign-in emails) | **secret** | step 3 (Supabase SMTP form), password manager |
| `HEALTHCHECK_URL` (optional nightly-job check) | secret (anyone with it can ping) | step 5, password manager |
| Backup disk-image password | **secret** | step 15, password manager |
| Each bus's GPS tracking login (`GPS_<KEY>_USER`, `GPS_<KEY>_PASSWORD`) | **secret** | step 16 secrets, password manager |
| `GPS_SERVER_URL`, `GPS_PROVIDER` (the tracking server's address and kind) | not secret, but only as function secrets | step 16 |

Rules that keep children's data safe:

1. Everything in `app/config.js` is downloaded by every visitor, so only the three public values may go in it.
2. Never paste a secret into a file inside this folder, into an email or a chat. Secrets go only into the
   Supabase "secrets" command (step 8) and your password manager.
3. If you ever paste the wrong key into `app/config.js`, the app refuses to start and tells you. Treat that key
   as leaked: create a new one in the dashboard.
4. The repository is public. Before every commit run `npm run scan`; it must say PASS.

## Before you start

You need:

- A Mac with this project folder, and **Node 22 or newer** (`node -v` shows the version).
- The **Supabase command-line tool**: in Terminal run `brew install supabase/tap/supabase`.
- A **password manager** (open it now; you will save about eight values).
- The **school's Gmail account** (it sends the sign-in codes, step 3) with **2-Step Verification on** and a recovery
  phone number that the school holds (see [OWNERSHIP.md](OWNERSHIP.md)).
- A GitHub account that can push to this repository.

## Step 1. Create the database project

1. Go to **supabase.com** and sign in (or create an account).
2. Click **New project**.
3. Choose the organisation. **Name:** anything recognisable, for example `school-app`.
4. **Database password:** click **Generate a password**, then **copy it into your password manager now**.
5. **Region:** choose **South Asia (Mumbai) - ap-south-1**. This keeps the families' data in India. It
   cannot be changed later.
6. **Plan:** Free (for the pilot). Click **Create new project** and wait about two minutes.

## Step 2. Copy the two public values into `app/config.js`

1. In the project, click the **gear icon (Project Settings)** at the bottom left, then **API** (or **Data API / API Keys**).
2. Copy **Project URL** (looks like `https://abcdxyz.supabase.co`).
3. Copy the key labelled **anon** / **public** (or **Publishable key**).
   **Do not copy the `service_role` / secret key.** If you cannot tell which is which: the anon key is the one marked "public".
4. Open `app/config.js` in a text editor and paste the two values between the quotes:
   `supabaseUrl: 'https://abcdxyz.supabase.co'` and `supabaseAnonKey: '...'`. Leave the rest for now.
5. Note the **Project ref**: the first part of the URL (`abcdxyz`). You need it in step 4.

## Step 3. Sign-in by emailed code

Parents and staff sign in with a 6-digit code sent by email. A password is optional (anyone can set one in **Account**; step 13); the app never uses password sign-up, and the principal never sees or sets anyone's password.

1. **Authentication > Providers > Email**: switch it **on**; leave **Confirm email ON** (do **not** switch it off: with it off, anyone could create an account with a staff member's email address without proving they own the mailbox, and be given that staff role); set **Email OTP expiration** to **600** seconds; Save.
2. **Authentication > Email Templates**: there are two templates to change, **Magic Link** and **Confirm signup**. In **both**, replace the body so it contains the code, for example:

   ```
   <h2>Your school app sign-in code</h2>
   <p>Enter this code in the app: <strong>{{ .Token }}</strong></p>
   <p>It works once and expires in 10 minutes. If you did not ask for it, ignore this email.</p>
   ```
   The text `{{ .Token }}` must be there exactly, in both. A new parent's first sign-in uses "Confirm signup"; later sign-ins use "Magic Link". Save each.
3. **Send the codes through the school's Gmail account.** Without your own sender, Supabase's shared sender allows
   only a handful of emails per hour.
   1. Sign in to the school's Gmail account on a computer. Open **myaccount.google.com > Security**. Check
      **2-Step Verification** is **On** (app passwords do not exist without it).
   2. On the same page search for **App passwords** (or open `myaccount.google.com/apppasswords`). App name:
      `School app sign-in`. Click **Create**. Google shows a 16-letter password **once**: copy it into the password
      manager now.
   3. Supabase: **Project Settings > Authentication > SMTP Settings** (or **Authentication > Emails > SMTP**): switch on
      **Custom SMTP** and enter: **Sender email** = the school's Gmail address; **Sender name** = the school's name;
      **Host** `smtp.gmail.com`; **Port** `465`; **Username** = the school's Gmail address; **Password** = the
      16-letter app password (no spaces). Save.
   4. **Deliverability test:** sign in to the app once each with a Gmail, a Yahoo and an Indian-provider mailbox
      (for example a Rediffmail, Jio or Airtel address a staff member uses). Each code must arrive within a minute and
      not in Spam. Gmail signs its own mail, so no SPF/DKIM setup is needed for this sender.
   5. **Never change the Google password of this account, or turn off its 2-Step Verification, without doing steps
      3.3.2 and 3.3.3 again at once.** Google cancels every app password when either happens, and from that moment
      nobody can receive a sign-in code (staff who set a password in **Account** can still sign in; step 13).
   6. Gmail's own sending limit applies (Google's help page "Gmail sending limits" gives about 500 emails a day for an
      ordinary account; check the current figure there). Past it, Gmail stops sending for about a day.
   7. Later, if the school has its own domain (step 9a), a transactional email service on that domain is the next
      step up from Gmail (for example Brevo's free plan; check its current daily limit).
4. **Authentication > URL Configuration**: set **Site URL** to the app's address with `/app/` at the end: the school's
   own address from step 9a (for example `https://app.<the school's domain>/app/`), or, until that exists, the
   GitHub Pages address from step 9. Click **Add URL** under **Redirect URLs** with the same address. Save.
5. **Authentication > Rate Limits**: Supabase limits how many emails it sends per hour (30 an hour by default once your
   own sender is on; check the number shown on that page). For the enrolment fortnight raise **Rate limit for sending
   emails** to about **150 an hour**, then set it back. This stays inside Gmail's daily limit only if the slips are
   handed out a class at a time (step 10).

## Step 4. Create the tables (one-time, from Terminal)

Open **Terminal**, then:

```
cd "/path/to/the/project folder"
supabase login
supabase link --project-ref <your project ref from step 2>
supabase db push
supabase db diff --linked
```

- `supabase login` opens a browser window; approve it.
- `supabase link` asks for the **database password** from step 1.
- `supabase db push` creates all tables and security rules (Phase 3 adds the learning tables and the **private `child-photos` bucket**). Say **Y** when asked.
- `supabase db diff --linked` must print **nothing** (or "No schema changes found"). If it prints SQL, stop and send it to the developer.

After the push, open **Storage** in the dashboard and check there is a bucket called `child-photos` and that it says **Private** (not Public). If it is public, stop and send a screenshot to the developer. Do not add any storage policies by hand: photos are only ever written and read through the `command` function.

## Step 5. Switch on the scheduler (reminders and clean-up)

1. **Database > Extensions**: search for `pg_cron` and switch it **on**; search `pg_net` and switch it **on**.
2. Make up a long random value for `CRON_SECRET` (for example run `openssl rand -hex 24` in Terminal). Save it in your password manager.
3. **SQL Editor > New query**: paste these two lines, replace `<ref>` with your project ref and `<same value as CRON_SECRET>` with the value you just made, and click **Run**. They store the functions address and the secret in the database's Vault so the nightly job can call the reminder function:

   ```sql
   select vault.create_secret('https://<ref>.supabase.co/functions/v1','functions_url');
   select vault.create_secret('<same value as CRON_SECRET>','cron_secret');
   ```
   Run each line once only. Later, **Database > Cron Jobs** should list `cron-daily` (08:00 India time every day) and `cron-trips` (every 15 minutes). `supabase db push` (step 4) creates both; they use the same two Vault values. From Phase 3 the daily run also does three photo and retention steps (`photosConsentSweep`, `retention`, `photosCleanup`); each shows its counts in the run's report, and nothing extra needs scheduling.
4. **How you learn that the nightly job failed.** Every daily run leaves one line in the **Audit log** ("Nightly job
   ran" or "Nightly job failed: ..."). The principal's home page lists it under **Needs attention** when the last run
   failed, when no run has reported for 26 hours (a wrong secret, a missing Vault value or a paused project all look
   like that), or when no run has ever reported. The morning after step 8, the item "No nightly job result recorded
   yet" must be gone.
5. **Optional, recommended: an email when the job does not run at all.** The home page only helps when someone opens
   it. A free "dead-man" check emails you when the job stays silent:
   1. Create an account at **healthchecks.io** with the school's Gmail address (free plan; check its current terms).
   2. **Add Check**: name `school nightly job`; **Schedule**: Cron `0 8 * * *`, time zone `Asia/Kolkata`;
      **Grace time** 2 hours. Save. Copy its **ping URL** (it starts `https://hc-ping.com/`) into the password manager.
   3. Under **Integrations**, keep email to the school's Gmail address (add the developer too, if they agree).
   4. Add `HEALTHCHECK_URL=<the ping URL>` to the `supabase secrets set` command in step 8 (or, later, run
      `supabase secrets set HEALTHCHECK_URL=<the ping URL>` and `supabase functions deploy cron-daily`).
   The job pings it after every daily run (to `<ping URL>/fail` when a step failed). Only the names of failed steps
   are sent, never anyone's data.

## Step 6. Razorpay (online fee payments) in TEST mode

1. Go to **razorpay.com**, sign up, and verify your email and phone.
2. In the dashboard make sure the **Test Mode** switch (top) is **on**. Everything below is done in Test Mode.
3. **Account & Settings > API Keys > Generate Test Key**. **Copy the Key ID and the Key Secret into your password manager at once** (the secret is shown only once).
4. **Account & Settings > Webhooks > Add New Webhook**:
   - **URL:** `https://<your project ref>.supabase.co/functions/v1/rzp-webhook`
   - **Secret:** invent a random 32-character value (for example `openssl rand -hex 16`) and save it in your password manager.
   - **Events:** tick `payment.captured`, `payment.failed`, `order.paid`, `refund.created`, `refund.processed`.
   - Click **Create Webhook**.

## Step 7. Notification keys (push alerts)

Do this **before the first family signs up**. Without the keys, the nightly job keeps each fee reminder as "not pushed"
and pushes it on a later run once the keys exist (up to six days late; after that the reminder only shows inside the
app). With the keys in place from the start, every reminder goes out on its day.

In Terminal: `node scripts/vapid-keys.mjs`. It prints a **public** and a **private** key.

- Paste the **public** key into `app/config.js` as `vapidPublicKey`.
- Save the **private** key in your password manager (it goes into step 8).

## Step 8. Store the secrets and deploy the server functions

In Terminal, put your own values in place of the `<...>` parts (one command; keep it on one line):

```
supabase secrets set RAZORPAY_KEY_ID=<key id> RAZORPAY_KEY_SECRET=<key secret> RAZORPAY_WEBHOOK_SECRET=<webhook secret> APP_GATEWAY_MODE=test VAPID_PUBLIC_KEY=<vapid public> VAPID_PRIVATE_KEY=<vapid private> VAPID_SUBJECT=mailto:<the school's email> CRON_SECRET=<the same CRON_SECRET as step 5>
supabase functions deploy
```

**Do not set `PUSH_TEST_ORIGINS` in the cloud.** It is for local tests only and loosens a safety check on notification addresses; leave it unset.

**Do not set `RAZORPAY_API_BASE` in the cloud.** It exists only for testing on a developer's Mac against a pretend payment server; in the cloud the real Razorpay address must be used, so leave it unset.

`APP_GATEWAY_MODE=test` must match the `rzp_test_` key; the server refuses to start if a test key is used in live mode or the other way round.
Then check **Edge Functions** in the dashboard: you should see `command`, `pay-create-order`, `pay-verify`, `pay-status`, `rzp-webhook`, `cron-daily` and `admin-accounts`.

## Step 9. Publish the app

1. Run `npm test` and `npm run scan` - both must be green / PASS.
2. Commit `app/config.js` (it holds only public values) and push the main branch to GitHub. GitHub Pages publishes it within a minute.
3. Open the app's address (for now the GitHub Pages address: repository **Settings > Pages** shows it; add `app/`).
   You should see the sign-in page (not a "not connected" page).
   The public demo at the site root must still show its yellow "demo data only" ribbon.

## Step 9a. Put the app on the school's own address (before any parent installs it)

Installed home-screen apps, notification sign-ups and saved sign-ins all belong to the exact web address. If the
address changes after families have installed the app, every family must reinstall, sign in again and turn
notifications on again. So fix the address **before the first invite slip is printed**. A short address
(for example `app.<the school's domain>`) is also much easier to type from a slip.

First move the repository into the school's own GitHub organisation ([OWNERSHIP.md](OWNERSHIP.md), part 3): that also
changes the address, so do both before families arrive.

1. **Buy a domain** in the school's name, with the school's Gmail account as the registrar login (any Indian or
   international registrar; price: check current price). If the school already owns a domain, use a sub-address of it.
2. **DNS:** in the registrar's DNS settings add a record: **Type** `CNAME`, **Name** `app`, **Value**
   `<the GitHub organisation's name>.github.io` (without the repository name). Wait up to an hour.
3. **GitHub:** repository **Settings > Pages > Custom domain**: type `app.<the school's domain>`, click **Save**
   (GitHub adds a file called `CNAME` to the repository itself). When the DNS check shows a green tick, tick
   **Enforce HTTPS**.
4. Open `https://app.<the school's domain>/app/`: the sign-in page must appear, with a padlock in the address bar.
5. **Supabase: Authentication > URL Configuration**: set **Site URL** to `https://app.<the school's domain>/app/`;
   under **Redirect URLs** add the same address and remove the old GitHub Pages one. Save.
6. **Razorpay** (step 6 and the live-mode item in step 12): put the new address as the school's website.
7. Tell the developer the new address. The server functions accept requests from any address, so nothing changes
   there.

## Step 10. Set up the school and the first staff login (the principal)

The database starts empty. One generated script loads the school's profile, the academic year, the programmes, the fee heads and the staff list (at least the principal), and optionally the bus routes. After that the principal manages everything in the app.

In Terminal, in the project folder:

```
cp supabase/first-run.example.json first-run.json
node scripts/first-run-sql.mjs first-run.json > first-run.sql
```

1. Open `first-run.json` in a text editor (it is kept out of the repository, so real details are safe there) and replace **every** value:
   - `school`: `name`, `address`, `phone`. Leave `weeklyOffs` as `[0, 6]` (Sunday and Saturday) unless the school differs. Leave the number prefixes (`INV`, `RCP`, `RFD`) unless the school wants others. `lateFeeRule` may stay `null` (no late fees) until the school decides.
   - `academicYears` and `currentAcademicYearId`: for example `AY2026-27` from `2026-06-01` to `2027-05-31`. The current id must be one of the years listed.
   - `programs`: one entry per class group (`id`, `name`, `ageRange`). Use ids without spaces, like `prog-toddler`.
   - `staff`: the principal first (`"role": "admin"`), then the accountant, teachers and drivers (roles: `admin`, `teacher`, `accountant`, `driver`). Every person except a driver needs the **exact email they will sign in with**. Give each teacher the `programIds` they teach. Phone numbers go in `phone`.
   - `routes`: leave `[]` if the school has no bus; otherwise each route needs `id`, `name`, `busNo`, `driverId` (a driver from `staff`), `transportFeePaise` and its `stops` (name and latitude/longitude). Money is whole **paise** (Rs 4,500 is `450000`).
2. Run the second command above. It checks everything and prints a problem in plain words if something is wrong (for example a missing principal email); fix the file and run it again. It writes `first-run.sql`.
3. Supabase dashboard > **SQL Editor > New query**: paste the whole of `first-run.sql` and click **Run**. **Run it once only:** a second run fails with `CONFLICT` and changes nothing.
4. Open the app address from step 9 on a computer, enter the principal's email, type the code from the email. You land on the principal's home page. (The sign-in is linked to the staff record automatically.)
   **Staff not in `first-run.json`:** **Staff, classes & routes > Import from a CSV** adds many at once (columns First name, Last name, Role, Email, Phone, Classes; the screen offers a blank file). Check the preview, then confirm. There are no passwords to hand out: each person opens the app, types their email and the emailed code, and lands in their role. Ask each of them to set a password under **Account** afterwards (step 13).
5. In the app: **Import data** to load the children list (CSV saved from the old system's Excel export), then **Import data > Outstanding fees**. Set up **Fee structures**, then **Invite codes** to issue one single-use code per family and **Print slips**. Hand each slip to the right parent.
   **Hand out the slips one class a day, not all at once.** Every first sign-in sends an email code, and both Supabase
   (step 3.5) and Gmail (step 3.3) limit how many go out per hour and per day. If families enrol together at school,
   ask them to use their mobile data rather than the school Wi-Fi: Supabase also limits sign-ins from one internet
   connection (about 30 every 5 minutes).
6. Parents: open the app address, enter their email, enter the emailed code, then the invite code and one child's date of birth, then read and accept the privacy notice. The slip's fourth step asks them to install the app (step 11).

When you are done, delete `first-run.json` and `first-run.sql` from the project folder (they hold real names and emails; both are ignored by git, but there is no reason to keep them).

## Step 11. Install the app on phones (needed for notifications on iPhone)

On iPhone and iPad, notifications work only when the app is on the Home Screen (iOS 16.4 or newer).

1. Open the app address in **Safari** (not inside WhatsApp or another app).
2. Tap **Share** (square with an arrow), scroll, tap **Add to Home Screen**, tap **Add**.
3. Open the app **from the new Home Screen icon**, sign in, go to **Settings > Notifications on this device**, tap **Turn on notifications**, and tap **Allow**.

**Android phones:** open the app address in **Chrome** (not inside WhatsApp). The app shows a card **Install the
school app** on the parent's home page and in **Settings**: tap **Install the app**, then **Install**. If the card
shows steps instead of a button, use Chrome's **⋮** menu > **Install app** (or **Add to Home screen**). Then open the
app from its new icon, go to **Settings > Notifications on this device** and tap **Turn on notifications**.

## Step 12. Before real families use it

Do these only when the school has decided to go ahead. Do not skip any.

- [ ] **Have the school's legal adviser read the privacy notice** (`src/ui/privacy.js`, version v3: it covers photos, the retention wording, and since wave 2 the absences and pick-up people, allergies and medical alerts, the annual progress report and its signatures, UPI payment reports, meeting bookings, notice files, office conversations, the service providers that receive data and the 90-day sign-in log) and the retention periods in it (fees 8 years, messages/diary/attendance/observations/progress reports 1 year after leaving, bus positions 30 days; the photo period is the school's to set). The notice currently labels them a **draft schedule**; remove that label only once the school has decided the periods and set them in Settings (next item). **Set the privacy contact** first (the school-details setting, `api.school.setDetails({privacyContact})`: the name, role and email of the person who answers privacy questions; the notice names the school office until then). A new notice version needs **four changes made together**: (1) `PRIVACY_VERSION` in `src/ui/privacy.js`; (2) `CONSENT_VERSION` in `src/domain/commands.js`, followed by `npm run sync-domain` (it refreshes the copy the server functions use); (3) a **new migration file** in `supabase/migrations/` containing `create or replace function app.consent_version() returns text language sql immutable set search_path = pg_catalog as $$ select 'v3'::text $$;` (with the new version in place of `v3`; migration `0011_wave2.sql` does this for `v3`); (4) in that same migration, `select app.refresh_photo_consent(array(select id from public.students));` so every child's photo-consent flag is judged against the new version. If any of these is missed, consents are refused or the database treats new consents as not current. Every parent accepts the new version before their children's data shows again, and photos of a child stay hidden (and the nightly sweep deletes them) until every guardian using the app has agreed to photos again. Then run `npm test` (a test fails if the first two differ), `supabase db push` and `supabase functions deploy`.
- [ ] **Retention periods must be decided and set (enforcement is built in).** After a child leaves, the daily job deletes each kind of record once its period has passed: photos (always enforced once a period is set), observations and progress records, diary notes and termly reports, attendance, messages. Fee records are never deleted by it. Get the school's decision on each period (and the legal adviser's view), then set them as the principal in **Settings > How long records are kept**. A period left empty means "not decided": nothing is deleted for it. Check the card's **due** counts before and after, and set a leaving date for any child who left without one (Phase 2 imports have none, so nothing about them can be due). Then update the notice and remove its DRAFT label.
- [ ] **Photos: decide before switching them on.** Photos are optional and need each family's photo consent (the sign-up step asks, per child; when two guardians use the app both must agree). Check with the school: who may take photos, on whose devices, and that only one child is in each photo. Confirm the **storage limit** (Free plan 1 GB; about 0.7 GB a year for 70 children at 40 photos each) and move to the Pro plan before real families (next item). A parent who turns photos off, or withdraws, has their child's photos deleted by the next job run.
- [ ] **Upgrade Supabase to the Pro plan** (Organisation settings > Billing; from 25 US dollars a month, see [COST-CASE.md](COST-CASE.md)). The Free plan **pauses after a week of inactivity (school holidays!) and keeps no backups**; do not count on the scheduled jobs to keep it awake. Leave the **spend cap** on. Upgrade **before the first family signs up**, and put a monthly reminder in the school calendar to check the invoice.
- [ ] **Backups:** after upgrading, check **Database > Backups** shows daily backups (Pro keeps 7 days), and do the first own backup and the restore check from step 15.
- [ ] **Second owners** for every account (Supabase, the Gmail account, GitHub, Razorpay, the domain): [OWNERSHIP.md](OWNERSHIP.md).
- [ ] **Read [RUNBOOK-BREACH.md](RUNBOOK-BREACH.md)** with the principal, and fill in its contact list (kept in the password manager, not in this repository).
- [ ] **Razorpay KYC:** complete the account activation (the trust/society registration, PAN, bank proof). Then in Terminal repeat `supabase secrets set` with the **live** key id and secret, a **live-mode webhook** (the same URL and events, created while Test Mode is off), and `APP_GATEWAY_MODE=live`; run `supabase functions deploy`; change `gatewayMode` in `app/config.js` to `'live'` and push.
- [ ] **Map tiles:** the bus map uses the free OpenStreetMap tile server, which is allowed only for light demo use. For real use, create a free MapTiler account (or host tiles yourself) and ask the developer to switch the tile address.
- [ ] **Email sender:** do the deliverability test in step 3.3.4 once more with the final settings. Ask every staff member to set a **password** in **Account** (step 13), so they can still sign in on a day when emailed codes do not arrive.
- [ ] **Test with two phones:** one parent, one driver; run a simulated trip, make a Rs 100 test payment in test mode, check the receipt says TEST MODE, then repeat with a live Rs 1 payment after step above and refund it from the Razorpay dashboard.
- [ ] **SMS / WhatsApp alerts** are not included (they need regulator-approved sender registration and cost money per message). Say so to parents: notifications work through the app only.

## Step 13. Administration: passwords, two-step sign-in and the account desk

Migration `0008_admin_module.sql` and the `admin-accounts` function add the principal's **Administration** screen (accounts, oversight, data requests, announcement, two-step policy) and the optional password. Do this once, after `supabase db push` (step 4) and `supabase functions deploy` (step 8) have run with this version.

1. **Authentication > Providers > Email** (or **Authentication > Policies**): set **Minimum password length** to **8**; switch **Secure password change** **off** (people who signed in with an email code have no old password to type). Save.
2. **Authentication > Email Templates**: change two more templates so they carry the code, exactly as in step 3:
   - **Reset Password** (subject "Your school app password reset code"): `<p>Enter this code in the school app to choose a new password: <strong>{{ .Token }}</strong></p><p>It expires in 10 minutes. If you did not ask, ignore this email.</p>`
   - **Invite user** (subject "You are invited to the school app"): `<p>Open the school app and sign in with this email address. You can also use this code for your first sign-in: <strong>{{ .Token }}</strong></p>`
   Save each. Without `{{ .Token }}` the reset and the staff invite cannot be completed in the app.
3. **Authentication > Multi-Factor** (or **Sign In / Providers > Multi-Factor Authentication**): check **TOTP (App Authenticator)** is **enabled**. It is part of the Free plan.
4. **Each principal and the accountant, one at a time:** sign in, open **Account > Two-step sign-in > Set up**, add the shown key to an authenticator app on their own phone (Google Authenticator, Microsoft Authenticator, 1Password …), type the 6-digit code. From that moment their account asks for a code at every sign-in. The **Administration > Accounts** desk works only for a principal who has done this.
5. **When every principal and the accountant has set it up:** a principal opens **Administration > Two-step policy** and presses **Require for all**. The server refuses while anyone privileged has no authenticator, so nobody is locked out by it.
6. **Lost phone:** another principal opens **Administration > Accounts**, finds the person and presses **Reset two-step**; the person sets up a new authenticator at their next sign-in. **If no principal can sign in** (both phones lost): Supabase dashboard > **Authentication > Users** > the principal > delete the **MFA factor** (or, in **SQL Editor**: `delete from auth.mfa_factors where user_id = (select id from auth.users where email = '<the principal''s email>');`). The principal then signs in with an email code and sets up a new authenticator on the gate screen.
7. **If the school has only one principal** (the app warns about this on the Two-step policy tab): nobody in the app can press *Reset two-step* for them, so a lost phone means the database step above. Avoid it in one of two ways before requiring two-step: (a) while setting up, type the same setup key into an authenticator on a second device kept safe (the office phone in the safe); it shows the same codes; or (b) make a second principal under **Staff, classes & routes > Staff** (role Principal, with their own email), send their invite from **Administration > Accounts**, and have them set up their own authenticator. If it happens anyway, the developer removes the factor as in step 6 after confirming by phone that the request really comes from the principal.
7. **Sign-in activity** (Administration > Oversight) is kept 90 days; the daily job deletes older entries (`signInEventsPruned` in the cron report).

## Step 14. Absences and pick-up

Migration `0009_care.sql` adds three tables: absences parents report in advance, the people a family allows to collect a child, and the pick-up log. It goes up with the same `supabase db push` as step 13 (run it once; it applies 0008 and 0009 in order), then deploy the changed functions again: `supabase functions deploy command` and `supabase functions deploy cron-daily`. Nothing to set in the dashboard.

- [x] **Privacy notice first.** Privacy notice v3 (migration 0011) covers absence reasons, the names and phone numbers of people allowed to collect a child and the pick-up log (with the wave-2 data). If any family accepted v2 in the cloud project before 0011 is pushed, they are asked again, and their children's photos stay hidden (and are deleted by the nightly sweep) until every guardian agrees to photos again.
- [ ] Tell parents: an absence reported in the app is a message to the teacher, not an approval; the teacher still marks the register. Add a person to the pick-up list only with their agreement.
- [ ] Tell teachers: **Going home** (bottom bar: **Pick-up**) records who collected each child. Someone not on the list needs a note of how the family confirmed it, and the principal sees it in the audit log.

## Step 15. Monthly backup and the termly restore check

The Pro plan keeps 7 daily copies inside Supabase. The school's own monthly copy protects against losing the
Supabase account itself. **Photos are not in any of these backups** (neither Supabase's daily copies nor this one):
if photos must survive the loss of the account, the developer has to copy the `child-photos` storage separately.

A real backup holds every child's record. Keep it encrypted, and **never** in iCloud Drive, Google Drive, Dropbox or
OneDrive (iCloud also copies the Desktop and Documents folders when "Desktop & Documents Folders" is on).

**Every month** (about 10 minutes, on the Mac where step 4 was done, with Docker running):

1. Plug in the school's backup disk (an external disk kept locked in the office).
2. In Terminal, in the project folder: `sh scripts/backup.sh /Volumes/<the disk's name>`
3. When the Supabase tool asks, type the **database password**. When macOS asks for a **new password for the disk
   image**, make one up and save it in the password manager (one entry per backup, named with the date).
4. The script lists the number of rows in every table and stops with **STOP** if the sign-in accounts or the children
   are missing (nothing is saved then: send the message, not the files, to the developer). Otherwise it saves
   `school-backup-YYYY-MM-DD.dmg` on the disk.
5. Keep the last 12 monthly files; delete older ones from the disk.

**Once a term: the restore check** (the developer, about 30 minutes). A backup that has never been restored is a hope,
not a backup.

1. Open the latest `.dmg` (double-click, type its password). It holds `schema.sql`, `data.sql`, `roles.sql` and
   `row-counts.txt`.
2. Compare `row-counts.txt` with the live database: Supabase **SQL Editor** >
   `select (select count(*) from public.students) students, (select count(*) from public.invoices) invoices, (select count(*) from public.payments) payments, (select count(*) from public.audit_log) audit, (select count(*) from auth.users) sign_ins;`
   The backup's numbers must be equal to, or a little below, today's (rows added since the backup).
3. Load it into a throw-away local database that is **not** this project's test database: a second Supabase project
   folder (`supabase init` in an empty folder, then `supabase start`; stop this project's stack first, they use the
   same ports), and then
   `psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" --single-transaction -v ON_ERROR_STOP=1 -f roles.sql -f schema.sql -c 'SET session_replication_role = replica' -f data.sql`
   (this is the order Supabase's own backup and restore guide uses; check it against the current guide).
   It must finish without an error. Count the same tables again and compare with `row-counts.txt`.
4. Then `supabase stop --no-backup` in that folder (deletes the local copy), and eject the disk image.
5. Write the date and the result in the school's IT log.

## Step 16. Bus positions from the school's GPS tracking server (not yet: wait for the developer)

Every bus already has a GPS device that reports to the school's tracking server, with one login per bus. The app can
read each bus's position from that server itself, so parents see their own child's bus in the app and the shared logins
no longer need to be handed to parents. **Do this step only after the developer says the app knows your tracking
server's software** (today the app only knows a pretend test server) **and that migration `0020_bus_gps.sql` is pushed**
(`supabase db push --linked --yes`, then `supabase functions deploy command` and `supabase functions deploy cron-daily`).

1. **Tell the developer**, by phone or in person (never by email or chat): the tracking server's web address and the
   name of the software (it is usually on its login page). Do not send a login.
2. **Choose a short name for each bus**, in capital letters, digits or `_`, for example `BUS1`, `BUS2`. In the app:
   **Staff, classes & routes > Bus routes > Edit route > Bus GPS name**: type the bus's name on its route and **Save**.
   If one login on the tracking server sees several buses, also type the bus's name or number on that server under
   **Device on the GPS server**. The login itself never goes into the app.
3. **In Terminal**, put each bus's login in as function secrets (one command; keep it on one line; one `USER` and one
   `PASSWORD` per bus name from step 2; the developer tells you the value for `GPS_PROVIDER`):

   ```
   supabase secrets set GPS_SERVER_URL=<the tracking server's https address> GPS_PROVIDER=<from the developer> GPS_BUS1_USER=<bus 1 login> GPS_BUS1_PASSWORD=<bus 1 password> GPS_BUS2_USER=<bus 2 login> GPS_BUS2_PASSWORD=<bus 2 password>
   ```

   Save the logins in the password manager too. The address must start with `https://`; the app refuses any other.
4. **Check:** start a real (not simulated) trip on one route. Within two minutes the principal's **Bus fleet** card for
   that route shows **Bus GPS: last position HH:MM**. If it shows **Bus GPS login not set**, the secret names do not
   match the bus name of step 2; **Bus GPS login refused**, the login or password is wrong; **Bus GPS server
   unreachable** or **has no recent position**, tell the developer. The home page lists any such bus under **Needs
   attention** while its trip runs.
5. **Only when every bus shows its position in the app:** change the passwords on the tracking server (so the logins
   handed to parents stop working), then repeat step 3 with the new passwords.

## If something goes wrong

| What you see | Likely cause | What to do |
|---|---|---|
| "This app is not connected yet" | `app/config.js` still empty or not pushed | step 2, then step 9 |
| Sign-in email never arrives | SMTP not set, or template lacks `{{ .Token }}` | step 3 |
| Codes stopped arriving **for everyone** | the Gmail app password was cancelled (the Google password was changed, or 2-Step Verification turned off), or Gmail's daily limit was reached | make a new app password and paste it into Supabase SMTP (step 3.3); if it is the daily limit, wait a day. Staff with a password can still sign in |
| "Too many sign-in codes have been sent" | the hourly email limit (step 3.5) or the per-connection limit | wait an hour; hand out slips a class at a time; families on mobile data, not the school Wi-Fi |
| Principal's home: "Nightly job failed: ..." | one step of the daily run reported an error | send the developer the date and the step names (also in the Audit log); the job retries the next morning |
| Principal's home: "has not reported since" or "No nightly job result recorded yet", or an email from healthchecks.io | the job did not run: wrong `CRON_SECRET`, a missing Vault value (step 5), a paused project, or the function not deployed | developer: compare the two `CRON_SECRET` copies, check Vault and `select status_code, created from net._http_response order by created desc` (kept only a few hours) |
| An Android parent sees no Install button | the page is open inside WhatsApp or another app, or the app is already installed | open the address in Chrome; use the ⋮ menu > Install app (step 11) |
| "Code expired" | more than 10 minutes passed | ask for a new code |
| Parent says "invite code not recognised" | typo, code used, or expired (14 days) | issue a new code (the old one stops working) |
| Payment taken but no receipt | browser closed before confirming | wait a minute: the app and the webhook record it; check Online settlements |
| No notifications on iPhone | app not on Home Screen | step 11 |
| Principal sees "Enter the code from your authenticator" after every sign-in | two-step is set up for this account (as intended) | open the authenticator app; lost phone: step 13.6 |
| "Require for all" is refused | a principal or the accountant has no authenticator yet | step 13.4 for that person first |
| Password reset email has no code | Reset Password template lacks `{{ .Token }}` | step 13.2 |
| Whole app empty after school holiday | free project was paused | dashboard > Restore project (and upgrade, step 12) |
| Bus fleet: "Bus GPS login not set" / "login refused" | the bus's secrets are missing, misnamed or out of date | step 16.3 with the bus name from step 16.2 |
