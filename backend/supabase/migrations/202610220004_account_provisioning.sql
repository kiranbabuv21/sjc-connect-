create or replace function public.find_auth_user_id(p_email text)
returns uuid
language sql
stable
security definer
set search_path = auth, pg_temp
as $$
  select id
  from auth.users
  where lower(email) = lower(trim(p_email))
  limit 1
$$;

revoke all on function public.find_auth_user_id(text) from public, anon, authenticated;
grant execute on function public.find_auth_user_id(text) to service_role;

create or replace function public.provision_account_profile(
  p_user_id uuid,
  p_email text,
  p_full_name text,
  p_role public.app_role,
  p_department_id uuid default null,
  p_student_number text default null,
  p_linked_student_number text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  linked_student_id uuid;
  linked_department_id uuid;
  assigned_hod_user_id uuid;
begin
  if p_user_id is null or p_email is null or length(trim(p_full_name)) < 2 then
    raise exception 'A valid Auth user, email, and full name are required';
  end if;
  if not exists (
    select 1 from auth.users
    where id = p_user_id and lower(email) = lower(trim(p_email))
  ) then
    raise exception 'The Auth account does not match the supplied email';
  end if;
  if exists (select 1 from public.profiles where id = p_user_id) then
    raise exception 'This Auth account already has an SJCIT profile; manage its access in User accounts';
  end if;

  if p_role = 'hod' then
    if p_department_id is null or p_student_number is not null or p_linked_student_number is not null then
      raise exception 'Choose an active department for the HOD account';
    end if;
    if exists (select 1 from public.departments where hod_user_id = p_user_id and id <> p_department_id) then
      raise exception 'This Auth account is already assigned as HOD to another department';
    end if;
    select hod_user_id into assigned_hod_user_id
    from public.departments
    where id = p_department_id and active
    for update;
    if not found or (assigned_hod_user_id is not null and assigned_hod_user_id <> p_user_id) then
      raise exception 'The selected department is inactive, missing, or already assigned to another HOD';
    end if;
    linked_department_id := p_department_id;
  elsif p_role = 'student' then
    if p_department_id is not null or p_linked_student_number is not null or nullif(trim(p_student_number), '') is null then
      raise exception 'Student number is required for a student account';
    end if;
    select s.id, s.department_id into linked_student_id, linked_department_id
    from public.students s
    join public.departments d on d.id = s.department_id and d.active
    where s.student_number = trim(p_student_number) and s.active and (s.user_id is null or s.user_id = p_user_id)
    for update;
    if linked_student_id is null then
      raise exception 'No unlinked active student record matches that student number';
    end if;
  elsif p_role = 'parent' then
    if p_department_id is not null or p_student_number is not null or nullif(trim(p_linked_student_number), '') is null then
      raise exception 'Student number is required to link a parent account';
    end if;
    select id into linked_student_id
    from public.students
    where student_number = trim(p_linked_student_number) and active
    for update;
    if linked_student_id is null then
      raise exception 'No active student record matches that linked student number';
    end if;
  elsif p_role = 'college_admin' or p_role = 'transport_manager' or p_role = 'driver' then
    if p_department_id is not null or p_student_number is not null or p_linked_student_number is not null then
      raise exception 'The supplied student or department link does not match this account role';
    end if;
  elsif p_department_id is not null or p_student_number is not null or p_linked_student_number is not null then
    raise exception 'The supplied student or department link does not match this account role';
  end if;

  insert into public.profiles (id, full_name, role, department_id, active)
  values (p_user_id, trim(p_full_name), p_role, linked_department_id, true);

  if p_role = 'hod' then
    update public.departments set hod_user_id = p_user_id where id = p_department_id;
  elsif p_role = 'student' then
    update public.students set user_id = p_user_id where id = linked_student_id;
  elsif p_role = 'parent' then
    insert into public.guardian_links (guardian_user_id, student_id, verified_at)
    values (p_user_id, linked_student_id, now())
    on conflict (guardian_user_id, student_id) do update set verified_at = excluded.verified_at;
  end if;

  return p_user_id;
end;
$$;

revoke all on function public.provision_account_profile(uuid, text, text, public.app_role, uuid, text, text) from public, anon, authenticated;
grant execute on function public.provision_account_profile(uuid, text, text, public.app_role, uuid, text, text) to service_role;

create or replace function public.current_user_active()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.profiles where id = auth.uid() and active)
$$;

