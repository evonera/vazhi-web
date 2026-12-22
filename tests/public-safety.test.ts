import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import betterAuth from '@convex-dev/better-auth/test'
import rateLimiter from '@convex-dev/rate-limiter/test'
import schema from '../convex/schema'
import { components, internal } from '../convex/_generated/api'
import { containsBlockedContent } from '../convex/contentFilter'
import { normalizedReferenceURL } from '../convex/requests'
import { mayEmail } from '../convex/betterAuth/auth'
import { expectedMessage, reportFailure } from '../convex/operations'
import { reportReasons } from '../src/lib/contracts'
import { trustedClientAddress, trustedClientHeader, withTrustedClient } from '../convex/authClient'
import { edgeIngressSignature } from '../src/lib/edgeIngressSignature'
import { clientNetwork } from '../src/lib/publicIngress'

const modules = import.meta.glob('../convex/**/*.ts')
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

async function setup() {
  const t = convexTest(schema, modules)
  betterAuth.register(t); rateLimiter.register(t)
  const user = await t.mutation(components.betterAuth.adapter.create, { input: { model: 'user', data: { name: 'Owner', email: 'o@example.test', emailVerified: true, createdAt: 1, updatedAt: 1 } } })
  const owner = String(user._id)
  const ask = (n = 0) => t.mutation(internal.requests.createForOwner, { ownerAuthUserId: owner, localJourneyID: 'journey', title: 'Trip', destination: 'Penang', prompt: `Where to? ${n}` })
  const tip = (slug: string, extra: Record<string, unknown> = {}) => t.mutation(internal.requests.submitPublic, {
    slug, rateLimitKey: crypto.randomUUID(), anonymous: true, category: 'food', place: { provider: 'unresolved', name: 'Night market' }, note: 'Go hungry.', ...extra,
  } as never)
  return { t, owner, ask, tip }
}

test('reference links are normalized, and blank or unsafe ones never reach the inbox', async () => {
  expect(normalizedReferenceURL('')).toBeUndefined()
  expect(normalizedReferenceURL('   ')).toBeUndefined()
  expect(normalizedReferenceURL(' https://example.com/a b ')).toBe('https://example.com/a%20b')
  for (const bad of ['http://example.com', 'javascript:alert(1)', 'https://user:pass@example.com', 'nope']) expect(() => normalizedReferenceURL(bad)).toThrow('HTTPS')
  const { t, ask, tip } = await setup()
  const { slug } = await ask()
  await tip(slug, { referenceURL: '' })
  expect((await t.run(ctx => ctx.db.query('recommendations').collect()))[0].referenceURL).toBeUndefined()
})

test('the filter blocks slurs and threats without rejecting real places', async () => {
  for (const bad of ['you f4ggot', 'KILL YOURSELF', 'k\u00efkes']) expect(containsBlockedContent(bad)).toBe(true)
  for (const fine of ['Scunthorpe station', 'Cockburn Street, Edinburgh', 'Spice garden', 'Pho 24 on 5th', 'Shiitake at the market', 'Paris 1er', 'Ask for Kike, the owner', 'Spic Macay festival', 'a chink in the wall', 'KYS Hotel', 'Pedo La']) expect(containsBlockedContent(fine)).toBe(false)
  expect(containsBlockedContent('house rule', 'house rule, other')).toBe(true)
  const { ask, tip } = await setup()
  const { slug } = await ask()
  await expect(tip(slug, { note: 'kill yourself' })).rejects.toThrow('isn’t allowed')
})

test('owners cannot create unlimited Asks', async () => {
  const { ask } = await setup()
  for (let n = 0; n < 10; n += 1) await ask(n)
  await expect(ask(11)).rejects.toThrow('try again later')
})

test('Google spending has one ceiling across all accounts', async () => {
  vi.stubEnv('GOOGLE_PLACES_DAILY_LIMIT', '2')
  const { t } = await setup()
  await t.mutation(internal.placeLimits.consumeOwnerSearch, { ownerAuthUserId: 'one' })
  await t.mutation(internal.placeLimits.consumeOwnerSearch, { ownerAuthUserId: 'two' })
  await expect(t.mutation(internal.placeLimits.consumeOwnerSearch, { ownerAuthUserId: 'three' })).rejects.toThrow('busy')
})

