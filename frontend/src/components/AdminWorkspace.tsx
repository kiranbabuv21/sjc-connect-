import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { AlertTriangle, Check, Pencil, Plus, Search, ShieldCheck, Upload, UserPlus, X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import type { AppRole } from '../lib/types'
import { formatDateTimeLocalInZone } from '../lib/institutionTime'
import './AdminWorkspace.css'

type Module = 'institution' | 'departments' | 'students' | 'accounts' | 'access_requests' | 'guardians' | 'fleet' | 'routes' | 'stops' | 'assignments' | 'incidents' | 'fees'
type Row = Record<string, unknown> & { id: string }
type CreateRecord = (values: Record<string, unknown>) => Promise<boolean>
type Department = { id: string; name: string; code: string; hod_name: string; hod_user_id: string | null; active: boolean }
type Vehicle = { id: string; display_name: string; registration: string; capacity: number; active: boolean }
type Route = { id: string; name: string; active: boolean }
type Student = { id: string; student_number: string; full_name: string; department_id: string; active: boolean }
type ProfileRow = { id: string; full_name: string; role: AppRole; department_id: string | null; active: boolean }
type AccessRequest = { id: string; full_name: string; email: string; requested_role: AppRole; student_number: string | null; linked_student_number: string | null; requested_department: string | null }
type TrackingSettings = {
  threshold_minutes: number
  stop_geofence_meters: number
  max_gps_age_seconds: number
  future_clock_skew_seconds: number
  max_gps_accuracy_meters: number
  processing_interval_seconds: number
}

const modules: { id: Module; title: string; hint: string }[] = [
  { id: 'institution', title: 'Institution settings', hint: 'Configure the SJCIT display name and location' },
  { id: 'departments', title: 'Departments & HODs', hint: 'Edit department names and HOD assignments' },
  { id: 'students', title: 'Students', hint: 'Manage student identity and department' },
  { id: 'accounts', title: 'User accounts', hint: 'Invite account holders and manage access' },
  { id: 'access_requests', title: 'Access requests', hint: 'Review role-specific account requests' },
  { id: 'guardians', title: 'Parent links', hint: 'Link verified guardians to multiple students' },
  { id: 'fleet', title: 'Vehicles', hint: 'Maintain vehicle capacity and availability' },
  { id: 'routes', title: 'Routes', hint: 'Create and maintain transport routes' },
  { id: 'stops', title: 'Stops', hint: 'Sequence stops and set planned arrival times' },
  { id: 'assignments', title: 'Student transport', hint: 'Assign a default route, stop, and van' },
  { id: 'incidents', title: 'Breakdowns & incidents', hint: 'Assign replacement vehicles and resolve disruptions' },
  { id: 'fees', title: 'Transport fees', hint: 'Record fees and manual payments' },
]

const roles: { id: AppRole; label: string }[] = [
  { id: 'college_admin', label: 'College Administrator' }, { id: 'transport_manager', label: 'Transport Manager' },
  { id: 'driver', label: 'Driver' }, { id: 'hod', label: 'HOD' }, { id: 'student', label: 'Student' }, { id: 'parent', label: 'Parent / Guardian' },
]

export default function AdminWorkspace({ onMessage }: { onMessage: (message: string, isError?: boolean) => void }) {
  const [module, setModule] = useState<Module>('departments')
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [rows, setRows] = useState<Row[]>([])
  const [departments, setDepartments] = useState<Department[]>([])
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  const [routes, setRoutes] = useState<Route[]>([])
  const [students, setStudents] = useState<Student[]>([])
  const [profiles, setProfiles] = useState<ProfileRow[]>([])
  const [editing, setEditing] = useState<Row | null>(null)
  const [provisioningRequest, setProvisioningRequest] = useState<AccessRequest | null>(null)
  const [csvSummary, setCsvSummary] = useState('')
  const [institution, setInstitution] = useState({
    name: 'SJC Institute of Technology (SJCIT)',
    location: 'Chikkaballapura, Karnataka, India',
    arrival_latitude: null as number | null,
    arrival_longitude: null as number | null,
    arrival_geofence_meters: 150,
  })
  const [trackingSettings, setTrackingSettings] = useState<TrackingSettings>({
    threshold_minutes: 15,
    stop_geofence_meters: 150,
    max_gps_age_seconds: 120,
    future_clock_skew_seconds: 10,
    max_gps_accuracy_meters: 100,
    processing_interval_seconds: 60,
  })

  const refresh = async () => {
    if (!supabase) return
    setBusy(true)
    setError('')
    const loadOptions = async () => {
      const [institutionResult, trackingResult, departmentResult, vehicleResult, routeResult, studentResult, profileResult] = await Promise.all([
        supabase!.from('institution_settings').select('name,location,arrival_latitude,arrival_longitude,arrival_geofence_meters').eq('id', true).maybeSingle(),
        supabase!.from('transport_delay_settings').select('threshold_minutes,stop_geofence_meters,max_gps_age_seconds,future_clock_skew_seconds,max_gps_accuracy_meters,processing_interval_seconds').eq('id', true).maybeSingle(),
        supabase!.from('departments').select('id,name,code,hod_name,hod_user_id,active').order('name'),
        supabase!.from('vehicles').select('id,display_name,registration,capacity,active').order('display_name'),
        supabase!.from('routes').select('id,name,active').order('name'),
        supabase!.from('students').select('id,student_number,full_name,department_id,active').order('full_name').limit(1000),
        supabase!.from('profiles').select('id,full_name,role,department_id,active').order('full_name').limit(1000),
      ])
      const failure = institutionResult.error ?? trackingResult.error ?? departmentResult.error ?? vehicleResult.error ?? routeResult.error ?? studentResult.error ?? profileResult.error
      if (failure) throw failure
      if (institutionResult.data) setInstitution({
        name: institutionResult.data.name,
        location: institutionResult.data.location,
        arrival_latitude: institutionResult.data.arrival_latitude,
        arrival_longitude: institutionResult.data.arrival_longitude,
        arrival_geofence_meters: institutionResult.data.arrival_geofence_meters,
      })
      if (trackingResult.data) setTrackingSettings(trackingResult.data as TrackingSettings)
      setDepartments((departmentResult.data ?? []) as Department[])
      setVehicles((vehicleResult.data ?? []) as Vehicle[])
      setRoutes((routeResult.data ?? []) as Route[])
      setStudents((studentResult.data ?? []) as Student[])
      setProfiles((profileResult.data ?? []) as ProfileRow[])
    }
    try {
      await loadOptions()
      const config: Record<Module, { table: string; select: string; order: string }> = {
        institution: { table: 'institution_settings', select: 'id,name,location,arrival_latitude,arrival_longitude,arrival_geofence_meters,updated_at', order: 'name' },
        departments: { table: 'departments', select: 'id,name,code,hod_name,hod_user_id,active', order: 'name' },
        students: { table: 'students', select: 'id,student_number,full_name,department_id,active', order: 'full_name' },
        accounts: { table: 'profiles', select: 'id,full_name,role,department_id,active,created_at', order: 'full_name' },
        access_requests: { table: 'access_requests', select: 'id,full_name,email,requested_role,student_number,linked_student_number,requested_department,status,created_at', order: 'created_at' },
        guardians: { table: 'guardian_links', select: 'id,guardian_user_id,student_id,verified_at', order: 'verified_at' },
        fleet: { table: 'vehicles', select: 'id,display_name,registration,capacity,active', order: 'display_name' },
        routes: { table: 'routes', select: 'id,name,active', order: 'name' },
        stops: { table: 'route_stops', select: 'id,route_id,name,sequence,planned_time,latitude,longitude,active', order: 'sequence' },
        assignments: { table: 'student_transport_assignments', select: 'id,student_id,route_id,stop_id,vehicle_id,effective_from,active', order: 'effective_from' },
        incidents: { table: 'incidents', select: 'id,trip_id,incident_type,description,status,replacement_vehicle_id,created_at', order: 'created_at' },
        fees: { table: 'transport_fees', select: 'id,student_id,amount,due_date,status,notes,updated_at', order: 'updated_at' },
      }
      const selection = config[module]
      let query = supabase!.from(selection.table).select(selection.select).order(selection.order, { ascending: true }).limit(500)
      if (module === 'assignments') query = query.eq('active', true)
      const { data, error: queryError } = await query
      if (queryError) throw queryError
      setRows(((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({ ...row, id: String(row.id) })))
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load administrative records.')
    } finally { setBusy(false) }
  }

  useEffect(() => { void refresh() }, [module])

  const visibleRows = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (!needle) return rows
    return rows.filter((row) => Object.values(row).some((value) => String(value ?? '').toLowerCase().includes(needle)))
  }, [rows, search])

  async function insert(table: string, values: Record<string, unknown>, success: string): Promise<boolean> {
    if (!supabase) { setError('Supabase is not configured.'); return false }
    setBusy(true); setError('')
    try {
      const payload = { ...values }
      if (table === 'transport_fees' || table === 'student_transport_assignments') {
        const { data: { user }, error: userError } = await supabase.auth.getUser()
        if (userError || !user) throw new Error(userError?.message ?? 'Sign in again before saving this record.')
        payload[table === 'transport_fees' ? 'recorded_by' : 'created_by'] = user.id
      }
      const { error: insertError } = await supabase.from(table).insert(payload)
      if (insertError) throw new Error(insertError.message)
      onMessage(success)
      await refresh()
      return true
    } catch (insertError) {
      setError(insertError instanceof Error ? insertError.message : 'Record could not be saved.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function update(table: string, id: string, values: Record<string, unknown>) {
    if (!supabase) return
    setBusy(true); setError('')
    const { error: updateError } = await supabase.from(table).update(values).eq('id', id)
    setBusy(false)
    if (updateError) { setError(updateError.message); return }
    setEditing(null)
    onMessage('Record updated.')
    await refresh()
  }

  function tableForModule(targetModule: Module) {
    return ({
      accounts: 'profiles',
      guardians: 'guardian_links',
      fleet: 'vehicles',
      stops: 'route_stops',
      assignments: 'student_transport_assignments',
      fees: 'transport_fees',
    } as Partial<Record<Module, string>>)[targetModule] ?? targetModule
  }

  async function assignTransport(values: Record<string, unknown>): Promise<boolean> {
    if (!supabase) { setError('Supabase is not configured.'); return false }
    setBusy(true); setError('')
    try {
      const { error: assignmentError } = await supabase.rpc('assign_student_transport', {
        target_student_id: values.student_id,
        target_route_id: values.route_id,
        target_stop_id: values.stop_id,
        target_vehicle_id: values.vehicle_id,
        assignment_start: values.effective_from,
      })
      if (assignmentError) throw new Error(assignmentError.message)
      onMessage('Student transport assignment saved.')
      await refresh()
      return true
    } catch (assignmentError) {
      setError(assignmentError instanceof Error ? assignmentError.message : 'Student transport assignment could not be saved.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function saveInstitution(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) return
    const data = new FormData(event.currentTarget)
    const { data: { user }, error: userError } = await supabase.auth.getUser()
    if (userError || !user) { setError(userError?.message ?? 'Sign in again before updating institution settings.'); return }
    const latitudeInput = String(data.get('arrival_latitude') ?? '').trim()
    const longitudeInput = String(data.get('arrival_longitude') ?? '').trim()
    const latitude = latitudeInput ? Number(latitudeInput) : null
    const longitude = longitudeInput ? Number(longitudeInput) : null
    const geofenceMeters = Number(data.get('arrival_geofence_meters'))
    if ((latitude === null) !== (longitude === null)
      || (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90))
      || (longitude !== null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180))
      || !Number.isInteger(geofenceMeters) || geofenceMeters < 25 || geofenceMeters > 1000) {
      setError('Enter both valid campus coordinates, or leave both blank. The geofence radius must be 25–1,000 metres.')
      return
    }
    setBusy(true); setError('')
    const values = {
      name: String(data.get('name')).trim(),
      location: String(data.get('location')).trim(),
      arrival_latitude: latitude,
      arrival_longitude: longitude,
      arrival_geofence_meters: geofenceMeters,
      updated_by: user.id,
      updated_at: new Date().toISOString(),
    }
    const { error: saveError } = await supabase.from('institution_settings').update(values).eq('id', true)
    setBusy(false)
    if (saveError) { setError(saveError.message); return }
    setInstitution({
      name: values.name,
      location: values.location,
      arrival_latitude: values.arrival_latitude,
      arrival_longitude: values.arrival_longitude,
      arrival_geofence_meters: values.arrival_geofence_meters,
    })
    onMessage('SJCIT institution settings updated.')
    await refresh()
  }

  async function saveTrackingSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) return
    const formData = new FormData(event.currentTarget)
    const fields: { key: keyof TrackingSettings; min: number; max: number }[] = [
      { key: 'threshold_minutes', min: 5, max: 180 },
      { key: 'stop_geofence_meters', min: 50, max: 1000 },
      { key: 'max_gps_age_seconds', min: 30, max: 600 },
      { key: 'future_clock_skew_seconds', min: 0, max: 60 },
      { key: 'max_gps_accuracy_meters', min: 10, max: 1000 },
      { key: 'processing_interval_seconds', min: 30, max: 300 },
    ]
    const values: TrackingSettings = { ...trackingSettings }
    for (const { key, min, max } of fields) {
      const value = Number(formData.get(key))
      if (!Number.isInteger(value) || value < min || value > max) {
        setError(`${label(key)} must be a whole number between ${min} and ${max}.`)
        return
      }
      values[key] = value
    }
    const { data: { user }, error: userError } = await supabase.auth.getUser()
    if (userError || !user) { setError(userError?.message ?? 'Sign in again before updating GPS settings.'); return }
    setBusy(true); setError('')
    const { error: saveError } = await supabase.from('transport_delay_settings').update({
      ...values,
      updated_by: user.id,
      updated_at: new Date().toISOString(),
    }).eq('id', true)
    setBusy(false)
    if (saveError) { setError(saveError.message); return }
    setTrackingSettings(values)
    onMessage('Transport GPS and delay settings updated.')
    await refresh()
  }

  async function deactivate(table: string, id: string, label: string) {
    if (!supabase || !window.confirm(`Deactivate ${label}? Historical trip and attendance records are retained.`)) return
    setBusy(true); setError('')
    const { error: deactivateError } = await supabase.from(table).update({ active: false }).eq('id', id)
    setBusy(false)
    if (deactivateError) setError(deactivateError.message)
    else { onMessage(`${label} deactivated.`); await refresh() }
  }

  async function setAccountActive(row: Row) {
    if (!supabase) return
    const active = !Boolean(row.active)
    const name = String(row.full_name ?? 'account')
    if (!active && !window.confirm(`Deactivate ${name}? Their existing transport records will be retained.`)) return
    setBusy(true); setError('')
    const { error: updateError } = await supabase.from('profiles').update({ active }).eq('id', row.id)
    setBusy(false)
    if (updateError) setError(updateError.message)
    else { onMessage(`${name} ${active ? 'activated' : 'deactivated'}.`); await refresh() }
  }

  async function unlinkGuardian(id: string, labelText: string) {
    if (!supabase || !window.confirm(`Remove this verified parent link for ${labelText}?`)) return
    setBusy(true); setError('')
    const { error: unlinkError } = await supabase.from('guardian_links').delete().eq('id', id)
    setBusy(false)
    if (unlinkError) setError(unlinkError.message)
    else { onMessage('Parent link removed.'); await refresh() }
  }

  const parseCsv = (text: string) => {
    const records: string[][] = []
    let record: string[] = [], cell = '', quoted = false
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index]
      if (char === '"' && quoted && text[index + 1] === '"') { cell += '"'; index += 1 }
      else if (char === '"') quoted = !quoted
      else if (char === ',' && !quoted) { record.push(cell.trim()); cell = '' }
      else if ((char === '\n' || char === '\r') && !quoted) {
        if (char === '\r' && text[index + 1] === '\n') index += 1
        record.push(cell.trim()); if (record.some(Boolean)) records.push(record)
        record = []; cell = ''
      } else cell += char
    }
    record.push(cell.trim()); if (record.some(Boolean)) records.push(record)
    return records
  }

  async function importSpreadsheet(file: File) {
    if (!supabase) return
    setBusy(true); setError(''); setCsvSummary('')
    try {
      let records: string[][]
      if (file.name.toLowerCase().endsWith('.csv')) records = parseCsv(await file.text())
      else {
        const XLSX = await import('@e965/xlsx')
        const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false })
        const firstSheet = workbook.Sheets[workbook.SheetNames[0]]
        if (!firstSheet) throw new Error('The workbook contains no worksheets.')
        records = XLSX.utils.sheet_to_json(firstSheet, { header: 1, raw: false, defval: '' }) as string[][]
      }
      if (records.length < 2) throw new Error('CSV needs a header and at least one student row.')
      const headers = records[0].map((header) => header.toLowerCase().replaceAll(' ', '_'))
      const required = ['student_number', 'full_name', 'department_code']
      const missing = required.filter((header) => !headers.includes(header))
      if (missing.length) throw new Error(`Missing columns: ${missing.join(', ')}`)
      const departmentByCode = new Map(departments.map((department) => [department.code.toLowerCase(), department.id]))
      const studentsToInsert = records.slice(1).map((record, rowIndex) => {
        const values = Object.fromEntries(headers.map((header, index) => [header, record[index] ?? '']))
        const departmentId = departmentByCode.get(String(values.department_code).toLowerCase())
        if (!values.student_number || !values.full_name || !departmentId) throw new Error(`Invalid student row ${rowIndex + 2}. Check required fields and department code.`)
        return { student_number: values.student_number, full_name: values.full_name, department_id: departmentId, active: true }
      })
      const uniqueIds = new Set(studentsToInsert.map((student) => student.student_number))
      if (uniqueIds.size !== studentsToInsert.length) throw new Error('The CSV contains duplicate student numbers.')
      const { error: importError } = await supabase.from('students').upsert(studentsToInsert, { onConflict: 'student_number', ignoreDuplicates: true })
      if (importError) throw importError
      setCsvSummary(`${studentsToInsert.length} rows validated and imported. Existing student numbers were left unchanged.`)
      await refresh()
    } catch (importError) { setError(importError instanceof Error ? importError.message : 'CSV import failed.') }
    finally { setBusy(false) }
  }

  function reviewAccessRequest(row: Row) {
    const requestedRole = roles.find((item) => item.id === row.requested_role)?.id
    if (!requestedRole || requestedRole === 'college_admin') {
      setError('This request has an unsupported role. Review it directly with the project owner.')
      return
    }
    setProvisioningRequest({
      id: row.id,
      full_name: String(row.full_name ?? ''),
      email: String(row.email ?? ''),
      requested_role: requestedRole,
      student_number: typeof row.student_number === 'string' ? row.student_number : null,
      linked_student_number: typeof row.linked_student_number === 'string' ? row.linked_student_number : null,
      requested_department: typeof row.requested_department === 'string' ? row.requested_department : null,
    })
    setError('')
    setModule('accounts')
  }

  async function rejectAccessRequest(row: Row) {
    if (!supabase || !window.confirm(`Reject the account request from ${String(row.full_name ?? row.email)}?`)) return
    setBusy(true)
    setError('')
    const { data: { user }, error: userError } = await supabase.auth.getUser()
    if (userError || !user) {
      setBusy(false)
      setError(userError?.message ?? 'Sign in again before reviewing an access request.')
      return
    }
    const { data: updatedRequest, error: updateError } = await supabase.from('access_requests')
      .update({ status: 'rejected', reviewed_at: new Date().toISOString(), reviewed_by: user.id })
      .eq('id', row.id).eq('status', 'pending').select('id').maybeSingle()
    setBusy(false)
    if (updateError) setError(updateError.message)
    else if (!updatedRequest) setError('This request has already been reviewed. Refresh the request list.')
    else { onMessage('Access request rejected.'); await refresh() }
  }

  const headers = module === 'access_requests' ? ['full_name', 'email', 'requested_role', 'student_number', 'linked_student_number', 'requested_department', 'status', 'created_at']
    : module === 'departments' ? ['name', 'code', 'hod_name', 'hod_user_id', 'active']
    : module === 'students' ? ['student_number', 'full_name', 'department_id', 'active']
      : module === 'accounts' ? ['full_name', 'role', 'department_id', 'active']
        : module === 'guardians' ? ['guardian_user_id', 'student_id', 'verified_at']
        : module === 'fleet' ? ['display_name', 'registration', 'capacity', 'active']
          : module === 'routes' ? ['name', 'active']
            : module === 'stops' ? ['name', 'sequence', 'planned_time', 'latitude', 'longitude', 'route_id', 'active']
              : module === 'assignments' ? ['student_id', 'route_id', 'stop_id', 'vehicle_id', 'effective_from']
                : module === 'incidents' ? ['incident_type', 'description', 'status', 'replacement_vehicle_id', 'created_at']
                : ['student_id', 'amount', 'due_date', 'status', 'notes']
  const moduleInfo = modules.find((item) => item.id === module)!

  return <div className="admin-layout">
    <aside className="admin-nav panel"><span className="eyebrow">SJCIT ADMINISTRATION</span><h2>Manage records</h2>{modules.map((item) => <button key={item.id} className={module === item.id ? 'admin-tab admin-tab-active' : 'admin-tab'} onClick={() => { setModule(item.id); setSearch(''); setEditing(null); if (item.id !== 'accounts') setProvisioningRequest(null) }}><b>{item.title}</b><small>{item.hint}</small></button>)}</aside>
    <section className={module === 'access_requests' ? 'admin-content panel access-request-view' : 'admin-content panel'}>
      <div className="admin-head"><div><span className="eyebrow">{module.toUpperCase()}</span><h2>{moduleInfo.title}</h2><p>{moduleInfo.hint}. Changes are written to SJCIT's Supabase database.</p></div><div className="admin-head-actions"><label className="admin-search"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search records" /></label>{module === 'students' && <label className="secondary-button compact file-button"><Upload size={14} /> Import CSV / Excel<input type="file" accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importSpreadsheet(file); event.currentTarget.value = '' }} /></label>}</div></div>
      <div className="admin-form-wrap">{module === 'institution' && <>
        <form key={`${institution.arrival_latitude}-${institution.arrival_longitude}-${institution.arrival_geofence_meters}`} className="admin-inline-form" onSubmit={(event) => void saveInstitution(event)}>
          <Field label="Institution name" name="name"><input name="name" required defaultValue={institution.name} /></Field>
          <Field label="Location" name="location"><input name="location" required defaultValue={institution.location} /></Field>
          <Field label="Campus arrival latitude" name="arrival_latitude"><input name="arrival_latitude" type="number" step="any" min="-90" max="90" defaultValue={institution.arrival_latitude ?? ''} /></Field>
          <Field label="Campus arrival longitude" name="arrival_longitude"><input name="arrival_longitude" type="number" step="any" min="-180" max="180" defaultValue={institution.arrival_longitude ?? ''} /></Field>
          <Field label="Campus geofence (metres)" name="arrival_geofence_meters"><input name="arrival_geofence_meters" type="number" min="25" max="1000" step="1" required defaultValue={institution.arrival_geofence_meters} /></Field>
          <button className="primary-button compact"><Check size={14} /> Save institution and geofence</button>
          <small className="form-note">Leave both campus coordinates blank to disable confirmed-arrival detection. Use verified SJCIT coordinates; no location is prefilled.</small>
        </form>
        <form key={Object.values(trackingSettings).join('-')} className="admin-inline-form" onSubmit={(event) => void saveTrackingSettings(event)}>
          <Field label="Delay threshold (minutes)" name="threshold_minutes"><input name="threshold_minutes" type="number" min="5" max="180" step="1" required defaultValue={trackingSettings.threshold_minutes} /></Field>
          <Field label="Stop geofence (metres)" name="stop_geofence_meters"><input name="stop_geofence_meters" type="number" min="50" max="1000" step="1" required defaultValue={trackingSettings.stop_geofence_meters} /></Field>
          <Field label="Maximum GPS age (seconds)" name="max_gps_age_seconds"><input name="max_gps_age_seconds" type="number" min="30" max="600" step="1" required defaultValue={trackingSettings.max_gps_age_seconds} /></Field>
          <Field label="Clock skew allowance (seconds)" name="future_clock_skew_seconds"><input name="future_clock_skew_seconds" type="number" min="0" max="60" step="1" required defaultValue={trackingSettings.future_clock_skew_seconds} /></Field>
          <Field label="Maximum GPS accuracy (metres)" name="max_gps_accuracy_meters"><input name="max_gps_accuracy_meters" type="number" min="10" max="1000" step="1" required defaultValue={trackingSettings.max_gps_accuracy_meters} /></Field>
          <Field label="Processing interval (seconds)" name="processing_interval_seconds"><input name="processing_interval_seconds" type="number" min="30" max="300" step="1" required defaultValue={trackingSettings.processing_interval_seconds} /></Field>
          <button className="primary-button compact"><Check size={14} /> Save GPS and alert thresholds</button>
          <small className="form-note">Thresholds change processing and validation only; they do not prove that browser coordinates are authentic.</small>
        </form>
      </>}
        {module === 'departments' && <DepartmentForm onCreate={(values) => insert('departments', values, 'Department added.')} />}
        {module === 'students' && <StudentForm departments={departments} onCreate={(values) => insert('students', values, 'Student added.')} />}
        {module === 'accounts' && <AccountForm key={provisioningRequest?.id ?? 'manual'} departments={departments} request={provisioningRequest} onProvisioned={(invited, request) => {
          if (request) {
            setProvisioningRequest(null)
            setModule('access_requests')
            onMessage(invited ? 'Access request approved and invitation sent. The user must accept the invitation before signing in.' : 'Existing Auth account linked and access request approved.')
          } else onMessage(invited ? 'Invitation sent. The user must accept the email invitation to sign in.' : 'Existing Auth account linked to the approved SJCIT role and record.')
          void refresh()
        }} onError={setError} />}
        {module === 'guardians' && <GuardianLinkForm students={students} profiles={profiles} onCreate={(values) => insert('guardian_links', values, 'Guardian link saved.')} />}
        {module === 'fleet' && <VehicleForm onCreate={(values) => insert('vehicles', values, 'Vehicle added.')} />}
        {module === 'routes' && <RouteForm onCreate={(values) => insert('routes', values, 'Route added.')} />}
        {module === 'stops' && <StopForm routes={routes} onCreate={(values) => insert('route_stops', values, 'Stop added.')} />}
        {module === 'assignments' && <AssignmentForm students={students} routes={routes} vehicles={vehicles} onCreate={(values) => assignTransport(values)} />}
        {module === 'incidents' && <p className="form-note">Replacement assignment runs in a database transaction and rejects vehicles that are unavailable or too small for the trip passenger list. Resolved incident history is read-only.</p>}
        {module === 'fees' && <FeeForm students={students} onCreate={(values) => insert('transport_fees', values, 'Fee record saved.')} />}</div>
      {csvSummary && <div className="success-banner"><Check size={15} />{csvSummary}</div>}
      {error && <div className="error-banner"><AlertTriangle size={15} />{error}</div>}
      {busy && <div className="admin-loading">Saving or loading authorized records…</div>}
      <div className="admin-table-title"><span>{visibleRows.length} {visibleRows.length === 1 ? 'record' : 'records'}</span><button className="quiet-link" onClick={() => void refresh()}>Refresh</button></div>
      {editing && <EditDialog module={module} row={editing} departments={departments} vehicles={vehicles} routes={routes} onClose={() => setEditing(null)} onSave={(values) => void update(tableForModule(module), editing.id, values)} />}
      {module === 'access_requests' && <div className="access-request-list">{visibleRows.filter((row) => row.status === 'pending').map((row) => <article className="access-request-card" key={row.id}>
        <div><b>{String(row.full_name)}</b><span>{String(row.email)} · {String(row.requested_role).replaceAll('_', ' ')}</span>
          {typeof row.student_number === 'string' && <small>Student number: {row.student_number}</small>}
          {typeof row.linked_student_number === 'string' && <small>Student to link: {row.linked_student_number}</small>}
          {typeof row.requested_department === 'string' && <small>Requested department: {row.requested_department} (verify and select the department when inviting)</small>}
        </div>
        <div className="row-actions"><button className="secondary-button compact" onClick={() => reviewAccessRequest(row)}>Review & invite</button><button className="deactivate-button" onClick={() => void rejectAccessRequest(row)}>Reject</button></div>
      </article>)}</div>}
      <div className="admin-table-scroll"><table className="data-table admin-table"><thead><tr>{headers.map((header) => <th key={header}>{label(header)}</th>)}<th>ACTIONS</th></tr></thead><tbody>{visibleRows.map((row) => <tr key={row.id}>{headers.map((header) => <td key={header}>{displayValue(header, row[header], departments, routes, vehicles, students, profiles)}</td>)}<td>{module === 'incidents' && row.status === 'open' ? <ResolveIncident row={row} vehicles={vehicles} onResolved={async () => { onMessage('Replacement assigned and incident resolved.'); await refresh() }} onError={setError} /> : <div className="row-actions">{module !== 'incidents' && module !== 'assignments' && module !== 'institution' && module !== 'access_requests' && <button className="icon-button" onClick={() => setEditing(row)} title="Edit record" aria-label={`Edit ${String(row.full_name ?? row.name ?? row.display_name ?? row.student_number ?? 'record')}`}><Pencil size={14} /></button>}{module === 'guardians' && <button className="deactivate-button" onClick={() => void unlinkGuardian(row.id, String(displayValue('student_id', row.student_id, departments, routes, vehicles, students, profiles)))}>Unlink</button>}{module === 'accounts' && <button className={row.active ? 'deactivate-button' : 'secondary-button compact'} onClick={() => void setAccountActive(row)}>{row.active ? 'Deactivate' : 'Activate'}</button>}{module !== 'accounts' && 'active' in row && Boolean(row.active) && <button className="deactivate-button" onClick={() => void deactivate(tableForModule(module), row.id, String(row.full_name ?? row.name ?? row.display_name ?? 'record'))}>Deactivate</button>}</div>}</td></tr>)}</tbody></table>{!visibleRows.length && !busy && <div className="empty-state"><b>No {moduleInfo.title.toLowerCase()} records</b><span>Create a record above or adjust your search.</span></div>}</div>
      {module === 'fees' && visibleRows.length > 0 && <PaymentEntry rows={visibleRows} onCreate={async (feeId, amount, clientEventId) => {
        if (!supabase) throw new Error('Supabase is not configured.')
        const { error: paymentError } = await supabase.functions.invoke('record-payment', { body: { feeId, amount, clientEventId } })
        if (paymentError) throw new Error(paymentError.message)
        else { onMessage('Manual payment recorded.'); await refresh() }
      }} />}
      <p className="admin-foot"><ShieldCheck size={14} />Every change is subject to Supabase RLS. User invitations are sent through a trusted Edge Function.</p>
    </section>
  </div>
}

