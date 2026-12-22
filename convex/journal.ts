import { ConvexError, v } from 'convex/values'
import { paginationOptsValidator } from 'convex/server'
import { internal } from './_generated/api'
import { internalMutation, internalQuery } from './_generated/server'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { accountMayAcceptWork } from './accountDeletion'

const kind = v.union(v.literal('journey'), v.literal('moment'))
export const MAX_JOURNAL_DELETIONS = 50
const PURGE_BATCH = 100

export async function isTombstoned(
  ctx: QueryCtx | MutationCtx, ownerAuthUserId: string, itemKind: 'journey' | 'moment', localId: string,
) {
  return Boolean(await ctx.db.query('journalTombstones')
    .withIndex('by_ownerAuthUserId_and_kind_and_localId', q => q
      .eq('ownerAuthUserId', ownerAuthUserId).eq('kind', itemKind).eq('localId', localId))
    .first())
}

/**
 * Delete backed-up Journeys and Moments. The marker is written even when the
 * row never arrived, because its upload may still be queued on a phone.
 */
export const deleteForOwner = internalMutation({
  args: {
    ownerAuthUserId: v.string(),
    deletions: v.array(v.object({ kind, id: v.string(), journeyID: v.string() })),
  },
  handler: async (ctx, { ownerAuthUserId, deletions }) => {
    if (!await accountMayAcceptWork(ctx, ownerAuthUserId)) throw new ConvexError('This account is no longer available.')
    if (deletions.length === 0 || deletions.length > MAX_JOURNAL_DELETIONS) throw new ConvexError('Send between 1 and 50 deletions.')
    for (const item of deletions) {
      if (!item.id.trim() || item.id.length > 64 || !item.journeyID.trim() || item.journeyID.length > 64) {
        throw new ConvexError('Invalid deletion.')
      }
      if (!await isTombstoned(ctx, ownerAuthUserId, item.kind, item.id)) {
        await ctx.db.insert('journalTombstones', {
          ownerAuthUserId, kind: item.kind, localId: item.id, localJourneyId: item.journeyID, deletedAt: Date.now(),
        })
      }
      if (item.kind === 'moment') {
        const row = await ctx.db.query('syncedMoments')
          .withIndex('by_ownerAuthUserId_and_localMomentId', q => q
            .eq('ownerAuthUserId', ownerAuthUserId).eq('localMomentId', item.id)).unique()
        if (row) await ctx.db.delete(row._id)
        continue
      }
      const row = await ctx.db.query('syncedJourneys')
        .withIndex('by_ownerAuthUserId_and_localJourneyId', q => q
          .eq('ownerAuthUserId', ownerAuthUserId).eq('localJourneyId', item.id)).unique()
      if (row) await ctx.db.delete(row._id)
      await ctx.scheduler.runAfter(0, internal.journal.purgeJourney, { ownerAuthUserId, localJourneyId: item.id })
    }
    return { deleted: deletions.length }
  },
})

/** Remove a deleted Journey's Moments and stop its public Ask links, in batches. */
export const purgeJourney = internalMutation({
  args: { ownerAuthUserId: v.string(), localJourneyId: v.string() },
  handler: async (ctx, { ownerAuthUserId, localJourneyId }) => {
    const moments = await ctx.db.query('syncedMoments')
      .withIndex('by_ownerAuthUserId_and_localJourneyId', q => q
        .eq('ownerAuthUserId', ownerAuthUserId).eq('localJourneyId', localJourneyId)).take(PURGE_BATCH)
    for (const moment of moments) await ctx.db.delete(moment._id)
    if (moments.length === PURGE_BATCH) {
      await ctx.scheduler.runAfter(0, internal.journal.purgeJourney, { ownerAuthUserId, localJourneyId })
      return null
    }
    // Replies already received stay in the owner's inbox with the question and
    // destination they answer. The Journey's own title and dates are removed.
    const journey = await ctx.db.query('journeys')
      .withIndex('by_ownerAuthUserId_and_localID', q => q
        .eq('ownerAuthUserId', ownerAuthUserId).eq('localID', localJourneyId)).unique()
    if (!journey) return null
    const asks = await ctx.db.query('askRequests')
      .withIndex('by_journeyId_and_createdAt', q => q.eq('journeyId', journey._id)).take(500)
    for (const ask of asks) {
      await ctx.db.patch(ask._id, {
        journeyTitle: undefined,
        ...(ask.status === 'open' ? { status: 'closed' as const, closedAt: Date.now(), inboxVersion: (ask.inboxVersion ?? 0) + 1 } : {}),
      })
    }
    await ctx.db.patch(journey._id, { title: '', destination: '', startsAt: undefined, endsAt: undefined, openAskRequestCount: 0, updatedAt: Date.now() })
    return null
  },
})

/** Owner-scoped pages for rebuilding a journal on another phone. */
export const journeysPage = internalQuery({
  args: { ownerAuthUserId: v.string(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { ownerAuthUserId, paginationOpts }) => {
    const page = await ctx.db.query('syncedJourneys')
      .withIndex('by_ownerAuthUserId_and_localJourneyId', q => q.eq('ownerAuthUserId', ownerAuthUserId))
      .paginate(paginationOpts)
    return {
      items: page.page.map(row => ({
        id: row.localJourneyId, title: row.title, destinationText: row.destinationText,
        summaryText: row.summaryText, createdAt: row.createdAt, updatedAt: row.updatedAt,
      })),
      cursor: page.isDone ? null : page.continueCursor,
    }
  },
})

export const momentsPage = internalQuery({
  args: { ownerAuthUserId: v.string(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { ownerAuthUserId, paginationOpts }) => {
    const page = await ctx.db.query('syncedMoments')
      .withIndex('by_ownerAuthUserId_and_localMomentId', q => q.eq('ownerAuthUserId', ownerAuthUserId))
      .paginate(paginationOpts)
    const items = []
    for (const row of page.page) {
      // A large Journey's Moments are removed in batches after its deletion.
      if (await isTombstoned(ctx, ownerAuthUserId, 'journey', row.localJourneyId)) continue
      items.push({
        id: row.localMomentId, journeyId: row.localJourneyId, capturedAt: row.capturedAt, note: row.note,
        latitude: row.latitude, longitude: row.longitude, placeName: row.placeName, locality: row.locality,
        country: row.country, placeSource: row.placeSource, placeProviderID: row.placeProviderID,
        formattedAddress: row.formattedAddress, placePrimaryType: row.placePrimaryType,
        assetKinds: row.assetKinds, capturedTimeZone: row.capturedTimeZone,
      })
    }
    return { items, cursor: page.isDone ? null : page.continueCursor }
  },
})
