# Wayfinder College Transport

A role-aware college transport management application foundation for SJCIT. The browser app uses React, TypeScript, Vite, Tailwind CSS, Supabase Auth/Postgres/Realtime/Edge Functions, Leaflet and OpenStreetMap, html5-qrcode, and Recharts.

## Repository layout

- `frontend/` contains the Vite application, components, styles, and frontend environment example.
- `backend/supabase/migrations/` contains the versioned PostgreSQL schema, SJCIT seed data, role-scoped RLS policies, and hardening updates.
- `backend/supabase/functions/` contains Edge Functions for public access-request intake and administrator-only account invitation, trip assignment/start/end, attendance, GPS, delay checks, fee payment, and incident reporting.
- `backend/supabase/config.toml` requires verified JWTs for protected Edge Functions; the public `request-account` endpoint only accepts access requests and cannot grant access.

## Local setup

Requirements: Node.js 20 or newer, npm, and a Supabase project for production-backed workflows.

Place the original, unmodified SJCIT logo image at `frontend/public/sjcit-logo.png`. The interface references that exact file; until it is added, SJCIT text is shown as a fallback.

1. Install frontend packages with `npm install --prefix frontend`.
2. Copy `frontend/.env.example` to `frontend/.env` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` to the project's URL and publishable key (or legacy anon key). `frontend/.env` is git-ignored. The centralized client rejects secret/service-role keys; never put them in a `VITE_` variable or frontend file.
3. Apply every SQL migration in `backend/supabase/migrations/` in numeric order, using the Supabase CLI or SQL editor. Migration `202610220002_sjcit_operations.sql` seeds the 11 supplied SJCIT departments and HOD names; `202610220003_role_scope_hardening.sql` applies role and transaction hardening; `202610220004_account_provisioning.sql` adds service-role-only profile provisioning and recovery for existing Auth accounts; `202610220005_access_requests.sql` adds administrator-only access-request review; `202611120001_active_trip_gps_visibility.sql` limits browser GPS reads to authorized trips that are still active; `202612050001_transport_late_alerts.sql` adds per-student late-alert records and HOD visibility; `202612050002_transport_alert_reliability.sql` adds server-validated/idempotent GPS ingestion, trip-scoped alert jobs and progress, retryable atomic HOD notification delivery, configurable GPS validation and processing settings, optional campus arrival geofencing, cancellation handling, transactional incident, fee-payment, trip lifecycle, and attendance auditing, bounded public access-request rate limiting, and tightened role policies. Do not apply a migration until it has been reviewed and approved for the target database.
4. After the approved migrations are applied, deploy Edge Functions from `backend/supabase/functions/` with the Supabase CLI, including `request-account` and `invite-account`. The incident, payment, trip lifecycle, attendance, and public access-request functions call transaction RPCs introduced by `202612050002_transport_alert_reliability.sql`, so deploy that migration before those function versions. Supabase supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` to functions. Keep the service-role key only in the trusted Edge Function environment. `request-account` is callable without a user session but only stores a pending request; it never creates an Auth user or grants a role.
5. Public Auth sign-ups are disabled in `backend/supabase/config.toml`; confirm the equivalent setting is disabled in the deployed Supabase project's Auth settings. All account types use the same sign-in page. People can submit role-specific access requests from the sign-up page; a College Administrator reviews them under Administration → Access requests, verifies the requested role and college record, then selects Review & invite. The administrator must confirm the role-specific record (student number, parent/student link, or active HOD department) before approving. The secure invitation/provisioning function creates or links the Auth account and profile; each invited role uses the same invitation page to create a password before signing in. If the project has no College Administrator profile yet, the trusted Supabase project owner must create or invite the approved Auth user, then add its Auth UUID to `public.profiles` with role `college_admin` and `active = true` as a one-time bootstrap. This operation is for the project owner, not a public website workflow. Do not add a public administrator signup or expose a service-role key.
6. Configure a custom SMTP provider before sending Auth emails to people outside the Supabase project team. Supabase's default SMTP service only sends to project-team addresses and is currently limited to 2 messages per hour. In Supabase Authentication → SMTP Settings, enable the provider and configure its verified sender address and SMTP credentials. Never put SMTP credentials in frontend code, Vite variables, or source control. See the [Supabase custom SMTP guide](https://supabase.com/docs/guides/auth/auth-smtp).
7. Deploy the frontend to a public HTTPS URL before inviting people who use other devices; `localhost` is reachable only from the computer running the development server. Set the Supabase Edge Function secret `SJCIT_APP_URL` to the frontend origin (for example `https://transport.example.edu`, with no path). Edge Function CORS uses only this configured origin; if it is missing, browser CORS access is disabled. For local development, configure the local function environment with the local Vite origin. Add `<app-origin>/accept-invitation` and `<app-origin>/reset-password` to Supabase Authentication → URL Configuration → Redirect URLs. Add `http://localhost:5173/accept-invitation` and `http://localhost:5173/reset-password` only for local testing. The invitation function fails safely when `SJCIT_APP_URL` is unset or invalid.
7. Run the application with `npm run dev` from the repository root. `npm run build` runs strict TypeScript checking and the production Vite build.

