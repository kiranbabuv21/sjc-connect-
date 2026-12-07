alter table public.departments
  add column if not exists hod_name text,
  add column if not exists code text;

create table if not exists public.institution_settings (
  id boolean primary key default true check (id),
  name text not null,
  location text not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id)
);

alter table public.audit_logs drop constraint if exists audit_logs_actor_user_id_fkey;

insert into public.institution_settings (id, name, location)
values (true, 'SJC Institute of Technology (SJCIT)', 'Chikkaballapura, Karnataka, India')
on conflict (id) do update set name = excluded.name, location = excluded.location;

insert into public.departments (name, code, hod_name) values
  ('Computer Science and Engineering', 'CSE', 'Dr. Manjunatha Kumar B H'),
  ('Artificial Intelligence and Machine Learning', 'AI & ML', 'Dr. Vikas Reddy S'),
  ('Artificial Intelligence and Data Science', 'AIDS', 'Dr. Nagaraj G'),
  ('Computer Science and Design', 'CSD', 'Dr. Bharathi S'),
  ('Information Science and Engineering', 'ISE', 'Dr. Bhanumathi S'),
  ('Electronics and Communication Engineering', 'ECE', 'Dr. C Rangaswamy'),
  ('Mechanical Engineering', 'ME', 'Dr. Ranganatha R'),
  ('Civil Engineering', 'CV', 'Dr. Narayana G'),
  ('Aeronautical Engineering', 'AE', 'Dr. Deepa M S'),
  ('Aerospace Engineering', 'AS', 'Dr. Madhusudan S V'),
  ('Master of Business Administration', 'MBA', 'Dr. I G Srikanth')
on conflict (name) do update set code = excluded.code, hod_name = excluded.hod_name;

drop policy if exists "staff manage departments" on public.departments;
create policy "college admin manages departments" on public.departments
for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "staff manage guardian links" on public.guardian_links;
create policy "college admin manages guardian links" on public.guardian_links
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create table if not exists public.route_stops (
  id uuid primary key default gen_random_uuid(),
  route_id uuid not null references public.routes(id) on delete cascade,
  name text not null,
  sequence integer not null check (sequence > 0),
  planned_time time,
  latitude double precision check (latitude is null or latitude between -90 and 90),
  longitude double precision check (longitude is null or longitude between -180 and 180),
  unique (route_id, sequence),
  unique (route_id, name)
);

create table if not exists public.student_transport_assignments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  route_id uuid not null references public.routes(id),
  stop_id uuid references public.route_stops(id),
  vehicle_id uuid references public.vehicles(id),
  effective_from date not null default current_date,
  effective_to date,
  active boolean not null default true,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  check (effective_to is null or effective_to >= effective_from)
);
create unique index if not exists one_active_student_transport_assignment
  on public.student_transport_assignments(student_id) where active;

