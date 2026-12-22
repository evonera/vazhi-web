import { ConvexError, v } from 'convex/values'
import { RateLimiter, HOUR } from '@convex-dev/rate-limiter'
import { components, internal } from './_generated/api'
import { MutationCtx, internalAction, internalMutation, internalQuery } from './_generated/server'
import { reserveGoogleRequest } from './googleBudget'
import { MAX_REEL_VIDEO_BYTES } from '../src/lib/reelImportHTTP'
import { accountMayAcceptWork } from './accountDeletion'
import { authComponent } from './betterAuth/auth'

/** Without a worker every import fails after its upload, so do not offer one. */
export function reelImportCapabilities() {
  const reelUploads = Boolean(process.env.MODAL_REEL_IMPORT_URL && process.env.MODAL_REEL_IMPORT_TOKEN &&
    process.env.MODAL_IMPORT_CALLBACK_SECRET && process.env.CONVEX_SITE_URL?.startsWith('https://'))
  return { reelUploads, reelLinks: reelUploads && process.env.REEL_URL_IMPORT_ENABLED === 'true' }
}

async function requireLiveOwner(ctx: MutationCtx, ownerAuthUserId: string) {
  if (!await accountMayAcceptWork(ctx, ownerAuthUserId)) {
    throw new ConvexError('This account is being deleted or is no longer available.')
  }
}

const importLimiter = new RateLimiter(components.rateLimiter, {
  ownerReelImport: { kind: 'token bucket', rate: 5, period: 24 * HOUR, capacity: 5 },
  ownerReelUploadAttempt: { kind: 'token bucket', rate: 10, period: 24 * HOUR, capacity: 10 },
})
const MAX_UPLOAD_ATTEMPTS_PER_IMPORT = 2

function canonicalInstagramURL(raw: string) {
  let url: URL
  try { url = new URL(raw) } catch { throw new ConvexError('Paste a valid Instagram reel link.') }
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  if (!['instagram.com', 'm.instagram.com'].includes(host) || url.protocol !== 'https:' || url.username || url.password) {
    throw new ConvexError('Only public Instagram links are supported.')
  }
  const match = url.pathname.match(/^\/(?:reel|reels|p)\/([A-Za-z0-9_-]{5,32})\/?$/)
  if (!match) throw new ConvexError('Paste a public Instagram reel link.')
  return `https://www.instagram.com/reel/${match[1]}/`
}

