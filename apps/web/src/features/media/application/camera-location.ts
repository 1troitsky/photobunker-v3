import { ref, shallowRef } from 'vue'
import type { Session } from '../../identity/application/session'
import { normalizeGPS, type GPSFix } from '../../photo-sync/domain/capture-metadata'

// Foreground watch ported from the deployed PB2 compat profiles/location.ts (31ac368).
const preferenceKey = 'photobunker.location.enabled.v1'
export const GPS_CAPTURE_MAX_AGE_MS = 15_000
function savedPreference(): boolean {
  try { return localStorage.getItem(preferenceKey) !== 'false' }
  catch { return true }
}

export const locationEnabled = ref(savedPreference())
export const locationState = ref<'idle' | 'pending' | 'ready' | 'denied' | 'unavailable'>('idle')
export const latestLocation = shallowRef<GPSFix>()
export const locationRevision = ref(0)
let activeScope = ''
let watchId: number | undefined
let permission: PermissionStatus | undefined
let permissionListener: (() => void) | undefined
let permissionWasGranted = false
let generation = 0
let freshnessTimer: ReturnType<typeof setTimeout> | undefined
let refreshingPosition = false

window.addEventListener('storage', event => {
  if (event.key === preferenceKey || event.key === null) locationEnabled.value = savedPreference()
})

function clearWatcher() {
  clearTimeout(freshnessTimer)
  freshnessTimer = undefined
  refreshingPosition = false
  locationRevision.value++
  if (watchId !== undefined) navigator.geolocation?.clearWatch(watchId)
  watchId = undefined
  latestLocation.value = undefined
}

export function stopLocation() {
  generation++
  clearWatcher()
  if (permission && permissionListener) permission.removeEventListener('change', permissionListener)
  permission = undefined
  permissionListener = undefined
  permissionWasGranted = false
  activeScope = ''
  locationState.value = 'idle'
}

export function cameraLocationScope(session: Session): string {
  return [session.accountId, session.deviceId, session.pkg.signingKeyId,
    session.pkg.wrappingKeyId, session.pkg.revision].join(':')
}

function nativePermissionCurrent(): boolean {
  if (!permission) return true
  if (permission.state === 'granted' || (permission.state === 'prompt' && !permissionWasGranted)) return true
  if (locationState.value !== 'denied') {
    clearWatcher()
    locationState.value = 'denied'
  }
  return false
}

export function setLocationEnabled(enabled: boolean) {
  locationEnabled.value = enabled
  if (!enabled) stopLocation()
  try { localStorage.setItem(preferenceKey, String(enabled)) }
  catch { /* The runtime preference still applies. */ }
}

function acceptPosition(position: GeolocationPosition, current: () => boolean) {
  if (!current() || document.hidden || !locationEnabled.value || !nativePermissionCurrent()) return
  const { latitude, longitude, accuracy } = position.coords
  const measuredAt = Math.round(position.timestamp)
  const now = Date.now()
  if (now - measuredAt > 60_000) return
  const last = latestLocation.value
  if (last && measuredAt <= last.recordedAt) return
  if (last && now - last.recordedAt <= GPS_CAPTURE_MAX_AGE_MS && accuracy > last.accuracyMeters * 2) return
  try {
    latestLocation.value = normalizeGPS({ latitude, longitude, accuracyMeters: accuracy, recordedAt: measuredAt }, now)
  } catch { return }
  permissionWasGranted = true
  locationState.value = 'ready'
  clearTimeout(freshnessTimer)
  freshnessTimer = setTimeout(() => {
    if (current() && latestLocation.value?.recordedAt === measuredAt) locationState.value = 'pending'
  }, Math.max(0, GPS_CAPTURE_MAX_AGE_MS + 1 - (now - measuredAt)))
}

function handlePositionError(error: GeolocationPositionError) {
  if (error.code === 1) {
    clearWatcher()
    locationState.value = 'denied'
  } else if (locationState.value !== 'ready') {
    locationState.value = 'unavailable'
  }
}

function refreshPosition() {
  if (refreshingPosition || watchId === undefined || !navigator.geolocation?.getCurrentPosition) return
  refreshingPosition = true
  const revision = locationRevision.value
  const current = () => revision === locationRevision.value
  navigator.geolocation.getCurrentPosition(
    position => {
      if (!current()) return
      refreshingPosition = false
      acceptPosition(position, current)
      if (locationState.value === 'pending') locationState.value = 'unavailable'
    },
    error => {
      if (!current()) return
      refreshingPosition = false
      handlePositionError(error)
    },
    { enableHighAccuracy: false, maximumAge: 0, timeout: 15_000 },
  )
}

function beginWatch(scope: string) {
  if (scope !== activeScope || !locationEnabled.value || watchId !== undefined || document.hidden) return
  if (!navigator.geolocation) { locationState.value = 'unavailable'; return }
  const token = generation, sampleEpoch = locationRevision.value
  const current = () => token === generation && sampleEpoch === locationRevision.value && scope === activeScope
  let fallbackAttempted = false
  locationState.value = 'pending'
  try {
    watchId = navigator.geolocation.watchPosition(
      position => acceptPosition(position, current),
      error => {
        if (!current() || document.hidden) return
        handlePositionError(error)
        if (error.code === 1 || locationState.value === 'ready' || fallbackAttempted) return
        // Keep the precise watch alive while the browser tries its other sources.
        fallbackAttempted = true
        refreshPosition()
      },
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 15_000 },
    )
  } catch { locationState.value = 'unavailable' }
}

export function startGrantedLocation(scope: string) {
  if (!scope || !locationEnabled.value || document.hidden) return
  if (activeScope === scope) {
    if (permission?.state === 'granted') beginWatch(scope)
    return
  }
  stopLocation()
  activeScope = scope
  const token = generation
  if (!navigator.permissions?.query) return
  void navigator.permissions.query({ name: 'geolocation' }).then(status => {
    if (token !== generation || activeScope !== scope || !locationEnabled.value) return
    permission = status
    const changed = () => {
      if (token !== generation || scope !== activeScope) return
      if (!nativePermissionCurrent()) return
      if (status.state === 'granted') {
        permissionWasGranted = true
        beginWatch(scope)
      } else if (watchId === undefined) {
        locationState.value = 'idle'
      }
    }
    permissionListener = changed
    status.addEventListener('change', changed)
    changed()
  }).catch(() => {
    // Browsers without permission queries can request GPS from the Camera button.
  })
}

export function requestLocation(scope: string) {
  if (!scope || !locationEnabled.value || document.hidden) return
  if (scope !== activeScope) {
    stopLocation()
    activeScope = scope
  }
  if (watchId === undefined) beginWatch(scope)
  else refreshPosition()
}

export function locationConsentIsCurrent(revision: number) {
  return !document.hidden && locationEnabled.value && revision === locationRevision.value &&
    watchId !== undefined && nativePermissionCurrent()
}
