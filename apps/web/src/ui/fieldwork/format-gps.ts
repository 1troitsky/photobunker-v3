import type { GPSFix } from '../../features/photo-sync/domain/capture-metadata'

const decimalDegrees = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6, useGrouping: false })

export function formatGPS({ latitude, longitude, accuracyMeters }: Omit<GPSFix, 'recordedAt'>): string {
  return `${decimalDegrees.format(latitude)}, ${decimalDegrees.format(longitude)} · ±${Math.round(accuracyMeters)} м`
}