function validIdempotencyKey(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

async function applyOwnerLimit(ctx: MutationCtx, ownerAuthUserId: string) {
  const { ok } = await importLimiter.limit(ctx, 'ownerReelImport', { key: ownerAuthUserId, throws: false })
  if (!ok) throw new ConvexError('You have reached the reel import limit. Try again tomorrow.')
}

async function applyUploadAttemptLimit(ctx: MutationCtx, ownerAuthUserId: string) {
  const { ok } = await importLimiter.limit(ctx, 'ownerReelUploadAttempt', { key: ownerAuthUserId, throws: false })
  if (!ok) throw new ConvexError('You have reached the video upload limit. Try again tomorrow.')
}

export const createLinkForOwner = internalMutation({
  args: { ownerAuthUserId: v.string(), idempotencyKey: v.string(), sourceURL: v.string() },
  handler: async (ctx, args) => {
    await requireLiveOwner(ctx, args.ownerAuthUserId)
    if (!validIdempotencyKey(args.idempotencyKey)) throw new ConvexError('Invalid import request.')
    const sourceURL = canonicalInstagramURL(args.sourceURL)
    const existing = await ctx.db.query('reelImports')
      .withIndex('by_ownerAuthUserId_and_idempotencyKey', (q) => q.eq('ownerAuthUserId', args.ownerAuthUserId).eq('idempotencyKey', args.idempotencyKey))
      .unique()
    if (existing) return { id: existing._id, status: existing.status, created: false }
    await applyOwnerLimit(ctx, args.ownerAuthUserId)
    const now = Date.now()
    const id = await ctx.db.insert('reelImports', {
      ownerAuthUserId: args.ownerAuthUserId,
      idempotencyKey: args.idempotencyKey,
      sourceURL,
      status: 'queued',
      dispatchAttempt: 0,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.scheduler.runAfter(0, internal.imports.dispatch, { importId: id })
    return { id, status: 'queued' as const, created: true }
  },
})

// Commit only an already stored, validated video. This transaction checks
// ownership, retry and daily limits before attaching media and dispatching.
// Rejected HTTP bodies never consume a retry or a rate-limit token.
export const commitVideoUploadForOwner = internalMutation({
  args: {
    ownerAuthUserId: v.string(),
    idempotencyKey: v.optional(v.string()),
    sourceURL: v.optional(v.string()),
    importId: v.optional(v.id('reelImports')),
    storageId: v.id('_storage'),
    contentType: v.string(),
  },
  handler: async (ctx, args) => {
    await requireLiveOwner(ctx, args.ownerAuthUserId)
    if (Boolean(args.importId) === Boolean(args.idempotencyKey)) throw new ConvexError('Invalid upload request.')
    if (args.idempotencyKey && !validIdempotencyKey(args.idempotencyKey)) throw new ConvexError('Invalid import request.')
    const sourceURL = args.sourceURL ? canonicalInstagramURL(args.sourceURL) : undefined
    const metadata = await ctx.db.system.get('_storage', args.storageId)
    const allowedTypes = new Set(['video/mp4', 'video/quicktime', 'video/x-m4v'])
    if (!metadata || metadata.size === 0 || metadata.size > MAX_REEL_VIDEO_BYTES ||
        !allowedTypes.has(args.contentType) ||
        (metadata.contentType && metadata.contentType !== args.contentType)) {
      throw new ConvexError('Choose a video under 20 MB in MP4 or QuickTime format.')
    }
    const existing = args.importId
      ? await ctx.db.get(args.importId)
      : await ctx.db.query('reelImports')
        .withIndex('by_ownerAuthUserId_and_idempotencyKey', (q) => q.eq('ownerAuthUserId', args.ownerAuthUserId).eq('idempotencyKey', args.idempotencyKey!))
        .unique()
    if (existing) {
      if (existing.ownerAuthUserId !== args.ownerAuthUserId) return null
      if (!['needs_media', 'awaiting_upload', 'failed'].includes(existing.status)) {
        return { id: existing._id, status: existing.status, accepted: false, created: false }
      }
      if ((existing.uploadAttemptCount ?? 0) >= MAX_UPLOAD_ATTEMPTS_PER_IMPORT) {
        throw new ConvexError('Start a new import to retry this video upload.')
      }
      await applyUploadAttemptLimit(ctx, args.ownerAuthUserId)
      if (existing.mediaStorageId && existing.mediaStorageId !== args.storageId) {
        await ctx.storage.delete(existing.mediaStorageId)
      }
      await ctx.db.patch(existing._id, {
        status: 'queued', failureCode: undefined, mediaStorageId: args.storageId,
        dispatchAttempt: (existing.dispatchAttempt ?? 0) + 1,
        uploadAttemptCount: (existing.uploadAttemptCount ?? 0) + 1,
        updatedAt: Date.now(),
      })
      await ctx.scheduler.runAfter(0, internal.imports.dispatch, { importId: existing._id })
      return { id: existing._id, status: 'queued' as const, accepted: true, created: false }
    }
    if (args.importId || !args.idempotencyKey) return null
    await applyOwnerLimit(ctx, args.ownerAuthUserId)
    await applyUploadAttemptLimit(ctx, args.ownerAuthUserId)
    const now = Date.now()
    const id = await ctx.db.insert('reelImports', {
      ownerAuthUserId: args.ownerAuthUserId,
      idempotencyKey: args.idempotencyKey,
      sourceURL,
      mediaStorageId: args.storageId,
      status: 'queued',
      dispatchAttempt: 1,
      uploadAttemptCount: 1,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.scheduler.runAfter(0, internal.imports.dispatch, { importId: id })
    return { id, status: 'queued' as const, accepted: true, created: true }
  },
})

export const dispatchPayload = internalQuery({
  args: { importId: v.id('reelImports') },
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.importId)
    if (!record || record.status !== 'queued') return null
    // The HTTP owner check may have happened before deletion started. Avoid
    // handing fresh media to a worker while the bounded purge catches up.
    const deletion = await ctx.db.query('accountDeletionJobs')
      .withIndex('by_ownerAuthUserId', q => q.eq('ownerAuthUserId', record.ownerAuthUserId)).first()
    if (deletion || !await authComponent.getAnyUserById(ctx, record.ownerAuthUserId)) return null
    const mediaURL = record.mediaStorageId ? await ctx.storage.getUrl(record.mediaStorageId) : null
    // An uploaded video supersedes the original link for worker input. Keep
    // sourceURL on the record for the owner's import history, but never send
    // both inputs: the worker intentionally rejects ambiguous media sources.
    return { id: String(record._id), attempt: record.dispatchAttempt ?? 0, sourceURL: record.mediaStorageId ? null : record.sourceURL ?? null, mediaURL, callbackURL: `${process.env.CONVEX_SITE_URL}/api/internal/imports/callback` }
  },
})

export const markDispatched = internalMutation({
  args: { importId: v.id('reelImports'), attempt: v.number() },
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.importId)
    if (!record || record.status !== 'queued' || (record.dispatchAttempt ?? 0) !== args.attempt) return null
    if (!await accountMayAcceptWork(ctx, record.ownerAuthUserId)) return null
    await ctx.db.patch(record._id, { status: 'processing', updatedAt: Date.now() })
    return null
  },
})

export const markDispatchFailed = internalMutation({
  args: { importId: v.id('reelImports'), attempt: v.number(), failureCode: v.string() },
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.importId)
    if (!record || record.status !== 'queued' || (record.dispatchAttempt ?? 0) !== args.attempt) return null
    if (record.mediaStorageId) await ctx.storage.delete(record.mediaStorageId)
    await ctx.db.patch(record._id, {
      status: record.sourceURL && !record.mediaStorageId ? 'needs_media' : 'failed',
      failureCode: args.failureCode,
      mediaStorageId: undefined,
      updatedAt: Date.now(),
    })
    return null
  },
})

