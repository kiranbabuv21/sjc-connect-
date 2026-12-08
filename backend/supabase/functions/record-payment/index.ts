import { authFailureResponse, corsPreflightResponse, isStaff, json, requireUser } from '../_shared/auth.ts'
import { isUuid, readJsonObject } from '../_shared/http.ts'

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
  if (!isStaff(profile.role)) return json({ error: 'Only transport staff can record fee payments' }, 403, request)

  const parsed = await readJsonObject(request)
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status, request)
  const { feeId, amount, method = 'manual', reference = null, clientEventId } = parsed.value
  const eventId = typeof clientEventId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientEventId)
    ? clientEventId
    : crypto.randomUUID()
  const cents = typeof amount === 'number' && Number.isFinite(amount) ? Math.round(amount * 100) : NaN
  if (!isUuid(feeId) || typeof amount !== 'number' || !Number.isFinite(amount)
    || amount <= 0 || amount > 99_999_999.99 || Math.abs(amount * 100 - cents) > 1e-8
    || method !== 'manual' || (reference !== null && typeof reference !== 'string')
    || (typeof reference === 'string' && reference.length > 200)
    || (clientEventId !== undefined && eventId !== clientEventId)) {
    return json({ error: 'Provide a fee record, positive manually recorded amount, and valid client event ID when supplied' }, 400, request)
  }

  try {
    const { data: paymentId, error: paymentError } = await db.rpc('record_transport_fee_payment', {
      p_actor_user_id: user.id,
      p_fee_id: feeId,
      p_amount: amount,
      p_reference: typeof reference === 'string' ? reference.trim() || null : null,
      p_client_event_id: eventId,
    })
    if (paymentError) {
      console.error(JSON.stringify({ event: 'payment_record_failed', actorUserId: user.id, error: paymentError.message }))
      const status = paymentError.message.includes('Fee record not found') ? 404
        : paymentError.message.includes('outstanding') || paymentError.message.includes('already associated') ? 409
          : paymentError.message.includes('Active transport staff') ? 403
            : 500
      const message = status === 500 ? 'Payment could not be recorded. Please retry with the same client event ID.'
        : status === 404 ? 'Fee record was not found.'
          : status === 403 ? 'Only active transport staff can record fee payments.'
            : paymentError.message
      return json({ error: message }, status, request)
    }
    if (typeof paymentId !== 'string') return json({ error: 'Payment transaction returned no payment ID' }, 500, request)

    const { data: payment, error: lookupError } = await db.from('transport_fee_payments')
      .select('id,fee_id,amount,paid_at,method')
      .eq('id', paymentId)
      .single()
    if (lookupError || !payment) {
      console.error(JSON.stringify({
        event: 'payment_reload_failed',
        paymentId,
        error: lookupError?.message ?? 'Payment not returned by lookup',
      }))
      return json({ error: 'Payment was recorded but could not be reloaded. Retry with the same client event ID.' }, 500, request)
    }
    return json({ payment }, 201, request)
  } catch (error) {
    console.error(JSON.stringify({
      event: 'payment_record_failed',
      actorUserId: user.id,
      error: error instanceof Error ? error.message : 'Unexpected payment error',
    }))
    return json({ error: 'Payment could not be recorded. Please retry with the same client event ID.' }, 500, request)
  }
})