function label(value: string) { return value.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()) }
function displayValue(key: string, value: unknown, departments: Department[], routes: Route[], vehicles: Vehicle[], students: Student[], profiles: ProfileRow[]) {
  if (value == null || value === '') return '—'
  if (key === 'department_id') return departments.find((item) => item.id === value)?.code ?? '—'
  if (key === 'route_id') return routes.find((item) => item.id === value)?.name ?? '—'
  if (key === 'vehicle_id') return vehicles.find((item) => item.id === value)?.registration ?? '—'
  if (key === 'student_id') return students.find((item) => item.id === value)?.student_number ?? String(value).slice(0, 8)
  if (key === 'guardian_user_id' || key === 'hod_user_id') return profiles.find((item) => item.id === value)?.full_name ?? (value ? String(value).slice(0, 8) : 'Not linked')
  if (key === 'active') return value ? 'Active' : 'Inactive'
  if (key === 'amount') return `₹${Number(value).toFixed(2)}`
  return String(value)
}

function Field({ label: fieldLabel, name, type = 'text', required = true, children }: { label: string; name: string; type?: string; required?: boolean; children?: React.ReactNode }) {
  return <label className="admin-field"><span>{fieldLabel}</span>{children ?? <input name={name} type={type} required={required} />}</label>
}

