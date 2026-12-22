import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import betterAuth from '@convex-dev/better-auth/test'
import rateLimiter from '@convex-dev/rate-limiter/test'
import schema from '../convex/schema'
import { api, components, internal } from '../convex/_generated/api'
import { sanitizePublicGuideStops, parsePublicGuideStops } from '../convex/publicGuideSanitization'
import nativeJobs from './fixtures/native-outbox-jobs.json'
import nativePublish from './fixtures/native-publish-request.json'

const modules = import.meta.glob('../convex/**/*.ts')
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => vi.useRealTimers())

async function setup() {
  const t = convexTest(schema, modules)
  betterAuth.register(t)
  rateLimiter.register(t)
  const signUp = async (email: string) => {
    const user = await t.mutation(components.betterAuth.adapter.create, { input: { model: 'user', data: {
      name: 'Owner', email, emailVerified: true, createdAt: 1, updatedAt: 1,
    } } })
    const session = await t.mutation(components.betterAuth.adapter.create, { input: { model: 'session', data: {
      userId: String(user._id), token: `token-${email}`, expiresAt: Date.now() + 86_400_000, createdAt: 1, updatedAt: 1,
    } } })
    const owner = String(user._id)
    return { owner, client: t.withIdentity({ subject: owner, sessionId: String(session._id) }) }
  }
  return { t, signUp }
}

const jobs = nativeJobs as any[]
const jobFor = (match: (moment: any) => boolean) => jobs.find(job => job.moment && match(job.moment))!
const again = (job: any, change: (copy: any) => void) => {
  const copy = structuredClone(job)
  copy.jobId = crypto.randomUUID()
  change(copy)
  return copy
}

test('every job the iPhone app encodes is stored', async () => {
  const { t, signUp } = await setup()
  const { client } = await signUp('a@example.test')
  const result = await client.mutation(api.sync.pushOutboxBatch, { jobs })
  expect(result.failedJobIds).toEqual([])
  expect(result.syncedJobIds).toHaveLength(jobs.length)
  const rows = await t.run(ctx => ctx.db.query('syncedMoments').collect())
  const ids = new Set(jobs.filter(job => job.moment).map(job => job.moment.id))
  expect(rows).toHaveLength(ids.size)
  const plain = jobFor(moment => !moment.placeSource).moment
  expect(rows.find(row => row.localMomentId === plain.id)).toMatchObject({ note: plain.note, capturedTimeZone: plain.capturedTimeZone })
})

test('removing a place clears it, and an older app does not erase the time zone', async () => {
  const { t, signUp } = await setup()
  const { client } = await signUp('a@example.test')
  const placed = jobFor(moment => moment.placeSource === 'manual' || moment.placeSource === 'apple')
  await client.mutation(api.sync.pushOutboxBatch, { jobs: [placed] })
  const edited = again(placed, copy => {
    for (const key of ['placeSource', 'placeProviderID', 'latitude', 'longitude', 'placeName', 'locality', 'country', 'formattedAddress', 'placePrimaryType', 'capturedTimeZone']) delete copy.moment[key]
    copy.moment.note = 'Edited in the same second'
  })
  await client.mutation(api.sync.pushOutboxBatch, { jobs: [edited] })
  const [row] = await t.run(ctx => ctx.db.query('syncedMoments').collect())
  expect(row.note).toBe('Edited in the same second')
  expect(row.placeName).toBeUndefined()
  expect(row.latitude).toBeUndefined()
  expect(row.capturedTimeZone).toBe(placed.moment.capturedTimeZone)
})

test('clearing a Journey’s destination clears its backup', async () => {
  const { t, signUp } = await setup()
  const { client } = await signUp('a@example.test')
  const job = again(jobFor(() => true), copy => { copy.journey.destinationText = 'Kyoto' })
  await client.mutation(api.sync.pushOutboxBatch, { jobs: [job] })
  await client.mutation(api.sync.pushOutboxBatch, { jobs: [again(job, copy => { delete copy.journey.destinationText })] })
  expect((await t.run(ctx => ctx.db.query('syncedJourneys').collect()))[0].destinationText).toBeUndefined()
})

