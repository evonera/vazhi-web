import { ConvexError } from 'convex/values'

export type PublicGuideStopInput = {
  orderIndex: number
  title: string
  notes: string
  placeName?: string
  locality?: string
  latitude?: number
  longitude?: number
  isApproximateLocation: boolean
  placeSource: 'google' | 'apple' | 'manual' | 'device'
  placeProviderID?: string
  authorTitle?: string
}

export type SanitizedPublicGuideStop = Omit<PublicGuideStopInput, 'latitude' | 'longitude' | 'authorTitle'> & {
  latitude?: number
  longitude?: number
}

export function clean(value: string, maximum: number, label: string) {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maximum) throw new ConvexError(`${label} is required and must be ${maximum} characters or fewer.`)
  return trimmed
}

export function sanitizePublicGuideStops(stops: PublicGuideStopInput[]): SanitizedPublicGuideStop[] {
  if (stops.length === 0 || stops.length > 100) throw new ConvexError('Publish between 1 and 100 stops.')
  const seen = new Set<number>()
  return [...stops]
    .sort((left, right) => left.orderIndex - right.orderIndex)
    .map((item, index) => {
      if (!Number.isInteger(item.orderIndex) || item.orderIndex < 0 || seen.has(item.orderIndex)) {
        throw new ConvexError('Each stop needs a unique order.')
      }
      seen.add(item.orderIndex)
      if (item.latitude !== undefined && (item.latitude < -90 || item.latitude > 90)) throw new ConvexError('A stop has invalid latitude.')
      if (item.longitude !== undefined && (item.longitude < -180 || item.longitude > 180)) throw new ConvexError('A stop has invalid longitude.')
      const isGoogle = item.placeSource === 'google'
      if (item.placeProviderID && !isGoogle) {
        throw new ConvexError('A Google Place ID must use the Google provider.')
      }
      if (isGoogle && (!item.placeProviderID || item.placeProviderID.length > 255)) {
        throw new ConvexError('A Google stop needs a valid Place ID.')
      }
      return {
        orderIndex: index,
        title: isGoogle ? clean(item.authorTitle ?? '', 120, 'Your Google stop label') : clean(item.title, 120, 'Stop title'),
        notes: item.notes.trim().slice(0, 1_000),
        placeName: isGoogle ? undefined : item.placeName?.trim().slice(0, 160) || undefined,
        locality: isGoogle ? undefined : item.locality?.trim().slice(0, 120) || undefined,
        latitude: isGoogle || item.isApproximateLocation ? undefined : item.latitude,
        longitude: isGoogle || item.isApproximateLocation ? undefined : item.longitude,
        isApproximateLocation: isGoogle ? false : item.isApproximateLocation,
        placeSource: item.placeSource,
        placeProviderID: isGoogle ? item.placeProviderID : undefined,
      }
    })
}

/**
 * Map an app-encoded stop to exactly what publishing accepts. The iPhone app
 * sends its own `id`, and tips suggested by name arrive as `unresolved`.
 * Returns null when a required field is missing or has the wrong type.
 */
export function parsePublicGuideStops(value: unknown): PublicGuideStopInput[] | null {
  if (!Array.isArray(value)) return null
  const stops: PublicGuideStopInput[] = []
  const text = (field: unknown) => typeof field === 'string' ? field : undefined
  const number = (field: unknown) => typeof field === 'number' && Number.isFinite(field) ? field : undefined
  for (const item of value) {
    if (!item || typeof item !== 'object') return null
    const row = item as Record<string, unknown>
    const orderIndex = number(row.orderIndex)
    const title = text(row.title)
    const notes = text(row.notes)
    if (orderIndex === undefined || title === undefined || notes === undefined) return null
    const source = text(row.placeSource)?.toLowerCase()
    // Guessing a source could publish Google's names and coordinates as ours.
    if (source !== 'google' && source !== 'apple' && source !== 'device' && source !== 'manual' && source !== 'unresolved') return null
    const placeSource = source === 'unresolved' ? 'manual' : source
    stops.push({
      orderIndex, title, notes,
      placeName: text(row.placeName), locality: text(row.locality),
      latitude: number(row.latitude), longitude: number(row.longitude),
      // Treat anything unclear as approximate, which removes coordinates.
      isApproximateLocation: row.isApproximateLocation !== false,
      placeSource,
      placeProviderID: placeSource === 'google' ? text(row.placeProviderID) : undefined,
      authorTitle: text(row.authorTitle),
    })
  }
  return stops
}
