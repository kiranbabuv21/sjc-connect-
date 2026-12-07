-- Manual rollback for 202612060001_operational_write_hardening.sql.
-- Run only with explicit approval; this restores the prior broad privileges.

grant all privileges on table
  public.attendance_events,
  public.audit_logs,
  public.departments,
  public.gps_locations,
  public.guardian_links,
  public.incidents,
  public.institution_settings,
  public.notifications,
  public.profiles,
  public.route_stops,
  public.routes,
  public.student_transport_assignments,
  public.students,
  public.transport_delay_settings,
  public.transport_fee_payments,
  public.transport_fees,
  public.transport_late_alerts,
  public.trip_passengers,
  public.trips,
  public.vehicles
to anon;

grant all privileges on table
  public.trips,
  public.trip_passengers,
  public.incidents,
  public.student_transport_assignments,
  public.transport_fee_payments,
  public.transport_fees
to authenticated;

drop policy if exists "college administrators insert fees" on public.transport_fees;
drop policy if exists "college administrators update fees" on public.transport_fees;

create policy "staff manage trips" on public.trips
for all to authenticated
using (public.is_staff())
with check (public.is_staff());

create policy "staff manage trip passengers" on public.trip_passengers
for all to authenticated
using (public.is_staff())
with check (public.is_staff());

create policy "staff manage incidents" on public.incidents
for all to authenticated
using (public.is_staff())
with check (public.is_staff());

create policy "staff manage transport assignments" on public.student_transport_assignments
for all to authenticated
using (public.is_staff())
with check (public.is_staff());

create policy "staff manage fee payments" on public.transport_fee_payments
for all to authenticated
using (public.is_staff())
with check (public.is_staff());

create policy "staff manage fees" on public.transport_fees
for all to authenticated
using (public.is_staff())
with check (public.is_staff());