export const dispatch = internalAction({
  args: { importId: v.id('reelImports') },
  handler: async (ctx, args) => {
    const payload = await ctx.runQuery(internal.imports.dispatchPayload, { importId: args.importId })
    if (!payload) return null
    const endpoint = process.env.MODAL_REEL_IMPORT_URL
    const token = process.env.MODAL_REEL_IMPORT_TOKEN
    if (payload.sourceURL && !payload.mediaURL && process.env.REEL_URL_IMPORT_ENABLED !== 'true') {
      await ctx.runMutation(internal.imports.markDispatchFailed, { importId: args.importId, attempt: payload.attempt, failureCode: 'url_import_not_enabled' })
      return null
    }
    if (!endpoint || !token || !payload.callbackURL.startsWith('https://')) {
      await ctx.runMutation(internal.imports.markDispatchFailed, { importId: args.importId, attempt: payload.attempt, failureCode: 'worker_unavailable' })
      return null
    }
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ importId: payload.id, attempt: payload.attempt, sourceURL: payload.sourceURL, mediaURL: payload.mediaURL }),
        signal: AbortSignal.timeout(15_000),
      })
      if (!response.ok) throw new Error(`Modal returned ${response.status}`)
      await response.json()
      await ctx.runMutation(internal.imports.markDispatched, {
        importId: args.importId,
        attempt: payload.attempt,
      })
    } catch {
      await ctx.runMutation(internal.imports.markDispatchFailed, { importId: args.importId, attempt: payload.attempt, failureCode: 'worker_unavailable' })
    }
    return null
  },
})

