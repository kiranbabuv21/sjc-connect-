drop policy if exists "trip location visible by trip scope" on public.gps_locations;

create policy "active trip location visible by trip scope" on public.gps_locations
for select to authenticated using (
  public.can_view_trip(trip_id)
  and exists (
    select 1
    from public.trips t
    where t.id = gps_locations.trip_id
      and t.status in ('active', 'delayed', 'incident')
  )
);
