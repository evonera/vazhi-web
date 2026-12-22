import { ConvexError, v } from 'convex/values'
import { paginationOptsValidator } from 'convex/server'
import { internalAction, internalMutation, internalQuery, mutation } from './_generated/server'
import { providerFailure } from './operations'
import { authComponent } from './betterAuth/auth'
import type { GenericCtx } from '@convex-dev/better-auth/utils'
import type { DataModel } from './_generated/dataModel'
import { RateLimiter, DAY } from '@convex-dev/rate-limiter'
import { components, internal } from './_generated/api'
import { accountDeletionRequested } from './accountDeletion'
import { reserveGoogleRequest } from './googleBudget'
import { isCurrentRouteRevision, validatePrivatePathRouteInput } from '../src/lib/pathRoutingValidation'
import { isUsableCachedRouteSnapshot, isValidRouteSnapshot, parseGoogleRouteResponse } from './routeResponseValidation'

const waypoint = v.object({ latitude: v.number(), longitude: v.number() })
const routeWaypoint = v.union(v.object({ placeId: v.string() }), waypoint)
const travelMode = v.union(v.literal('DRIVE'), v.literal('WALK'), v.literal('BICYCLE'))
const snapshot = v.object({
  distanceMeters: v.number(), duration: v.string(), encodedPolyline: v.string(),
  legs: v.array(v.object({ distanceMeters: v.number(), duration: v.string() })), generatedAt: v.number(),
})
const googleRoutePlace = v.object({ provider: v.literal('google'), providerPlaceID: v.string() })
const coordinateRoutePlace = v.object({
  provider: v.union(v.literal('apple'), v.literal('manual')),
  latitude: v.number(), longitude: v.number(),
})
const privateStop = v.object({
  localStopID: v.string(), orderIndex: v.number(),
  place: v.union(googleRoutePlace, coordinateRoutePlace),
})
type RouteWaypoint = { placeId: string } | { latitude: number; longitude: number }

function routeWaypointForPlace(place: {
  provider: string
  providerPlaceID?: string
  latitude?: number
  longitude?: number
}): RouteWaypoint {
  if (place.provider === 'google') {
    const placeId = place.providerPlaceID?.trim()
    if (!placeId) throw new ConvexError('A Google itinerary stop is missing its Place ID. Choose the place again.')
    return { placeId }
  }
  const { latitude, longitude } = place
  if (latitude === undefined || longitude === undefined || !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
    latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    throw new ConvexError('A stop is missing a valid location. Edit the stop before calculating a route.')
  }
  return { latitude, longitude }
}
const routeLimiter = new RateLimiter(components.rateLimiter, {
  ownerPathSync: { kind: 'token bucket', rate: 30, period: DAY, capacity: 10 },
  ownerRouteCalculation: { kind: 'token bucket', rate: 12, period: DAY, capacity: 4 },
})

async function requireOwnerAuthUserId(ctx: GenericCtx<DataModel>) {
  return String((await authComponent.getAuthUser(ctx))._id)
}

export const reserveOwnerRouteCalculation = internalMutation({
  args: { ownerAuthUserId: v.string() },
  handler: async (ctx, args) => {
    const result = await routeLimiter.limit(ctx, 'ownerRouteCalculation', {
      key: args.ownerAuthUserId, throws: false,
    })
    if (!result.ok) throw new ConvexError('Route calculations are temporarily limited. Wait a little and try again.')
    await reserveGoogleRequest(ctx, 'routes')
    return null
  },
})