test('moderators can close an Ask and hide a profile; the owner cannot undo it', async () => {
  vi.stubEnv('MODERATION_API_TOKEN', 'moderator-token-for-tests-only-0123456789')
  const { t, owner, ask, tip } = await setup()
  const { slug } = await ask()
  await t.mutation(internal.profiles.saveForOwner, { ownerAuthUserId: owner, handle: 'asha', isPublic: true })
  const moderate = (body: unknown, token = 'moderator-token-for-tests-only-0123456789') => t.fetch('/api/admin/surfaces', { method: 'PATCH', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
  expect((await moderate({ target: 'ask', key: slug, hidden: true }, 'wrong')).status).toBe(404)
  expect((await moderate({ target: 'ask', key: slug, hidden: true })).status).toBe(200)
  expect((await moderate({ target: 'profile', key: '@asha', hidden: true })).status).toBe(200)
  expect(await t.query(internal.requests.getPublicBySlug, { slug })).toBeNull()
  expect(await t.query(internal.listings.getPublicProfileByHandle, { handle: 'asha' })).toBeNull()
  await expect(tip(slug)).rejects.toThrow('no longer')
  // Lifting a restriction must never close an Ask that was not hidden.
  const second = await ask(2)
  expect((await moderate({ target: 'ask', key: second.slug, hidden: false })).status).toBe(200)
  expect(await t.query(internal.requests.getPublicBySlug, { slug: second.slug })).not.toBeNull()
  const [request] = await t.run(ctx => ctx.db.query('askRequests').collect())
  await expect(t.mutation(internal.requests.setRequestStatusForOwner, { ownerAuthUserId: owner, requestId: request._id, status: 'open' })).rejects.toThrow('after a report')
  await t.finishAllScheduledFunctions(vi.runAllTimers)
})

test('failures are counted without their private text, then alerted once', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubEnv('OPERATIONS_ALERT_EMAIL', 'ops@example.test'); vi.stubEnv('RESEND_API_KEY', 'test'); vi.stubEnv('AUTH_EMAIL_FROM', 'vazhi@example.test')
  const send = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response('{}')); vi.stubGlobal('fetch', send)
  const { t } = await setup()
  const { reportFailure } = await import('../convex/operations')
  await t.action(async ctx => { await reportFailure(ctx, 'guide_publish', new Error('Value: "my private note"')) })
  expect(log.mock.calls.flat().join(' ')).toContain('guide_publish')
  expect(log.mock.calls.flat().join(' ')).not.toContain('private note')
  await t.run(async ctx => { const row = await ctx.db.query('operationalFailures').first(); await ctx.db.patch(row!._id, { hour: row!.hour - 1 }) })
  await t.action(internal.operations.sendFailureDigest, {})
  await t.action(internal.operations.sendFailureDigest, {})
  expect(send).toHaveBeenCalledTimes(1)
  expect(String(send.mock.calls[0][1]?.body)).toContain('guide_publish: 1')
  vi.unstubAllGlobals()
})

test('unconfigured optional features are reported off and refused up front', async () => {
  for (const name of ['MODAL_REEL_IMPORT_URL', 'MODAL_REEL_IMPORT_TOKEN', 'MODAL_IMPORT_CALLBACK_SECRET', 'REEL_URL_IMPORT_ENABLED', 'AI_CLOUD_API_KEY']) vi.stubEnv(name, '')
  const { t } = await setup()
  expect(await (await t.fetch('/api/owner/auth-capabilities')).json()).toMatchObject({ reelUploads: false, reelLinks: false, cloudAI: false })
})

test('sign-in identity comes from our edge or the platform, never the caller', async () => {
  vi.stubEnv('EDGE_INGRESS_SIGNING_SECRET', 'edge-secret'); vi.stubEnv('RATE_LIMIT_SALT', 'salt')
  const client = 'ab'.repeat(32)
  const signed = async (secret: string) => new Request('https://x.test', { headers: { 'x-vazhi-edge-client': client, 'x-vazhi-edge-client-signature': await edgeIngressSignature(`auth-client:${client}`, secret) } })
  const meta = (ip: string | null) => ({ meta: { getRequestMetadata: async () => ({ ip }) } })
  expect(await trustedClientAddress(meta(null), await signed('edge-secret'))).toBe('abab:abab:abab:abab::')
  expect(await trustedClientAddress(meta(null), await signed('guessed'))).toBeNull()
  expect(await trustedClientAddress({}, new Request('https://x.test'))).toBeNull()
  const direct = await trustedClientAddress(meta('203.0.113.7'), new Request('https://x.test'))
  expect(direct).toMatch(/^([a-f0-9]{4}:){4}:$/)
  expect(direct).not.toBe(await trustedClientAddress(meta('203.0.113.8'), new Request('https://x.test')))
  let seen: string | null = 'unset'
  const auth = withTrustedClient(() => ({ handler: async (request: Request) => { seen = request.headers.get(trustedClientHeader); return new Response(await request.text()) } }))({} as never)
  const response = await auth.handler(new Request('https://x.test', { method: 'POST', body: 'kept', headers: { [trustedClientHeader]: '1.2.3.4' } }))
  expect(seen).toBeNull()
  expect(await response.text()).toBe('kept')
})

