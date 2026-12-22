import { v } from 'convex/values'
import type { Id } from './_generated/dataModel'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { internalMutation } from './_generated/server'
import { internal } from './_generated/api'
import { authComponent } from './betterAuth/auth'

/** Recheck the real Better Auth component in the committing transaction. */
export async function accountDeletionRequested(ctx: MutationCtx | QueryCtx, ownerAuthUserId: string) {
  const job = await ctx.db.query('accountDeletionJobs')
    .withIndex('by_ownerAuthUserId', q => q.eq('ownerAuthUserId', ownerAuthUserId)).first()
  return Boolean(job)
}

export async function accountMayAcceptWork(ctx: MutationCtx | QueryCtx, ownerAuthUserId: string) {
  return !await accountDeletionRequested(ctx, ownerAuthUserId) && Boolean(await authComponent.getAnyUserById(ctx, ownerAuthUserId))
}

// Dependents precede their parents so ownership remains verifiable throughout
// the purge. Each scheduled mutation removes one bounded batch.
const phases = [
  'moderationActions', 'reports', 'itineraryVersions',
  'recommendations', 'pathStops', 'privateRouteStops', 'routeSnapshots',
  'askRequests', 'paths', 'publicItineraryListings', 'journeys',
  'syncedMoments', 'syncedJourneys', 'syncedOutboxJobs', 'aiUsageEvents',
  // Append new phases: active deletion jobs persist the numeric phase index.
  'profileHandleAliases', 'profiles', 'nativeAuthGrants', 'reelImports', 'recommendationSubmissions',
  'appleRevocationCredentials', 'blockedAskContributors',
  'privatePlaceMemberships', 'privatePlaceLists', 'savedPlaces', 'privatePlaceReceipts', 'privatePlaceVersions',
  'journalTombstones',
] as const

type Phase = typeof phases[number]
// Bump when phases or their cursors change meaning, so a job started by an
// older deployment restarts cleanly instead of reusing an unrelated cursor.
const PURGE_PLAN = 2
const BATCH = 50
const CHILD_BATCH = 100
// Published versions carry every stop's text, so a page of them can be large.
const VERSION_BATCH = 20

type PurgeResult = { cursor?: string; done: boolean }

/** Page through the owner's parents and empty each before moving past it. */
async function purgeByParent<Parent extends { _id: unknown }>(
  page: { page: Parent[]; isDone: boolean; continueCursor: string }, cursor: string | undefined,
  purgeChildren: (parent: Parent) => Promise<number>, childBatch = CHILD_BATCH,
): Promise<PurgeResult> {
  for (const parent of page.page) {
    // Too many children for one transaction: come back to the same page.
    if (await purgeChildren(parent) >= childBatch) return { cursor, done: false }
  }
  return page.isDone ? { done: true } : { cursor: page.continueCursor, done: false }
}

/**
 * Remove one bounded batch of a phase using only owner- or parent-prefixed
 * indexes, so the cost follows this account's data and not everyone's.
 */