/** Persist only the place identity and coordinates needed for owner-requested routing. */
export const upsertPrivatePath = mutation({
  args: { localPathID: v.string(), title: v.string(), stops: v.array(privateStop) },
  handler: async (ctx, args) => {
    const ownerAuthUserId = await requireOwnerAuthUserId(ctx)
    const validationError = validatePrivatePathRouteInput(args)
    if (validationError) throw new ConvexError(validationError)

    const localPathID = args.localPathID.trim()
    const title = args.title.trim()
    const nextStops = [...args.stops]
      .sort((left, right) => left.orderIndex - right.orderIndex)
      .map((stop) => ({
        ...stop,
        localStopID: stop.localStopID.trim(),
        place: stop.place.provider === 'google'
          ? { provider: 'google' as const, providerPlaceID: stop.place.providerPlaceID.trim() }
          : stop.place,
      }))
    const existing = await ctx.db.query('paths')
      .withIndex('by_ownerAuthUserId_and_localPathID', (q) => q
        .eq('ownerAuthUserId', ownerAuthUserId).eq('localPathID', localPathID))
      .unique()
    const previousStops = existing
      ? await ctx.db.query('privateRouteStops')
        .withIndex('by_pathId_and_orderIndex', (q) => q.eq('pathId', existing._id)).take(26)
      : []
    const previousSorted = [...previousStops].sort((left, right) => left.orderIndex - right.orderIndex)
    const unchanged = existing?.title === title && previousSorted.length === nextStops.length &&
      previousSorted.every((previous, index) => {
        const next = nextStops[index]!
        return previous.localStopID === next.localStopID && previous.orderIndex === next.orderIndex &&
          previous.provider === next.place.provider &&
          previous.providerPlaceID === ('providerPlaceID' in next.place ? next.place.providerPlaceID : undefined) &&
          previous.latitude === ('latitude' in next.place ? next.place.latitude : undefined) &&
          previous.longitude === ('longitude' in next.place ? next.place.longitude : undefined)
      })
    if (unchanged) return { pathID: existing._id }

    // No-op retries do not consume quota; only a changed projection does.
    const syncLimit = await routeLimiter.limit(ctx, 'ownerPathSync', {
      key: ownerAuthUserId, throws: false,
    })
    if (!syncLimit.ok) throw new ConvexError('Itinerary routing is temporarily limited. Wait a little and try again.')

    const now = Date.now()
    const pathID = existing?._id ?? await ctx.db.insert('paths', {
      ownerAuthUserId, localPathID, title, status: 'draft',
      createdAt: now, updatedAt: now, routeRevision: 0,
    })
    await ctx.db.patch(pathID, {
      title, updatedAt: now, routeRevision: (existing?.routeRevision ?? 0) + 1,
    })
    for (const stop of previousStops) await ctx.db.delete(stop._id)
    for (const stop of nextStops) {
      await ctx.db.insert('privateRouteStops', {
        pathId: pathID, ownerAuthUserId, localStopID: stop.localStopID,
        orderIndex: stop.orderIndex, ...stop.place,
      })
    }
    const staleSnapshots = await ctx.db.query('routeSnapshots')
      .withIndex('by_ownerAuthUserId_and_pathId_and_travelMode', (q) => q
        .eq('ownerAuthUserId', ownerAuthUserId).eq('pathId', pathID)).take(8)
    for (const route of staleSnapshots) await ctx.db.delete(route._id)
    return { pathID }
  },
})

/** Load waypoints only after verifying the stored Path belongs to the caller. */
export const storedStopsForOwner = internalQuery({
  args: { ownerAuthUserId: v.string(), pathId: v.id('paths') },
  handler: async (ctx, args) => {
    const path = await ctx.db.get(args.pathId)
    if (!path || path.ownerAuthUserId !== args.ownerAuthUserId) throw new ConvexError('Itinerary not found.')
    const privateStops = await ctx.db.query('privateRouteStops')
      .withIndex('by_pathId_and_orderIndex', (q) => q.eq('pathId', path._id)).order('asc').take(26)
    const stops: RouteWaypoint[] = privateStops.length > 0
      ? privateStops.map(routeWaypointForPlace)
      : (await ctx.db.query('pathStops')
        .withIndex('by_pathId_and_orderIndex', (q) => q.eq('pathId', path._id)).order('asc').take(26))
        .map((stop) => routeWaypointForPlace(stop.place))
    if (stops.length < 2 || stops.length > 25) throw new ConvexError('Add 2–25 located stops before calculating a route.')
    return { routeRevision: path.routeRevision ?? 0, stops }
  },
})

export const saveSnapshotForOwner = internalMutation({
  args: { ownerAuthUserId: v.string(), pathId: v.id('paths'), routeRevision: v.number(), travelMode, snapshot },
  handler: async (ctx, args) => {
    if (await accountDeletionRequested(ctx, args.ownerAuthUserId)) throw new ConvexError('This account is being deleted.')
    const path = await ctx.db.get(args.pathId)
    if (!path || path.ownerAuthUserId !== args.ownerAuthUserId) throw new ConvexError('Itinerary not found.')
    if (!isCurrentRouteRevision(path.routeRevision ?? 0, args.routeRevision)) {
      throw new ConvexError('Itinerary changed while routing. Calculate the updated itinerary again.')
    }
    const privateStops = await ctx.db.query('privateRouteStops')
      .withIndex('by_pathId_and_orderIndex', (q) => q.eq('pathId', args.pathId)).take(26)
    const stopCount = privateStops.length || (await ctx.db.query('pathStops')
      .withIndex('by_pathId_and_orderIndex', (q) => q.eq('pathId', args.pathId)).take(26)).length
    if (!isValidRouteSnapshot(args.snapshot, stopCount - 1)) {
      throw new ConvexError('Routing returned an incomplete route.')
    }
    const existing = await ctx.db.query('routeSnapshots')
      .withIndex('by_ownerAuthUserId_and_pathId_and_travelMode', (q) => q
        .eq('ownerAuthUserId', args.ownerAuthUserId).eq('pathId', args.pathId).eq('travelMode', args.travelMode))
      .unique()
    const generatedAt = Date.now()
    const storedSnapshot = { ...args.snapshot, generatedAt }
    const value = {
      ...storedSnapshot, ownerAuthUserId: args.ownerAuthUserId, pathId: args.pathId,
      routeRevision: args.routeRevision, travelMode: args.travelMode,
      expiresAt: generatedAt + 5 * 60 * 1_000,
    }
    if (existing) {
      await ctx.db.replace(existing._id, value)
      await ctx.scheduler.runAt(value.expiresAt, internal.routes.deleteExpiredSnapshot, { snapshotID: existing._id })
      return storedSnapshot
    }
    const snapshotID = await ctx.db.insert('routeSnapshots', value)
    await ctx.scheduler.runAt(value.expiresAt, internal.routes.deleteExpiredSnapshot, { snapshotID })
    return storedSnapshot
  },
})