test('a deletion is final, reported, and private to its owner', async () => {
  const { t, signUp } = await setup()
  const first = await signUp('a@example.test')
  const second = await signUp('b@example.test')
  await first.client.mutation(api.sync.pushOutboxBatch, { jobs })
  await second.client.mutation(api.sync.pushOutboxBatch, { jobs })
  const job = jobFor(() => true)
  await t.mutation(internal.journal.deleteForOwner, { ownerAuthUserId: first.owner, deletions: [{ kind: 'moment', id: job.moment.id, journeyID: job.journey.id }] })

  const late = again(job, copy => { copy.createdAt = '2030-01-01T00:00:00.000Z'; copy.journey.updatedAt = '2030-01-01T00:00:00.000Z'; copy.journey.title = 'Renamed' })
  const result = await first.client.mutation(api.sync.pushOutboxBatch, { jobs: [late] })
  expect(result.syncedJobIds).toEqual([late.jobId])
  expect(result.deletedJobIds).toEqual([late.jobId])
  // A lost response must not turn into a claim that the Moment is backed up.
  expect((await first.client.mutation(api.sync.pushOutboxBatch, { jobs: [late] })).deletedJobIds).toEqual([late.jobId])
  const rows = await t.run(ctx => ctx.db.query('syncedMoments').collect())
  expect(rows.filter(row => row.localMomentId === job.moment.id).map(row => row.ownerAuthUserId)).toEqual([second.owner])
  // The Journey itself was not deleted, so its newer title still applies.
  const journeys = await t.run(ctx => ctx.db.query('syncedJourneys').collect())
  expect(journeys.find(row => row.ownerAuthUserId === first.owner && row.localJourneyId === job.journey.id)?.title).toBe('Renamed')
})

test('deleting a Journey removes its Moments, closes its Ask, and blocks late uploads', async () => {
  const { t, signUp } = await setup()
  const { owner, client } = await signUp('a@example.test')
  const job = jobFor(() => true)
  const many = Array.from({ length: 130 }, () => again(job, copy => { copy.moment.id = crypto.randomUUID() }))
  for (let i = 0; i < many.length; i += 25) await client.mutation(api.sync.pushOutboxBatch, { jobs: many.slice(i, i + 25) })
  await t.mutation(internal.requests.createForOwner, { ownerAuthUserId: owner, localJourneyID: job.journey.id, title: 'Trip', destination: 'Penang', prompt: 'Where should I go?' })
  await t.mutation(internal.journal.deleteForOwner, { ownerAuthUserId: owner, deletions: [{ kind: 'journey', id: job.journey.id, journeyID: job.journey.id }] })
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await t.run(ctx => ctx.db.query('syncedMoments').collect())).toHaveLength(0)
  const [request] = await t.run(ctx => ctx.db.query('askRequests').collect())
  expect(request.status).toBe('closed')
  expect(request.journeyTitle).toBeUndefined()
  expect((await t.run(ctx => ctx.db.query('journeys').collect()))[0]).toMatchObject({ title: '', destination: '' })
  await expect(t.mutation(internal.requests.setRequestStatusForOwner, { ownerAuthUserId: owner, requestId: request._id, status: 'open' })).rejects.toThrow('was deleted')
  const late = await client.mutation(api.sync.pushOutboxBatch, { jobs: [again(job, () => {})] })
  expect(late.deletedJobIds).toHaveLength(1)
  expect(await t.run(ctx => ctx.db.query('syncedJourneys').collect())).toHaveLength(0)
  await expect(t.mutation(internal.requests.createForOwner, { ownerAuthUserId: owner, localJourneyID: job.journey.id, title: 'Trip', destination: 'Penang', prompt: 'Again?' })).rejects.toThrow('deleted')
})