async function purgePhase(ctx: MutationCtx, phase: Phase, owner: string, cursor: string | undefined): Promise<PurgeResult> {
  const parents = { numItems: 5, cursor: cursor ?? null }
  const removeAll = async (rows: Array<{ _id: Id<any> }>) => {
    for (const row of rows) await ctx.db.delete(row._id)
    return rows.length
  }
  const listings = (numItems = parents.numItems) => ctx.db.query('publicItineraryListings')
    .withIndex('by_ownerAuthUserId_and_localPathID', q => q.eq('ownerAuthUserId', owner)).paginate({ ...parents, numItems })
  const paths = () => ctx.db.query('paths')
    .withIndex('by_ownerAuthUserId_and_localPathID', q => q.eq('ownerAuthUserId', owner)).paginate(parents)

  switch (phase) {
    case 'moderationActions':
      return purgeByParent(await listings(), cursor, async listing => removeAll(await ctx.db.query('moderationActions')
        .withIndex('by_listingId_and_createdAt', q => q.eq('listingId', listing._id)).take(CHILD_BATCH)))
    case 'reports':
      return purgeByParent(await listings(), cursor, async listing => removeAll(await ctx.db.query('reports')
        .withIndex('by_listingId_and_createdAt', q => q.eq('listingId', listing._id)).take(CHILD_BATCH)))
    case 'itineraryVersions':
      return purgeByParent(await listings(1), cursor, async listing => removeAll(await ctx.db.query('itineraryVersions')
        .withIndex('by_listingId_and_versionNumber', q => q.eq('listingId', listing._id)).take(VERSION_BATCH)), VERSION_BATCH)
    case 'recommendations': {
      const page = await ctx.db.query('askRequests')
        .withIndex('by_ownerAuthUserId_and_createdAt', q => q.eq('ownerAuthUserId', owner)).paginate(parents)
      return purgeByParent(page, cursor, async ask => {
        const rows = await ctx.db.query('recommendations')
          .withIndex('by_askRequestId_and_submittedAt', q => q.eq('askRequestId', ask._id)).take(CHILD_BATCH)
        for (const row of rows) {
          await removeAll(await ctx.db.query('reports')
            .withIndex('by_recommendationId_and_status_and_reportFingerprint', q => q.eq('recommendationId', row._id)).collect())
          await removeAll(await ctx.db.query('moderationActions')
            .withIndex('by_recommendationId', q => q.eq('recommendationId', row._id)).collect())
          await ctx.db.delete(row._id)
        }
        return rows.length
      })
    }
    case 'pathStops':
      return purgeByParent(await paths(), cursor, async path => removeAll(await ctx.db.query('pathStops')
        .withIndex('by_pathId_and_orderIndex', q => q.eq('pathId', path._id)).take(CHILD_BATCH)))
    case 'privateRouteStops':
      return purgeByParent(await paths(), cursor, async path => removeAll(await ctx.db.query('privateRouteStops')
        .withIndex('by_pathId_and_orderIndex', q => q.eq('pathId', path._id)).take(CHILD_BATCH)))
    case 'recommendationSubmissions': {
      // Its parents are already gone by this phase; receipts are owner-indexed.
      const rows = await ctx.db.query('recommendationSubmissions')
        .withIndex('by_ownerAuthUserId', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
      return { done: await removeAll(rows) < BATCH }
    }
    case 'reelImports': {
      const rows = await ctx.db.query('reelImports')
        .withIndex('by_ownerAuthUserId_and_createdAt', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
      for (const row of rows) if (row.mediaStorageId) await ctx.storage.delete(row.mediaStorageId)
      return { done: await removeAll(rows) < BATCH }
    }
    default: {
      const rows = await ownedRows(ctx, phase, owner)
      return { done: await removeAll(rows) < BATCH }
    }
  }
}

type ChildPhase = 'moderationActions' | 'reports' | 'itineraryVersions' | 'recommendations' | 'pathStops' |
  'privateRouteStops' | 'recommendationSubmissions' | 'reelImports'

function ownedRows(ctx: MutationCtx, phase: Exclude<Phase, ChildPhase>, owner: string): Promise<Array<{ _id: Id<any> }>> {
  const db = ctx.db
  switch (phase) {
    case 'routeSnapshots': return db.query(phase).withIndex('by_ownerAuthUserId_and_pathId_and_travelMode', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'askRequests': return db.query(phase).withIndex('by_ownerAuthUserId_and_createdAt', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'paths': return db.query(phase).withIndex('by_ownerAuthUserId_and_localPathID', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'publicItineraryListings': return db.query(phase).withIndex('by_ownerAuthUserId_and_localPathID', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'journeys': return db.query(phase).withIndex('by_ownerAuthUserId_and_localID', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'syncedMoments': return db.query(phase).withIndex('by_ownerAuthUserId_and_localMomentId', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'syncedJourneys': return db.query(phase).withIndex('by_ownerAuthUserId_and_localJourneyId', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'syncedOutboxJobs': return db.query(phase).withIndex('by_ownerAuthUserId_and_jobId', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'aiUsageEvents': return db.query(phase).withIndex('by_ownerAuthUserId_and_createdAt', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'profileHandleAliases': return db.query(phase).withIndex('by_ownerAuthUserId', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'profiles': return db.query(phase).withIndex('by_ownerAuthUserId', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'nativeAuthGrants': return db.query(phase).withIndex('by_ownerAuthUserId', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'appleRevocationCredentials': return db.query(phase).withIndex('by_ownerAuthUserId', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'blockedAskContributors': return db.query(phase).withIndex('by_ownerAuthUserId_and_contributorKeyHash', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'privatePlaceMemberships': return db.query(phase).withIndex('by_owner_and_id', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'privatePlaceLists': return db.query(phase).withIndex('by_owner_and_id', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'savedPlaces': return db.query(phase).withIndex('by_owner_and_id', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'privatePlaceReceipts': return db.query(phase).withIndex('by_owner_and_operation', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'privatePlaceVersions': return db.query(phase).withIndex('by_ownerAuthUserId', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
    case 'journalTombstones': return db.query(phase).withIndex('by_ownerAuthUserId_and_kind_and_localId', q => q.eq('ownerAuthUserId', owner)).take(BATCH)
  }
}

export const prepare = internalMutation({
  args: { ownerAuthUserId: v.string() },
  handler: async (ctx, { ownerAuthUserId }) => {
    const existing = await ctx.db.query('accountDeletionJobs')
      .withIndex('by_ownerAuthUserId', (q) => q.eq('ownerAuthUserId', ownerAuthUserId)).first()
    if (existing) return
    const jobId = await ctx.db.insert('accountDeletionJobs', {
      ownerAuthUserId, state: 'pending', plan: PURGE_PLAN, phase: 0, createdAt: Date.now(),
    })
    // If auth deletion succeeds but the afterDelete callback is interrupted,
    // recover by checking whether Better Auth's user record still exists.
    await ctx.scheduler.runAfter(60_000, internal.accountDeletion.recover, { jobId })
  },
})

export const activate = internalMutation({
  args: { ownerAuthUserId: v.string() },
  handler: async (ctx, { ownerAuthUserId }) => {
    const job = await ctx.db.query('accountDeletionJobs')
      .withIndex('by_ownerAuthUserId', (q) => q.eq('ownerAuthUserId', ownerAuthUserId)).first()
    if (!job) {
      // Recovery may release a pending fence while a slow auth deletion is
      // still in flight. Its successful afterDelete must recreate the purge.
      // Never recreate it for an account that is actually still alive.
      if (await authComponent.getAnyUserById(ctx, ownerAuthUserId)) return
      const jobId = await ctx.db.insert('accountDeletionJobs', {
        ownerAuthUserId, state: 'active', plan: PURGE_PLAN, phase: 0, createdAt: Date.now(),
      })
      await ctx.scheduler.runAfter(0, internal.accountDeletion.purgeNext, { jobId })
      return
    }
    if (job.state === 'pending') await ctx.db.patch(job._id, { state: 'active' })
    await ctx.scheduler.runAfter(0, internal.accountDeletion.purgeNext, { jobId: job._id })
  },
})

export const recover = internalMutation({
  args: { jobId: v.id('accountDeletionJobs') },
  handler: async (ctx, { jobId }) => {
    const job = await ctx.db.get(jobId)
    if (!job || job.state !== 'pending') return
    const user = await authComponent.getAnyUserById(ctx, job.ownerAuthUserId)
    if (user) {
      // A failed auth deletion must never purge a live account. Release the
      // temporary write fence so the owner can continue and retry deletion.
      await ctx.db.delete(jobId)
      return
    }
    await ctx.db.patch(jobId, { state: 'active' })
    await ctx.scheduler.runAfter(0, internal.accountDeletion.purgeNext, { jobId })
  },
})

export const purgeNext = internalMutation({
  args: { jobId: v.id('accountDeletionJobs') },
  handler: async (ctx, { jobId }) => {
    const job = await ctx.db.get(jobId)
    if (!job || job.state !== 'active') return
    if (job.plan !== PURGE_PLAN) {
      await ctx.db.patch(jobId, { plan: PURGE_PLAN, phase: 0, cursor: undefined })
      await ctx.scheduler.runAfter(0, internal.accountDeletion.purgeNext, { jobId })
      return
    }
    const phase = phases[job.phase]
    if (!phase) {
      await ctx.db.delete(jobId)
      return
    }
    const result = await purgePhase(ctx, phase, job.ownerAuthUserId, job.cursor)
    await ctx.db.patch(jobId, result.done
      ? { phase: job.phase + 1, cursor: undefined }
      : { cursor: result.cursor })
    await ctx.scheduler.runAfter(0, internal.accountDeletion.purgeNext, { jobId })
  },
})
