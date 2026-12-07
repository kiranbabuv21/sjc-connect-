export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

type Table<Row, Insert = Partial<Row>, Update = Partial<Row>, Relationships extends unknown[] = []> = {
  Row: Row
  Insert: Insert
  Update: Update
  Relationships: Relationships
}

type ForeignKey<Columns extends string[], Relation extends string, ReferencedColumns extends string[]> = {
  foreignKeyName: string
  columns: Columns
  isOneToOne: false
  referencedRelation: Relation
  referencedColumns: ReferencedColumns
}

export type AppRole = 'college_admin' | 'transport_manager' | 'driver' | 'hod' | 'student' | 'parent'

export type Database = {
  public: {
    Tables: {
      access_requests: Table<{
        id: string
        full_name: string
        email: string
        requested_role: string
        student_number: string | null
        linked_student_number: string | null
        requested_department: string | null
        status: string
        created_at: string
        reviewed_at: string | null
        reviewed_by: string | null
      }>
      attendance_events: Table<{
        id: string
        trip_id: string
        student_id: string
        event_type: 'boarding' | 'dropoff'
        occurred_at: string
      }>
      audit_logs: Table<{
        id: number
        actor_user_id: string | null
        action: string
        entity_type: string
        entity_id: string
        details: Json
        created_at: string
      }, {
        actor_user_id: string | null
        action: string
        entity_type: string
        entity_id: string
        details?: Json
      }>
      gps_locations: Table<{
        id: number
        trip_id: string
        client_event_id: string | null
        latitude: number
        longitude: number
        accuracy_m: number | null
        captured_at: string | null
        recorded_at: string
      }>
      institution_settings: Table<{
        id: boolean
        arrival_latitude: number | null
        arrival_longitude: number | null
        arrival_geofence_meters: number
      }>
      profiles: Table<{
        id: string
        role: AppRole
        active: boolean
        department_id: string | null
      }>
      route_stops: Table<{
        id: string
        route_id: string
        name: string
        sequence: number
        planned_time: string | null
        latitude: number | null
        longitude: number | null
        active: boolean
      }>
      student_transport_assignments: Table<{
        student_id: string
        route_id: string
        vehicle_id: string | null
        stop_id: string | null
        active: boolean
        effective_from: string
        effective_to: string | null
      }>
      students: Table<{
        id: string
        full_name: string
        student_number: string
        department_id: string
        active: boolean
      }>
      transport_delay_settings: Table<{
        id: boolean
        threshold_minutes: number
        stop_geofence_meters: number
        max_gps_age_seconds: number
        future_clock_skew_seconds: number
        max_gps_accuracy_meters: number
      }>
      transport_fee_payments: Table<{
        id: string
        fee_id: string
        amount: number
        paid_at: string
        method: string
      }>
      transport_late_alerts: Table<{
        id: string
        trip_id: string
        student_id: string
        department_id: string
        route_id: string
        stop_id: string | null
        vehicle_id: string
        driver_user_id: string
        alert_type: 'none' | 'unavailable' | 'predicted' | 'confirmed'
        status: string
        reason: string
        scheduled_pickup_at: string | null
        actual_pickup_at: string | null
        expected_college_arrival_at: string | null
        predicted_college_arrival_at: string | null
        actual_college_arrival_at: string | null
        delay_minutes: number
        hod_notified_at: string | null
        notification_next_attempt_at: string | null
      }>
      transport_trip_progress: Table<{
        trip_id: string
        last_processed_gps_id: number | null
        last_processed_at: string | null
        last_reached_stop_sequence: number
        last_reached_stop_id: string | null
        last_reached_stop_at: string | null
      }>
      trips: Table<{
        id: string
        route_id: string
        vehicle_id: string
        driver_user_id: string
        direction: 'morning' | 'evening'
        status: 'scheduled' | 'active' | 'completed' | 'delayed' | 'incident' | 'cancelled'
        scheduled_at: string
        started_at: string | null
        expected_arrival_at: string | null
      }>
      trip_passengers: Table<{
        trip_id: string
        student_id: string
      }, Partial<{ trip_id: string; student_id: string }>, Partial<{ trip_id: string; student_id: string }>, [
        ForeignKey<['student_id'], 'students', ['id']>,
      ]>
      vehicles: Table<{
        id: string
        active: boolean
      }>
    }
    Views: Record<string, never>
    Functions: {
      claim_transport_alert_jobs: {
        Args: { batch_limit: number; lease_seconds: number }
        Returns: { trip_id: string; claim_token: string }[]
      }
      claim_transport_notification_jobs: {
        Args: { batch_limit: number; lease_seconds: number }
        Returns: { alert_id: string; claim_token: string }[]
      }
      complete_transport_alert_job: {
        Args: {
          target_trip_id: string
          target_claim_token: string
          succeeded: boolean
          failure_message: string | null
        }
        Returns: boolean
      }
      create_scheduled_trip: {
        Args: {
          actor_user_id: string
          p_route_id: string
          p_vehicle_id: string
          p_driver_user_id: string
          p_direction: 'morning' | 'evening'
          p_scheduled_at: string
          p_expected_arrival_at: string | null
          p_student_ids: string[]
        }
        Returns: string
      }
      deliver_transport_late_alert: {
        Args: { target_alert_id: string; target_claim_token: string }
        Returns: Json
      }
      find_auth_user_id: {
        Args: { p_email: string }
        Returns: string | null
      }
      finish_transport_trip: {
        Args: { p_actor_user_id: string; p_trip_id: string }
        Returns: Json
      }
      ingest_driver_location: {
        Args: {
          actor_user_id: string
          target_trip_id: string
          event_id: string
          location_latitude: number
          location_longitude: number
          location_accuracy_m: number
          location_captured_at: string
        }
        Returns: Json
      }
      persist_transport_trip_alerts: {
        Args: {
          target_trip_id: string
          target_claim_token: string
          alert_payloads: Json
          progress_cursor_id: number | null
          progress_cursor_at: string | null
          reached_stop_sequence: number
          reached_stop_id: string | null
          reached_stop_at: string | null
        }
        Returns: boolean
      }
      provision_account_profile: {
        Args: {
          p_user_id: string
          p_email: string
          p_full_name: string
          p_role: AppRole
          p_department_id: string | null
          p_student_number: string | null
          p_linked_student_number: string | null
        }
        Returns: string
      }
      record_transport_attendance: {
        Args: {
          p_actor_user_id: string
          p_trip_id: string
          p_student_id: string
          p_event_type: 'boarding' | 'dropoff'
          p_verification: 'qr' | 'manual'
          p_reason: string | null
          p_client_event_id: string
          p_occurred_at: string
        }
        Returns: Json
      }
      record_transport_fee_payment: {
        Args: {
          p_actor_user_id: string
          p_fee_id: string
          p_amount: number
          p_reference: string | null
          p_client_event_id: string
        }
        Returns: string
      }
      record_transport_notification_failure: {
        Args: { target_alert_id: string; target_claim_token: string; failure_message: string }
        Returns: boolean
      }
      report_transport_incident: {
        Args: {
          p_actor_user_id: string
          p_trip_id: string
          p_incident_type: string
          p_description: string
          p_client_event_id: string
        }
        Returns: string
      }
      start_transport_trip: {
        Args: { p_actor_user_id: string; p_trip_id: string }
        Returns: Json
      }
      submit_access_request: {
        Args: {
          p_full_name: string
          p_email: string
          p_requested_role: string
          p_student_number: string | null
          p_linked_student_number: string | null
          p_requested_department: string | null
          p_source_ip: string | null
        }
        Returns: Json
      }
    }
    Enums: {
      app_role: AppRole
      attendance_type: 'boarding' | 'dropoff'
      verification_method: 'qr' | 'manual'
      trip_direction: 'morning' | 'evening'
    }
    CompositeTypes: Record<string, never>
  }
}
