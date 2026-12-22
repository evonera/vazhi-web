import { httpRouter } from 'convex/server'
import { httpAction } from './_generated/server'
import { internal } from './_generated/api'
import { authComponent, createAuth } from './betterAuth/auth'
import { withTrustedClient } from './authClient'
import { matchesModeratorToken } from './moderationAuth'
import { acceptPublicReport } from './publicReportReceipt'
import { parseModerationPagination } from './moderationPagination'
import type { GenericCtx } from '@convex-dev/better-auth/utils'
import type { DataModel } from './_generated/dataModel'
import { parseNativePlaceSearchInput } from '../src/lib/nativePlaceSearch'
import { parseNativePlaceAutocompleteInput, validPlaceSessionToken } from '../src/lib/nativePlaceAutocomplete'
import { readBoundedRequestBody } from '../src/lib/boundedRequestBody'
import { toNativePlace } from '../src/lib/nativePlaceProjection'
import { developmentIngressSalt, opaqueRateLimitKey } from '../src/lib/publicIngress'
import { verifyEdgeIngressSignature } from '../src/lib/edgeIngressSignature'
import { parseCloudAISuggestionRequest, readBoundedAIRequestBody } from './aiRequestValidation'
import { generateSuggestionsForOwner } from './ai'
import { authCapabilities } from './betterAuth/configuration'
import { registerNativeAuth } from './nativeAuthHTTP'
import type { Doc, Id } from './_generated/dataModel'
import { parsePublicGuideStops } from './publicGuideSanitization'
import { reelImportCapabilities } from './imports'
import { parseAIProviderConfiguration } from './aiProviderPolicy'
import { normalizedReferenceURL } from './requests'
import { expectedMessage, reportFailure } from './operations'
import type { ActionCtx } from './_generated/server'
import { parseImportBody, readReelImportBody, readReelVideoBody, reelVideoPreflight, safeIdempotencyKey, safeImportId, safeSourceURL } from '../src/lib/reelImportHTTP'

const http = httpRouter()

authComponent.registerRoutes(http, withTrustedClient(createAuth), { cors: true })
registerNativeAuth(http)

http.route({ path: '/api/owner/auth-capabilities', method: 'GET', handler: httpAction(async () => json({
  ...authCapabilities(),
  // The app hides optional features that this deployment cannot perform.
  ...reelImportCapabilities(),
  cloudAI: parseAIProviderConfiguration(process.env) !== null,
})) })

http.route({ path: '/api/owner/private-places', method: 'GET', handler: httpAction(async (ctx, request) =>
  ownerRoute(ctx, 'private_places_read', 'Private places could not be loaded. Reconnect and try again.', async (ownerAuthUserId) => {
    const after = Number(new URL(request.url).searchParams.get('after') ?? '0')
    return privateJson(await ctx.runQuery(internal.privatePlaces.changes, { ownerAuthUserId, after }))
  })) })
http.route({ path: '/api/owner/private-places', method: 'POST', handler: httpAction(async (ctx, request) =>
  ownerRoute(ctx, 'private_places_write', 'Private changes were not saved. Your local draft is retained.', async (ownerAuthUserId) => {
    // The UTF-16-bounded payload is a JSON string inside this envelope; Unicode
    // and escaping can legitimately exceed 20 KB without exceeding field limits.
    const input = await readJSON(request, 50_000)
    // Ownership is never accepted from a device payload.
    return privateJson(await ctx.runMutation(internal.privatePlaces.push, {
      ownerAuthUserId, operationID: input.operationID, kind: input.kind, id: input.id,
      expectedRevision: input.expectedRevision, payloadJSON: input.payloadJSON, deleted: input.deleted,
    } as never))
  })) })

// Journal backup: uploads use sync.pushOutboxBatch; deletions and restore are
// plain HTTP so a phone can keep syncing against an older deployment.
http.route({ path: '/api/owner/journal/deletions', method: 'POST', handler: httpAction(async (ctx, request) =>
  ownerRoute(ctx, 'journal_delete', 'Deletions could not be synced yet.', async (ownerAuthUserId) => {
    const input = await readJSON(request, 16_384)
    const deletions = Array.isArray(input.deletions) ? input.deletions.map((item: unknown) => {
      const row = (item ?? {}) as Record<string, unknown>
      return { kind: row.kind, id: row.id, journeyID: row.journeyID }
    }) : []
    return privateJson(await ctx.runMutation(internal.journal.deleteForOwner, { ownerAuthUserId, deletions } as never))
  })) })