create table if not exists public.transport_fees (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id),
  amount numeric(10,2) not null check (amount >= 0),
  due_date date,
  status text not null default 'pending' check (status in ('pending', 'partial', 'paid')),
  notes text,
  recorded_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.transport_fee_payments (
  id uuid primary key default gen_random_uuid(),
  fee_id uuid not null references public.transport_fees(id) on delete cascade,
  amount numeric(10,2) not null check (amount > 0),
  paid_at timestamptz not null default now(),
  method text not null default 'manual',
  reference text,
  recorded_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create or replace function public.assign_student_transport(
  target_student_id uuid,
  target_route_id uuid,
  target_stop_id uuid,
  target_vehicle_id uuid,
  assignment_start date default current_date
)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  new_assignment_id uuid;
begin
  if not public.is_staff() then raise exception 'Transport staff permission required'; end if;
  if not exists (select 1 from public.students where id = target_student_id and active) then raise exception 'Active student record required'; end if;
  if not exists (select 1 from public.routes where id = target_route_id and active) then raise exception 'Active route required'; end if;
  if target_stop_id is not null and not exists (select 1 from public.route_stops where id = target_stop_id and route_id = target_route_id) then raise exception 'Stop must belong to the selected route'; end if;
  if target_vehicle_id is not null and not exists (select 1 from public.vehicles where id = target_vehicle_id and active) then raise exception 'Active vehicle required'; end if;

  perform 1 from public.students where id = target_student_id for update;
  update public.student_transport_assignments
  set active = false, effective_to = greatest(assignment_start, effective_from)
  where student_id = target_student_id and active;
  insert into public.student_transport_assignments (student_id, route_id, stop_id, vehicle_id, effective_from, created_by)
  values (target_student_id, target_route_id, target_stop_id, target_vehicle_id, assignment_start, auth.uid())
  returning id into new_assignment_id;
  return new_assignment_id;
end;
$$;
grant execute on function public.assign_student_transport(uuid, uuid, uuid, uuid, date) to authenticated;

create or replace function public.resolve_transport_incident(
  target_incident_id uuid,
  p_replacement_vehicle_id uuid
)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  target_trip_id uuid;
  passenger_total integer;
  vehicle_capacity integer;
  prior_vehicle_id uuid;
  incident_status text;
begin
  if not public.is_staff() then raise exception 'Transport staff permission required'; end if;
  select trip_id, status into target_trip_id, incident_status from public.incidents where id = target_incident_id for update;
  if target_trip_id is null or incident_status <> 'open' then raise exception 'Open incident not found'; end if;
  select vehicle_id into prior_vehicle_id from public.trips where id = target_trip_id for update;
  select count(*) into passenger_total from public.trip_passengers where trip_id = target_trip_id;
  select capacity into vehicle_capacity from public.vehicles where id = p_replacement_vehicle_id and active for update;
  if vehicle_capacity is null then raise exception 'Active replacement vehicle required'; end if;
  if passenger_total > vehicle_capacity then raise exception 'Replacement vehicle capacity is insufficient'; end if;
  if exists (select 1 from public.trips where vehicle_id = p_replacement_vehicle_id and id <> target_trip_id and status in ('active', 'delayed')) then
    raise exception 'Replacement vehicle is already assigned to an active trip';
  end if;
  update public.incidents set replacement_vehicle_id = p_replacement_vehicle_id, status = 'resolved', resolved_at = now()
    where id = target_incident_id;
  update public.trips set vehicle_id = p_replacement_vehicle_id, status = 'active' where id = target_trip_id;
  insert into public.audit_logs(actor_user_id, action, entity_type, entity_id, details)
    values (auth.uid(), 'incident.replacement_assigned', 'incident', target_incident_id::text,
      jsonb_build_object('original_vehicle_id', prior_vehicle_id, 'replacement_vehicle_id', p_replacement_vehicle_id, 'passenger_count', passenger_total));
  insert into public.notifications(recipient_user_id, title, message, category, related_trip_id)
    select distinct gl.guardian_user_id, 'SJCIT replacement vehicle assigned',
      'A replacement vehicle has been assigned for the current SJCIT trip. Open the app for the current assignment and GPS status.',
      'replacement', target_trip_id
    from public.trip_passengers tp join public.guardian_links gl on gl.student_id = tp.student_id
    where tp.trip_id = target_trip_id and gl.verified_at is not null;
  return target_trip_id;
end;
$$;
grant execute on function public.resolve_transport_incident(uuid, uuid) to authenticated;

create or replace function public.prevent_fee_overpayment()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  fee_amount numeric(10,2);
  already_paid numeric(10,2);
begin
  select amount into fee_amount from public.transport_fees where id = new.fee_id for update;
  if fee_amount is null then raise exception 'Fee record not found'; end if;
  select coalesce(sum(amount), 0) into already_paid from public.transport_fee_payments where fee_id = new.fee_id;
  if already_paid + new.amount > fee_amount then raise exception 'Payment exceeds outstanding fee balance'; end if;
  return new;
end;
$$;
create trigger transport_fee_no_overpayment
before insert on public.transport_fee_payments
for each row execute function public.prevent_fee_overpayment();

alter table public.institution_settings enable row level security;
alter table public.route_stops enable row level security;
alter table public.student_transport_assignments enable row level security;
alter table public.transport_fees enable row level security;
alter table public.transport_fee_payments enable row level security;

create policy "institution visible to authenticated users" on public.institution_settings
for select to authenticated using (true);
create policy "college admin manages institution settings" on public.institution_settings
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "route stops visible to authenticated users" on public.route_stops
for select to authenticated using (exists (select 1 from public.routes r where r.id = route_id and r.active));
create policy "staff manage route stops" on public.route_stops
for all to authenticated using (public.is_staff()) with check (public.is_staff());

create policy "transport assignments visible by student scope" on public.student_transport_assignments
for select to authenticated using (public.can_view_student(student_id));
create policy "staff manage transport assignments" on public.student_transport_assignments
for all to authenticated using (public.is_staff()) with check (public.is_staff());

create policy "fees visible by student scope" on public.transport_fees
for select to authenticated using (public.can_view_student(student_id));
create policy "staff manage fees" on public.transport_fees
for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "fee payments visible by student scope" on public.transport_fee_payments
for select to authenticated using (exists (
  select 1 from public.transport_fees f where f.id = fee_id and public.can_view_student(f.student_id)
));
create policy "staff manage fee payments" on public.transport_fee_payments
for all to authenticated using (public.is_staff()) with check (public.is_staff());

create or replace function public.recalculate_transport_fee_status()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  total_paid numeric(10,2);
  fee_amount numeric(10,2);
begin
  select amount into fee_amount from public.transport_fees where id = new.fee_id;
  select coalesce(sum(amount), 0) into total_paid from public.transport_fee_payments where fee_id = new.fee_id;
  update public.transport_fees set
    status = case when total_paid >= fee_amount then 'paid' when total_paid > 0 then 'partial' else 'pending' end,
    updated_at = now()
  where id = new.fee_id;
  return new;
end;
$$;
create trigger transport_fee_payment_recalculate
after insert on public.transport_fee_payments
for each row execute function public.recalculate_transport_fee_status();

create or replace function public.prevent_audit_log_mutation()
returns trigger language plpgsql set search_path = public
as $$ begin raise exception 'Audit records are immutable'; end; $$;
create trigger audit_logs_immutable before update or delete on public.audit_logs
for each row execute function public.prevent_audit_log_mutation();

create or replace function public.audit_sensitive_changes()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  entity_identifier text;
begin
  entity_identifier := coalesce(to_jsonb(new)->>'id', to_jsonb(old)->>'id', 'unknown');
  insert into public.audit_logs (actor_user_id, action, entity_type, entity_id, details)
  values (
    auth.uid(),
    lower(tg_op) || '.' || tg_table_name,
    tg_table_name,
    entity_identifier,
    jsonb_build_object('operation', tg_op)
  );
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create trigger audit_student_changes after insert or update or delete on public.students
for each row execute function public.audit_sensitive_changes();
create trigger audit_profile_changes after insert or update or delete on public.profiles
for each row execute function public.audit_sensitive_changes();
create trigger audit_vehicle_changes after insert or update or delete on public.vehicles
for each row execute function public.audit_sensitive_changes();
create trigger audit_route_changes after insert or update or delete on public.routes
for each row execute function public.audit_sensitive_changes();
create trigger audit_department_changes after insert or update or delete on public.departments
for each row execute function public.audit_sensitive_changes();
create trigger audit_guardian_link_changes after insert or update or delete on public.guardian_links
for each row execute function public.audit_sensitive_changes();
create trigger audit_transport_assignment_changes after insert or update or delete on public.student_transport_assignments
for each row execute function public.audit_sensitive_changes();
create trigger audit_transport_fee_changes after insert or update or delete on public.transport_fees
for each row execute function public.audit_sensitive_changes();
create trigger audit_transport_payment_changes after insert or update or delete on public.transport_fee_payments
for each row execute function public.audit_sensitive_changes();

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
  select gl.guardian_user_id, 'SJCIT transport update', student_label || ': ' || event_label || '.', 'attendance', new.trip_id
  from public.guardian_links gl
  where gl.student_id = new.student_id and gl.verified_at is not null;
  return new;
end;
$$;

alter publication supabase_realtime add table public.student_transport_assignments;
alter publication supabase_realtime add table public.incidents;