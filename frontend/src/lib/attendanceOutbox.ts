import { del, get, set } from 'idb-keyval'

export interface PendingAttendance {
  clientEventId: string
  ownerId: string
  tripId: string
  studentIdentifier: string
  eventType: 'boarding' | 'dropoff'
  verification: 'qr' | 'manual'
  reason?: string
  occurredAt: string
  queuedAt: string
}

const OUTBOX_KEY = 'wayfinder.pending-attendance.v1'

export async function readAttendanceOutbox(): Promise<PendingAttendance[]> {
  return (await get<PendingAttendance[]>(OUTBOX_KEY)) ?? []
}

export async function enqueueAttendance(event: PendingAttendance): Promise<void> {
  const current = await readAttendanceOutbox()
  await set(OUTBOX_KEY, [...current.filter((item) => item.clientEventId !== event.clientEventId), event])
}

export async function removeAttendance(clientEventId: string): Promise<void> {
  const current = await readAttendanceOutbox()
  await set(OUTBOX_KEY, current.filter((item) => item.clientEventId !== clientEventId))
}

export async function clearAttendanceOutbox(): Promise<void> {
  await del(OUTBOX_KEY)
}