http.route({ path: '/api/owner/journal', method: 'GET', handler: httpAction(async (ctx, request) =>
  ownerRoute(ctx, 'journal_restore', 'Your backup could not be loaded. Try again later.', async (ownerAuthUserId) => {
    const url = new URL(request.url)
    const page = { ownerAuthUserId, paginationOpts: { numItems: 100, cursor: url.searchParams.get('cursor') } }
    return privateJson(url.searchParams.get('kind') === 'moments'
      ? await ctx.runQuery(internal.journal.momentsPage, page)
      : await ctx.runQuery(internal.journal.journeysPage, page))
  })) })

// Native clients use bearer JWTs, and browser clients may call Convex directly
// during development. Authorization/PATCH need an explicit preflight response.
http.route({ pathPrefix: '/api/owner/', method: 'OPTIONS', handler: httpAction(async () => new Response(null, {
  status: 204,
  headers: { 'access-control-allow-origin': process.env.SITE_URL ?? '', 'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS', 'access-control-allow-headers': 'Authorization, Content-Type', 'vary': 'Origin', 'cache-control': 'no-store' },
})) })

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': process.env.SITE_URL ?? '', 'vary': 'Origin' } })
}

function privateJson(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': process.env.SITE_URL ?? '', 'vary': 'Origin' } })
}

function storedReferenceURL(value: string | undefined) {
  try { return normalizedReferenceURL(value) } catch { return undefined }
}

async function requestBucket(request: Request) {
  const forwarded = request.headers.get('x-vazhi-rate-key')
  if (forwarded && /^[a-f0-9]{64}$/i.test(forwarded)) return forwarded
  const salt = developmentIngressSalt(process.env.VAZHI_ENVIRONMENT, process.env.RATE_LIMIT_SALT)
  if (!salt) throw new Error('Public ingress is not configured.')
  return opaqueRateLimitKey(request.headers.get('cf-connecting-ip'), salt)
}

async function requireOwnerAuthUserId(ctx: GenericCtx<DataModel>) {
  const user = await authComponent.getAuthUser(ctx)
  return String(user._id)
}

class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

/** Read a small JSON object, or fail with a message written for people. */
async function readJSON(request: Request, maximumBytes: number): Promise<Record<string, unknown>> {
  const raw = await readBoundedRequestBody(request, maximumBytes)
  if (raw === null) throw new RequestError(413, 'That is too much to send at once.')
  try {
    const value: unknown = JSON.parse(raw)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  } catch { /* rejected below */ }
  throw new RequestError(400, 'That request could not be read.')
}

/**
 * Authenticate first, then separate three outcomes the app must tell apart:
 * signed out (401), a rejection we can explain, and our own failure (logged).
 */
async function ownerRoute(
  ctx: ActionCtx, code: string, fallback: string,
  handler: (ownerAuthUserId: string) => Promise<Response>, rejectedStatus = 400,
) {
  let ownerAuthUserId: string
  try { ownerAuthUserId = await requireOwnerAuthUserId(ctx) }
  catch { return privateJson({ message: 'Sign in again to continue.' }, 401) }
  try { return await handler(ownerAuthUserId) }
  catch (error) {
    if (error instanceof RequestError) return privateJson({ message: error.message }, error.status)
    const message = expectedMessage(error)
    await reportFailure(ctx, code, error)
    return privateJson({ message: message ?? fallback }, rejectedStatus)
  }
}

async function hasVerifiedPublicIngress(request: Request, rawBody: string) {
  const signingSecret = process.env.EDGE_INGRESS_SIGNING_SECRET
  if (!signingSecret) return process.env.VAZHI_ENVIRONMENT === 'development'
  return verifyEdgeIngressSignature({
    rawBody,
    signatureHeader: request.headers.get('x-vazhi-edge-signature'),
    signingSecret,
  })
}

http.route({ path: '/api/ask', method: 'GET', handler: httpAction(async (ctx, request) => {
  const slug = new URL(request.url).searchParams.get('slug') ?? ''
  const result = await ctx.runQuery(internal.requests.getPublicBySlug, { slug })
  return result ? json(result) : json({ message: 'This request is unavailable.' }, 404)
}) })

http.route({ path: '/api/profile', method: 'GET', handler: httpAction(async (ctx, request) => {
  const handle = new URL(request.url).searchParams.get('handle') ?? ''
  const result = await ctx.runQuery(internal.listings.getPublicProfileByHandle, { handle })
  return result ? json(result) : json({ message: 'This profile is unavailable.' }, 404)
}) })

