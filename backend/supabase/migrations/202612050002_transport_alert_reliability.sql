alter type public.trip_status add value if not exists 'cancelled';

alter table public.transport_delay_settings
  add column if not exists max_gps_age_seconds integer not null default 120
    check (max_gps_age_seconds between 30 and 600),
  add column if not exists future_clock_skew_seconds integer not null default 10
    check (future_clock_skew_seconds between 0 and 60),
  add column if not exists max_gps_accuracy_meters integer not null default 100
    check (max_gps_accuracy_meters between 10 and 1000),
  add column if not exists processing_interval_seconds integer not null default 60
    check (processing_interval_seconds between 30 and 300);

alter table public.institution_settings
  add column if not exists arrival_latitude double precision,
  add column if not exists arrival_longitude double precision,
  add column if not exists arrival_geofence_meters integer not null default 150
    check (arrival_geofence_meters between 25 and 1000);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.institution_settings'::regclass
      and conname = 'institution_arrival_coordinates_pair_check'
  ) then
    alter table public.institution_settings
      add constraint institution_arrival_coordinates_pair_check
      check ((arrival_latitude is null) = (arrival_longitude is null));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.institution_settings'::regclass
      and conname = 'institution_arrival_latitude_range_check'
  ) then
    alter table public.institution_settings
      add constraint institution_arrival_latitude_range_check
      check (arrival_latitude is null or arrival_latitude between -90 and 90);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.institution_settings'::regclass
      and conname = 'institution_arrival_longitude_range_check'
  ) then
    alter table public.institution_settings
      add constraint institution_arrival_longitude_range_check
      check (arrival_longitude is null or arrival_longitude between -180 and 180);
  end if;
end;
$$;

alter table public.gps_locations
  add column if not exists client_event_id uuid,
  add column if not exists captured_at timestamptz;

create unique index if not exists gps_locations_trip_client_event_idx
  on public.gps_locations(trip_id, client_event_id)
  where client_event_id is not null;
create index if not exists gps_locations_trip_captured_idx
  on public.gps_locations(trip_id, captured_at desc);
create index if not exists gps_locations_trip_id_idx
  on public.gps_locations(trip_id, id);
create index if not exists gps_locations_pending_capture_idx
  on public.gps_locations(id)
  where captured_at is null;
create index if not exists trips_active_alert_scan_idx
  on public.trips(status, scheduled_at)
  where status in ('active', 'delayed', 'incident');

alter table public.transport_late_alerts
  add column if not exists predicted_college_arrival_at timestamptz,
  add column if not exists notification_attempts integer not null default 0
    check (notification_attempts >= 0),
  add column if not exists notification_last_error text,
  add column if not exists notification_next_attempt_at timestamptz,
  add column if not exists closed_at timestamptz;

alter table public.transport_late_alerts
  drop constraint if exists transport_late_alerts_alert_type_check;
alter table public.transport_late_alerts
  add constraint transport_late_alerts_alert_type_check
  check (alert_type in ('none', 'unavailable', 'predicted', 'confirmed'));

alter table public.notifications
  add column if not exists transport_late_alert_id uuid
    references public.transport_late_alerts(id) on delete set null;
create unique index if not exists notifications_transport_late_alert_unique_idx
  on public.notifications(transport_late_alert_id)
  where transport_late_alert_id is not null;