export const acceptCallback = internalMutation({
  args: {
    importId: v.id('reelImports'),
    attempt: v.number(),
    status: v.union(v.literal('processing'), v.literal('needs_media'), v.literal('failed'), v.literal('completed')),
    failureCode: v.optional(v.string()),
    mediaSignals: v.optional(v.object({
      audioTrackDetected: v.boolean(),
      audioHasEnergy: v.boolean(),
      audioTranscriptDetected: v.boolean(),
      framesAnalyzed: v.number(),
      visibleTextDetected: v.boolean(),
    })),
    warningCodes: v.optional(v.array(v.string())),
    candidates: v.optional(v.array(v.object({
      name: v.string(), evidence: v.string(),
      evidenceType: v.union(v.literal('audio'), v.literal('speech'), v.literal('screen_text'), v.literal('visual_landmark')),
      startSeconds: v.optional(v.number()), endSeconds: v.optional(v.number()),
    }))),
  },
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.importId)
    if (!record || !['queued', 'processing'].includes(record.status) || (record.dispatchAttempt ?? 0) !== args.attempt) return false
    if (!await accountMayAcceptWork(ctx, record.ownerAuthUserId)) return false
    const now = Date.now()
    if (args.status === 'processing') {
      await ctx.db.patch(record._id, { status: 'processing', updatedAt: now })
      return true
    }
    if (args.status === 'needs_media' || args.status === 'failed') {
      await ctx.db.patch(record._id, {
        status: args.status,
        failureCode: args.failureCode?.slice(0, 80) ?? 'processing_failed',
        mediaStorageId: undefined,
        updatedAt: now,
      })
      if (record.mediaStorageId) await ctx.storage.delete(record.mediaStorageId)
      return true
    }
    const candidates = args.candidates ?? []
    if (candidates.length > 12 || candidates.some((item) => !item.name.trim() || item.name.length > 120 ||
      !item.evidence.trim() || item.evidence.length > 500 ||
      (item.startSeconds !== undefined && (!Number.isFinite(item.startSeconds) || item.startSeconds < 0 || item.startSeconds > 90)) ||
      (item.endSeconds !== undefined && (!Number.isFinite(item.endSeconds) || item.endSeconds < 0 || item.endSeconds > 90)))) {
      await ctx.db.patch(record._id, {
        status: 'failed', failureCode: 'invalid_worker_result', mediaStorageId: undefined, updatedAt: now,
      })
      if (record.mediaStorageId) await ctx.storage.delete(record.mediaStorageId)
      return true
    }
    await ctx.db.patch(record._id, {
      status: 'resolving_places',
      mediaSignals: args.mediaSignals,
      warningCodes: args.warningCodes,
      candidates: candidates.map((item) => ({ ...item, name: item.name.trim(), evidence: item.evidence.trim(), placeIDs: [] })),
      mediaStorageId: undefined,
      updatedAt: now,
    })
    if (record.mediaStorageId) await ctx.storage.delete(record.mediaStorageId)
    await ctx.scheduler.runAfter(0, internal.imports.resolvePlaces, { importId: record._id })
    return true
  },
})

export const candidatesForResolution = internalQuery({
  args: { importId: v.id('reelImports') },
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.importId)
    if (!record || record.status !== 'resolving_places') return null
    const deletion = await ctx.db.query('accountDeletionJobs')
      .withIndex('by_ownerAuthUserId', q => q.eq('ownerAuthUserId', record.ownerAuthUserId)).first()
    if (deletion || !await authComponent.getAnyUserById(ctx, record.ownerAuthUserId)) return null
    return { candidates: record.candidates ?? [] }
  },
})

export const savePlaceIDs = internalMutation({
  args: { importId: v.id('reelImports'), placeIDs: v.array(v.array(v.string())) },
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.importId)
    if (!record || record.status !== 'resolving_places') return null
    if (!await accountMayAcceptWork(ctx, record.ownerAuthUserId)) return null
    const candidates = record.candidates ?? []
    if (args.placeIDs.length !== candidates.length) throw new ConvexError('Place results did not match the import.')
    await ctx.db.patch(record._id, {
      candidates: candidates.map((item, index) => ({ ...item, placeIDs: [...new Set(args.placeIDs[index])].slice(0, 3) })),
      status: 'ready',
      updatedAt: Date.now(),
    })
    return null
  },
})