http.route({ path: '/api/listing', method: 'GET', handler: httpAction(async (ctx, request) => {
  const url = new URL(request.url)
  const requestedVersion = url.searchParams.get('version')
  const parsedVersion = requestedVersion === null ? undefined : Number(requestedVersion)
  if (requestedVersion !== null && (!Number.isSafeInteger(parsedVersion) || (parsedVersion ?? 0) <= 0)) {
    return json({ message: 'This guide version is unavailable.' }, 404)
  }
  const result = await ctx.runQuery(internal.listings.getPublicListing, {
    handle: url.searchParams.get('handle') ?? '', slug: url.searchParams.get('slug') ?? '',
    versionNumber: parsedVersion,
  })
  return result ? json(result) : json({ message: 'This guide is unavailable.' }, 404)
}) })

http.route({ path: '/api/recommendations', method: 'POST', handler: httpAction(async (ctx, request) => {
  const rawBody = await readBoundedRequestBody(request, 16_384)
  if (rawBody === null) return json({ message: 'This request is too large.' }, 413)
  if (!await hasVerifiedPublicIngress(request, rawBody)) {
    return json({ message: 'Please complete the verification and try again.' }, 400)
  }
  try {
    const input = JSON.parse(rawBody) as Record<string, unknown>
    await ctx.runMutation(internal.requests.submitPublic, {
      slug: typeof input.slug === 'string' ? input.slug : '',
      rateLimitKey: await requestBucket(request),
      contributorID: typeof input.contributorID === 'string' ? input.contributorID : undefined,
      clientSubmissionID: typeof input.clientSubmissionID === 'string' ? input.clientSubmissionID : undefined,
      anonymous: input.anonymous === true,
      contributorName: typeof input.contributorName === 'string' ? input.contributorName : undefined,
      contributorHandle: typeof input.contributorHandle === 'string' ? input.contributorHandle : undefined,
      category: input.category,
      place: input.place,
      note: input.note,
      referenceURL: typeof input.referenceURL === 'string' ? input.referenceURL : undefined,
    } as never)
    return json({ accepted: true })
  } catch (error) {
    await reportFailure(ctx, 'recommendation_submit', error)
    return json({ message: expectedMessage(error) ?? 'We could not add that recommendation. Check the form and try again.' }, 400)
  }
}) })

http.route({ path: '/places/search', method: 'POST', handler: httpAction(async (ctx, request) => {
  const rawBody = await readBoundedRequestBody(request, 16_384)
  if (rawBody === null) return json({ message: 'This request is too large.' }, 413)
  if (!await hasVerifiedPublicIngress(request, rawBody)) {
    return json({ message: 'Place search is temporarily unavailable.' }, 503)
  }
  try {
    const input = JSON.parse(rawBody) as { query?: string; slug?: string }
    const query = input.query?.trim() ?? ''
    if (query.length < 3 || query.length > 100) {
      return json({ message: 'Enter 3–100 characters to search.' }, 400)
    }
    const { destination } = await ctx.runMutation(internal.requests.preparePublicPlaceSearch, {
      slug: input.slug ?? '',
      rateLimitKey: await requestBucket(request),
    })
    return json(await ctx.runAction(internal.places.search, { query, destination }))
  } catch (error) {
    await reportFailure(ctx, 'public_place_search', error)
    return json({ message: 'Place search is temporarily unavailable.' }, 503)
  }
}) })

http.route({ path: '/api/reports', method: 'POST', handler: httpAction(async (ctx, request) => {
  const rawBody = await readBoundedRequestBody(request, 16_384)
  if (rawBody === null) return json({ message: 'This request is too large.' }, 413)
  // Unknown guides and repeat reports get the same receipt, so this cannot be
  // used to discover guides. A report we failed to store must say so.
  if (!await hasVerifiedPublicIngress(request, rawBody)) {
    return json({ message: 'Your report could not be sent. Please try again.' }, 400)
  }
  let failed = false
  const reportRequest = new Request(request.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: rawBody,
  })
  const receipt = await acceptPublicReport(reportRequest, async (input) => {
    try {
      await ctx.runMutation(internal.listings.reportPublicListing, {
        listingSlug: typeof input.listingSlug === 'string' ? input.listingSlug : '',
        reason: typeof input.reason === 'string' ? input.reason : '',
        detail: typeof input.detail === 'string' ? input.detail : undefined,
        rateLimitKey: await requestBucket(request),
      })
    } catch (error) {
      failed = expectedMessage(error) === null
      await reportFailure(ctx, 'guide_report', error)
    }
  })
  if (failed) return json({ message: 'Your report could not be sent. Please try again.' }, 503)
  return json(receipt)
}) })

