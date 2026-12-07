export function isAttendanceEligibleTripStatus(status: string): boolean {
  return status === 'active' || status === 'delayed'
}

export function isStudentAssignedToTrip(
  assignment: {
    active: boolean
    routeId: string
    vehicleId: string | null
    effectiveFrom: string
    effectiveTo: string | null
  } | null,
  routeId: string,
  vehicleId: string,
  tripLocalDate: string,
): boolean {
  return Boolean(
    assignment
      && assignment.active
      && assignment.routeId === routeId
      && assignment.vehicleId === vehicleId
      && assignment.effectiveFrom <= tripLocalDate
      && (!assignment.effectiveTo || assignment.effectiveTo >= tripLocalDate),
  )
}

export function getMissingPassengerDropoffs(
  passengerIds: readonly string[],
  dropoffStudentIds: readonly string[],
): string[] {
  const droppedStudentIds = new Set(dropoffStudentIds)
  return passengerIds.filter((studentId) => !droppedStudentIds.has(studentId))
}

export function isPickupDeadlineMissed(scheduledPickupAt: string, nowAt: string, thresholdMinutes: number): boolean {
  const deadline = new Date(scheduledPickupAt).getTime() + thresholdMinutes * 60_000
  const now = new Date(nowAt).getTime()
  return Number.isFinite(deadline) && Number.isFinite(now) && now >= deadline
}

export function getPredictedDelayMinutes(expectedCollegeArrivalAt: string | null, nowAt: string): number {
  if (!expectedCollegeArrivalAt) return 0
  const expected = new Date(expectedCollegeArrivalAt).getTime()
  const now = new Date(nowAt).getTime()
  if (!Number.isFinite(expected) || !Number.isFinite(now) || now <= expected) return 0
  return Math.ceil((now - expected) / 60_000)
}
