import type { GPSFix } from '../../features/photo-sync/domain/capture-metadata'

const decimalDegrees = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6, useGrouping: false })

export function formatCoordinatePair({ latitude, longitude }: Pick<GPSFix, 'latitude' | 'longitude'>): string {
  return `${decimalDegrees.format(latitude)}, ${decimalDegrees.format(longitude)}`
}

export function formatGPS(position: Omit<GPSFix, 'recordedAt'>): string {
  return `${formatCoordinatePair(position)} · ±${Math.round(position.accuracyMeters)} м`
}
