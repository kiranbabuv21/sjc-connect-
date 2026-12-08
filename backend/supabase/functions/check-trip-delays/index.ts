import {
  createServiceRoleClient,
  authFailureResponse,
  corsPreflightResponse,
  isServiceRoleRequest,
  isStaff,
  json,
  requireUser,
} from '../_shared/auth.ts'
import type { SupabaseDbClient } from '../_shared/auth.ts'
import { processTripLateAlerts } from '../_shared/late-alert.ts'
import { readJsonObject } from '../_shared/http.ts'
import {
  completeTransportAlertJob,
  deliverLateAlertNotification,
} from '../_shared/late-alert-logic.ts'

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return corsPreflightResponse(request)
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, request)
  const parsed = await readJsonObject(request)
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status, request)
  const startedAt = performance.now()

  let db: SupabaseDbClient
  try {
    if (isServiceRoleRequest(request)) {
      db = createServiceRoleClient()
    } else {
      const { db: userDb, profile } = await requireUser(request)
      if (!isStaff(profile.role)) return json({ error: 'Only transport staff can run delay checks' }, 403, request)
      db = userDb
    }
  } catch (error) {
    return authFailureResponse(error, request)
  }

  let jobs: { trip_id: string; claim_token: string }[] | null
  let claimError: { message: string } | null
  try {
    const claimResult = await db.rpc('claim_transport_alert_jobs', {
      batch_limit: 20,
      lease_seconds: 120,
    })
    jobs = claimResult.data
    claimError = claimResult.error
  } catch (error) {
    console.error(JSON.stringify({
      event: 'transport_alert_job_claim_failed',
      error: error instanceof Error ? error.message : 'Unexpected claim error',
    }))
    return json({ error: 'Could not claim transport alert work. Please retry.' }, 500, request)
  }
  if (claimError) {
    console.error(JSON.stringify({ event: 'transport_alert_job_claim_failed', error: claimError.message }))
    return json({ error: 'Could not claim transport alert work. Please retry.' }, 500, request)
  }

  let processed = 0
  let evaluated = 0
  let notificationsDelivered = 0
  let notificationFailures = 0
  let processingDurationMs = 0
  let failed = 0
  for (const job of jobs ?? []) {
    if (!job || typeof job.trip_id !== 'string' || typeof job.claim_token !== 'string') continue
    try {
      const result = await processTripLateAlerts(db, job.trip_id, job.claim_token)
      const completed = await completeTransportAlertJob(db, job.trip_id, job.claim_token, true, null)
      if (!completed) {
        console.warn(JSON.stringify({ event: 'transport_alert_job_stale_completion', tripId: job.trip_id }))
        failed += 1
        continue
      }
      processed += 1
      evaluated += result.evaluated
      notificationsDelivered += result.notificationsDelivered
      notificationFailures += result.notificationFailures
      processingDurationMs += result.durationMs
    } catch (error) {
      failed += 1
      const message = error instanceof Error ? error.message : 'Unexpected alert processing failure'
      console.error(JSON.stringify({ event: 'transport_alert_job_failed', tripId: job.trip_id, error: message }))
      try {
        const retryScheduled = await completeTransportAlertJob(db, job.trip_id, job.claim_token, false, message)
        if (!retryScheduled) {
          console.warn(JSON.stringify({ event: 'transport_alert_job_stale_retry', tripId: job.trip_id }))
        }
      } catch (retryError) {
        console.error(JSON.stringify({
          event: 'transport_alert_job_retry_record_failed',
          tripId: job.trip_id,
          error: retryError instanceof Error ? retryError.message : 'Unexpected retry recording failure',
        }))
      }
    }
  }

  let notificationJobs: { alert_id: string; claim_token: string }[] | null
  let notificationClaimError: { message: string } | null
  try {
    const claimResult = await db.rpc('claim_transport_notification_jobs', {
      batch_limit: 20,
      lease_seconds: 120,
    })
    notificationJobs = claimResult.data
    notificationClaimError = claimResult.error
  } catch (error) {
    notificationFailures += 1
    console.error(JSON.stringify({
      event: 'transport_notification_job_claim_failed',
      error: error instanceof Error ? error.message : 'Unexpected notification claim error',
    }))
    notificationJobs = null
    notificationClaimError = null
  }
  if (notificationClaimError) {
    notificationFailures += 1
    console.error(JSON.stringify({
      event: 'transport_notification_job_claim_failed',
      error: notificationClaimError.message,
    }))
  } else {
    for (const job of notificationJobs ?? []) {
      if (!job || typeof job.alert_id !== 'string' || typeof job.claim_token !== 'string') continue
      try {
        await deliverLateAlertNotification(db, job.alert_id, job.claim_token)
        notificationsDelivered += 1
      } catch (error) {
        notificationFailures += 1
        console.error(JSON.stringify({
          event: 'transport_hod_notification_failed',
          alertId: job.alert_id,
          error: error instanceof Error ? error.message : 'Unexpected notification error',
        }))
      }
    }
  }

  return json({
    count: processed,
    processed,
    evaluated,
    notificationsDelivered,
    notificationFailures,
    failed,
    processingDurationMs,
    workerDurationMs: performance.now() - startedAt,
  }, failed || notificationFailures ? 500 : 200, request)
})
