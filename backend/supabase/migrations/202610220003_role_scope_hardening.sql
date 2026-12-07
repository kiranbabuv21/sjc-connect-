alter table public.departments add column if not exists active boolean not null default true;
alter table public.route_stops add column if not exists active boolean not null default true;
alter table public.trip_passengers add column if not exists boarding_alerted_at timestamptz;

create or replace function public.can_view_department(target_department_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select public.is_staff()
    or exists (
      select 1 from public.profiles p join public.departments d on d.id = p.department_id and d.active
      where p.id = auth.uid() and p.active and p.role = 'hod' and p.department_id = target_department_id
    )
    or exists (
      select 1 from public.students s
      where s.department_id = target_department_id and public.can_view_student(s.id)
    )
$$;

drop policy if exists "departments are visible to authenticated users" on public.departments;
drop policy if exists "departments visible to related users" on public.departments;
create policy "departments visible to authorized relationships" on public.departments
for select to authenticated using (public.can_view_department(id));

drop policy if exists "staff manage students" on public.students;
create policy "college admin manages student records" on public.students
for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "guardian links visible to linked parties and staff" on public.guardian_links;
create policy "guardian links visible to guardian and college admin" on public.guardian_links
for select to authenticated using (guardian_user_id = auth.uid() or public.is_admin());

create or replace function public.can_view_family_student(target_student_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select public.is_staff()
    or exists (select 1 from public.students s where s.id = target_student_id and s.user_id = auth.uid())
    or exists (
      select 1 from public.guardian_links gl
      where gl.student_id = target_student_id and gl.guardian_user_id = auth.uid() and gl.verified_at is not null
    )
$$;

create or replace function public.assign_student_transport(
  target_student_id uuid,
  target_route_id uuid,
  target_stop_id uuid,
  target_vehicle_id uuid,
  assignment_start date default current_date
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  new_assignment_id uuid;
  assigned_count integer;
  vehicle_capacity integer;
begin
  if not public.is_staff() then raise exception 'Transport staff permission required'; end if;
  if not exists (select 1 from public.students where id = target_student_id and active) then raise exception 'Active student record required'; end if;
  if not exists (select 1 from public.routes where id = target_route_id and active) then raise exception 'Active route required'; end if;
  if target_stop_id is not null and not exists (select 1 from public.route_stops where id = target_stop_id and route_id = target_route_id and active) then raise exception 'Active stop must belong to the selected route'; end if;
  if target_vehicle_id is not null then
    select capacity into vehicle_capacity from public.vehicles where id = target_vehicle_id and active for update;
    if vehicle_capacity is null then raise exception 'Active vehicle required'; end if;
    select count(*) into assigned_count from public.student_transport_assignments
      where vehicle_id = target_vehicle_id and active and student_id <> target_student_id;
    if assigned_count >= vehicle_capacity then raise exception 'Default vehicle capacity is full'; end if;
  end if;
  perform 1 from public.students where id = target_student_id for update;
  update public.student_transport_assignments set active = false, effective_to = greatest(assignment_start, effective_from)
    where student_id = target_student_id and active;
  insert into public.student_transport_assignments (student_id, route_id, stop_id, vehicle_id, effective_from, created_by)
  values (target_student_id, target_route_id, target_stop_id, target_vehicle_id, assignment_start, auth.uid())
  returning id into new_assignment_id;
  return new_assignment_id;
end;
$$;

drop policy if exists "fees visible by student scope" on public.transport_fees;
create policy "fees visible to staff and the student's family" on public.transport_fees
for select to authenticated using (public.can_view_family_student(student_id));

drop policy if exists "fee payments visible by student scope" on public.transport_fee_payments;
create policy "fee payments visible to staff and the student's family" on public.transport_fee_payments
for select to authenticated using (exists (
  select 1 from public.transport_fees f where f.id = fee_id and public.can_view_family_student(f.student_id)
));

revoke execute on function public.current_role() from public, anon;
revoke execute on function public.is_staff() from public, anon;
revoke execute on function public.is_admin() from public, anon;
revoke execute on function public.can_view_student(uuid) from public, anon;
revoke execute on function public.can_view_trip(uuid) from public, anon;
revoke execute on function public.can_view_department(uuid) from public, anon;
revoke execute on function public.can_view_family_student(uuid) from public, anon;
grant execute on function public.current_role() to authenticated;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.can_view_student(uuid) to authenticated;
grant execute on function public.can_view_trip(uuid) to authenticated;
grant execute on function public.can_view_department(uuid) to authenticated;
grant execute on function public.can_view_family_student(uuid) to authenticated;

revoke execute on function public.assign_student_transport(uuid, uuid, uuid, uuid, date) from public, anon;
revoke execute on function public.resolve_transport_incident(uuid, uuid) from public, anon;
grant execute on function public.assign_student_transport(uuid, uuid, uuid, uuid, date) to authenticated;

create or replace function public.create_scheduled_trip(
  actor_user_id uuid,
  p_route_id uuid,
  p_vehicle_id uuid,
  p_driver_user_id uuid,
  p_direction public.trip_direction,
  p_scheduled_at timestamptz,
  p_expected_arrival_at timestamptz,
  p_student_ids uuid[]
)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  trip_identifier uuid;
  seat_capacity integer;
  student_count integer;
  proposed_time timestamptz;
begin
  if not exists (select 1 from public.profiles where id = actor_user_id and active and role in ('college_admin', 'transport_manager')) then
    raise exception 'Transport staff permission required';
  end if;
  if p_route_id is null or p_vehicle_id is null or p_driver_user_id is null or p_scheduled_at is null
    or p_direction is null or coalesce(cardinality(p_student_ids), 0) = 0 then
    raise exception 'Route, vehicle, driver, direction, schedule, and passengers are required';
  end if;
  if p_expected_arrival_at is not null and p_expected_arrival_at <= p_scheduled_at then
    raise exception 'Expected arrival must follow scheduled departure';
  end if;
  if cardinality(p_student_ids) <> (select count(distinct passenger.student_id) from unnest(p_student_ids) as passenger(student_id)) then
    raise exception 'Passenger IDs must be unique';
  end if;

  if not exists (select 1 from public.routes where id = p_route_id and active) then raise exception 'Active route required'; end if;
  select capacity into seat_capacity from public.vehicles where id = p_vehicle_id and active for update;
  if seat_capacity is null then raise exception 'Active vehicle required'; end if;
  if not exists (select 1 from public.profiles where id = p_driver_user_id and role = 'driver' and active for update) then
    raise exception 'Active driver account required';
  end if;

  perform 1 from public.students where id = any(p_student_ids) and active order by id for update;
  get diagnostics student_count = row_count;
  if student_count <> cardinality(p_student_ids) then raise exception 'Passenger list has an inactive or unknown student'; end if;
  if student_count > seat_capacity then raise exception 'Passenger list exceeds vehicle seating capacity'; end if;

  proposed_time := p_scheduled_at;
  if exists (
    select 1 from public.trips t
    where t.status in ('scheduled', 'active', 'delayed')
      and abs(extract(epoch from (t.scheduled_at - proposed_time))) < 10800
      and (t.vehicle_id = p_vehicle_id or t.driver_user_id = p_driver_user_id)
  ) then raise exception 'Vehicle or driver has a conflicting trip within three hours'; end if;

  if exists (
    select 1 from public.trip_passengers tp join public.trips t on t.id = tp.trip_id
    where tp.student_id = any(p_student_ids) and t.status in ('scheduled', 'active', 'delayed')
      and abs(extract(epoch from (t.scheduled_at - proposed_time))) < 10800
  ) then raise exception 'One or more passengers already have a trip within three hours'; end if;

  insert into public.trips(route_id, vehicle_id, driver_user_id, direction, scheduled_at, expected_arrival_at, created_by)
  values (p_route_id, p_vehicle_id, p_driver_user_id, p_direction, p_scheduled_at, p_expected_arrival_at, actor_user_id)
  returning id into trip_identifier;
  insert into public.trip_passengers(trip_id, student_id)
  select trip_identifier, passenger.student_id from unnest(p_student_ids) as passenger(student_id);
  insert into public.audit_logs(actor_user_id, action, entity_type, entity_id, details)
  values (actor_user_id, 'trip.created', 'trip', trip_identifier::text,
    jsonb_build_object('direction', p_direction, 'passenger_count', student_count));
  return trip_identifier;
end;
$$;
revoke execute on function public.create_scheduled_trip(uuid, uuid, uuid, uuid, public.trip_direction, timestamptz, timestamptz, uuid[]) from public, anon, authenticated;
grant execute on function public.create_scheduled_trip(uuid, uuid, uuid, uuid, public.trip_direction, timestamptz, timestamptz, uuid[]) to service_role;
grant execute on function public.resolve_transport_incident(uuid, uuid) to authenticated;