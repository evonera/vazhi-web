import { action } from './_generated/server'
import { v } from 'convex/values'
import { authComponent } from './betterAuth/auth'
import { internal } from './_generated/api'
import { reportFailure } from './operations'
import type { RegisteredAction } from 'convex/server'
import type { Id } from './_generated/dataModel'

const travelMode = v.union(v.literal('DRIVE'), v.literal('WALK'), v.literal('BICYCLE'))
type TravelMode = 'DRIVE' | 'WALK' | 'BICYCLE'
type RouteResult = {
  distanceMeters: number
  duration: string
  encodedPolyline: string
  legs: Array<{ distanceMeters: number; duration: string }>
  generatedAt: number
}

/** Calculate a route from the authenticated owner's stored Path projection. */
export const forCurrentOwner: RegisteredAction<'public', { pathID: Id<'paths'>; travelMode: TravelMode }, Promise<RouteResult>> = action({
  args: { pathID: v.id('paths'), travelMode },
  handler: async (ctx, args): Promise<RouteResult> => {
    const ownerAuthUserId = String((await authComponent.getAuthUser(ctx))._id)
    const cached: RouteResult | null = await ctx.runQuery(internal.routes.latestSnapshotForOwner, {
      ownerAuthUserId,
      pathId: args.pathID,
      travelMode: args.travelMode,
      now: Date.now(),
    })
    if (cached) return cached

    const stored: { routeRevision: number; stops: Array<{ placeId: string } | { latitude: number; longitude: number }> } =
      await ctx.runQuery(internal.routes.storedStopsForOwner, { ownerAuthUserId, pathId: args.pathID })
    let result: RouteResult
    try {
      await ctx.runMutation(internal.routes.reserveOwnerRouteCalculation, { ownerAuthUserId })
      result = await ctx.runAction(internal.routes.compute, { stops: stored.stops, travelMode: args.travelMode })
    } catch (error) {
      await reportFailure(ctx, 'route_compute', error)
      throw error
    }
    const saved: RouteResult = await ctx.runMutation(internal.routes.saveSnapshotForOwner, {
      ownerAuthUserId,
      pathId: args.pathID,
      routeRevision: stored.routeRevision,
      travelMode: args.travelMode,
      snapshot: result,
    })
    return saved
  },
})