// The moderation API is intentionally not part of the browser app. Operators
// call it from a trusted terminal/workflow using a server-only credential.
http.route({ path: '/api/admin/reports', method: 'GET', handler: httpAction(async (ctx, request) => {
  if (!matchesModeratorToken(request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? null, process.env.MODERATION_API_TOKEN)) {
    return json({ message: 'Not found.' }, 404)
  }
  const pagination = parseModerationPagination(new URL(request.url))
  const [openReports, activeTakedowns] = await Promise.all([
    ctx.runQuery(internal.listings.listOpenModerationReports, { paginationOpts: pagination.openReportsPagination }),
    ctx.runQuery(internal.listings.listActiveModerationTakedowns, { paginationOpts: pagination.takedownListingsPagination }),
  ])
  return json({ openReports, activeTakedowns })
}) })

http.route({ path: '/api/admin/reports', method: 'PATCH', handler: httpAction(async (ctx, request) => {
  if (!matchesModeratorToken(request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? null, process.env.MODERATION_API_TOKEN)) {
    return json({ message: 'Not found.' }, 404)
  }
  try {
    const input = await readJSON(request, 8_192)
    await ctx.runMutation(internal.listings.resolveModerationReport, {
      reportId: typeof input.reportId === 'string' ? input.reportId : '',
      action: input.action,
      note: typeof input.note === 'string' ? input.note : undefined,
    } as never)
    return json({ updated: true })
  } catch {
    return json({ message: 'That report could not be updated.' }, 400)
  }
}) })

// Close a reported Ask link or hide a reported profile; `hidden: false` lifts it.
http.route({ path: '/api/admin/surfaces', method: 'PATCH', handler: httpAction(async (ctx, request) => {
  if (!matchesModeratorToken(request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? null, process.env.MODERATION_API_TOKEN)) {
    return json({ message: 'Not found.' }, 404)
  }
  try {
    const input = await readJSON(request, 2_048)
    await ctx.runMutation(internal.listings.moderatePublicSurface, {
      target: input.target, key: input.key, hidden: input.hidden,
    } as never)
    return json({ updated: true })
  } catch (error) {
    return json({ message: expectedMessage(error) ?? 'That content could not be updated.' }, 400)
  }
}) })

const string = (value: unknown) => typeof value === 'string' ? value : ''
const optionalString = (value: unknown) => typeof value === 'string' ? value : undefined

http.route({ path: '/api/owner/ask-requests', method: 'POST', handler: httpAction(async (ctx, request) =>
  ownerRoute(ctx, 'ask_create', 'We could not create that request. Please try again.', async (ownerAuthUserId) => {
    const input = await readJSON(request, 8_192)
    return json(await ctx.runMutation(internal.requests.createForOwner, {
      ownerAuthUserId, localJourneyID: string(input.localJourneyID), title: string(input.title),
      destination: string(input.destination), prompt: string(input.prompt),
    }), 201)
  })) })

http.route({ path: '/api/owner/listings', method: 'POST', handler: httpAction(async (ctx, request) =>
  ownerRoute(ctx, 'guide_publish', 'We could not publish that guide. Please try again.', async (ownerAuthUserId) => {
    const input = await readJSON(request, 512_000)
    const stops = parsePublicGuideStops(input.stops)
    if (!stops) throw new RequestError(400, 'One of the stops is incomplete. Check your itinerary and try again.')
    if (input.privacyReviewed !== true) throw new RequestError(400, 'Finish the privacy review before publishing.')
    if (input.visibility !== 'public' && input.visibility !== 'unlisted') throw new RequestError(400, 'Choose who can see this guide.')
    return json(await ctx.runMutation(internal.listings.publishForOwner, {
      ownerAuthUserId, localPathID: string(input.localPathID), privacyReviewed: true, visibility: input.visibility,
      title: string(input.title), destination: string(input.destination), subtitle: string(input.subtitle),
      disclaimer: string(input.disclaimer), approximateLocations: input.approximateLocations === true, stops,
    }), 201)
  })) })

http.route({ path: '/api/owner/listings', method: 'GET', handler: httpAction(async (ctx, request) =>
  ownerRoute(ctx, 'guide_read', 'This guide could not be checked. Try again.', async (ownerAuthUserId) => {
    const localPathID = new URL(request.url).searchParams.get('localPathID') ?? ''
    return json({ guide: await ctx.runQuery(internal.listings.getOwnerListing, { ownerAuthUserId, localPathID }) })
  }, 503)) })

http.route({ path: '/api/owner/listings', method: 'PATCH', handler: httpAction(async (ctx, request) =>
  ownerRoute(ctx, 'guide_unpublish', 'That guide could not be unpublished.', async (ownerAuthUserId) => {
    const input = await readJSON(request, 2_048)
    await ctx.runMutation(internal.listings.archiveForOwner, { ownerAuthUserId, localPathID: string(input.localPathID) })
    return json({ updated: true })
  }, 404)) })

