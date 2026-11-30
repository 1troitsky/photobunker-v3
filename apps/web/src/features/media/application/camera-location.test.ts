// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { latestLocation, locationConsentIsCurrent, locationRevision, requestLocation, startGrantedLocation, stopLocation } from './camera-location'

const scope = 'test-account:test-device'
const watchPosition = vi.fn<Geolocation['watchPosition']>()
const clearWatch = vi.fn<Geolocation['clearWatch']>()
let status: EventTarget & { state: PermissionState }

beforeEach(() => {
  status = Object.assign(new EventTarget(), { state: 'prompt' as PermissionState })
  watchPosition.mockReturnValue(1)
  vi.stubGlobal('navigator', {
    geolocation: { watchPosition, clearWatch },
    permissions: { query: vi.fn().mockResolvedValue(status) },
  })
})
afterEach(() => {
  stopLocation()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('waits for the camera action before prompting, then reuses the same watch on grant', async () => {
  startGrantedLocation(scope)
  await Promise.resolve()
  startGrantedLocation(scope)
  expect(watchPosition).not.toHaveBeenCalled()
  requestLocation(scope)
  status.state = 'granted'
  status.dispatchEvent(new Event('change'))
  expect(watchPosition).toHaveBeenCalledTimes(1)
})

it('stops on permission withdrawal and discards late coordinates', async () => {
  status.state = 'granted'
  startGrantedLocation(scope)
  await Promise.resolve()
  const revision = locationRevision.value
  const deliver = watchPosition.mock.calls[0]![0]
  const position = { coords: { latitude: 1, longitude: 2, accuracy: 4 }, timestamp: Date.now() } as GeolocationPosition
  deliver(position)
  expect(latestLocation.value?.longitude).toBe(2)
  status.state = 'prompt'
  status.dispatchEvent(new Event('change'))
  deliver(position)
  expect(clearWatch).toHaveBeenCalledWith(1)
  expect(locationConsentIsCurrent(revision)).toBe(false)
  expect(latestLocation.value).toBeUndefined()
})

it('rejects GPS during silent permission withdrawal before the browser delivers the change event', async () => {
  status.state = 'granted'
  startGrantedLocation(scope)
  await Promise.resolve()
  const revision = locationRevision.value
  const deliver = watchPosition.mock.calls[0]![0]
  const timestamp = Date.now()
  deliver({ coords: { latitude: 1, longitude: 2, accuracy: 4 }, timestamp } as GeolocationPosition)
  expect(locationConsentIsCurrent(revision)).toBe(true)
  status.state = 'prompt'
  expect(locationConsentIsCurrent(revision)).toBe(false)
  deliver({ coords: { latitude: 3, longitude: 4, accuracy: 3 }, timestamp: timestamp + 1 } as GeolocationPosition)
  expect(latestLocation.value?.longitude).toBe(2)
})

it('discards coordinates from an earlier unlocked scope after a scope change', async () => {
  status.state = 'granted'
  startGrantedLocation(scope)
  await Promise.resolve()
  const revision = locationRevision.value
  const deliver = watchPosition.mock.calls[0]![0]
  startGrantedLocation(scope + ':new-revision')
  await Promise.resolve()
  deliver({ coords: { latitude: 1, longitude: 2, accuracy: 4 }, timestamp: Date.now() } as GeolocationPosition)
  expect(clearWatch).toHaveBeenCalledWith(1)
  expect(watchPosition).toHaveBeenCalledTimes(2)
  expect(locationConsentIsCurrent(revision)).toBe(false)
  expect(latestLocation.value).toBeUndefined()
})

it('supports an explicit request on browsers without a Permissions API', () => {
  vi.stubGlobal('navigator', { geolocation: { watchPosition, clearWatch } })
  startGrantedLocation(scope)
  expect(watchPosition).not.toHaveBeenCalled()
  requestLocation(scope)
  expect(watchPosition).toHaveBeenCalledOnce()
})
