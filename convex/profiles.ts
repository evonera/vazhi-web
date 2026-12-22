import { ConvexError, v } from 'convex/values'
import { internalMutation, internalQuery } from './_generated/server'
import { accountMayAcceptWork } from './accountDeletion'
import { requireAcceptableContent } from './contentFilter'

const reservedHandles = new Set([
  'about', 'admin', 'api', 'ask', 'contact', 'download', 'help', 'inbox',
  'privacy', 'report', 'requests', 'settings', 'sign-in', 'studio', 'support',
  'terms', 'vazhi',
])

function normalizedHandle(handle: string | undefined) {
  if (handle === undefined || handle.trim() === '') return undefined
  const value = handle.trim().toLowerCase()
  if (!/^[a-z0-9_]{3,24}$/.test(value) || reservedHandles.has(value)) {
    throw new ConvexError('Choose a handle with 3–24 lowercase letters, numbers, or underscores.')
  }
  return value
}

const editable = {
  handle: v.optional(v.string()),
  displayName: v.optional(v.string()),
  bio: v.optional(v.string()),
  isPublic: v.boolean(),
}

/** HTTP actions authenticate the session themselves and delegate only this
 * opaque owner ID; callers can never select an arbitrary profile. */
export const getForOwner = internalQuery({
  args: { ownerAuthUserId: v.string() },
  handler: async (ctx, args) => ctx.db.query('profiles').withIndex('by_ownerAuthUserId', (q) => q
    .eq('ownerAuthUserId', args.ownerAuthUserId)).unique(),
})

export const saveForOwner = internalMutation({
  args: { ownerAuthUserId: v.string(), ...editable },
  handler: async (ctx, args) => {
    if (!await accountMayAcceptWork(ctx, args.ownerAuthUserId)) throw new ConvexError('This account is no longer available.')
    if (args.displayName && args.displayName.trim().length > 40) throw new ConvexError('Display name is too long.')
    if (args.bio && args.bio.trim().length > 160) throw new ConvexError('Bio is too long.')
    const handle = normalizedHandle(args.handle)
    requireAcceptableContent(handle?.replaceAll('_', ' '), args.displayName, args.bio)
    const current = await ctx.db.query('profiles').withIndex('by_ownerAuthUserId', (q) => q
      .eq('ownerAuthUserId', args.ownerAuthUserId)).unique()
    if (handle && handle !== current?.handle) {
      const claimed = await ctx.db.query('profiles').withIndex('by_handle', (q) => q.eq('handle', handle)).unique()
      const aliased = await ctx.db.query('profileHandleAliases').withIndex('by_handle', (q) => q.eq('handle', handle)).unique()
      if ((claimed && claimed.ownerAuthUserId !== args.ownerAuthUserId) || (aliased && aliased.ownerAuthUserId !== args.ownerAuthUserId)) throw new ConvexError('That handle is unavailable.')
    }
    const profile = { ownerAuthUserId: args.ownerAuthUserId, handle, displayName: args.displayName?.trim() || undefined, bio: args.bio?.trim() || undefined, isPublic: args.isPublic, updatedAt: Date.now() }
    if (current) {
      if (current.handle && current.handle !== handle) {
        const alias = await ctx.db.query('profileHandleAliases').withIndex('by_handle', (q) => q.eq('handle', current.handle!)).unique()
        if (!alias) await ctx.db.insert('profileHandleAliases', { ownerAuthUserId: args.ownerAuthUserId, handle: current.handle, createdAt: Date.now() })
      }
      await ctx.db.patch(current._id, profile)
      return current._id
    }
    return ctx.db.insert('profiles', profile)
  },
})