http.route({ path: '/api/owner/profile', method: 'GET', handler: httpAction(async (ctx) =>
  ownerRoute(ctx, 'profile_read', 'Your profile could not be loaded. Try again.', async (ownerAuthUserId) =>
    json(await ctx.runQuery(internal.profiles.getForOwner, { ownerAuthUserId })), 503)) })

http.route({ path: '/api/owner/profile', method: 'PUT', handler: httpAction(async (ctx, request) =>
  ownerRoute(ctx, 'profile_save', 'We could not save that profile.', async (ownerAuthUserId) => {
    const input = await readJSON(request, 8_192)
    await ctx.runMutation(internal.profiles.saveForOwner, {
      ownerAuthUserId, handle: optionalString(input.handle), displayName: optionalString(input.displayName),
      bio: optionalString(input.bio), isPublic: input.isPublic === true,
    })
    return json({ updated: true })
  })) })

http.route({ path: '/api/owner/ask-requests', method: 'GET', handler: httpAction(async (ctx) =>
  ownerRoute(ctx, 'ask_list', 'Your requests could not be loaded. Try again.', async (ownerAuthUserId) =>
    json(await ctx.runQuery(internal.requests.listForOwner, { ownerAuthUserId })), 503)) })

http.route({ path: '/api/owner/ask-requests', method: 'PATCH', handler: httpAction(async (ctx, request) =>
  ownerRoute(ctx, 'ask_status', 'That request could not be updated.', async (ownerAuthUserId) => {
    const input = await readJSON(request, 2_048)
    await ctx.runMutation(internal.requests.setRequestStatusForOwner, {
      ownerAuthUserId, requestId: string(input.requestID), status: input.status,
    } as never)
    return json({ updated: true })
  }, 404)) })

http.route({ path: '/api/owner/recommendations', method: 'GET', handler: httpAction(async (ctx, request) =>
  ownerRoute(ctx, 'recommendation_list', 'Recommendations are unavailable.', async (ownerAuthUserId) => {
    const url = new URL(request.url)
    const requestId = url.searchParams.get('requestID') ?? ''
    const result = await ctx.runQuery(internal.requests.listRecommendationsForOwner, { ownerAuthUserId, requestId } as never)
    // Older builds require coordinates for every recommendation; omit new
    // unlocated tips there rather than inventing a dangerous (0,0) location.
    const supportsUnlocated = url.searchParams.get('placesVersion') === '2'
    return json(result.filter(r => supportsUnlocated || r.place.provider !== 'unresolved').map((recommendation: Doc<'recommendations'>) => ({
      id: recommendation._id,
      anonymous: recommendation.anonymous,
      contributorName: recommendation.contributorName,
      contributorHandle: recommendation.contributorHandle,
      category: recommendation.category,
      place: recommendation.place.provider === 'google'
        ? { provider: 'google', providerPlaceID: recommendation.place.providerPlaceID, name: 'Saved Google place', latitude: 0, longitude: 0 }
        : recommendation.place,
      note: recommendation.note,
      // Rows stored before links were validated could make the inbox undecodable.
      referenceURL: storedReferenceURL(recommendation.referenceURL),
      status: recommendation.status,
      canBlockContributor: Boolean(recommendation.contributorKeyHash),
      acceptedAt: recommendation.acceptedAt,
      acceptanceOrder: recommendation.acceptanceOrder,
      submittedAt: recommendation.submittedAt,
    })))
  }, 404)) })

http.route({ path: '/api/owner/recommendations', method: 'PATCH', handler: httpAction(async (ctx, request) =>
  // A foreign recommendation and a missing one deliberately look the same.
  ownerRoute(ctx, 'recommendation_status', 'That recommendation could not be updated.', async (ownerAuthUserId) => {
    const input = await readJSON(request, 2_048)
    const acceptanceOrder = await ctx.runMutation(internal.requests.setRecommendationStatusForOwner, {
      ownerAuthUserId, recommendationId: string(input.recommendationID), status: input.status,
    } as never)
    return json({ updated: true, acceptanceOrder })
  }, 404)) })

http.route({ path: '/api/owner/recommendation-reports', method: 'POST', handler: httpAction(async (ctx, request) =>
  ownerRoute(ctx, 'recommendation_report', 'That recommendation could not be reported.', async (ownerAuthUserId) => {
    const input = await readJSON(request, 2_048)
    await ctx.runMutation(internal.requests.reportRecommendationForOwner, {
      ownerAuthUserId, recommendationId: string(input.recommendationID), reason: input.reason,
    } as never)
    return json({ reported: true })
  }, 404)) })