revoke all on function public.current_user_active() from public, anon;
grant execute on function public.current_user_active() to authenticated;

create or replace function public.can_view_student(target_student_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_user_active() and (
    public.is_staff()
    or exists (select 1 from public.students s where s.id = target_student_id and s.user_id = auth.uid())
    or exists (
      select 1 from public.guardian_links gl
      where gl.student_id = target_student_id and gl.guardian_user_id = auth.uid() and gl.verified_at is not null
    )
    or exists (
      select 1 from public.students s
      join public.profiles p on p.id = auth.uid()
      join public.departments d on d.id = s.department_id and d.active
      where s.id = target_student_id and p.active and p.role = 'hod' and p.department_id = s.department_id
    )
    or exists (
      select 1 from public.trip_passengers tp
      join public.trips t on t.id = tp.trip_id
      where tp.student_id = target_student_id and t.driver_user_id = auth.uid()
    )
  )
$$;

create or replace function public.can_view_department(target_department_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_user_active() and (
    public.is_staff()
    or exists (
      select 1 from public.profiles p
      join public.departments d on d.id = p.department_id and d.active
      where p.id = auth.uid() and p.active and p.role = 'hod' and p.department_id = target_department_id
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
set search_path = public
as $$
  select public.current_user_active() and (
    public.is_staff()
    or exists (select 1 from public.trips t where t.id = target_trip_id and t.driver_user_id = auth.uid())
    or exists (
      select 1 from public.trip_passengers tp
      join public.students s on s.id = tp.student_id
      join public.profiles p on p.id = auth.uid()
      where tp.trip_id = target_trip_id and p.active and p.role = 'hod' and p.department_id = s.department_id
    )
    or exists (
      select 1 from public.trip_passengers tp
      where tp.trip_id = target_trip_id and public.can_view_student(tp.student_id)
    )
  )
$$;

create or replace function public.can_view_family_student(target_student_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_user_active() and (
    public.is_staff()
    or exists (select 1 from public.students s where s.id = target_student_id and s.user_id = auth.uid())
    or exists (
      select 1 from public.guardian_links gl
      where gl.student_id = target_student_id and gl.guardian_user_id = auth.uid() and gl.verified_at is not null
    )
  )
$$;

drop policy if exists "guardian links visible to guardian and college admin" on public.guardian_links;
create policy "guardian links visible to active guardian and college admin" on public.guardian_links
for select to authenticated using (
  public.current_user_active() and (guardian_user_id = auth.uid() or public.is_admin())
);

drop policy if exists "fleet and routes visible to authenticated users" on public.vehicles;
create policy "fleet visible to active users" on public.vehicles
for select to authenticated using (public.current_user_active());
drop policy if exists "routes visible to authenticated users" on public.routes;
create policy "routes visible to active users" on public.routes
for select to authenticated using (public.current_user_active());

drop policy if exists "institution visible to authenticated users" on public.institution_settings;
create policy "institution visible to active users" on public.institution_settings
for select to authenticated using (public.current_user_active());

drop policy if exists "route stops visible to authenticated users" on public.route_stops;
create policy "route stops visible to active users" on public.route_stops
for select to authenticated using (
  public.current_user_active()
  and exists (select 1 from public.routes r where r.id = route_id and r.active)
);

drop policy if exists "assigned drivers read trip attendance" on public.attendance_events;
create policy "active assigned drivers read trip attendance" on public.attendance_events
for select to authenticated using (
  public.current_user_active()
  and exists (select 1 from public.trips t where t.id = trip_id and t.driver_user_id = auth.uid())
);

drop policy if exists "users see their own notifications" on public.notifications;
create policy "active users see their own notifications" on public.notifications
for select to authenticated using (public.current_user_active() and recipient_user_id = auth.uid());
drop policy if exists "users update their own notifications" on public.notifications;
create policy "active users update their own notifications" on public.notifications
for update to authenticated
using (public.current_user_active() and recipient_user_id = auth.uid())
with check (public.current_user_active() and recipient_user_id = auth.uid());

drop policy if exists "incidents visible to staff and assigned driver" on public.incidents;
create policy "incidents visible to active staff and assigned driver" on public.incidents
for select to authenticated using (
  public.current_user_active()
  and (
    public.is_staff()
    or reported_by = auth.uid()
    or exists (select 1 from public.trips t where t.id = trip_id and t.driver_user_id = auth.uid())
  )
);