function useCreateForm(onCreate: CreateRecord) {
  const [saving, setSaving] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>, values: Record<string, unknown>, afterSuccess?: () => void) {
    event.preventDefault()
    if (saving) return
    const form = event.currentTarget
    setSaving(true)
    try {
      if (await onCreate(values)) {
        form.reset()
        afterSuccess?.()
      }
    } finally {
      setSaving(false)
    }
  }
  return { saving, submit }
}

function DepartmentForm({ onCreate }: { onCreate: CreateRecord }) {
  const create = useCreateForm(onCreate)
  const submit = (event: FormEvent<HTMLFormElement>) => { const data = new FormData(event.currentTarget); void create.submit(event, { name: data.get('name'), code: data.get('code'), hod_name: data.get('hod_name') }) }
  return <form className="admin-inline-form" onSubmit={submit}><Field label="Department name" name="name" /><Field label="Code" name="code" /><Field label="HOD name" name="hod_name" /><button className="primary-button compact" disabled={create.saving}><Plus size={14} />{create.saving ? 'Saving…' : 'Add department'}</button><small className="form-note">To create an HOD login, invite the HOD by their supplied email from User accounts.</small></form>
}

function StudentForm({ departments, onCreate }: { departments: Department[]; onCreate: CreateRecord }) {
  const create = useCreateForm(onCreate)
  const submit = (event: FormEvent<HTMLFormElement>) => { const data = new FormData(event.currentTarget); void create.submit(event, { student_number: data.get('student_number'), full_name: data.get('full_name'), department_id: data.get('department_id') }) }
  return <form className="admin-inline-form" onSubmit={submit}><Field label="Student number" name="student_number" /><Field label="Full name" name="full_name" /><Field label="Department" name="department_id"><select name="department_id" required><option value="">Choose department</option>{departments.filter((item) => item.active).map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></Field><button className="primary-button compact" disabled={create.saving}><Plus size={14} />{create.saving ? 'Saving…' : 'Add student'}</button></form>
}

function GuardianLinkForm({ students, profiles, onCreate }: { students: Student[]; profiles: ProfileRow[]; onCreate: CreateRecord }) {
  const create = useCreateForm(onCreate)
  const submit = (event: FormEvent<HTMLFormElement>) => { const data = new FormData(event.currentTarget); void create.submit(event, { guardian_user_id: data.get('guardian_user_id'), student_id: data.get('student_id'), verified_at: new Date().toISOString() }) }
  return <form className="admin-inline-form" onSubmit={submit}><Field label="Parent / guardian account" name="guardian_user_id"><select name="guardian_user_id" required><option value="">Choose invited parent</option>{profiles.filter((item) => item.role === 'parent' && item.active).map((item) => <option key={item.id} value={item.id}>{item.full_name}</option>)}</select></Field><Field label="Student" name="student_id"><select name="student_id" required><option value="">Choose student</option>{students.filter((item) => item.active).map((item) => <option key={item.id} value={item.id}>{item.student_number} · {item.full_name}</option>)}</select></Field><button className="primary-button compact" disabled={create.saving}><Plus size={14} />{create.saving ? 'Saving…' : 'Verify link'}</button><small className="form-note">Only verify a relationship after the college confirms it. Existing links are not duplicated.</small></form>
}

function VehicleForm({ onCreate }: { onCreate: CreateRecord }) {
  const create = useCreateForm(onCreate)
  const submit = (event: FormEvent<HTMLFormElement>) => { const data = new FormData(event.currentTarget); void create.submit(event, { display_name: data.get('display_name'), registration: data.get('registration'), capacity: Number(data.get('capacity')) }) }
  return <form className="admin-inline-form" onSubmit={submit}><Field label="Vehicle label" name="display_name" /><Field label="Registration" name="registration" /><Field label="Seats" name="capacity" type="number" /><button className="primary-button compact" disabled={create.saving}><Plus size={14} />{create.saving ? 'Saving…' : 'Add vehicle'}</button></form>
}

function RouteForm({ onCreate }: { onCreate: CreateRecord }) {
  const create = useCreateForm(onCreate)
  const submit = (event: FormEvent<HTMLFormElement>) => { const data = new FormData(event.currentTarget); void create.submit(event, { name: data.get('name') }) }
  return <form className="admin-inline-form" onSubmit={submit}><Field label="Route name" name="name" /><button className="primary-button compact" disabled={create.saving}><Plus size={14} />{create.saving ? 'Saving…' : 'Add route'}</button></form>
}

function StopForm({ routes, onCreate }: { routes: Route[]; onCreate: CreateRecord }) {
  const create = useCreateForm(onCreate)
  const submit = (event: FormEvent<HTMLFormElement>) => {
    const data = new FormData(event.currentTarget)
    const latitude = String(data.get('latitude') ?? '').trim()
    const longitude = String(data.get('longitude') ?? '').trim()
    void create.submit(event, {
      route_id: data.get('route_id'),
      name: data.get('name'),
      sequence: Number(data.get('sequence')),
      planned_time: data.get('planned_time') || null,
      latitude: latitude ? Number(latitude) : null,
      longitude: longitude ? Number(longitude) : null,
    })
  }
  return <form className="admin-inline-form" onSubmit={submit}><Field label="Route" name="route_id"><select name="route_id" required><option value="">Choose route</option>{routes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field><Field label="Stop name" name="name" /><Field label="Sequence" name="sequence" type="number" /><Field label="Planned time" name="planned_time" type="time" required={false} /><Field label="Latitude" name="latitude"><input name="latitude" type="number" min="-90" max="90" step="any" /></Field><Field label="Longitude" name="longitude"><input name="longitude" type="number" min="-180" max="180" step="any" /></Field><button className="primary-button compact" disabled={create.saving}><Plus size={14} />{create.saving ? 'Saving…' : 'Add stop'}</button><small className="form-note">Use verified stop coordinates for pickup geofencing and route-progress detection.</small></form>
}

function AssignmentForm({ students, routes, vehicles, onCreate }: { students: Student[]; routes: Route[]; vehicles: Vehicle[]; onCreate: CreateRecord }) {
  const create = useCreateForm(onCreate)
  const [stops, setStops] = useState<{ id: string; route_id: string; name: string }[]>([])
  const [routeId, setRouteId] = useState('')
  useEffect(() => { if (!supabase || !routeId) { setStops([]); return } void supabase.from('route_stops').select('id,route_id,name').eq('route_id', routeId).eq('active', true).order('sequence').then(({ data }) => setStops(data ?? [])) }, [routeId])
  const submit = (event: FormEvent<HTMLFormElement>) => { const data = new FormData(event.currentTarget); void create.submit(event, { student_id: data.get('student_id'), route_id: routeId, stop_id: data.get('stop_id') || null, vehicle_id: data.get('vehicle_id') || null, effective_from: data.get('effective_from') }, () => setRouteId('')) }
  return <form className="admin-inline-form" onSubmit={submit}><Field label="Student" name="student_id"><select name="student_id" required><option value="">Choose student</option>{students.filter((item) => item.active).map((item) => <option key={item.id} value={item.id}>{item.student_number} · {item.full_name}</option>)}</select></Field><Field label="Route" name="route_id"><select name="route_id" required value={routeId} onChange={(event) => setRouteId(event.target.value)}><option value="">Choose route</option>{routes.filter((item) => item.active).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field><Field label="Stop" name="stop_id"><select name="stop_id"><option value="">No stop selected</option>{stops.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field><Field label="Default van" name="vehicle_id"><select name="vehicle_id"><option value="">No van selected</option>{vehicles.filter((item) => item.active).map((item) => <option key={item.id} value={item.id}>{item.registration}</option>)}</select></Field><label className="admin-field"><span>Effective from</span><input name="effective_from" type="date" defaultValue={formatDateTimeLocalInZone(new Date()).slice(0, 10)} required /></label><button className="primary-button compact" disabled={create.saving}><Plus size={14} />{create.saving ? 'Saving…' : 'Save assignment'}</button></form>
}

function FeeForm({ students, onCreate }: { students: Student[]; onCreate: CreateRecord }) {
  const create = useCreateForm(onCreate)
  const submit = (event: FormEvent<HTMLFormElement>) => { const data = new FormData(event.currentTarget); void create.submit(event, { student_id: data.get('student_id'), amount: Number(data.get('amount')), due_date: data.get('due_date') || null, status: 'pending', notes: data.get('notes') }) }
  return <form className="admin-inline-form" onSubmit={submit}><Field label="Student" name="student_id"><select name="student_id" required><option value="">Choose student</option>{students.map((item) => <option key={item.id} value={item.id}>{item.student_number} · {item.full_name}</option>)}</select></Field><Field label="Amount (INR)" name="amount" type="number" /><Field label="Due date" name="due_date" type="date" required={false} /><Field label="Notes" name="notes" required={false} /><button className="primary-button compact" disabled={create.saving}><Plus size={14} />{create.saving ? 'Saving…' : 'Add fee'}</button></form>
}

function AccountForm({ departments, request, onProvisioned, onError }: { departments: Department[]; request: AccessRequest | null; onProvisioned: (invited: boolean, request: AccessRequest | null) => void; onError: (message: string) => void }) {
  const [role, setRole] = useState<AppRole>(request?.requested_role ?? 'driver')
  const [sending, setSending] = useState(false)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (!supabase) return
    const form = event.currentTarget
    const data = new FormData(form)
    setSending(true); onError('')
    try {
      const { data: result, error } = await supabase.functions.invoke('invite-account', { body: { email: data.get('email'), fullName: data.get('full_name'), role, departmentId: data.get('department_id') || null, studentNumber: data.get('student_number') || null, linkedStudentNumber: data.get('linked_student_number') || null, requestId: request?.id ?? null } })
      if (error) {
        let message = error.message
        if ('context' in error && error.context instanceof Response) {
          const responseBody: unknown = await error.context.clone().json().catch(() => null)
          if (responseBody && typeof responseBody === 'object' && 'error' in responseBody && typeof responseBody.error === 'string') {
            message = responseBody.error
          }
        }
        onError(message)
      }
      else { form.reset(); onProvisioned(result?.invited === true, request) }
    } catch (provisionError) {
      onError(provisionError instanceof Error ? provisionError.message : 'Account provisioning failed. Check your connection and try again.')
    } finally {
      setSending(false)
    }
  }
  return <form className="admin-inline-form" onSubmit={(event) => void submit(event)}><Field label="Full name" name="full_name"><input name="full_name" required defaultValue={request?.full_name ?? ''} /></Field><Field label="Email supplied by SJCIT" name="email" type="email"><input name="email" type="email" required defaultValue={request?.email ?? ''} /></Field><Field label="Role" name="role"><select name="role" value={role} disabled={Boolean(request)} onChange={(event) => setRole(event.target.value as AppRole)}>{roles.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></Field>{role === 'hod' && <><Field label="Department" name="department_id"><select name="department_id" required><option value="">Choose department</option>{departments.filter((item) => item.active).map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></Field>{request?.requested_department && <small className="form-note">Applicant requested: {request.requested_department}. Verify and choose the correct active department above.</small>}</>}{role === 'student' && <Field label="Existing student number" name="student_number"><input name="student_number" required defaultValue={request?.student_number ?? ''} /></Field>}{role === 'parent' && <Field label="Link student number" name="linked_student_number"><input name="linked_student_number" required defaultValue={request?.linked_student_number ?? ''} /></Field>}<button className="primary-button compact" disabled={sending}><UserPlus size={14} />{sending ? 'Provisioning account…' : request ? 'Approve & invite' : 'Invite / link account'}</button><small className="form-note">Existing orphaned Auth accounts can be linked by SJCIT administration. New accounts receive a Supabase invitation; role is assigned server-side.</small></form>
}

function PaymentEntry({ rows, onCreate }: { rows: Row[]; onCreate: (feeId: string, amount: number, clientEventId: string) => Promise<void> }) {
  const [feeId, setFeeId] = useState('')
  const [amount, setAmount] = useState('')
  const [clientEventId, setClientEventId] = useState(() => crypto.randomUUID())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!feeId || Number(amount) <= 0 || saving) return
    setSaving(true); setError('')
    try {
      await onCreate(feeId, Number(amount), clientEventId)
      setAmount('')
      setClientEventId(crypto.randomUUID())
    } catch (paymentError) {
      setError(paymentError instanceof Error ? paymentError.message : 'Payment could not be recorded.')
    } finally {
      setSaving(false)
    }
  }
  return <form className="payment-form" onSubmit={(event) => void submit(event)}><h3>Record a manual payment</h3><select value={feeId} onChange={(event) => { setFeeId(event.target.value); setClientEventId(crypto.randomUUID()) }} required><option value="">Choose fee record</option>{rows.map((row) => <option key={row.id} value={row.id}>{String(row.id).slice(0, 8)} · ₹{Number(row.amount).toFixed(2)}</option>)}</select><input type="number" min="0.01" step="0.01" value={amount} onChange={(event) => { setAmount(event.target.value); setClientEventId(crypto.randomUUID()) }} placeholder="Amount INR" required />{error && <span className="error-banner" role="alert">{error}</span>}<button className="secondary-button compact" disabled={saving}><Plus size={13} />{saving ? 'Recording…' : 'Record payment'}</button><small>Manual entry only; this does not represent bank verification.</small></form>
}

function ResolveIncident({ row, vehicles, onResolved, onError }: { row: Row; vehicles: Vehicle[]; onResolved: () => void; onError: (message: string) => void }) {
  const [vehicleId, setVehicleId] = useState('')
  const [saving, setSaving] = useState(false)
  async function resolve() {
    if (!supabase || !vehicleId || !window.confirm('Assign this replacement vehicle and resolve the incident?')) return
    setSaving(true)
    const { error } = await supabase.rpc('resolve_transport_incident', { target_incident_id: row.id, p_replacement_vehicle_id: vehicleId })
    setSaving(false)
    if (error) onError(error.message)
    else onResolved()
  }
  return <div className="resolve-incident"><select value={vehicleId} onChange={(event) => setVehicleId(event.target.value)} aria-label="Replacement vehicle"><option value="">Replacement van</option>{vehicles.filter((item) => item.active).map((item) => <option key={item.id} value={item.id}>{item.registration} · {item.capacity}</option>)}</select><button className="secondary-button compact" disabled={!vehicleId || saving} onClick={() => void resolve()}>{saving ? 'Assigning…' : 'Resolve'}</button></div>
}

function EditDialog({ module, row, departments, vehicles, routes, onClose, onSave }: { module: Module; row: Row; departments: Department[]; vehicles: Vehicle[]; routes: Route[]; onClose: () => void; onSave: (values: Record<string, unknown>) => void }) {
  const fields: Record<Module, string[]> = { institution: ['name', 'location'], departments: ['name', 'code', 'hod_name', 'active'], students: ['student_number', 'full_name', 'department_id', 'active'], accounts: ['full_name', 'active'], access_requests: [], guardians: ['verified_at'], fleet: ['display_name', 'registration', 'capacity', 'active'], routes: ['name', 'active'], stops: ['route_id', 'name', 'sequence', 'planned_time', 'active'], assignments: ['route_id', 'stop_id', 'vehicle_id', 'effective_from', 'active'], incidents: ['incident_type', 'description', 'status'], fees: ['amount', 'due_date', 'status', 'notes'] }
  const dropdownOptions: Record<string, { value: string; label: string }[]> = {
    department_id: departments.map((item) => ({ value: item.id, label: `${item.code} · ${item.name}` })),
    route_id: routes.map((item) => ({ value: item.id, label: item.name })),
    vehicle_id: vehicles.map((item) => ({ value: item.id, label: item.registration })),
    role: roles.map((item) => ({ value: item.id, label: item.label })),
    status: ['pending', 'partial', 'paid'].map((value) => ({ value, label: label(value) })),
  }
  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); const data = new FormData(event.currentTarget); const values: Record<string, unknown> = {}; for (const field of fields[module]) { const value = data.get(field); values[field] = field === 'active' ? value === 'on' : field === 'capacity' || field === 'sequence' || field === 'amount' ? Number(value) : field === 'latitude' || field === 'longitude' ? value ? Number(value) : null : value || null } onSave(values) }
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="scanner-dialog" role="dialog" aria-modal="true" aria-labelledby="edit-title"><div className="dialog-heading"><div><span className="eyebrow">DATABASE RECORD</span><h2 id="edit-title">Edit {modules.find((item) => item.id === module)?.title}</h2></div><button className="icon-button" onClick={onClose} aria-label="Close edit dialog"><X size={17} /></button></div><form className="edit-form" onSubmit={submit}>{fields[module].map((field) => <label key={field}><span>{label(field)}</span>{field in dropdownOptions ? <select name={field} defaultValue={String(row[field] ?? '')}><option value="">Choose {label(field).toLowerCase()}</option>{dropdownOptions[field].map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select> : field === 'active' ? <input name={field} type="checkbox" defaultChecked={Boolean(row[field])} /> : <input name={field} type={field === 'capacity' || field === 'sequence' || field === 'amount' || field === 'latitude' || field === 'longitude' ? 'number' : field === 'due_date' || field === 'effective_from' ? 'date' : field === 'planned_time' ? 'time' : 'text'} min={field === 'latitude' ? -90 : field === 'longitude' ? -180 : undefined} max={field === 'latitude' ? 90 : field === 'longitude' ? 180 : undefined} step={field === 'latitude' || field === 'longitude' ? 'any' : undefined} defaultValue={String(row[field] ?? '')} required={field !== 'due_date' && field !== 'planned_time' && field !== 'notes' && field !== 'hod_name' && field !== 'latitude' && field !== 'longitude'} />}</label>)}<div className="manual-actions"><button type="button" className="secondary-button compact" onClick={onClose}>Cancel</button><button className="primary-button compact"><Check size={14} /> Save changes</button></div></form></section></div>
}
