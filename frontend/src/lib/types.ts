export type AppRole = 'college_admin' | 'transport_manager' | 'driver' | 'hod' | 'student' | 'parent'
export type TripDirection = 'morning' | 'evening'
export type TripStatus = 'scheduled' | 'active' | 'completed' | 'cancelled' | 'delayed' | 'incident'
export type AttendanceType = 'boarding' | 'dropoff'

export interface TransportTrip {
  id: string
  direction: TripDirection
  status: TripStatus
  route: string
  vehicle: string
  vehicleRegistration: string
  driver: string
  scheduledAt: string
  startedAt?: string | null
  passengerCount: number
  boardedCount: number
  droppedCount: number
}

export interface StudentRecord {
  id: string
  tripId: string
  fullName: string
  studentNumber: string
  department: string
  boarded: boolean
  dropped: boolean
}

export interface GpsPoint {
  latitude: number
  longitude: number
  accuracyM?: number | null
  recordedAt: string
}

export interface MapVehicle {
  tripId: string
  route: string
  vehicle: string
  registration: string
  driver: string
  status: TripStatus
  point: GpsPoint
  routePath: [number, number][]
}

export interface Profile {
  id: string
  full_name: string
  role: AppRole
  department_id: string | null
  active: boolean
}

export interface LateStudentAlert {
  id: string
  trip_id: string
  student_id: string
  department_id: string
  stop_id: string | null
  alert_type: 'none' | 'unavailable' | 'predicted' | 'confirmed'
  status: 'on_schedule' | 'approaching_pickup' | 'pickup_missed' | 'predicted_arrival_delay' | 'confirmed_late_arrival' | 'trip_completed' | 'trip_cancelled' | 'detection_unavailable'
  reason: string
  scheduled_pickup_at: string | null
  actual_pickup_at: string | null
  expected_college_arrival_at: string | null
  predicted_college_arrival_at: string | null
  actual_college_arrival_at: string | null
  delay_minutes: number
  hod_notified_at: string | null
  created_at: string
  updated_at: string
  students?: { full_name: string; student_number: string } | null
  departments?: { name: string } | null
  routes?: { name: string } | null
  vehicles?: { registration: string } | null
  route_stops?: { name: string } | null
}