test('an IPv6 customer cannot rotate addresses to escape a limit', () => {
  expect(clientNetwork('2001:db8:1:2:aaaa::1')).toBe(clientNetwork('2001:0db8:0001:0002::ffff'))
  expect(clientNetwork('2001:db8:1:3::1')).not.toBe(clientNetwork('2001:db8:1:2::1'))
  expect(clientNetwork('::ffff:203.0.113.7')).toBe('203.0.113.7')
})

test('one address cannot be flooded with sign-in emails', async () => {
  const { t } = await setup()
  const results: boolean[] = []
  for (let n = 0; n < 7; n += 1) results.push(await t.action(ctx => mayEmail(ctx as never, n % 2 ? 'Victim@Example.test' : 'victim@example.test')))
  expect(results).toEqual([true, true, true, true, true, false, false])
  expect(await t.action(ctx => mayEmail(ctx as never, 'other@example.test'))).toBe(true)
})

test('one client cannot use up the email total, and sign-ups cannot block password resets', async () => {
  const { t } = await setup()
  const send = (n: number, purpose: 'verify' | 'reset', client: string) => t.action(ctx => mayEmail(ctx as never, `p${purpose}${n}@example.test`, purpose, client))
  for (let n = 0; n < 20; n += 1) expect(await send(n, 'verify', 'a')).toBe(true)
  expect(await send(20, 'verify', 'a')).toBe(false)
  expect(await send(20, 'verify', 'b')).toBe(true)
  for (let n = 21; n < 100; n += 1) await send(n, 'verify', `c${n}`)
  expect(await send(100, 'verify', 'd')).toBe(false)
  expect(await send(100, 'reset', 'd')).toBe(true)
  expect(await t.run(ctx => ctx.db.query('operationalFailures').collect())).toMatchObject([{ code: 'auth_email_ceiling_verify', count: 1 }])
})

test('a provider outage alerts the operator, but a rejected request does not', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubEnv('GOOGLE_PLACES_API_KEY', 'expired'); vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 403 })))
  const { t } = await setup()
  await t.action(async ctx => {
    try { await ctx.runAction(internal.places.search, { query: 'cafe', destination: '' }) } catch (error) {
      expect(expectedMessage(error)).toBe('Place search is temporarily unavailable.')
      await reportFailure(ctx, 'place_search', error)
    }
    await reportFailure(ctx, 'place_search', new ConvexError('Place search input is too long.'))
    try { await ctx.runAction(internal.routes.compute, { stops: [{ placeId: 'a' }, { placeId: 'b' }], travelMode: 'WALK' }) } catch (error) { await reportFailure(ctx, 'route_compute', error) }
  })
  expect(await t.run(ctx => ctx.db.query('operationalFailures').collect())).toMatchObject([{ code: 'place_search', count: 1 }, { code: 'route_compute', count: 1 }])
  vi.unstubAllGlobals()
})

test('reel place searches stop at the shared Google budget', async () => {
  vi.stubEnv('GOOGLE_PLACES_DAILY_LIMIT', '3')
  const { t } = await setup()
  expect(await t.mutation(internal.imports.reservePlaceSearches, { count: 2 })).toBe(2)
  expect(await t.mutation(internal.imports.reservePlaceSearches, { count: 5 })).toBe(1)
})

test('every report reason on the website is one the server accepts', async () => {
  const { t, owner, ask, tip } = await setup()
  const { slug } = await ask()
  for (const reason of reportReasons) {
    await tip(slug)
    const [row] = await t.run(ctx => ctx.db.query('recommendations').order('desc').take(1))
    await t.mutation(internal.requests.reportRecommendationForOwner, { ownerAuthUserId: owner, recommendationId: row._id, reason })
  }
  expect(await t.run(ctx => ctx.db.query('reports').collect())).toHaveLength(reportReasons.length)
  await t.finishAllScheduledFunctions(vi.runAllTimers)
})
