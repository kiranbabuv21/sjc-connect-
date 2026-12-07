create extension if not exists pgcrypto;

create type public.app_role as enum ('college_admin', 'transport_manager', 'driver', 'hod', 'student', 'parent');
create type public.trip_direction as enum ('morning', 'evening');
create type public.trip_status as enum ('scheduled', 'active', 'completed', 'delayed', 'incident');
create type public.attendance_type as enum ('boarding', 'dropoff');
create type public.verification_method as enum ('qr', 'manual');

create table public.departments (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  hod_user_id uuid references auth.users(id) on delete set null,
  active boolean not null default true
);

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  role public.app_role not null,
  department_id uuid references public.departments(id) on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.students (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users(id) on delete set null,
  student_number text not null unique,
  full_name text not null,
  department_id uuid not null references public.departments(id),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.guardian_links (
  id uuid primary key default gen_random_uuid(),
  guardian_user_id uuid not null references auth.users(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  verified_at timestamptz,
  unique (guardian_user_id, student_id)
);

create table public.vehicles (
  id uuid primary key default gen_random_uuid(),
  registration text not null unique,
  display_name text not null,
  capacity integer not null check (capacity > 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.routes (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  stops jsonb not null default '[]'::jsonb,
  active boolean not null default true
);

create table public.trips (
  id uuid primary key default gen_random_uuid(),
  route_id uuid not null references public.routes(id),
  vehicle_id uuid not null references public.vehicles(id),
  driver_user_id uuid not null references auth.users(id),
  direction public.trip_direction not null,
  scheduled_at timestamptz not null,
  expected_arrival_at timestamptz,
  started_at timestamptz,
  ended_at timestamptz,
  status public.trip_status not null default 'scheduled',
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table public.trip_passengers (
  trip_id uuid not null references public.trips(id) on delete cascade,
  student_id uuid not null references public.students(id),
  primary key (trip_id, student_id)
);

create table public.attendance_events (
  id uuid primary key default gen_random_uuid(),
  client_event_id uuid not null unique default gen_random_uuid(),
  trip_id uuid not null references public.trips(id),
  student_id uuid not null references public.students(id),
  event_type public.attendance_type not null,
  verification public.verification_method not null,
  reason text,
  recorded_by uuid not null references auth.users(id),
  occurred_at timestamptz not null default now(),
  synced_at timestamptz not null default now(),
  unique (trip_id, student_id, event_type),
  check (verification <> 'manual' or length(trim(coalesce(reason, ''))) >= 5)
);

create table public.gps_locations (
  id bigint generated always as identity primary key,
  trip_id uuid not null references public.trips(id) on delete cascade,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  accuracy_m double precision check (accuracy_m is null or accuracy_m >= 0),
  recorded_at timestamptz not null default now()
);

create index gps_locations_trip_recorded_idx on public.gps_locations (trip_id, recorded_at desc);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  message text not null,
  category text not null,
  related_trip_id uuid references public.trips(id) on delete set null,
  created_at timestamptz not null default now(),
  read_at timestamptz
);

create table public.incidents (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id),
  reported_by uuid not null references auth.users(id),
  incident_type text not null,
  description text not null,
  status text not null default 'open' check (status in ('open', 'resolved')),
  replacement_vehicle_id uuid references public.vehicles(id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create table public.audit_logs (
  id bigint generated always as identity primary key,
  actor_user_id uuid references auth.users(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create or replace function public.current_role()
returns public.app_role
language sql stable security definer
set search_path = public
as $$ select role from public.profiles where id = auth.uid() and active $$;

create or replace function public.is_staff()
returns boolean
language sql stable security definer
set search_path = public
as $$ select public.current_role() in ('college_admin', 'transport_manager') $$;

create or replace function public.is_admin()
returns boolean
language sql stable security definer
set search_path = public
as $$ select public.current_role() = 'college_admin' $$;

create or replace function public.can_view_student(target_student_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select public.is_staff()
    or exists (select 1 from public.students s where s.id = target_student_id and s.user_id = auth.uid())
    or exists (select 1 from public.guardian_links gl where gl.student_id = target_student_id and gl.guardian_user_id = auth.uid() and gl.verified_at is not null)
    or exists (
      select 1 from public.students s
      join public.profiles p on p.id = auth.uid()
      join public.departments d on d.id = s.department_id and d.active
      where s.id = target_student_id and p.active and p.role = 'hod' and p.department_id = s.department_id
    )
    or exists (
      select 1 from public.trip_passengers tp join public.trips t on t.id = tp.trip_id
      where tp.student_id = target_student_id and t.driver_user_id = auth.uid()
    )
$$;

create or replace function public.can_view_department(target_department_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select public.is_staff()
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.active and p.role = 'hod' and p.department_id = target_department_id)
    or exists (
      select 1 from public.students s
      where s.department_id = target_department_id and public.can_view_student(s.id)
    )
$$;

create or replace function public.can_view_trip(target_trip_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select public.is_staff()
    or exists (select 1 from public.trips t where t.id = target_trip_id and t.driver_user_id = auth.uid())
    or exists (
      select 1 from public.trip_passengers tp
      join public.students s on s.id = tp.student_id
      join public.profiles p on p.id = auth.uid()
      where tp.trip_id = target_trip_id and p.role = 'hod' and p.department_id = s.department_id
    )
    or exists (select 1 from public.trip_passengers tp where tp.trip_id = target_trip_id and public.can_view_student(tp.student_id))
$$;

alter table public.departments enable row level security;
alter table public.profiles enable row level security;
alter table public.students enable row level security;
alter table public.guardian_links enable row level security;
alter table public.vehicles enable row level security;
alter table public.routes enable row level security;
alter table public.trips enable row level security;
alter table public.trip_passengers enable row level security;
alter table public.attendance_events enable row level security;
alter table public.gps_locations enable row level security;
alter table public.notifications enable row level security;
alter table public.incidents enable row level security;
alter table public.audit_logs enable row level security;

create policy "departments are visible to authenticated users" on public.departments
for select to authenticated using (public.can_view_department(id));
create policy "staff manage departments" on public.departments
for all to authenticated using (public.is_staff()) with check (public.is_staff());

create policy "profiles visible to self and staff" on public.profiles
for select to authenticated using (id = auth.uid() or public.is_staff());
create policy "drivers visible to authorized trip viewers" on public.profiles
for select to authenticated using (
  role = 'driver' and exists (
    select 1 from public.trips t where t.driver_user_id = profiles.id and public.can_view_trip(t.id)
  )
);
create policy "administrator manages profiles" on public.profiles
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "students visible by relationship" on public.students
for select to authenticated using (public.can_view_student(id));
create policy "staff manage students" on public.students
for all to authenticated using (public.is_staff()) with check (public.is_staff());

create policy "guardian links visible to linked parties and staff" on public.guardian_links
for select to authenticated using (guardian_user_id = auth.uid() or public.is_staff() or public.can_view_student(student_id));
create policy "staff manage guardian links" on public.guardian_links
for all to authenticated using (public.is_staff()) with check (public.is_staff());

create policy "fleet and routes visible to authenticated users" on public.vehicles
for select to authenticated using (true);
create policy "staff manage vehicles" on public.vehicles
for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "routes visible to authenticated users" on public.routes
for select to authenticated using (true);
create policy "staff manage routes" on public.routes
for all to authenticated using (public.is_staff()) with check (public.is_staff());

create policy "trips visible by role and relationship" on public.trips
for select to authenticated using (public.can_view_trip(id));
create policy "staff manage trips" on public.trips
for all to authenticated using (public.is_staff()) with check (public.is_staff());

create policy "trip passengers visible by relationship" on public.trip_passengers
for select to authenticated using (public.can_view_student(student_id));
create policy "staff manage trip passengers" on public.trip_passengers
for all to authenticated using (public.is_staff()) with check (public.is_staff());

create policy "attendance visible by student scope" on public.attendance_events
for select to authenticated using (public.can_view_student(student_id));
create policy "assigned drivers read trip attendance" on public.attendance_events
for select to authenticated using (exists (
  select 1 from public.trips t where t.id = trip_id and t.driver_user_id = auth.uid()
));
create policy "trip location visible by trip scope" on public.gps_locations
for select to authenticated using (public.can_view_trip(trip_id));

create policy "users see their own notifications" on public.notifications
for select to authenticated using (recipient_user_id = auth.uid());
create or replace function public.prevent_notification_content_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if row(new.recipient_user_id, new.title, new.message, new.category, new.related_trip_id, new.created_at)
    is distinct from row(old.recipient_user_id, old.title, old.message, old.category, old.related_trip_id, old.created_at) then
    raise exception 'Notification content is immutable';
  end if;
  return new;
end;
$$;
create trigger notification_content_immutable
before update on public.notifications
for each row execute function public.prevent_notification_content_update();
create policy "users update their own notifications" on public.notifications
for update to authenticated using (recipient_user_id = auth.uid()) with check (recipient_user_id = auth.uid());

create policy "incidents visible to staff and assigned driver" on public.incidents
for select to authenticated using (public.is_staff() or reported_by = auth.uid() or exists (
  select 1 from public.trips t where t.id = trip_id and t.driver_user_id = auth.uid()
));
create policy "staff manage incidents" on public.incidents
for all to authenticated using (public.is_staff()) with check (public.is_staff());

create policy "staff read audit logs" on public.audit_logs
for select to authenticated using (public.is_staff());

create or replace function public.notify_guardians_of_attendance()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  event_label text;
  student_label text;
begin
  event_label := case when new.event_type = 'boarding' then 'boarded' else 'drop-off confirmed' end;
  select full_name into student_label from public.students where id = new.student_id;
  insert into public.notifications (recipient_user_id, title, message, category, related_trip_id)
  select gl.guardian_user_id, 'Transport update', student_label || ': ' || event_label || '.', 'attendance', new.trip_id
  from public.guardian_links gl
  where gl.student_id = new.student_id and gl.verified_at is not null;
  return new;
end;
$$;

create trigger attendance_guardian_notification
after insert on public.attendance_events
for each row execute function public.notify_guardians_of_attendance();

alter publication supabase_realtime add table public.trips;
alter publication supabase_realtime add table public.gps_locations;
alter publication supabase_realtime add table public.attendance_events;
alter publication supabase_realtime add table public.notifications;