/** Returns how many of these searches the shared daily Google budget allows. */
export const reservePlaceSearches = internalMutation({
  args: { count: v.number() },
  handler: async (ctx, { count }) => {
    for (let granted = 0; granted < count; granted += 1) {
      try { await reserveGoogleRequest(ctx, 'places') } catch { return granted }
    }
    return count
  },
})

export const resolvePlaces = internalAction({
  args: { importId: v.id('reelImports') },
  handler: async (ctx, args) => {
    const result = await ctx.runQuery(internal.imports.candidatesForResolution, { importId: args.importId })
    if (!result) return null
    const allowed: number = await ctx.runMutation(internal.imports.reservePlaceSearches, { count: result.candidates.length })
    const placeIDs = await Promise.all(result.candidates.map(async (item, index) => {
      if (index >= allowed) return []
      try {
        const places: Array<{ providerPlaceID: string }> = await ctx.runAction(internal.places.search, { query: item.name, destination: '' })
        return places.slice(0, 3).map((place) => place.providerPlaceID)
      } catch { return [] }
    }))
    await ctx.runMutation(internal.imports.savePlaceIDs, { importId: args.importId, placeIDs })
    return null
  },
})

export const getForOwner = internalQuery({
  args: { ownerAuthUserId: v.string(), importId: v.id('reelImports') },
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.importId)
    if (!record || record.ownerAuthUserId !== args.ownerAuthUserId) return null
    return {
      id: record._id,
      status: record.status,
      sourceURL: record.sourceURL ?? null,
      failureCode: record.failureCode ?? null,
      mediaSignals: record.mediaSignals ?? null,
      warningCodes: record.warningCodes ?? [],
      candidates: record.candidates ?? [],
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
  },
})

export const listForOwner = internalQuery({
  args: { ownerAuthUserId: v.string() },
  handler: async (ctx, args) => {
    const records = await ctx.db.query('reelImports')
      .withIndex('by_ownerAuthUserId_and_createdAt', (q) => q.eq('ownerAuthUserId', args.ownerAuthUserId))
      .order('desc')
      .take(50)
    return records.map((record) => ({
      id: record._id,
      status: record.status,
      sourceURL: record.sourceURL ?? null,
      failureCode: record.failureCode ?? null,
      mediaSignals: record.mediaSignals ?? null,
      warningCodes: record.warningCodes ?? [],
      candidates: record.candidates ?? [],
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }))
  },
})

export const deleteForOwner = internalMutation({
  args: { ownerAuthUserId: v.string(), importId: v.id('reelImports') },
  handler: async (ctx, args) => {
    const record = await ctx.db.get(args.importId)
    if (!record || record.ownerAuthUserId !== args.ownerAuthUserId) return false
    if (record.mediaStorageId) await ctx.storage.delete(record.mediaStorageId)
    await ctx.db.delete(record._id)
    return true
  },
})

export const pruneStale = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now()
    const staleStates: Array<{ status: 'awaiting_upload' | 'queued' | 'processing' | 'resolving_places'; cutoff: number }> = [
      { status: 'awaiting_upload', cutoff: now - 24 * HOUR },
      { status: 'queued', cutoff: now - 2 * HOUR },
      { status: 'processing', cutoff: now - 2 * HOUR },
      { status: 'resolving_places', cutoff: now - 2 * HOUR },
    ]
    let cleaned = 0
    for (const stale of staleStates) {
      const rows = await ctx.db.query('reelImports')
        .withIndex('by_status_and_updatedAt', (q) => q.eq('status', stale.status).lt('updatedAt', stale.cutoff))
        .take(100)
      for (const record of rows) {
        if (record.mediaStorageId) await ctx.storage.delete(record.mediaStorageId)
        await ctx.db.patch(record._id, { status: 'failed', failureCode: 'processing_timeout', mediaStorageId: undefined, updatedAt: now })
        cleaned += 1
      }
    }
    return { cleaned }
  },
})
