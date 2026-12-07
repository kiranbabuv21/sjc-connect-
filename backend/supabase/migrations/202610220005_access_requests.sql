create table public.access_requests (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(trim(full_name)) between 2 and 120),
  email text not null check (length(email) <= 320),
  requested_role text not null check (requested_role in ('transport_manager', 'driver', 'hod', 'student', 'parent')),
  student_number text,
  linked_student_number text,
  requested_department text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles(id) on delete set null,
  check (requested_role <> 'student' or nullif(trim(student_number), '') is not null),
  check (requested_role <> 'parent' or nullif(trim(linked_student_number), '') is not null),
  check (requested_role <> 'hod' or nullif(trim(requested_department), '') is not null)
);

create unique index access_requests_one_pending_per_email
  on public.access_requests (lower(email))
  where status = 'pending';

alter table public.access_requests enable row level security;

revoke all on public.access_requests from public, anon, authenticated;
grant select, update on public.access_requests to authenticated;

create policy "college administrators review access requests" on public.access_requests
for select to authenticated using (public.is_admin());

create policy "college administrators decide access requests" on public.access_requests
for update to authenticated using (public.is_admin()) with check (public.is_admin());