http.route({ path: '/api/owner/recommendation-blocks', method: 'POST', handler: httpAction(async (ctx, request) =>
  ownerRoute(ctx, 'recommendation_block', 'That contributor could not be blocked.', async (ownerAuthUserId) => {
    const input = await readJSON(request, 2_048)
    await ctx.runMutation(internal.requests.blockRecommendationContributorForOwner, {
      ownerAuthUserId, recommendationId: string(input.recommendationID),
    } as never)
    return json({ blocked: true })
  }, 404)) })

// Native cloud AI is owner-only and receives only text explicitly selected in
// the app's per-request consent sheet. Authentication runs before the body is
// read so signed-out callers cannot exercise parsing or provider work.
http.route({ path: '/api/ai/suggestions', method: 'POST', handler: httpAction(async (ctx, request) => {
  let ownerAuthUserId: string
  try {
    ownerAuthUserId = await requireOwnerAuthUserId(ctx)
  } catch {
    return json({ message: 'Sign in again to use cloud intelligence.' }, 401)
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return json({ message: 'Cloud intelligence expects JSON.' }, 415)
  }
  let parsed: unknown
  try {
    const body = await readBoundedAIRequestBody(request)
    if (body === null) return json({ message: 'Select fewer or shorter notes.' }, 413)
    parsed = JSON.parse(body)
  } catch {
    return json({ message: 'Check the selected notes and try again.' }, 400)
  }
  const input = parseCloudAISuggestionRequest(parsed)
  if (!input) return json({ message: 'Select between 1 and 20 valid notes.' }, 400)

  try {
    const result = await generateSuggestionsForOwner(ctx, {
      ownerAuthUserId,
      ...input,
    })
    if (result.kind === 'rate_limited') {
      return json({ message: 'You have reached the cloud-intelligence limit. Try again later.' }, 429)
    }
    return new Response(JSON.stringify({ suggestions: result.suggestions }), {
      headers: {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'access-control-allow-origin': process.env.SITE_URL ?? '',
        vary: 'Origin',
      },
    })
  } catch (error) {
    await reportFailure(ctx, 'cloud_ai', error)
    // Never log prompts, journal text, source IDs, or provider responses.
    return json({ message: 'Cloud intelligence is temporarily unavailable. Your journal was not changed.' }, 503)
  }
}) })

// Native owner search is authenticated and quota-limited before a billable
// Google request. Signed-out clients keep using Apple search or a manual pin.
http.route({ path: '/api/owner/places/autocomplete', method: 'POST', handler: httpAction(async (ctx, request) => {
  let ownerAuthUserId: string
  try {
    ownerAuthUserId = await requireOwnerAuthUserId(ctx)
  } catch {
    return json({ message: 'Sign in to search Google places.' }, 401)
  }
  let body: unknown
  try {
    const raw = await readBoundedRequestBody(request, 2048)
    if (raw === null) return json({ message: 'Place search input is too long.' }, 413)
    body = JSON.parse(raw)
  } catch {
    return json({ message: 'Enter a place to search.' }, 400)
  }
  const input = parseNativePlaceAutocompleteInput(body)
  if (!input) return json({ message: 'Enter at least two characters to search.' }, 400)
  try {
    await ctx.runMutation(internal.placeLimits.consumeOwnerSearch, { ownerAuthUserId })
  } catch (error) {
    await reportFailure(ctx, 'place_search_budget', error)
    return json({ message: 'Place search limit reached. Try again later.' }, 429)
  }
  try {
    const suggestions = await ctx.runAction(internal.places.autocomplete, input)
    return new Response(JSON.stringify(suggestions), {
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    })
  } catch (error) {
    await reportFailure(ctx, 'place_autocomplete', error)
    return json({ message: 'Place suggestions are temporarily unavailable.' }, 503)
  }
}) })

http.route({ path: '/api/owner/places/search', method: 'POST', handler: httpAction(async (ctx, request) => {
  let ownerAuthUserId: string
  try {
    ownerAuthUserId = await requireOwnerAuthUserId(ctx)
  } catch {
    return json({ message: 'Sign in to search Google places.' }, 401)
  }

  let body: unknown
  try {
    const raw = await readBoundedRequestBody(request, 2_048)
    if (raw === null) return json({ message: 'Place search input is too long.' }, 413)
    body = JSON.parse(raw)
  } catch {
    return json({ message: 'Enter a place to search.' }, 400)
  }
  const input = parseNativePlaceSearchInput(body)
  if (!input) {
    return json({ message: 'Enter a 3–100 character place search and a valid Journey destination.' }, 400)
  }
  try {
    await ctx.runMutation(internal.placeLimits.consumeOwnerSearch, { ownerAuthUserId })
  } catch (error) {
    await reportFailure(ctx, 'place_search_budget', error)
    return json({ message: 'Place search limit reached. Try again later.' }, 429)
  }
  try {
    const places = await ctx.runAction(internal.places.search, input)
    return json(places.map(toNativePlace))
  } catch (error) {
    await reportFailure(ctx, 'place_search', error)
    return json({ message: 'Place search is temporarily unavailable.' }, 503)
  }
}) })

