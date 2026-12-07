import { CircleMarker, MapContainer, Polyline, Popup, TileLayer, Tooltip, useMap } from 'react-leaflet'
import { Fragment, useEffect } from 'react'
import { INSTITUTION_TIME_ZONE } from '../lib/institutionTime'
import type { MapVehicle } from '../lib/types'
import './TransportMap.css'

interface TransportMapProps {
  vehicles: MapVehicle[]
  now: number
}

function FitVehicles({ vehicles }: { vehicles: MapVehicle[] }) {
  const map = useMap()
  const coordinates = vehicles.flatMap(({ point, routePath }) => [
    [point.latitude, point.longitude] as [number, number],
    ...routePath,
  ])
  const signature = coordinates.map(([latitude, longitude]) => `${latitude},${longitude}`).join(';')

  useEffect(() => {
    if (coordinates.length === 1) {
      map.flyTo(coordinates[0], 14, { duration: 0.7 })
    } else if (coordinates.length > 1) {
      map.fitBounds(coordinates, { padding: [28, 28], maxZoom: 14, animate: true })
    }
  }, [map, signature])

  return null
}

function markerColor(vehicle: MapVehicle, now: number) {
  const age = now - new Date(vehicle.point.recordedAt).getTime()
  if (!Number.isFinite(age) || age < 0 || age > 120_000) return '#a99b7d'
  if (vehicle.status === 'incident') return '#bd5548'
  if (vehicle.status === 'delayed') return '#c58f34'
  return '#4f9062'
}

function relativeTime(timestamp: string, now: number) {
  const seconds = Math.max(0, Math.floor((now - new Date(timestamp).getTime()) / 1000))
  if (seconds < 60) return 'just now'
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`
  return `${Math.floor(seconds / 3600)} hr ago`
}

export default function TransportMap({ vehicles, now }: TransportMapProps) {
  if (!vehicles.length) {
    return <div className="map-frame"><div className="map-empty">No live GPS locations are available for the active trips visible to your account. Markers appear when a driver shares a real location.</div></div>
  }

  const center: [number, number] = [vehicles[0].point.latitude, vehicles[0].point.longitude]

  return (
    <div className="map-frame" aria-label="Map showing live locations of active transport vehicles">
      <MapContainer center={center} zoom={12} scrollWheelZoom zoomControl>
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <FitVehicles vehicles={vehicles} />
        {vehicles.map((vehicle) => {
          const color = markerColor(vehicle, now)
          const isFresh = color !== '#a99b7d'
          return (
            <Fragment key={vehicle.tripId}>
              {vehicle.routePath.length > 1 && <Polyline positions={vehicle.routePath} pathOptions={{ color, weight: 4, opacity: 0.65 }} />}
              <CircleMarker center={[vehicle.point.latitude, vehicle.point.longitude]} radius={10} pathOptions={{ color: '#fff', weight: 4, fillColor: color, fillOpacity: 1 }}>
                <Tooltip permanent direction="top">{vehicle.registration} · {isFresh ? 'LIVE' : 'STALE'}</Tooltip>
                <Popup>
                  <div className="van-map-popup">
                    <strong>{vehicle.vehicle}</strong>
                    <span>Registration: {vehicle.registration}</span>
                    <span>Driver: {vehicle.driver}</span>
                    <span>Route: {vehicle.route}</span>
                    <span>Trip status: {vehicle.status}</span>
                    <span>Last updated: {new Date(vehicle.point.recordedAt).toLocaleString('en-IN', { timeZone: INSTITUTION_TIME_ZONE })} ({relativeTime(vehicle.point.recordedAt, now)})</span>
                    <span className={isFresh ? 'van-map-live' : 'van-map-stale'}>{isFresh ? 'LIVE GPS' : 'STALE GPS'}</span>
                  </div>
                </Popup>
              </CircleMarker>
            </Fragment>
          )
        })}
      </MapContainer>
      <div className="map-credit">OpenStreetMap · routes shown where stop coordinates are configured</div>
    </div>
  )
}