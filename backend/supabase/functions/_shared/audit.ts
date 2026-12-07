import type { Json } from './database.types.ts'

export interface AuditRecord {
  actor_user_id: string
  action: string
  entity_type: string
  entity_id: string
  details: Record<string, Json>
}

export async function writeAuditLog(
  insert: (record: AuditRecord) => Promise<{ error: { message: string } | null }>,
  record: AuditRecord,
) {
  try {
    const { error } = await insert(record)
    if (error) throw new Error(error.message)
  } catch (error) {
    console.error(JSON.stringify({
      event: 'audit_log_write_failed',
      action: record.action,
      entityType: record.entity_type,
      entityId: record.entity_id,
      error: error instanceof Error ? error.message : 'Unexpected audit write failure',
    }))
    throw new Error('Audit log could not be recorded')
  }
}
