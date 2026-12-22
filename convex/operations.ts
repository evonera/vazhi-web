import { ConvexError, v } from 'convex/values'
import type { ActionCtx } from './_generated/server'
import { internal } from './_generated/api'
import { internalAction, internalMutation, internalQuery } from './_generated/server'
import { deliverAuthEmail } from './betterAuth/configuration'

const HOUR_MS = 3_600_000

/** Only messages we wrote for people are ever returned to a client. */
export function expectedMessage(error: unknown): string | null {
  if (!(error instanceof ConvexError)) return null
  return typeof error.data === 'string' ? error.data : providerMessage(error)
}

/** A service we depend on failed. People see `message`; operators are alerted. */
export function providerFailure(message: string) {
  return new ConvexError({ kind: 'provider_failure', message })
}

function providerMessage(error: ConvexError<any>): string | null {
  return error.data?.kind === 'provider_failure' && typeof error.data.message === 'string' ? error.data.message : null
}

/**
 * Record an unexpected failure. `code` must be a literal from this codebase.
 * The error's own text is not logged: validation errors quote the rejected
 * value, which can be private journal content.
 */
export async function reportFailure(ctx: Pick<ActionCtx, 'runMutation'>, code: string, error: unknown) {
  if (error instanceof ConvexError && providerMessage(error) === null) return
  console.error(JSON.stringify({ event: 'operation_failed', code, kind: error instanceof Error ? error.name : 'unknown' }))
  try { await ctx.runMutation(internal.operations.recordFailure, { code }) } catch { /* the log line remains */ }
}

export const recordFailure = internalMutation({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const hour = Math.floor(Date.now() / HOUR_MS)
    const row = await ctx.db.query('operationalFailures')
      .withIndex('by_code_and_hour', q => q.eq('code', code).eq('hour', hour)).unique()
    if (row) await ctx.db.patch(row._id, { count: row.count + 1 })
    else await ctx.db.insert('operationalFailures', { code, hour, count: 1, alerted: false })
    return null
  },
})

export const pendingDigest = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, { now }) => {
    // Leave the current hour open so each failure is reported exactly once.
    const failures = await ctx.db.query('operationalFailures')
      .withIndex('by_alerted_and_hour', q => q.eq('alerted', false).lt('hour', Math.floor(now / HOUR_MS))).take(100)
    const reports = await ctx.db.query('reports')
      .withIndex('by_status_and_createdAt', q => q.eq('status', 'open')).take(100)
    return {
      failures: failures.map(({ _id, code, hour, count }) => ({ id: _id, code, hour, count })),
      openReports: reports.length,
      oldestReportAt: reports[0]?.createdAt ?? null,
    }
  },
})

export const finishDigest = internalMutation({
  args: { ids: v.array(v.id('operationalFailures')), now: v.number() },
  handler: async (ctx, { ids, now }) => {
    for (const id of ids) await ctx.db.patch(id, { alerted: true })
    const old = await ctx.db.query('operationalFailures')
      .withIndex('by_alerted_and_hour', q => q.eq('alerted', true).lt('hour', Math.floor(now / HOUR_MS) - 24 * 30)).take(200)
    for (const row of old) await ctx.db.delete(row._id)
    return null
  },
})

async function alertOperator(subject: string, text: string) {
  const recipient = process.env.OPERATIONS_ALERT_EMAIL
  if (!recipient) {
    console.warn(JSON.stringify({ event: 'operator_alert_not_configured', subject }))
    return false
  }
  await deliverAuthEmail(recipient, subject, text)
  return true
}

export const sendFailureDigest = internalAction({
  args: {},
  handler: async (ctx) => {
    const now = Date.now()
    const { failures } = await ctx.runQuery(internal.operations.pendingDigest, { now })
    if (failures.length === 0) return null
    const lines = failures.map(item => `${new Date(item.hour * HOUR_MS).toISOString()}  ${item.code}: ${item.count}`)
    if (!await alertOperator('Vazhi: server failures', `Unexpected failures in the last hours:\n\n${lines.join('\n')}\n\nSee the Convex logs for details.`)) return null
    await ctx.runMutation(internal.operations.finishDigest, { ids: failures.map(item => item.id), now })
    return null
  },
})

export const alertNewReport = internalAction({
  args: { reason: v.string(), targetType: v.string() },
  handler: async (_ctx, { reason, targetType }) => {
    await alertOperator('Vazhi: content reported', `A ${targetType} was reported: ${reason}\n\nReview it with GET /api/admin/reports.`)
    return null
  },
})

export const remindOpenReports = internalAction({
  args: {},
  handler: async (ctx) => {
    const { openReports, oldestReportAt } = await ctx.runQuery(internal.operations.pendingDigest, { now: Date.now() })
    if (openReports === 0 || oldestReportAt === null) return null
    await alertOperator('Vazhi: reports waiting for review',
      `${openReports === 100 ? 'At least 100' : openReports} open report(s). Oldest: ${new Date(oldestReportAt).toISOString()}.\n\nReview them with GET /api/admin/reports.`)
    return null
  },
})