test('a deletion that arrives before its upload still wins', async () => {
  const { t, signUp } = await setup()
  const { owner, client } = await signUp('a@example.test')
  const job = jobFor(() => true)
  await t.mutation(internal.journal.deleteForOwner, { ownerAuthUserId: owner, deletions: [{ kind: 'moment', id: job.moment.id, journeyID: job.journey.id }] })
  await client.mutation(api.sync.pushOutboxBatch, { jobs: [job] })
  expect(await t.run(ctx => ctx.db.query('syncedMoments').collect())).toHaveLength(0)
})

test('restore pages contain only the owner’s live records', async () => {
  const { t, signUp } = await setup()
  const { owner, client } = await signUp('a@example.test')
  const other = await signUp('b@example.test')
  await client.mutation(api.sync.pushOutboxBatch, { jobs })
  const seen: string[] = []
  let cursor: string | null = null
  do {
    const page: { items: Array<{ id: string }>; cursor: string | null } = await t.query(internal.journal.momentsPage, { ownerAuthUserId: owner, paginationOpts: { numItems: 2, cursor } })
    seen.push(...page.items.map(item => item.id)); cursor = page.cursor
  } while (cursor)
  expect(new Set(seen)).toEqual(new Set(jobs.filter(job => job.moment).map(job => job.moment.id)))
  expect((await t.query(internal.journal.journeysPage, { ownerAuthUserId: other.owner, paginationOpts: { numItems: 10, cursor: null } })).items).toEqual([])
  expect((await t.fetch('/api/owner/journal')).status).toBe(401)
})

test('the publish request the iPhone app encodes is accepted', async () => {
  const { t, signUp } = await setup()
  const { owner } = await signUp('a@example.test')
  await t.mutation(internal.profiles.saveForOwner, { ownerAuthUserId: owner, handle: 'asha', isPublic: true })
  const stops = parsePublicGuideStops(nativePublish.stops)!
  expect(stops).toHaveLength(nativePublish.stops.length)
  await expect(t.mutation(internal.listings.publishForOwner, {
    ownerAuthUserId: owner, localPathID: 'bad', title: 'Day', destination: 'Penang', subtitle: '', disclaimer: 'kill yourself',
    approximateLocations: true, privacyReviewed: true, visibility: 'unlisted', stops,
  })).rejects.toThrow('isn’t allowed')
  const { stops: _stops, privacyReviewed: _reviewed, visibility: _visibility, ...rest } = nativePublish as any
  const published = await t.mutation(internal.listings.publishForOwner, {
    ownerAuthUserId: owner, localPathID: rest.localPathID, title: rest.title, destination: rest.destination, subtitle: rest.subtitle,
    disclaimer: rest.disclaimer, approximateLocations: rest.approximateLocations, privacyReviewed: true, visibility: 'unlisted', stops,
  })
  const page = await t.query(internal.listings.getPublicListing, { handle: 'asha', slug: published.slug })
  expect(page?.stops).toHaveLength(stops.length)
  expect(JSON.stringify(page)).not.toContain(nativePublish.stops[0].id)
})

test('stops without a resolved place are published without coordinates or IDs', () => {
  const [stop] = parsePublicGuideStops([{ id: 'x', orderIndex: 0, title: 'Tip', notes: '', placeSource: 'unresolved', placeProviderID: 'x', latitude: 1, longitude: 2 }])!
  expect(stop).toMatchObject({ placeSource: 'manual', placeProviderID: undefined, isApproximateLocation: true })
  expect(sanitizePublicGuideStops([stop])[0].latitude).toBeUndefined()
  expect(parsePublicGuideStops([{ orderIndex: 0, notes: '' }])).toBeNull()
  expect(parsePublicGuideStops('nope')).toBeNull()
  // An unnamed source may be Google's, whose names and coordinates we cannot publish.
  for (const placeSource of [undefined, 'somewhere']) expect(parsePublicGuideStops([{ orderIndex: 0, title: 'Tip', notes: '', placeSource }])).toBeNull()
})
