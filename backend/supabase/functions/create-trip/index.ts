import { authFailureResponse, corsPreflightResponse, isStaff, json, requireUser } from '../_shared/auth.ts'
import { isIsoTimestamp, isUuid, readJsonObject } from '../_shared/http.ts'
import { getInstitutionLocalDate } from '../_shared/late-alert-logic.ts'
import { isStudentAssignedToTrip } from '../_shared/trip-workflow.ts'

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return corsPreflightResponse(request)
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, request)

  let actor: Awaited<ReturnType<typeof requireUser>>
  try {
    actor = await requireUser(request)
  } catch (error) {
    return authFailureResponse(error, request)
  }
  const { db, user, profile } = actor
  if (!isStaff(profile.role)) return json({ error: 'Only transport staff can assign trips' }, 403, request)

  const parsed = await readJsonObject(request)
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status, request)
  const { routeId, vehicleId, driverUserId, direction, scheduledAt, expectedArrivalAt, studentIds } = parsed.value
  try {
    const passengerIds = Array.isArray(studentIds) ? studentIds.filter(isUuid) : []
    if (!isUuid(routeId) || !isUuid(vehicleId) || !isUuid(driverUserId)
      || (direction !== 'morning' && direction !== 'evening')
      || !isIsoTimestamp(scheduledAt)
      || (expectedArrivalAt != null && (!isIsoTimestamp(expectedArrivalAt)
        || Date.parse(expectedArrivalAt) <= Date.parse(scheduledAt)))
      || !Array.isArray(studentIds) || passengerIds.length === 0
      || passengerIds.length !== studentIds.length || new Set(passengerIds).size !== passengerIds.length) {
      return json({ error: 'Provide a route, vehicle, driver, direction, schedule, and unique passenger list' }, 400, request)
    }

    const { data: assignments, error: assignmentError } = await db.from('student_transport_assignments')
      .select('active,student_id,route_id,vehicle_id,effective_from,effective_to')
      .eq('active', true)
      .in('student_id', passengerIds)
    if (assignmentError) {
      console.error(JSON.stringify({ event: 'trip_assignment_lookup_failed', actorUserId: user.id, error: assignmentError.message }))
      return json({ error: 'Student route assignments could not be verified. Please retry.' }, 500, request)
    }

    const assignmentByStudent = new Map((assignments ?? []).map((assignment) => [assignment.student_id, {
      active: assignment.active,
      routeId: assignment.route_id,
      vehicleId: assignment.vehicle_id,
      effectiveFrom: assignment.effective_from,
      effectiveTo: assignment.effective_to,
    }]))
    const tripLocalDate = getInstitutionLocalDate(new Date(scheduledAt))
    if (passengerIds.some((studentId) => !isStudentAssignedToTrip(
      assignmentByStudent.get(studentId) ?? null,
      routeId,
      vehicleId,
      tripLocalDate,
    ))) {
      return json({ error: 'Every passenger must have an active assignment matching this route, vehicle, and trip date.' }, 409, request)
    }

    const { data: tripId, error: tripError } = await db.rpc('create_scheduled_trip', {
      actor_user_id: user.id,
      p_route_id: routeId,
      p_vehicle_id: vehicleId,
      p_driver_user_id: driverUserId,
      p_direction: direction,
      p_scheduled_at: new Date(scheduledAt).toISOString(),
      p_expected_arrival_at: typeof expectedArrivalAt === 'string' ? new Date(expectedArrivalAt).toISOString() : null,
      p_student_ids: passengerIds,
    })
    if (tripError || !tripId) {
      const message = tripError?.message ?? 'Trip creation failed'
      const conflict = /conflict|capacity|already have|exceeds|within three hours/i.test(message)
      const invalid = /required|active route|active vehicle|active driver|passenger list|unique|expected arrival|inactive or unknown student/i.test(message)
      const status = conflict ? 409 : invalid ? 400 : 500
      return json({
        error: status === 500 ? 'Trip could not be created. Please retry.' : message,
      }, status, request)
    }
    return json({ tripId }, 201, request)
  } catch (error) {
    console.error(JSON.stringify({
      event: 'trip_creation_failed',
      error: error instanceof Error ? error.message : 'Unexpected trip creation error',
    }))
    return json({ error: 'Trip could not be created. Please retry.' }, 500, request)
  }
})