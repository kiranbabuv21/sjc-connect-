export const INSTITUTION_TIME_ZONE = 'Asia/Kolkata'

function dateTimeParts(value: Date, timeZone = INSTITUTION_TIME_ZONE) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(value)
  return Object.fromEntries(parts.map(({ type, value: partValue }) => [type, partValue]))
}

export function formatDateTimeLocalInZone(value: Date, timeZone = INSTITUTION_TIME_ZONE) {
  const parts = dateTimeParts(value, timeZone)
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
}

export function dateTimeLocalInZoneToUtc(value: string, timeZone = INSTITUTION_TIME_ZONE) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!match) return null

  const [, yearText, monthText, dayText, hourText, minuteText] = match
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const hour = Number(hourText)
  const minute = Number(minuteText)
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute)
  const normalized = new Date(targetUtc)
  if (normalized.getUTCFullYear() !== year || normalized.getUTCMonth() !== month - 1
    || normalized.getUTCDate() !== day || hour > 23 || minute > 59) return null

  let candidate = targetUtc
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const observed = dateTimeParts(new Date(candidate), timeZone)
    const observedUtc = Date.UTC(
      Number(observed.year),
      Number(observed.month) - 1,
      Number(observed.day),
      Number(observed.hour),
      Number(observed.minute),
    )
    const difference = targetUtc - observedUtc
    if (difference === 0) return new Date(candidate).toISOString()
    candidate += difference
  }

  const finalParts = dateTimeParts(new Date(candidate), timeZone)
  if (`${finalParts.year}-${finalParts.month}-${finalParts.day}T${finalParts.hour}:${finalParts.minute}` !== value) return null
  return new Date(candidate).toISOString()
}

export function formatInstitutionTime(value: string, options: Intl.DateTimeFormatOptions = {}) {
  return new Date(value).toLocaleTimeString('en-IN', {
    timeZone: INSTITUTION_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    ...options,
  })
}
