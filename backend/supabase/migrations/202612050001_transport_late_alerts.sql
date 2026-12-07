create table if not exists public.transport_delay_settings (
  id boolean primary key default true check (id),
  threshold_minutes integer not null default 15 check (threshold_minutes between 5 and 180),
  stop_geofence_meters integer not null default 150 check (stop_geofence_meters between 50 and 1000),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id)
);

insert into public.transport_delay_settings (id)
values (true)
on conflict (id) do nothing;

create table if not exists public.transport_late_alerts (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  department_id uuid not null references public.departments(id),
  route_id uuid not null references public.routes(id),
  stop_id uuid references public.route_stops(id),
  vehicle_id uuid not null references public.vehicles(id),
  driver_user_id uuid not null references auth.users(id),
  alert_type text not null check (alert_type in ('predicted', 'confirmed')),
  status text not null default 'delay_detected',
  reason text not null,
  scheduled_pickup_at timestamptz,
  actual_pickup_at timestamptz,
  expected_college_arrival_at timestamptz,
  actual_college_arrival_at timestamptz,
  delay_minutes integer not null default 0 check (delay_minutes >= 0),
  hod_notified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (trip_id, student_id)
);

create index if not exists transport_late_alerts_department_updated_idx
  on public.transport_late_alerts(department_id, updated_at desc);
create index if not exists transport_late_alerts_trip_idx
  on public.transport_late_alerts(trip_id);
create index if not exists transport_late_alerts_status_idx
  on public.transport_late_alerts(status, updated_at desc);

alter table public.transport_delay_settings enable row level security;
alter table public.transport_late_alerts enable row level security;

drop policy if exists "staff view delay settings" on public.transport_delay_settings;
create policy "staff view delay settings" on public.transport_delay_settings
for select to authenticated using (public.is_staff());

drop policy if exists "college admin manages delay settings" on public.transport_delay_settings;
create policy "college admin manages delay settings" on public.transport_delay_settings
for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "late alerts visible by department and relationship" on public.transport_late_alerts;
create policy "late alerts visible by department and relationship" on public.transport_late_alerts
for select to authenticated using (
  public.is_staff()
  or (
    exists (
      select 1 from public.profiles p
      where p.id = auth.uid()
        and p.active
        and p.role = 'hod'
        and p.department_id = transport_late_alerts.department_id
    )
  )
  or public.can_view_student(student_id)
);

alter publication supabase_realtime add table public.transport_late_alerts;
