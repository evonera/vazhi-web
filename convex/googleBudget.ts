import { DAY, RateLimiter } from '@convex-dev/rate-limiter'
import { components } from './_generated/api'
import { providerFailure } from './operations'
import type { MutationCtx } from './_generated/server'

const limiter = new RateLimiter(components.rateLimiter, {})

function dailyLimit(name: string, fallback: number) {
  const value = Number(process.env[name])
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

/** One ceiling across every user, so no number of accounts or IPs can run up the bill. */
export async function reserveGoogleRequest(ctx: MutationCtx, api: 'places' | 'routes') {
  const rate = api === 'places'
    ? dailyLimit('GOOGLE_PLACES_DAILY_LIMIT', 3_000)
    : dailyLimit('GOOGLE_ROUTES_DAILY_LIMIT', 500)
  const { ok } = await limiter.limit(ctx, `google:${api}:${rate}`, {
    config: { kind: 'fixed window', rate, period: DAY },
  })
  if (!ok) throw providerFailure(api === 'places' ? 'Place search is busy today. Try again tomorrow.' : 'Travel estimates are busy today. Try again tomorrow.')
}