// Place IDs are durable; display details are fetched only while an owner is
// viewing them. This response must never be cached by a browser or proxy.
http.route({ path: '/api/owner/places/details', method: 'GET', handler: httpAction(async (ctx, request) => {
  let ownerAuthUserId: string
  try {
    ownerAuthUserId = await requireOwnerAuthUserId(ctx)
  } catch {
    return json({ message: 'Sign in to view this place.' }, 401)
  }
  const placeID = new URL(request.url).searchParams.get('placeID') ?? ''
  const sessionToken = new URL(request.url).searchParams.get('sessionToken')
  if (!placeID || placeID.length > 255) return json({ message: 'Invalid Place ID.' }, 400)
  if (sessionToken !== null && !validPlaceSessionToken(sessionToken)) return json({ message: 'Invalid place session.' }, 400)
  try {
    await ctx.runMutation(internal.placeLimits.consumeOwnerSearch, { ownerAuthUserId })
    const place = await ctx.runAction(internal.places.details, { placeID, sessionToken: sessionToken ?? undefined })
    return new Response(JSON.stringify(toNativePlace(place)), {
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    })
  } catch (error) {
    await reportFailure(ctx, 'place_details', error)
    return json({ message: 'Place details are temporarily unavailable.' }, 503)
  }
}) })

// Reel imports are private drafts. Native clients never receive the Modal
// ingress URL or its credential; every owner endpoint authenticates first.
http.route({ path: '/api/owner/imports', method: 'POST', handler: httpAction(async (ctx, request) => {
  let ownerAuthUserId: string
  try { ownerAuthUserId = await requireOwnerAuthUserId(ctx) }
  catch { return privateJson({ message: 'Sign in to import a reel.' }, 401) }
  // Refuse before a quota is charged; the queued job could only ever fail.
  if (!reelImportCapabilities().reelLinks) return privateJson({ message: 'Reel links can’t be imported right now.' }, 503)
  const raw = await readReelImportBody(request)
  const input = raw === null ? null : parseImportBody(raw)
  const idempotencyKey = safeIdempotencyKey(input?.idempotencyKey)
  const sourceURL = safeSourceURL(input?.sourceURL, true)
  if (!idempotencyKey || !sourceURL) return privateJson({ message: 'Provide a valid reel link and request ID.' }, 400)
  try {
    const result = await ctx.runMutation(internal.imports.createLinkForOwner, { ownerAuthUserId, idempotencyKey, sourceURL })
    return privateJson({ id: result.id }, result.created ? 201 : 200)
  } catch {
    return privateJson({ message: 'This link could not be imported. Check the URL or your daily limit.' }, 400)
  }
}) })

const ownerVideoUpload = httpAction(async (ctx, request) => {
  let ownerAuthUserId: string
  try { ownerAuthUserId = await requireOwnerAuthUserId(ctx) }
  catch { return privateJson({ message: 'Sign in to upload a clip.' }, 401) }
  if (!reelImportCapabilities().reelUploads) return privateJson({ message: 'Video import isn’t available right now.' }, 503)
  const url = new URL(request.url)
  const importId = safeImportId(url.searchParams.get('importId'))
  const idempotencyKey = safeIdempotencyKey(url.searchParams.get('idempotencyKey'))
  const sourceURL = safeSourceURL(url.searchParams.get('sourceURL') ?? undefined)
  if (Boolean(importId) === Boolean(idempotencyKey) || sourceURL === null) {
    return privateJson({ message: 'Invalid upload request.' }, 400)
  }
  const preflight = reelVideoPreflight(request.headers)
  if (!preflight.ok) return privateJson({ message: preflight.message }, preflight.status)
  let blob: Blob | null
  try {
    blob = await readReelVideoBody(request, preflight.contentType)
  } catch {
    return privateJson({ message: 'The video upload was interrupted.' }, 400)
  }
  if (!blob) {
    return privateJson({ message: 'Choose a video under 20 MB.' }, 413)
  }
  let storageId: Id<'_storage'>
  try {
    storageId = await ctx.storage.store(blob)
  } catch {
    return privateJson({ message: 'Upload could not be completed. Please retry.' }, 503)
  }
  let result: { id: Id<'reelImports'>; accepted: boolean; created: boolean } | null
  try {
    result = await ctx.runMutation(internal.imports.commitVideoUploadForOwner, {
      ownerAuthUserId, importId: importId ? importId as Id<'reelImports'> : undefined,
      idempotencyKey: idempotencyKey ?? undefined, sourceURL, storageId,
      contentType: preflight.contentType,
    })
  } catch {
    try { await ctx.storage.delete(storageId) } catch { console.error('Failed to delete rejected reel upload.') }
    return privateJson({ message: 'This clip could not be queued. Check your daily limit or try a new import.' }, 400)
  }
  if (!result || !result.accepted) {
    try { await ctx.storage.delete(storageId) } catch { console.error('Failed to delete unused reel upload.') }
  }
  if (!result) return privateJson({ message: 'Import not found.' }, 404)
  return privateJson({ id: result.id }, result.created ? 201 : 200)
})