For driver GPS and camera scanning, use localhost or HTTPS and grant browser location/camera permissions. OpenStreetMap tiles require network access.

## Live data requirement

The application does not load sample records. Without Supabase variables it shows setup instructions; with Supabase configured, users must authenticate and their role/profile and RLS-scoped database records are loaded. No sample credentials or user email addresses are included.

## Role and data security

The migrations enable RLS on application tables. `profiles.id` is a primary key and foreign key to `auth.users.id`; profile creation is deliberately not triggered for every Auth user because that would require assigning a role without college approval. An access request is not an Auth account and cannot access a dashboard. `access_requests` is readable and reviewable only by active College Administrators; the public request function can only insert pending requests. Migration `202610220004_account_provisioning.sql` provides atomic role/profile and relationship creation, and exposes its Auth lookup/provisioning functions only to `service_role`. HODs are linked to an active department, students to an unlinked active student record, and parents to a verified active student; a driver's application profile uses the same Auth UUID referenced by `trips.driver_user_id`. College Administrators may activate or deactivate account profiles; RLS checks the profile's active state so an existing Auth session cannot continue reading protected application records after deactivation. Applicants may request an account type, but only the administrator invitation/provisioning process assigns the active application role.

Student record CRUD and role provisioning belong to the College Administrator; Transport Managers handle operational records; HOD visibility is department-scoped; drivers see assigned trips; students and guardians see only related records. Attendance inserts are not granted directly to browser users; the `record-attendance` Edge Function authenticates the JWT and delegates trip/passenger checks, duplicate handling, drop-off ordering, and the audit insert to one service-role-only database transaction. Trip start and completion also combine the state change and audit record in a transaction. Incident and fee-payment transactions already include their audit writes.

The public `request-account` endpoint enforces an 8 KiB streaming request-body limit, field/role validation, pending-email deduplication, and database-serialized rate limits (3 requests per email per 24 hours; 30 per trusted source IP per hour). It uses the platform `cf-connecting-ip` header when present and falls back to a shared 100-request/hour bucket when absent. Verify that the deployed Edge gateway supplies that trusted header; distributed abuse still warrants upstream monitoring and throttling. Rate-limit counters are private to `service_role` and old counter rows are pruned in bounded batches.

The browser uses only the Supabase publishable/anon key. Never use a service-role key in Vite variables or client code. Keep Auth signup/invitation and profile provisioning restricted to an authorized administrator process. Review the SQL policies against the college's actual identity and retention requirements before using real student data.

Migration `202612060001_operational_write_hardening.sql` removes direct anonymous table privileges and makes trip, passenger, incident, assignment, and payment writes use their validated RPC/Edge Function paths. Fee creation and editing remain administrator-only; fee reads and the existing payment workflow are preserved. Open incidents are resolved through the validated replacement-vehicle workflow; resolved incident history is read-only. The migration is local and unapplied. Its manual rollback script is `backend/supabase/rollback/202612060001_operational_write_hardening.rollback.sql`; run it only with explicit approval.

### GPS delay detection and scheduling

The transport-delay workflow interprets `route_stops.planned_time` in `Asia/Kolkata`, anchored to the trip's institution-local scheduled date and moving later stops across local midnight when required. An alert is evaluated only against an active student assignment matching the trip's route, vehicle, and pickup stop. Browser GPS reports are validated server-side for trip/driver ownership, event identity and ordering, timestamp age/clock skew, coordinate range, and accuracy. These checks do **not** make browser/device coordinates impossible to spoof; use them as operational signals, not proof of a driver's physical location.

The status distinguishes on-schedule, approaching pickup, missed pickup, projected college delay, verified late arrival, completed/cancelled trip, and unavailable detection. Projection is not road-routed: when route stop times and a reached-stop timestamp exist, the system carries the observed schedule delay forward to the scheduled college arrival. It does not invent an ETA when that information is missing. A late arrival is confirmed only when GPS is inside the configured campus geofence after an explicitly scheduled college arrival; blank campus coordinates disable that confirmation. Campus coordinates must be supplied by an authorized administrator from a verified source. Notifications are in-app only, keyed uniquely to the alert, delivered before the alert is marked notified, and held in a delivery queue separate from active-trip monitoring. A completion/cancellation closes GPS monitoring but does not discard an undelivered HOD notification.

Migration `202612050002_transport_alert_reliability.sql` leaves `gps_locations.captured_at` nullable so historical rows remain available throughout a staged backfill. Readers use `captured_at` when present and fall back to the original `recorded_at`; the ingestion function writes `captured_at` for new GPS reports. After applying the migration, an authorized database operator can run bounded batches until the function returns zero:

```sql
select public.backfill_gps_capture_timestamps(500);
```

Verify completion before considering any future `NOT NULL` change; this migration intentionally does not enforce one:

```sql
select
  count(*) filter (where captured_at is null) as pending_capture_timestamps,
  count(*) as total_gps_rows
from public.gps_locations;
```

The batch function copies only `recorded_at` into missing `captured_at` values, limits each transaction to at most 5,000 rows, and uses `SKIP LOCKED`. It never changes `recorded_at` or removes GPS records. Monitoring and notification jobs use unique claim tokens; completion, retry, and progress persistence reject expired or superseded claims.

GPS ingestion enqueues work rather than recalculating all passengers for each coordinate. To enable automatic processing after deployment, first enable the Supabase `pg_cron` and `pg_net` extensions and store the service-role key in Supabase Vault under `transport_scheduler_service_role_key` (never paste it into source control or a frontend variable). Then configure a trusted scheduled call to `check-trip-delays`; the endpoint requires a service-role bearer and the function itself must have its standard Supabase `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` Edge Function secrets configured. Example SQL, to be run only by an authorized operator after reviewing the project ref and Vault entry:

```sql
select cron.schedule(
  'sjc-connect-transport-delay-check',
  '* * * * *',
  $job$
    select net.http_post(
      url := 'https://<project-ref>.supabase.co/functions/v1/check-trip-delays',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'transport_scheduler_service_role_key'),
        'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'transport_scheduler_service_role_key')
      ),
      body := '{}'::jsonb
    );
  $job$
);
```

The worker claims bounded batches with leases, skips completed/cancelled trips, records processing and notification failures, and backs off before retry. A scheduled Edge Function alone does not mean scheduling is enabled; verify the cron job and function response in the target project. SMS delivery is not implemented and would require a separately configured provider and delivery-status workflow.

## Implemented workflow

- Morning and evening trip creation with active route, vehicle, driver, student, capacity, and near-time conflict checks performed in one transaction.
- Assigned driver trip start and completion. Completion is rejected until every assigned passenger has a drop-off record.
- QR attendance for trip passengers, duplicate protection, boarding-before-drop-off validation, and server-side audit records.
- IndexedDB offline attendance outbox bound to the capturing account; event times are preserved and stable client IDs make retries idempotent.
- Driver GPS capture through the browser Geolocation API every 15 seconds during assigned active, delayed, or incident trips, with permission, HTTPS, device-location, and network error messages; capture stops when the trip is no longer active.
- Leaflet/OpenStreetMap maps on the overview and live-trips dashboards show all RLS-authorized active vans with real coordinates, route/vehicle/driver/status details, latest update time, and stale markers. Planned straight-line stop-to-stop polylines appear when route-stop coordinates are configured; these are not road-routed paths or GPS travel histories.
- RLS-filtered Supabase Realtime updates move markers without refreshing the page; browser reconnects are retried automatically, and GPS rows are not readable by browser users after a trip ends.
- Per-student transport states use the matching active route/vehicle/stop assignment and institution-local timetable. Missing required data is reported as unavailable; projected arrival delay is not road-routed, and confirmed late arrival requires configured campus-geofence evidence. These records remain separate from confirmed attendance and use atomic, idempotent HOD in-app notification delivery with retry.
- Guardian and department HOD in-app delay, missed-boarding, incident, and attendance notifications where verified account relationships exist.
- Breakdown reporting, guardian notification, trip-state update, and audit write occur in one database transaction; stable incident event IDs make client retries idempotent. Capacity-checked replacement assignment updates the active trip while keeping incident/audit history.
- Basic manual fee records and audited manual payments with transaction-level balance checks and stable client event IDs for retry safety.
- Admin management of institution identity, departments/HOD records, students, users, parent links, vehicles, routes/stops, assignments, incidents, fees, and CSV/XLSX import.
- Department-scoped HOD reports and parent/student records through database policy, not only frontend role checks.
- Responsive operational, driver, parent, student, HOD, College Administrator, and Transport Manager views; map, fleet, attendance, reports, and administrator CRUD/import workflows.

## Not production-complete yet

This codebase has not been verified against a deployed SJCIT Supabase database. Migrations/functions must be applied/deployed and tested with separate accounts for every role; SQL RLS, transaction concurrency, cron execution, and real-device GPS require a controlled Supabase/device environment. Confirm login, logout, refresh, role-specific dashboard access, invitations, existing-orphan recovery, activation/deactivation, and RLS behavior for all six roles before live use. Route polylines require actual latitude/longitude values on `route_stops`; they connect configured stops with straight segments and do not provide road routing or GPS travel histories. Remaining rollout work includes verified campus coordinates, a controlled first-admin bootstrap, SMS delivery integration, cron configuration, offline conflicting-scan resolution, retention/consent review, and driver-device GPS/camera/background testing. Mobile browsers may suspend location capture when the tab or device is backgrounded; validate supported devices and keep the driver app in the foreground during a trip. The Edge Function deployment, migrations, disabled public Auth sign-ups, email redirects, cron workflow, and RLS behavior must be verified before real college operations.