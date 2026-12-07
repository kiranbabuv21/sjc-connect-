-- Remove direct anonymous access and route invariant-sensitive writes through
-- their validated RPC or Edge Function workflows.
revoke all privileges on table
  public.access_request_rate_limits,
  public.access_requests,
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
  public.transport_alert_jobs,
  public.transport_delay_settings,
  public.transport_fee_payments,
  public.transport_fees,
  public.transport_late_alerts,
  public.transport_notification_jobs,
  public.transport_trip_progress,
  public.trip_passengers,
  public.trips,
  public.vehicles
from anon;

revoke all privileges on table
  public.trips,
  public.trip_passengers,
  public.incidents,
  public.student_transport_assignments,
  public.transport_fee_payments
from authenticated;

grant select on table
  public.trips,
  public.trip_passengers,
  public.incidents,
  public.student_transport_assignments,
  public.transport_fee_payments
to authenticated;

drop policy if exists "staff manage trips" on public.trips;
drop policy if exists "staff manage trip passengers" on public.trip_passengers;
drop policy if exists "staff manage incidents" on public.incidents;
drop policy if exists "staff manage transport assignments" on public.student_transport_assignments;
drop policy if exists "staff manage fee payments" on public.transport_fee_payments;

revoke all privileges on table public.transport_fees from authenticated;
grant select, insert, update on table public.transport_fees to authenticated;

drop policy if exists "staff manage fees" on public.transport_fees;
drop policy if exists "college administrators insert fees" on public.transport_fees;
drop policy if exists "college administrators update fees" on public.transport_fees;
create policy "college administrators insert fees" on public.transport_fees
for insert to authenticated
with check (public.is_admin());

create policy "college administrators update fees" on public.transport_fees
for update to authenticated
using (public.is_admin())
with check (public.is_admin());