http.route({ path: '/api/owner/imports/upload', method: 'POST', handler: ownerVideoUpload })

http.route({ path: '/api/owner/imports', method: 'GET', handler: httpAction(async (ctx, request) => {
  let ownerAuthUserId: string
  try { ownerAuthUserId = await requireOwnerAuthUserId(ctx) }
  catch { return privateJson({ message: 'Sign in to view imports.' }, 401) }
  const requestedId = new URL(request.url).searchParams.get('importId')
  if (requestedId !== null) {
    const importId = safeImportId(requestedId)
    if (!importId) return privateJson({ message: 'Import not found.' }, 404)
    try {
      const record = await ctx.runQuery(internal.imports.getForOwner, { ownerAuthUserId, importId: importId as Id<'reelImports'> })
      if (!record) return privateJson({ message: 'Import not found.' }, 404)
      // Polling must not trigger billable Places Details requests. The owner
      // explicitly resolves a selected Place ID through the quota-limited
      // /api/owner/places/details endpoint when reviewing a candidate.
      return privateJson({
        ...record,
        candidates: record.candidates.map((candidate) => ({ ...candidate, places: [] })),
      })
    } catch {
      return privateJson({ message: 'Import not found.' }, 404)
    }
  }
  const records = await ctx.runQuery(internal.imports.listForOwner, { ownerAuthUserId })
  return privateJson(records.map((record) => ({
    ...record, candidates: record.candidates.map((candidate) => ({ ...candidate, places: [] })),
  })))
}) })

http.route({ path: '/api/owner/imports', method: 'DELETE', handler: httpAction(async (ctx, request) => {
  let ownerAuthUserId: string
  try { ownerAuthUserId = await requireOwnerAuthUserId(ctx) }
  catch { return privateJson({ message: 'Sign in to remove an import.' }, 401) }
  const raw = await readReelImportBody(request)
  const input = raw === null ? null : parseImportBody(raw)
  const importId = safeImportId(input?.importId)
  if (!importId) return privateJson({ message: 'Import not found.' }, 404)
  try {
    const deleted = await ctx.runMutation(internal.imports.deleteForOwner, {
      ownerAuthUserId, importId: importId as Id<'reelImports'>,
    })
    return deleted ? privateJson({ deleted: true }) : privateJson({ message: 'Import not found.' }, 404)
  } catch {
    return privateJson({ message: 'Import not found.' }, 404)
  }
}) })

http.route({ path: '/api/internal/imports/callback', method: 'POST', handler: httpAction(async (ctx, request) => {
  const secret = process.env.MODAL_IMPORT_CALLBACK_SECRET
  if (!secret) return privateJson({ message: 'Callback unavailable.' }, 503)
  const raw = await readReelImportBody(request)
  if (raw === null || !await verifyEdgeIngressSignature({
    rawBody: raw,
    signatureHeader: request.headers.get('x-vazhi-edge-signature'),
    signingSecret: secret,
  })) return privateJson({ message: 'Invalid callback.' }, 401)
  const input = parseImportBody(raw)
  const importId = safeImportId(input?.importId)
  if (!input || !importId) return privateJson({ message: 'Invalid callback.' }, 400)
  try {
    const accepted = await ctx.runMutation(internal.imports.acceptCallback, {
      importId: importId as Id<'reelImports'>,
      attempt: input.attempt,
      status: input.status,
      failureCode: input.failureCode,
      mediaSignals: input.mediaSignals,
      warningCodes: input.warnings,
      candidates: input.candidates,
    } as never)
    return privateJson({ accepted })
  } catch {
    return privateJson({ message: 'Invalid callback.' }, 400)
  }
}) })

http.route({ path: '/api/recommendations', method: 'OPTIONS', handler: httpAction(async () => new Response(null, { headers: { 'access-control-allow-origin': process.env.SITE_URL ?? '', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type, authorization', 'vary': 'Origin' } })) })

export default http