export const deleteExpiredSnapshot = internalMutation({
  args: { snapshotID: v.id('routeSnapshots') },
  handler: async (ctx, { snapshotID }) => {
    const route = await ctx.db.get(snapshotID)
    if (route && route.expiresAt <= Date.now()) await ctx.db.delete(snapshotID)
  },
})

/** Cleanup for snapshots created before scheduled physical deletion existed. */
export const purgeExpiredRouteSnapshots = internalMutation({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const page = await ctx.db.query('routeSnapshots').paginate(paginationOpts)
    let purged = 0
    for (const route of page.page) {
      if (route.expiresAt > Date.now()) continue
      await ctx.db.delete(route._id)
      purged += 1
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.routes.purgeExpiredRouteSnapshots, {
        paginationOpts: { numItems: 100, cursor: page.continueCursor },
      })
    }
    return { purged, isDone: page.isDone }
  },
})

export const latestSnapshotForOwner = internalQuery({
  args: { ownerAuthUserId: v.string(), pathId: v.id('paths'), travelMode, now: v.number() },
  handler: async (ctx, args) => {
    const path = await ctx.db.get(args.pathId)
    if (!path || path.ownerAuthUserId !== args.ownerAuthUserId) throw new ConvexError('Itinerary not found.')
    const result = await ctx.db.query('routeSnapshots')
      .withIndex('by_ownerAuthUserId_and_pathId_and_travelMode', (q) => q
        .eq('ownerAuthUserId', args.ownerAuthUserId).eq('pathId', args.pathId).eq('travelMode', args.travelMode))
      .unique()
    if (!result || !isCurrentRouteRevision(path.routeRevision ?? 0, result.routeRevision)) return null
    const privateStops = await ctx.db.query('privateRouteStops')
      .withIndex('by_pathId_and_orderIndex', (q) => q.eq('pathId', args.pathId)).take(26)
    const stopCount = privateStops.length || (await ctx.db.query('pathStops')
      .withIndex('by_pathId_and_orderIndex', (q) => q.eq('pathId', args.pathId)).take(26)).length
    return isUsableCachedRouteSnapshot(result, stopCount - 1, args.now)
      ? { distanceMeters: result.distanceMeters, duration: result.duration,
          encodedPolyline: result.encodedPolyline, legs: result.legs, generatedAt: result.generatedAt }
      : null
  },
})

/** Server-only Google Routes adapter. */
export const compute = internalAction({
  args: { stops: v.array(routeWaypoint), travelMode },
  handler: async (_ctx, args) => {
    if (args.stops.length < 2) throw new ConvexError('Choose at least two stops to calculate a route.')
    if (args.stops.length > 25) throw new ConvexError('An itinerary can route up to 25 stops at once.')
    const apiKey = process.env.GOOGLE_ROUTES_API_KEY
    if (!apiKey) throw providerFailure('Routing is not configured.')
    const toWaypoint = (point: { placeId: string } | { latitude: number; longitude: number }) =>
      'placeId' in point ? { placeId: point.placeId }
        : { location: { latLng: { latitude: point.latitude, longitude: point.longitude } } }
    const response = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'content-type': 'application/json', 'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.legs.distanceMeters,routes.legs.duration',
      },
      body: JSON.stringify({
        origin: toWaypoint(args.stops[0]),
        destination: toWaypoint(args.stops[args.stops.length - 1]),
        intermediates: args.stops.slice(1, -1).map(toWaypoint),
        travelMode: args.travelMode, computeAlternativeRoutes: false, polylineQuality: 'OVERVIEW',
      }),
    })
    if (!response.ok) throw providerFailure('Routing is temporarily unavailable.')
    const body: unknown = await response.json().catch(() => null)
    const route = parseGoogleRouteResponse(body, args.stops.length - 1)
    if (!route) throw new ConvexError('Routing returned an incomplete route.')
    return {
      ...route, generatedAt: Date.now(),
    }
  },
})