create table if not exists public.transport_alert_jobs (
  trip_id uuid primary key references public.trips(id) on delete cascade,
  next_attempt_at timestamptz not null default now(),
  locked_until timestamptz,
  claim_token uuid,
  attempts integer not null default 0 check (attempts >= 0),
  last_error text,
  last_processed_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.transport_alert_jobs
  add column if not exists claim_token uuid;

create index if not exists transport_alert_jobs_due_idx
  on public.transport_alert_jobs(next_attempt_at, locked_until);

create table if not exists public.transport_trip_progress (
  trip_id uuid primary key references public.trips(id) on delete cascade,
  last_processed_gps_id bigint,
  last_processed_at timestamptz,
  last_reached_stop_sequence integer not null default 0,
  last_reached_stop_id uuid references public.route_stops(id) on delete set null,
  last_reached_stop_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.transport_trip_progress
  add column if not exists last_processed_gps_id bigint;

create table if not exists public.transport_notification_jobs (
  alert_id uuid primary key references public.transport_late_alerts(id) on delete cascade,
  next_attempt_at timestamptz not null default now(),
  locked_until timestamptz,
  claim_token uuid,
  attempts integer not null default 0 check (attempts >= 0),
  last_error text,
  updated_at timestamptz not null default now()
);

create index if not exists transport_notification_jobs_due_idx
  on public.transport_notification_jobs(next_attempt_at, locked_until);

alter table public.transport_alert_jobs enable row level security;
alter table public.transport_trip_progress enable row level security;
alter table public.transport_notification_jobs enable row level security;
revoke all on public.transport_alert_jobs, public.transport_trip_progress, public.transport_notification_jobs
  from public, anon, authenticated;
grant all on public.transport_alert_jobs, public.transport_trip_progress, public.transport_notification_jobs
  to service_role;

create or replace function public.enqueue_transport_alert_job(target_trip_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.transport_alert_jobs(trip_id, next_attempt_at)
  select t.id, now()
  from public.trips t
  where t.id = target_trip_id
    and t.status in ('active', 'delayed', 'incident')
  on conflict (trip_id) do update
  set next_attempt_at = case
        when transport_alert_jobs.locked_until is null
          and transport_alert_jobs.next_attempt_at <= now()
          then now()
        else transport_alert_jobs.next_attempt_at
      end,
      updated_at = now();
end;
$$;

drop function if exists public.claim_transport_alert_jobs(integer, integer);
create function public.claim_transport_alert_jobs(batch_limit integer default 20, lease_seconds integer default 120)
returns table(trip_id uuid, claim_token uuid)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  with due as (
    select j.trip_id
    from public.transport_alert_jobs j
    join public.trips t on t.id = j.trip_id
    where t.status in ('active', 'delayed', 'incident')
      and j.next_attempt_at <= clock_timestamp()
      and (j.locked_until is null or j.locked_until < clock_timestamp())
    order by j.next_attempt_at, j.trip_id
    limit greatest(1, least(batch_limit, 100))
    for update of j skip locked
  )
  update public.transport_alert_jobs j
  set locked_until = clock_timestamp() + make_interval(secs => greatest(30, least(lease_seconds, 600))),
      claim_token = gen_random_uuid(),
      attempts = j.attempts + 1,
      updated_at = clock_timestamp()
  from due
  where j.trip_id = due.trip_id
  returning j.trip_id, j.claim_token;
end;
$$;

drop function if exists public.complete_transport_alert_job(uuid, boolean, text);
drop function if exists public.complete_transport_alert_job(uuid, uuid, boolean, text);
create function public.complete_transport_alert_job(
  target_trip_id uuid,
  target_claim_token uuid,
  succeeded boolean,
  failure_message text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  interval_seconds integer;
begin
  select processing_interval_seconds into interval_seconds
  from public.transport_delay_settings where id = true;
  interval_seconds := coalesce(interval_seconds, 60);

  update public.transport_alert_jobs j
  set locked_until = null,
      claim_token = null,
      last_processed_at = case when succeeded then now() else j.last_processed_at end,
      attempts = case when succeeded then 0 else j.attempts end,
      last_error = case when succeeded then null else left(coalesce(failure_message, 'Unknown processing error'), 1000) end,
      next_attempt_at = case
        when succeeded then now() + make_interval(secs => interval_seconds)
        else now() + make_interval(secs => least(300, 15 * power(2, least(j.attempts, 4))::integer))
      end,
      updated_at = now()
  where j.trip_id = target_trip_id
    and j.claim_token = target_claim_token
    and j.locked_until > clock_timestamp()
    and exists (
      select 1 from public.trips t
      where t.id = j.trip_id and t.status in ('active', 'delayed', 'incident')
    );
  return found;
end;
$$;

create or replace function public.persist_transport_trip_alerts(
  target_trip_id uuid,
  target_claim_token uuid,
  alert_payloads jsonb,
  progress_cursor_id bigint,
  progress_cursor_at timestamptz,
  reached_stop_sequence integer,
  reached_stop_id uuid,
  reached_stop_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform 1
  from public.transport_alert_jobs j
  join public.trips t on t.id = j.trip_id
  where j.trip_id = target_trip_id
    and j.claim_token = target_claim_token
    and j.locked_until > clock_timestamp()
    and t.status in ('active', 'delayed', 'incident')
  for update of j;
  if not found then return false; end if;

  if jsonb_typeof(coalesce(alert_payloads, '[]'::jsonb)) <> 'array' then
    raise exception 'Alert payloads must be a JSON array';
  end if;

  insert into public.transport_late_alerts(
    trip_id, student_id, department_id, route_id, stop_id, vehicle_id, driver_user_id,
    alert_type, status, reason, scheduled_pickup_at, actual_pickup_at,
    expected_college_arrival_at, predicted_college_arrival_at, actual_college_arrival_at,
    delay_minutes, updated_at
  )
  select
    payload.trip_id, payload.student_id, payload.department_id, payload.route_id, payload.stop_id,
    payload.vehicle_id, payload.driver_user_id, payload.alert_type, payload.status, payload.reason,
    payload.scheduled_pickup_at, payload.actual_pickup_at, payload.expected_college_arrival_at,
    payload.predicted_college_arrival_at, payload.actual_college_arrival_at,
    payload.delay_minutes, coalesce(payload.updated_at, now())
  from jsonb_to_recordset(coalesce(alert_payloads, '[]'::jsonb)) as payload(
    trip_id uuid,
    student_id uuid,
    department_id uuid,
    route_id uuid,
    stop_id uuid,
    vehicle_id uuid,
    driver_user_id uuid,
    alert_type text,
    status text,
    reason text,
    scheduled_pickup_at timestamptz,
    actual_pickup_at timestamptz,
    expected_college_arrival_at timestamptz,
    predicted_college_arrival_at timestamptz,
    actual_college_arrival_at timestamptz,
    delay_minutes integer,
    updated_at timestamptz
  )
  where payload.trip_id = target_trip_id
  on conflict (trip_id, student_id) do update
  set department_id = excluded.department_id,
      route_id = excluded.route_id,
      stop_id = excluded.stop_id,
      vehicle_id = excluded.vehicle_id,
      driver_user_id = excluded.driver_user_id,
      alert_type = excluded.alert_type,
      status = excluded.status,
      reason = excluded.reason,
      scheduled_pickup_at = excluded.scheduled_pickup_at,
      actual_pickup_at = excluded.actual_pickup_at,
      expected_college_arrival_at = excluded.expected_college_arrival_at,
      predicted_college_arrival_at = excluded.predicted_college_arrival_at,
      actual_college_arrival_at = excluded.actual_college_arrival_at,
      delay_minutes = excluded.delay_minutes,
      updated_at = excluded.updated_at;

  insert into public.transport_trip_progress(
    trip_id, last_processed_gps_id, last_processed_at, last_reached_stop_sequence,
    last_reached_stop_id, last_reached_stop_at, updated_at
  ) values (
    target_trip_id, progress_cursor_id, progress_cursor_at,
    greatest(0, coalesce(reached_stop_sequence, 0)), reached_stop_id, reached_stop_at, now()
  )
  on conflict (trip_id) do update
  set last_processed_at = case
        when excluded.last_processed_at is null then transport_trip_progress.last_processed_at
        when transport_trip_progress.last_processed_at is null then excluded.last_processed_at
        else greatest(transport_trip_progress.last_processed_at, excluded.last_processed_at)
      end,
      last_processed_gps_id = case
        when excluded.last_processed_gps_id is null then transport_trip_progress.last_processed_gps_id
        when transport_trip_progress.last_processed_gps_id is null then excluded.last_processed_gps_id
        else greatest(transport_trip_progress.last_processed_gps_id, excluded.last_processed_gps_id)
      end,
      last_reached_stop_id = case
        when excluded.last_reached_stop_sequence > transport_trip_progress.last_reached_stop_sequence
          or (excluded.last_reached_stop_sequence = transport_trip_progress.last_reached_stop_sequence
            and coalesce(excluded.last_reached_stop_at, '-infinity'::timestamptz)
              > coalesce(transport_trip_progress.last_reached_stop_at, '-infinity'::timestamptz))
          then excluded.last_reached_stop_id
        else transport_trip_progress.last_reached_stop_id
      end,
      last_reached_stop_at = case
        when excluded.last_reached_stop_sequence > transport_trip_progress.last_reached_stop_sequence
          or (excluded.last_reached_stop_sequence = transport_trip_progress.last_reached_stop_sequence
            and coalesce(excluded.last_reached_stop_at, '-infinity'::timestamptz)
              > coalesce(transport_trip_progress.last_reached_stop_at, '-infinity'::timestamptz))
          then excluded.last_reached_stop_at
        else transport_trip_progress.last_reached_stop_at
      end,
      last_reached_stop_sequence = greatest(
        transport_trip_progress.last_reached_stop_sequence,
        excluded.last_reached_stop_sequence
      ),
      updated_at = greatest(transport_trip_progress.updated_at, excluded.updated_at);

  return true;
end;
$$;

create or replace function public.backfill_gps_capture_timestamps(batch_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  updated_count integer;
begin
  with batch as (
    select g.id
    from public.gps_locations g
    where g.captured_at is null
    order by g.id
    limit greatest(1, least(coalesce(batch_limit, 500), 5000))
    for update skip locked
  ),
  updated as (
    update public.gps_locations g
    set captured_at = g.recorded_at
    from batch
    where g.id = batch.id and g.captured_at is null
    returning g.id
  )
  select count(*) into updated_count from updated;

  return updated_count;
end;
$$;

create or replace function public.ingest_driver_location(
  actor_user_id uuid,
  target_trip_id uuid,
  event_id uuid,
  location_latitude double precision,
  location_longitude double precision,
  location_accuracy_m double precision,
  location_captured_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  target_trip public.trips%rowtype;
  existing_location public.gps_locations%rowtype;
  latest_captured_at timestamptz;
  ingestion_now timestamptz;
  settings public.transport_delay_settings%rowtype;
  inserted_location public.gps_locations%rowtype;
begin
  if actor_user_id is null or event_id is null or location_captured_at is null then
    raise exception 'Driver, event ID, and capture timestamp are required';
  end if;
  if not exists (
    select 1 from public.profiles p
    where p.id = actor_user_id and p.active and p.role = 'driver'
  ) then
    raise exception 'Active driver profile required';
  end if;

  select * into target_trip
  from public.trips t
  where t.id = target_trip_id
  for update;
  if not found or target_trip.driver_user_id <> actor_user_id
    or target_trip.status not in ('active', 'delayed', 'incident')
    or not exists (select 1 from public.vehicles v where v.id = target_trip.vehicle_id and v.active) then
    raise exception 'Trip is not active and assigned to this driver and vehicle';
  end if;
  ingestion_now := clock_timestamp();

  select * into existing_location
  from public.gps_locations g
  where g.trip_id = target_trip_id and g.client_event_id = event_id;
  if found then
    return jsonb_build_object('location', to_jsonb(existing_location), 'duplicate', true);
  end if;

  select * into settings from public.transport_delay_settings where id = true;
  if not found then raise exception 'Transport GPS settings are not configured'; end if;
  if location_latitude is null or location_latitude not between -90 and 90
    or location_longitude is null or location_longitude not between -180 and 180 then
    raise exception 'GPS coordinates are outside valid ranges';
  end if;
  if location_accuracy_m is null or location_accuracy_m < 0
    or location_accuracy_m > settings.max_gps_accuracy_meters then
    raise exception 'GPS accuracy exceeds the configured limit';
  end if;
  if location_captured_at < ingestion_now - make_interval(secs => settings.max_gps_age_seconds)
    or location_captured_at > ingestion_now + make_interval(secs => settings.future_clock_skew_seconds) then
    raise exception 'GPS capture timestamp is stale or too far in the future';
  end if;

  select coalesce(g.captured_at, g.recorded_at) into latest_captured_at
  from public.gps_locations g
  where g.trip_id = target_trip_id
  order by coalesce(g.captured_at, g.recorded_at) desc, g.id desc
  limit 1;
  if latest_captured_at is not null and location_captured_at <= latest_captured_at then
    raise exception 'GPS event is duplicate or out of order';
  end if;

  insert into public.gps_locations(
    trip_id, client_event_id, latitude, longitude, accuracy_m, captured_at
  ) values (
    target_trip_id, event_id, location_latitude, location_longitude, location_accuracy_m, location_captured_at
  )
  returning * into inserted_location;

  perform public.enqueue_transport_alert_job(target_trip_id);
  return jsonb_build_object('location', to_jsonb(inserted_location), 'duplicate', false);
end;
$$;

drop function if exists public.claim_transport_notification_jobs(integer, integer);
create function public.claim_transport_notification_jobs(batch_limit integer default 20, lease_seconds integer default 120)
returns table(alert_id uuid, claim_token uuid)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  with due as (
    select j.alert_id
    from public.transport_notification_jobs j
    join public.transport_late_alerts a on a.id = j.alert_id
    where j.next_attempt_at <= clock_timestamp()
      and (j.locked_until is null or j.locked_until < clock_timestamp())
      and a.hod_notified_at is null
      and a.alert_type in ('predicted', 'confirmed')
      and a.status in (
        'pickup_missed', 'predicted_arrival_delay', 'confirmed_late_arrival',
        'trip_completed', 'trip_cancelled'
      )
    order by j.next_attempt_at, j.alert_id
    limit greatest(1, least(batch_limit, 100))
    for update of j skip locked
  )
  update public.transport_notification_jobs j
  set locked_until = clock_timestamp() + make_interval(secs => greatest(30, least(lease_seconds, 600))),
      claim_token = gen_random_uuid(),
      attempts = j.attempts + 1,
      updated_at = clock_timestamp()
  from due
  where j.alert_id = due.alert_id
  returning j.alert_id, j.claim_token;
end;
$$;

drop function if exists public.deliver_transport_late_alert(uuid);
drop function if exists public.deliver_transport_late_alert(uuid, uuid);
create function public.deliver_transport_late_alert(target_alert_id uuid, target_claim_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  delivery_job public.transport_notification_jobs%rowtype;
  alert_row record;
  notification_id uuid;
  existing_recipient uuid;
  message_text text;
begin
  select * into delivery_job
  from public.transport_notification_jobs j
  where j.alert_id = target_alert_id
    and j.claim_token = target_claim_token
  for update;
  if not found or delivery_job.locked_until <= clock_timestamp() then
    raise exception 'Notification delivery claim is stale or expired';
  end if;

  select a.*, s.full_name, s.student_number, d.name as department_name, d.hod_user_id,
         p.id as verified_hod_user_id, r.name as route_name, v.registration,
         rs.name as stop_name, driver.full_name as driver_name
  into alert_row
  from public.transport_late_alerts a
  join public.students s on s.id = a.student_id and s.department_id = a.department_id and s.active
  join public.departments d on d.id = s.department_id and d.active
  join public.profiles p on p.id = d.hod_user_id
    and p.active and p.role = 'hod' and p.department_id = d.id
  join public.routes r on r.id = a.route_id
  join public.vehicles v on v.id = a.vehicle_id
  join public.profiles driver on driver.id = a.driver_user_id
  left join public.route_stops rs on rs.id = a.stop_id
  where a.id = target_alert_id
    and a.alert_type in ('predicted', 'confirmed')
    and a.status in (
      'pickup_missed', 'predicted_arrival_delay', 'confirmed_late_arrival',
      'trip_completed', 'trip_cancelled'
    )
    and a.hod_notified_at is null
  for update of a;

  if not found then raise exception 'Alert is not eligible or its active department HOD mapping is invalid'; end if;

  message_text := format(
    E'Student: %s\nUSN: %s\nDepartment: %s\nRoute: %s\nVehicle: %s\nPickup stop: %s\nScheduled pickup: %s\nExpected college arrival: %s\nPredicted college arrival: %s\nActual college arrival: %s\nDelay: %s minutes\nReason: %s\nStatus: %s\nDriver: %s',
    alert_row.full_name,
    alert_row.student_number,
    alert_row.department_name,
    alert_row.route_name,
    alert_row.registration,
    coalesce(alert_row.stop_name, 'Not configured'),
    coalesce(to_char(alert_row.scheduled_pickup_at at time zone 'Asia/Kolkata', 'HH12:MI AM'), 'Not configured'),
    coalesce(to_char(alert_row.expected_college_arrival_at at time zone 'Asia/Kolkata', 'HH12:MI AM'), 'Not configured'),
    coalesce(to_char(alert_row.predicted_college_arrival_at at time zone 'Asia/Kolkata', 'HH12:MI AM'), 'Not available'),
    coalesce(to_char(alert_row.actual_college_arrival_at at time zone 'Asia/Kolkata', 'HH12:MI AM'), 'Not confirmed'),
    alert_row.delay_minutes,
    alert_row.reason,
    replace(alert_row.status, '_', ' '),
    alert_row.driver_name
  );

  insert into public.notifications(
    recipient_user_id, title, message, category, related_trip_id, transport_late_alert_id
  ) values (
    alert_row.hod_user_id,
    'Transport Delay Alert - ' || alert_row.department_name,
    message_text,
    'hod_late_student',
    alert_row.trip_id,
    alert_row.id
  )
  on conflict (transport_late_alert_id) where transport_late_alert_id is not null
  do nothing
  returning id into notification_id;

  if notification_id is null then
    select n.id, n.recipient_user_id into notification_id, existing_recipient
    from public.notifications n
    where n.transport_late_alert_id = alert_row.id;
    if notification_id is null or existing_recipient <> alert_row.hod_user_id then
      raise exception 'Existing notification does not match the current department HOD';
    end if;
  end if;

  update public.transport_late_alerts
  set hod_notified_at = coalesce(hod_notified_at, now()),
      notification_last_error = null,
      notification_next_attempt_at = null,
      updated_at = now()
  where id = alert_row.id;

  delete from public.transport_notification_jobs
  where alert_id = alert_row.id and claim_token = target_claim_token;

  return jsonb_build_object('delivered', true, 'notification_id', notification_id);
end;
$$;

drop function if exists public.record_transport_notification_failure(uuid, text);
create or replace function public.record_transport_notification_failure(
  target_alert_id uuid,
  target_claim_token uuid,
  failure_message text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  retry_at timestamptz;
begin
  update public.transport_notification_jobs j
  set next_attempt_at = clock_timestamp()
        + make_interval(secs => least(300, 15 * power(2, least(j.attempts, 4))::integer)),
      locked_until = null,
      claim_token = null,
      last_error = left(coalesce(failure_message, 'Unknown notification error'), 1000),
      updated_at = clock_timestamp()
  where j.alert_id = target_alert_id
    and j.claim_token = target_claim_token
    and j.locked_until > clock_timestamp()
  returning j.next_attempt_at into retry_at;
  if not found then return false; end if;

  update public.transport_late_alerts a
  set notification_attempts = a.notification_attempts + 1,
      notification_last_error = left(coalesce(failure_message, 'Unknown notification error'), 1000),
      notification_next_attempt_at = retry_at,
      updated_at = now()
  where a.id = target_alert_id
    and a.hod_notified_at is null;
  return found;
end;
$$;

create or replace function public.enqueue_transport_notification_job()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.hod_notified_at is null
    and new.alert_type in ('predicted', 'confirmed')
    and new.status in ('pickup_missed', 'predicted_arrival_delay', 'confirmed_late_arrival') then
    insert into public.transport_notification_jobs(alert_id, next_attempt_at)
    values (new.id, now())
    on conflict (alert_id) do nothing;
  elsif new.hod_notified_at is not null
    or new.status not in ('trip_completed', 'trip_cancelled') then
    delete from public.transport_notification_jobs where alert_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists transport_notification_job_enqueue_trigger on public.transport_late_alerts;
create trigger transport_notification_job_enqueue_trigger
after insert or update of alert_type, status, hod_notified_at on public.transport_late_alerts
for each row execute function public.enqueue_transport_notification_job();

insert into public.transport_notification_jobs(alert_id, next_attempt_at)
select a.id, coalesce(a.notification_next_attempt_at, now())
from public.transport_late_alerts a
where a.hod_notified_at is null
  and a.alert_type in ('predicted', 'confirmed')
  and a.status in (
    'pickup_missed', 'predicted_arrival_delay', 'confirmed_late_arrival',
    'trip_completed', 'trip_cancelled'
  )
on conflict (alert_id) do nothing;

create or replace function public.transport_trip_alert_lifecycle()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status in ('active', 'delayed', 'incident') then
    perform public.enqueue_transport_alert_job(new.id);
  elsif new.status = 'completed' then
    update public.transport_late_alerts
    set status = 'trip_completed', closed_at = coalesce(closed_at, now()), updated_at = now()
    where trip_id = new.id and status not in ('trip_completed', 'trip_cancelled');
    delete from public.transport_alert_jobs where trip_id = new.id;
  elsif new.status::text = 'cancelled' then
    update public.transport_late_alerts
    set status = 'trip_cancelled', closed_at = coalesce(closed_at, now()), updated_at = now()
    where trip_id = new.id and status not in ('trip_completed', 'trip_cancelled');
    delete from public.transport_alert_jobs where trip_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists transport_trip_alert_lifecycle_trigger on public.trips;
create trigger transport_trip_alert_lifecycle_trigger
after insert or update of status on public.trips
for each row execute function public.transport_trip_alert_lifecycle();

insert into public.transport_alert_jobs(trip_id, next_attempt_at)
select t.id, now()
from public.trips t
where t.status in ('active', 'delayed', 'incident')
on conflict (trip_id) do nothing;

revoke all on function public.enqueue_transport_alert_job(uuid) from public, anon, authenticated;
revoke all on function public.claim_transport_alert_jobs(integer, integer) from public, anon, authenticated;
revoke all on function public.complete_transport_alert_job(uuid, uuid, boolean, text) from public, anon, authenticated;
revoke all on function public.persist_transport_trip_alerts(uuid, uuid, jsonb, bigint, timestamptz, integer, uuid, timestamptz)
  from public, anon, authenticated;
revoke all on function public.backfill_gps_capture_timestamps(integer) from public, anon, authenticated;
revoke all on function public.claim_transport_notification_jobs(integer, integer) from public, anon, authenticated;
revoke all on function public.ingest_driver_location(uuid, uuid, uuid, double precision, double precision, double precision, timestamptz) from public, anon, authenticated;
revoke all on function public.deliver_transport_late_alert(uuid, uuid) from public, anon, authenticated;
revoke all on function public.record_transport_notification_failure(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.enqueue_transport_notification_job() from public, anon, authenticated;
grant execute on function public.enqueue_transport_alert_job(uuid) to service_role;
grant execute on function public.claim_transport_alert_jobs(integer, integer) to service_role;
grant execute on function public.complete_transport_alert_job(uuid, uuid, boolean, text) to service_role;
grant execute on function public.persist_transport_trip_alerts(uuid, uuid, jsonb, bigint, timestamptz, integer, uuid, timestamptz)
  to service_role;
grant execute on function public.backfill_gps_capture_timestamps(integer) to service_role;
grant execute on function public.claim_transport_notification_jobs(integer, integer) to service_role;
grant execute on function public.ingest_driver_location(uuid, uuid, uuid, double precision, double precision, double precision, timestamptz) to service_role;
grant execute on function public.deliver_transport_late_alert(uuid, uuid) to service_role;
grant execute on function public.record_transport_notification_failure(uuid, uuid, text) to service_role;

create or replace function public.can_view_student(target_student_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.current_user_active() and (
    public.is_staff()
    or exists (
      select 1 from public.students s
      where s.id = target_student_id and s.user_id = auth.uid()
    )
    or exists (
      select 1 from public.guardian_links gl
      where gl.student_id = target_student_id
        and gl.guardian_user_id = auth.uid()
        and gl.verified_at is not null
    )
    or exists (
      select 1 from public.students s
      join public.profiles p on p.id = auth.uid() and p.active and p.role = 'hod'
      join public.departments d on d.id = s.department_id and d.active and d.hod_user_id = p.id
      where s.id = target_student_id and p.department_id = s.department_id
    )
    or exists (
      select 1 from public.trip_passengers tp
      join public.trips t on t.id = tp.trip_id
      where tp.student_id = target_student_id
        and t.driver_user_id = auth.uid()
        and t.status in ('scheduled', 'active', 'delayed', 'incident')
    )
  )
$$;

create or replace function public.can_view_department(target_department_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.current_user_active() and (
    public.is_staff()
    or exists (
      select 1 from public.profiles p
      join public.departments d on d.id = p.department_id and d.active
      where p.id = auth.uid()
        and p.active and p.role = 'hod'
        and p.department_id = target_department_id
        and d.hod_user_id = p.id
    )
    or exists (
      select 1 from public.students s
      where s.department_id = target_department_id and public.can_view_student(s.id)
    )
  )
$$;

create or replace function public.can_view_trip(target_trip_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.current_user_active() and (
    public.is_staff()
    or exists (
      select 1 from public.trips t
      where t.id = target_trip_id and t.driver_user_id = auth.uid()
    )
    or exists (
      select 1 from public.trip_passengers tp
      join public.students s on s.id = tp.student_id
      join public.profiles p on p.id = auth.uid() and p.active and p.role = 'hod'
      join public.departments d on d.id = s.department_id and d.active and d.hod_user_id = p.id
      where tp.trip_id = target_trip_id and p.department_id = s.department_id
    )
    or exists (
      select 1 from public.trip_passengers tp
      where tp.trip_id = target_trip_id and public.can_view_family_student(tp.student_id)
    )
  )
$$;

revoke all on function public.can_view_student(uuid) from public, anon;
revoke all on function public.can_view_department(uuid) from public, anon;
revoke all on function public.can_view_trip(uuid) from public, anon;
grant execute on function public.can_view_student(uuid) to authenticated;
grant execute on function public.can_view_department(uuid) to authenticated;
grant execute on function public.can_view_trip(uuid) to authenticated;

drop policy if exists "trip passengers visible by relationship" on public.trip_passengers;
create policy "trip passengers visible by exact relationship" on public.trip_passengers
for select to authenticated using (
  public.is_staff()
  or public.can_view_family_student(student_id)
  or exists (
    select 1 from public.trips t
    where t.id = trip_passengers.trip_id
      and t.driver_user_id = auth.uid()
      and public.current_user_active()
  )
  or exists (
    select 1 from public.students s
    join public.profiles p on p.id = auth.uid()
    join public.departments d on d.id = s.department_id and d.active and d.hod_user_id = p.id
    where s.id = trip_passengers.student_id
      and p.active and p.role = 'hod' and p.department_id = s.department_id
  )
);

drop policy if exists "transport assignments visible by student scope" on public.student_transport_assignments;
create policy "transport assignments visible by exact relationship" on public.student_transport_assignments
for select to authenticated using (
  public.is_staff()
  or public.can_view_family_student(student_id)
  or exists (
    select 1 from public.trip_passengers tp
    join public.trips t on t.id = tp.trip_id
    where tp.student_id = student_transport_assignments.student_id
      and t.driver_user_id = auth.uid()
      and t.status in ('scheduled', 'active', 'delayed', 'incident')
      and student_transport_assignments.active
      and student_transport_assignments.route_id = t.route_id
      and student_transport_assignments.vehicle_id = t.vehicle_id
      and student_transport_assignments.effective_from <= (t.scheduled_at at time zone 'Asia/Kolkata')::date
      and (student_transport_assignments.effective_to is null
        or student_transport_assignments.effective_to >= (t.scheduled_at at time zone 'Asia/Kolkata')::date)
      and public.current_user_active()
  )
  or exists (
    select 1 from public.students s
    join public.profiles p on p.id = auth.uid()
    join public.departments d on d.id = s.department_id and d.active and d.hod_user_id = p.id
    where s.id = student_transport_assignments.student_id
      and p.active and p.role = 'hod' and p.department_id = s.department_id
  )
);

drop policy if exists "attendance visible by student scope" on public.attendance_events;
drop policy if exists "assigned drivers read trip attendance" on public.attendance_events;
drop policy if exists "active assigned drivers read trip attendance" on public.attendance_events;
create policy "attendance visible by exact relationship" on public.attendance_events
for select to authenticated using (
  public.is_staff()
  or public.can_view_family_student(student_id)
  or exists (
    select 1 from public.trips t
    where t.id = attendance_events.trip_id
      and t.driver_user_id = auth.uid()
      and public.current_user_active()
  )
  or exists (
    select 1 from public.students s
    join public.profiles p on p.id = auth.uid()
    join public.departments d on d.id = s.department_id and d.active and d.hod_user_id = p.id
    where s.id = attendance_events.student_id
      and p.active and p.role = 'hod' and p.department_id = s.department_id
  )
);

drop policy if exists "active trip location visible by trip scope" on public.gps_locations;
drop policy if exists "trip location visible by trip scope" on public.gps_locations;
create policy "active GPS visible by exact trip relationship" on public.gps_locations
for select to authenticated using (
  public.current_user_active()
  and exists (
    select 1 from public.trips t
    where t.id = gps_locations.trip_id
      and t.status in ('active', 'delayed', 'incident')
      and (
        public.is_staff()
        or t.driver_user_id = auth.uid()
        or exists (
          select 1 from public.trip_passengers tp
          join public.students s on s.id = tp.student_id
          join public.profiles p on p.id = auth.uid()
          join public.departments d on d.id = s.department_id and d.active and d.hod_user_id = p.id
          where tp.trip_id = t.id
            and p.active and p.role = 'hod' and p.department_id = s.department_id
        )
        or exists (
          select 1 from public.trip_passengers tp
          where tp.trip_id = t.id and public.can_view_family_student(tp.student_id)
        )
      )
  )
);

drop policy if exists "late alerts visible by department and relationship" on public.transport_late_alerts;
create policy "late alerts visible by exact relationship" on public.transport_late_alerts
for select to authenticated using (
  public.current_user_active()
  and (
    public.is_staff()
    or public.can_view_family_student(student_id)
    or exists (
      select 1 from public.trips t
      where t.id = transport_late_alerts.trip_id
        and t.driver_user_id = auth.uid()
    )
    or exists (
      select 1 from public.students s
      join public.profiles p on p.id = auth.uid()
      join public.departments d on d.id = s.department_id and d.active and d.hod_user_id = p.id
      where s.id = transport_late_alerts.student_id
        and s.department_id = transport_late_alerts.department_id
        and p.active and p.role = 'hod' and p.department_id = s.department_id
    )
  )
);

drop policy if exists "users see their own notifications" on public.notifications;
drop policy if exists "active users see their own notifications" on public.notifications;
create policy "active users see their own notifications" on public.notifications
for select to authenticated using (public.current_user_active() and recipient_user_id = auth.uid());

drop policy if exists "users update their own notifications" on public.notifications;
drop policy if exists "active users update their own notifications" on public.notifications;
create policy "active users update their own notifications" on public.notifications
for update to authenticated
using (public.current_user_active() and recipient_user_id = auth.uid())
with check (public.current_user_active() and recipient_user_id = auth.uid());

create or replace function public.prevent_notification_content_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if row(new.recipient_user_id, new.title, new.message, new.category, new.related_trip_id,
         new.created_at, new.transport_late_alert_id)
    is distinct from
     row(old.recipient_user_id, old.title, old.message, old.category, old.related_trip_id,
         old.created_at, old.transport_late_alert_id) then
    raise exception 'Notification content is immutable';
  end if;
  return new;
end;
$$;

alter table public.incidents
  add column if not exists client_event_id uuid;

create unique index if not exists incidents_client_event_id_unique
  on public.incidents(client_event_id)
  where client_event_id is not null;

create index if not exists student_transport_assignments_trip_match_idx
  on public.student_transport_assignments(route_id, vehicle_id, effective_from, effective_to)
  where active;

create or replace function public.report_transport_incident(
  p_actor_user_id uuid,
  p_trip_id uuid,
  p_incident_type text,
  p_description text,
  p_client_event_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_role public.app_role;
  assigned_driver_id uuid;
  current_trip_status public.trip_status;
  incident_identifier uuid;
  existing_trip_id uuid;
  existing_reporter_id uuid;
begin
  if p_actor_user_id is null or p_trip_id is null or p_client_event_id is null
    or p_incident_type not in ('breakdown', 'delay', 'safety', 'other')
    or length(trim(coalesce(p_description, ''))) < 8
    or length(trim(p_description)) > 2000 then
    raise exception 'Valid incident details and client event ID are required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_client_event_id::text, 0));

  select role into actor_role
  from public.profiles
  where id = p_actor_user_id and active;
  if actor_role is null or actor_role not in ('college_admin', 'transport_manager', 'driver') then
    raise exception 'Active transport staff or driver account required';
  end if;

  select id, trip_id, reported_by
  into incident_identifier, existing_trip_id, existing_reporter_id
  from public.incidents
  where client_event_id = p_client_event_id;
  if found then
    if existing_trip_id <> p_trip_id or existing_reporter_id <> p_actor_user_id then
      raise exception 'Client event ID is already associated with another incident';
    end if;
    return incident_identifier;
  end if;

  select driver_user_id, status
  into assigned_driver_id, current_trip_status
  from public.trips
  where id = p_trip_id
  for update;
  if not found then raise exception 'Trip not found'; end if;

  select id, trip_id, reported_by
  into incident_identifier, existing_trip_id, existing_reporter_id
  from public.incidents
  where client_event_id = p_client_event_id;
  if found then
    if existing_trip_id <> p_trip_id or existing_reporter_id <> p_actor_user_id then
      raise exception 'Client event ID is already associated with another incident';
    end if;
    return incident_identifier;
  end if;

  if current_trip_status not in ('active', 'delayed') then
    raise exception 'Trip is not active';
  end if;
  if actor_role = 'driver' and assigned_driver_id <> p_actor_user_id then
    raise exception 'Trip is not assigned to this driver';
  end if;

  insert into public.incidents (
    trip_id, reported_by, incident_type, description, client_event_id
  )
  values (
    p_trip_id, p_actor_user_id, p_incident_type, trim(p_description), p_client_event_id
  )
  returning id into incident_identifier;

  update public.trips set status = 'incident' where id = p_trip_id;

  insert into public.notifications (
    recipient_user_id, title, message, category, related_trip_id
  )
  select distinct
    gl.guardian_user_id,
    'SJCIT transport incident reported',
    'An incident has been reported for your linked student’s active transport trip. Check the SJCIT transport portal for current trip status.',
    'incident',
    p_trip_id
  from public.trip_passengers tp
  join public.guardian_links gl on gl.student_id = tp.student_id
  where tp.trip_id = p_trip_id and gl.verified_at is not null;

  insert into public.audit_logs(actor_user_id, action, entity_type, entity_id, details)
  values (
    p_actor_user_id,
    'incident.reported',
    'incident',
    incident_identifier::text,
    jsonb_build_object('incident_type', p_incident_type, 'trip_id', p_trip_id, 'client_event_id', p_client_event_id)
  );

  return incident_identifier;
end;
$$;

revoke all on function public.report_transport_incident(uuid, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.report_transport_incident(uuid, uuid, text, text, uuid) to service_role;

alter table public.transport_fee_payments
  add column if not exists client_event_id uuid;

create unique index if not exists transport_fee_payments_client_event_id_unique
  on public.transport_fee_payments(client_event_id)
  where client_event_id is not null;

create or replace function public.record_transport_fee_payment(
  p_actor_user_id uuid,
  p_fee_id uuid,
  p_amount numeric,
  p_reference text,
  p_client_event_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_role public.app_role;
  fee_total numeric(10, 2);
  existing_payment_id uuid;
  existing_fee_id uuid;
  existing_amount numeric(10, 2);
  existing_recorder_id uuid;
  already_paid numeric(10, 2);
  payment_identifier uuid;
begin
  if p_actor_user_id is null or p_fee_id is null or p_client_event_id is null
    or p_amount is null or p_amount <= 0 or length(coalesce(p_reference, '')) > 200 then
    raise exception 'Valid payment details and client event ID are required';
  end if;

  select role into actor_role
  from public.profiles
  where id = p_actor_user_id and active;
  if actor_role is null or actor_role not in ('college_admin', 'transport_manager') then
    raise exception 'Active transport staff account required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_client_event_id::text, 0));

  select id, fee_id, amount, recorded_by
  into existing_payment_id, existing_fee_id, existing_amount, existing_recorder_id
  from public.transport_fee_payments
  where client_event_id = p_client_event_id;
  if found then
    if existing_fee_id <> p_fee_id or existing_amount <> p_amount or existing_recorder_id <> p_actor_user_id then
      raise exception 'Client event ID is already associated with another payment';
    end if;
    return existing_payment_id;
  end if;

  select amount into fee_total
  from public.transport_fees
  where id = p_fee_id
  for update;
  if not found then raise exception 'Fee record not found'; end if;

  select coalesce(sum(amount), 0) into already_paid
  from public.transport_fee_payments
  where fee_id = p_fee_id;
  if already_paid + p_amount > fee_total then
    raise exception 'Payment exceeds the outstanding fee balance';
  end if;

  insert into public.transport_fee_payments(
    fee_id, amount, method, reference, recorded_by, client_event_id
  )
  values (
    p_fee_id, p_amount, 'manual', nullif(trim(p_reference), ''), p_actor_user_id, p_client_event_id
  )
  returning id into payment_identifier;

  insert into public.audit_logs(actor_user_id, action, entity_type, entity_id, details)
  values (
    p_actor_user_id,
    'fee.payment_recorded',
    'transport_fee_payment',
    payment_identifier::text,
    jsonb_build_object('amount', p_amount, 'method', 'manual', 'client_event_id', p_client_event_id)
  );

  return payment_identifier;
end;
$$;

revoke all on function public.record_transport_fee_payment(uuid, uuid, numeric, text, uuid) from public, anon, authenticated;
grant execute on function public.record_transport_fee_payment(uuid, uuid, numeric, text, uuid) to service_role;

create or replace function public.start_transport_trip(p_actor_user_id uuid, p_trip_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_role public.app_role;
  trip_row public.trips%rowtype;
begin
  select p.role into actor_role
  from public.profiles p
  where p.id = p_actor_user_id and p.active;
  if actor_role is null or actor_role not in ('college_admin', 'transport_manager', 'driver') then
    raise exception 'Active transport staff or driver account required';
  end if;

  select * into trip_row
  from public.trips t
  where t.id = p_trip_id
  for update;
  if not found then raise exception 'Trip not found'; end if;
  if actor_role = 'driver' and trip_row.driver_user_id <> p_actor_user_id then
    raise exception 'Trip is not assigned to this driver';
  end if;
  if trip_row.status <> 'scheduled' then raise exception 'Only scheduled trips can be started'; end if;

  update public.trips
  set status = 'active', started_at = clock_timestamp()
  where id = p_trip_id
  returning * into trip_row;

  insert into public.audit_logs(actor_user_id, action, entity_type, entity_id, details)
  values (
    p_actor_user_id,
    'trip.started',
    'trip',
    p_trip_id::text,
    jsonb_build_object('status', trip_row.status, 'started_at', trip_row.started_at)
  );
  return jsonb_build_object(
    'id', trip_row.id,
    'status', trip_row.status,
    'started_at', trip_row.started_at
  );
end;
$$;

create or replace function public.finish_transport_trip(p_actor_user_id uuid, p_trip_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_role public.app_role;
  trip_row public.trips%rowtype;
  missing_dropoffs integer;
begin
  select p.role into actor_role
  from public.profiles p
  where p.id = p_actor_user_id and p.active;
  if actor_role is null or actor_role not in ('college_admin', 'transport_manager', 'driver') then
    raise exception 'Active transport staff or driver account required';
  end if;

  select * into trip_row
  from public.trips t
  where t.id = p_trip_id
  for update;
  if not found then raise exception 'Trip not found'; end if;
  if actor_role = 'driver' and trip_row.driver_user_id <> p_actor_user_id then
    raise exception 'Trip is not assigned to this driver';
  end if;
  if trip_row.status not in ('active', 'delayed') then
    raise exception 'Trip is not active or delayed';
  end if;

  select count(*) into missing_dropoffs
  from public.trip_passengers tp
  where tp.trip_id = p_trip_id
    and not exists (
      select 1
      from public.attendance_events ae
      where ae.trip_id = tp.trip_id
        and ae.student_id = tp.student_id
        and ae.event_type = 'dropoff'
    );
  if missing_dropoffs > 0 then
    raise exception 'Assigned passenger drop-off confirmations are still missing: %', missing_dropoffs;
  end if;

  update public.trips
  set status = 'completed', ended_at = clock_timestamp()
  where id = p_trip_id
  returning * into trip_row;

  insert into public.audit_logs(actor_user_id, action, entity_type, entity_id, details)
  values (
    p_actor_user_id,
    'trip.completed',
    'trip',
    p_trip_id::text,
    jsonb_build_object('status', trip_row.status, 'ended_at', trip_row.ended_at)
  );
  return jsonb_build_object(
    'id', trip_row.id,
    'status', trip_row.status,
    'ended_at', trip_row.ended_at
  );
end;
$$;

create or replace function public.record_transport_attendance(
  p_actor_user_id uuid,
  p_trip_id uuid,
  p_student_id uuid,
  p_event_type public.attendance_type,
  p_verification public.verification_method,
  p_reason text,
  p_client_event_id uuid,
  p_occurred_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_role public.app_role;
  trip_row public.trips%rowtype;
  event_row public.attendance_events%rowtype;
begin
  if p_actor_user_id is null or p_trip_id is null or p_student_id is null
    or p_event_type is null or p_verification is null or p_client_event_id is null then
    raise exception 'Attendance details and client event ID are required';
  end if;
  if p_verification = 'manual' and length(trim(coalesce(p_reason, ''))) < 5 then
    raise exception 'Manual verification requires a reason of at least five characters';
  end if;

  select p.role into actor_role
  from public.profiles p
  where p.id = p_actor_user_id and p.active;
  if actor_role is null or actor_role not in ('college_admin', 'transport_manager', 'driver') then
    raise exception 'Active transport staff or driver account required';
  end if;

  select * into trip_row
  from public.trips t
  where t.id = p_trip_id
  for update;
  if not found then raise exception 'Trip not found'; end if;
  if actor_role = 'driver' and trip_row.driver_user_id <> p_actor_user_id then
    raise exception 'Trip is not assigned to this driver';
  end if;
  if not exists (
    select 1 from public.trip_passengers tp
    where tp.trip_id = p_trip_id and tp.student_id = p_student_id
  ) then
    raise exception 'Student is not assigned to this trip';
  end if;

  select * into event_row
  from public.attendance_events ae
  where ae.client_event_id = p_client_event_id;
  if found then
    if event_row.trip_id <> p_trip_id or event_row.student_id <> p_student_id
      or event_row.event_type <> p_event_type or event_row.recorded_by <> p_actor_user_id then
      raise exception 'Client event ID is already bound to another attendance record';
    end if;
    return jsonb_build_object('event', to_jsonb(event_row), 'duplicate', true);
  end if;

  if trip_row.status not in ('active', 'delayed') then
    raise exception 'Attendance is available only for active or delayed trips';
  end if;
  if p_event_type = 'dropoff' and not exists (
    select 1 from public.attendance_events ae
    where ae.trip_id = p_trip_id and ae.student_id = p_student_id and ae.event_type = 'boarding'
  ) then
    raise exception 'Drop-off cannot be confirmed before boarding';
  end if;

  select * into event_row
  from public.attendance_events ae
  where ae.trip_id = p_trip_id and ae.student_id = p_student_id and ae.event_type = p_event_type;
  if found then
    return jsonb_build_object('event', to_jsonb(event_row), 'duplicate', true);
  end if;

  insert into public.attendance_events(
    client_event_id, trip_id, student_id, event_type, verification, reason, recorded_by, occurred_at, synced_at
  ) values (
    p_client_event_id, p_trip_id, p_student_id, p_event_type, p_verification,
    case when p_verification = 'manual' then trim(p_reason) else null end,
    p_actor_user_id, coalesce(p_occurred_at, clock_timestamp()), clock_timestamp()
  )
  returning * into event_row;

  insert into public.audit_logs(actor_user_id, action, entity_type, entity_id, details)
  values (
    p_actor_user_id,
    'attendance.' || p_event_type::text,
    'attendance_event',
    event_row.id::text,
    jsonb_build_object(
      'verification', event_row.verification,
      'occurred_at', event_row.occurred_at,
      'client_event_id', event_row.client_event_id
    )
  );
  return jsonb_build_object('event', to_jsonb(event_row), 'duplicate', false);
end;
$$;

create table if not exists public.access_request_rate_limits (
  bucket_key text primary key,
  window_started_at timestamptz not null,
  request_count integer not null check (request_count > 0)
);

create index if not exists access_request_rate_limits_window_idx
  on public.access_request_rate_limits(window_started_at);

alter table public.access_request_rate_limits enable row level security;
revoke all on public.access_request_rate_limits from public, anon, authenticated;
grant all on public.access_request_rate_limits to service_role;

create or replace function public.submit_access_request(
  p_full_name text,
  p_email text,
  p_requested_role text,
  p_student_number text,
  p_linked_student_number text,
  p_requested_department text,
  p_source_ip text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  normalized_email text := lower(trim(coalesce(p_email, '')));
  source_ip text := nullif(trim(coalesce(p_source_ip, '')), '');
  email_bucket text;
  ip_bucket text;
  email_count integer;
  ip_count integer;
  ip_limit integer;
  request_id uuid;
begin
  if length(trim(coalesce(p_full_name, ''))) not between 2 and 120
    or length(normalized_email) not between 3 and 320
    or normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    or p_requested_role is null
    or p_requested_role not in ('transport_manager', 'driver', 'hod', 'student', 'parent')
    or length(coalesce(p_student_number, '')) > 80
    or length(coalesce(p_linked_student_number, '')) > 80
    or length(coalesce(p_requested_department, '')) > 120
    or (p_requested_role = 'student' and nullif(trim(coalesce(p_student_number, '')), '') is null)
    or (p_requested_role = 'parent' and nullif(trim(coalesce(p_linked_student_number, '')), '') is null)
    or (p_requested_role = 'hod' and nullif(trim(coalesce(p_requested_department, '')), '') is null) then
    raise exception 'Invalid access request details';
  end if;
  if source_ip is not null and (length(source_ip) > 64 or source_ip !~ '^[0-9A-Fa-f:.]+$') then
    source_ip := null;
  end if;

  email_bucket := 'email:' || md5(normalized_email);
  ip_bucket := case when source_ip is null then 'global:access-requests' else 'ip:' || md5(source_ip) end;
  ip_limit := case when source_ip is null then 100 else 30 end;
  perform pg_advisory_xact_lock(hashtextextended('access-request:' || email_bucket, 0));
  perform pg_advisory_xact_lock(hashtextextended('access-request:' || ip_bucket, 0));

  delete from public.access_request_rate_limits r
  where r.bucket_key in (
    select stale.bucket_key
    from public.access_request_rate_limits stale
    where stale.window_started_at < clock_timestamp() - interval '24 hours'
    order by stale.window_started_at
    limit 100
  );

  select r.request_count into email_count
  from public.access_request_rate_limits r
  where r.bucket_key = email_bucket and r.window_started_at > clock_timestamp() - interval '24 hours';
  if coalesce(email_count, 0) >= 3 then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  select r.request_count into ip_count
  from public.access_request_rate_limits r
  where r.bucket_key = ip_bucket and r.window_started_at > clock_timestamp() - interval '1 hour';
  if coalesce(ip_count, 0) >= ip_limit then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  insert into public.access_request_rate_limits(bucket_key, window_started_at, request_count)
  values (email_bucket, clock_timestamp(), 1)
  on conflict (bucket_key) do update
  set request_count = case
        when access_request_rate_limits.window_started_at <= clock_timestamp() - interval '24 hours' then 1
        else access_request_rate_limits.request_count + 1
      end,
      window_started_at = case
        when access_request_rate_limits.window_started_at <= clock_timestamp() - interval '24 hours' then clock_timestamp()
        else access_request_rate_limits.window_started_at
      end;

  insert into public.access_request_rate_limits(bucket_key, window_started_at, request_count)
  values (ip_bucket, clock_timestamp(), 1)
  on conflict (bucket_key) do update
  set request_count = case
        when access_request_rate_limits.window_started_at <= clock_timestamp() - interval '1 hour' then 1
        else access_request_rate_limits.request_count + 1
      end,
      window_started_at = case
        when access_request_rate_limits.window_started_at <= clock_timestamp() - interval '1 hour' then clock_timestamp()
        else access_request_rate_limits.window_started_at
      end;

  if exists (
    select 1 from public.access_requests ar
    where lower(ar.email) = normalized_email and ar.status = 'pending'
  ) then
    return jsonb_build_object('status', 'duplicate');
  end if;

  begin
    insert into public.access_requests(
      full_name, email, requested_role, student_number, linked_student_number, requested_department
    ) values (
      trim(p_full_name),
      normalized_email,
      p_requested_role,
      case when p_requested_role = 'student' then nullif(trim(p_student_number), '') else null end,
      case when p_requested_role = 'parent' then nullif(trim(p_linked_student_number), '') else null end,
      case when p_requested_role = 'hod' then nullif(trim(p_requested_department), '') else null end
    )
    returning id into request_id;
  exception when unique_violation then
    return jsonb_build_object('status', 'duplicate');
  end;
  return jsonb_build_object('status', 'submitted', 'request_id', request_id);
end;
$$;

revoke all on function public.start_transport_trip(uuid, uuid) from public, anon, authenticated;
revoke all on function public.finish_transport_trip(uuid, uuid) from public, anon, authenticated;
revoke all on function public.record_transport_attendance(uuid, uuid, uuid, public.attendance_type, public.verification_method, text, uuid, timestamptz)
  from public, anon, authenticated;
revoke all on function public.submit_access_request(text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.start_transport_trip(uuid, uuid) to service_role;
grant execute on function public.finish_transport_trip(uuid, uuid) to service_role;
grant execute on function public.record_transport_attendance(uuid, uuid, uuid, public.attendance_type, public.verification_method, text, uuid, timestamptz)
  to service_role;
grant execute on function public.submit_access_request(text, text, text, text, text, text, text) to service_role;

alter function public.current_role() set search_path = public, pg_temp;
alter function public.is_staff() set search_path = public, pg_temp;
alter function public.is_admin() set search_path = public, pg_temp;
alter function public.current_user_active() set search_path = public, pg_temp;
alter function public.can_view_student(uuid) set search_path = public, pg_temp;
alter function public.can_view_department(uuid) set search_path = public, pg_temp;
alter function public.can_view_trip(uuid) set search_path = public, pg_temp;
alter function public.can_view_family_student(uuid) set search_path = public, pg_temp;
alter function public.assign_student_transport(uuid, uuid, uuid, uuid, date) set search_path = public, pg_temp;
alter function public.resolve_transport_incident(uuid, uuid) set search_path = public, pg_temp;
alter function public.create_scheduled_trip(uuid, uuid, uuid, uuid, public.trip_direction, timestamptz, timestamptz, uuid[])
  set search_path = public, pg_temp;
alter function public.notify_guardians_of_attendance() set search_path = public, pg_temp;
alter function public.audit_sensitive_changes() set search_path = public, pg_temp;
alter function public.prevent_fee_overpayment() set search_path = public, pg_temp;

