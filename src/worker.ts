import { edgeIngressSignature } from './lib/edgeIngressSignature'
import { mayBypassTurnstile, opaqueRateLimitKey } from './lib/publicIngress'
import { readBoundedRequestBody } from './lib/boundedRequestBody'
import { cookieValue, makeContributorCookie, readContributorCookie } from './lib/contributorIdentity'

interface AssetFetcher {
  fetch(request: Request): Promise<Response>
}

export interface Env {
  ASSETS: AssetFetcher
  CONVEX_HTTP_URL?: string
  EDGE_INGRESS_SIGNING_SECRET?: string
  RATE_LIMIT_SALT?: string
  TURNSTILE_SECRET_KEY?: string
  VAZHI_ENVIRONMENT?: string
  IOS_APP_STORE_URL?: string
  PUBLIC_WEB_ORIGIN?: string
}

type PublicAsk = { slug: string; prompt: string; destination: string }
type PublicProfile = { handle: string; displayName?: string; bio?: string }
type PublicGuide = {
  handle: string
  title: string
  destination?: string
  subtitle?: string
  disclaimer?: string
  versionNumber: number
  visibility?: 'public' | 'unlisted'
}

function escapeHTML(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character)
}

function metadataText(value: unknown, fallback: string, maximumLength: number) {
  if (typeof value !== 'string') return fallback
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned ? cleaned.slice(0, maximumLength) : fallback
}

// PNG, because most chat apps ignore SVG previews.
const shareImagePath = '/share-card.png'

function publicOrigin(env: Env) {
  try {
    const configured = env.PUBLIC_WEB_ORIGIN ? new URL(env.PUBLIC_WEB_ORIGIN) : undefined
    return configured?.protocol === 'https:' ? configured.origin : 'https://vazhi.app'
  } catch {
    return 'https://vazhi.app'
  }
}

function metadata(input: { title: string; description: string; canonicalURL: string; noIndex?: boolean }) {
  const title = escapeHTML(metadataText(input.title, 'Vazhi', 160))
  const description = escapeHTML(metadataText(input.description, 'Capture places. Ask your people. Plan a day. A private travel journal with editable itineraries.', 300))
  const canonicalURL = escapeHTML(input.canonicalURL)
  const imageURL = escapeHTML(`${new URL(input.canonicalURL).origin}${shareImagePath}`)
  const image = `<meta property="og:image" content="${imageURL}"><meta property="og:image:type" content="image/png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="Vazhi: capture places, ask your people, plan a day.">`
  const robots = input.noIndex ? '<meta name="robots" content="noindex">' : ''
  return `<title>${title}</title><meta name="description" content="${description}"><meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:type" content="website"><meta property="og:url" content="${canonicalURL}">${image}${robots}<meta name="twitter:card" content="summary_large_image"><link rel="canonical" href="${canonicalURL}">`
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

async function turnstilePasses(input: Record<string, unknown>, request: Request, env: Env) {
  if (mayBypassTurnstile(env.VAZHI_ENVIRONMENT, env.TURNSTILE_SECRET_KEY)) return true
  if (!env.TURNSTILE_SECRET_KEY) return false
  const token = typeof input.turnstileToken === 'string' ? input.turnstileToken : undefined
  if (!token) return false
  const form = new FormData()
  form.set('secret', env.TURNSTILE_SECRET_KEY)
  form.set('response', token)
  const remoteIP = request.headers.get('cf-connecting-ip')
  if (remoteIP) form.set('remoteip', remoteIP)
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(10_000),
  })
  return (await response.json() as { success?: boolean }).success === true
}

type SignedPublicIngressPath = '/api/recommendations' | '/api/reports' | '/places/search'

/** Fixed upstream only; never a caller-controlled proxy or a cached session. */
async function forwardAuth(request: Request, env: Env) {
  if (!env.CONVEX_HTTP_URL) return json({ message: 'Account access is not configured.' }, 503)
  const url = new URL(request.url)
  if (!['GET', 'POST', 'PATCH', 'OPTIONS'].includes(request.method)) return json({}, 405)
  // Preserve Origin for Better Auth's CSRF validation. Reject browser writes
  // from other sites before forwarding; native bearer requests have no Origin.
  const origin = request.headers.get('origin')
  if (origin && origin !== url.origin && origin !== 'https://appleid.apple.com') return json({}, 403)
  const headers = new Headers()
  for (const name of ['authorization', 'cookie', 'content-type', 'origin', 'accept']) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  if (env.EDGE_INGRESS_SIGNING_SECRET && env.RATE_LIMIT_SALT) {
    // Lets the backend limit each visitor separately without seeing an IP.
    const client = await opaqueRateLimitKey(request.headers.get('cf-connecting-ip'), env.RATE_LIMIT_SALT)
    headers.set('x-vazhi-edge-client', client)
    headers.set('x-vazhi-edge-client-signature', await edgeIngressSignature(`auth-client:${client}`, env.EDGE_INGRESS_SIGNING_SECRET))
  }
  // Auth and owner requests are JSON or form text; nothing here is binary.
  const body = ['GET', 'OPTIONS'].includes(request.method) ? undefined : await readBoundedRequestBody(request, 32_768)
  if (body === null) return json({}, 413)
  const upstream = new URL(url.pathname + url.search, env.CONVEX_HTTP_URL)
  try {
    const response = await fetch(upstream, { method: request.method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(15_000) })
    const resultHeaders = new Headers(response.headers)
    resultHeaders.set('cache-control', 'no-store')
    // Better Auth uses host-only cookies; the browser receives them from the
    // Worker, so Safari does not need third-party cookie access.
    resultHeaders.delete('access-control-allow-origin')
    resultHeaders.delete('access-control-allow-credentials')
    return new Response(response.body, { status: response.status, headers: resultHeaders })
  } catch { return json({ message: 'Account access is temporarily unavailable.' }, 502) }
}

async function forwardSignedPublicIngress(
  path: SignedPublicIngressPath,
  request: Request,
  env: Env,
) {
  if (!env.CONVEX_HTTP_URL) return json({ message: 'This request is unavailable.' }, 503)
  const received = await readBoundedRequestBody(request, 16_384)
  if (received === null) return json({ message: 'This request is too large.' }, 413)
  let rawBody = received
  let input: Record<string, unknown>
  try {
    const parsed = JSON.parse(rawBody) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid input')
    input = parsed as Record<string, unknown>
  } catch {
    return json({ message: 'Check the form and try again.' }, 400)
  }

  if (path === '/api/recommendations') {
    const identity = await readContributorCookie(
      cookieValue(request.headers.get('cookie'), 'vazhi_sender'),
      env.EDGE_INGRESS_SIGNING_SECRET ?? '',
    )
    if (identity) {
      // This field is covered by the edge signature below; callers cannot
      // choose or forge the identity used by the owner-scoped block list.
      input.contributorID = identity
      rawBody = JSON.stringify(input)
    } else if (env.VAZHI_ENVIRONMENT !== 'development') {
      return json({ message: 'Refresh this link before sending your recommendation.' }, 400)
    }
  }

  // Place type-ahead remains frictionless. Recommendation submissions must
  // pass Turnstile; their verified browser identity is added before signing.
  if (path === '/api/recommendations') {
    let passed: boolean
    try { passed = await turnstilePasses(input, request, env) }
    catch { return json({ message: 'Verification is temporarily unavailable. Please try again.' }, 503) }
    if (!passed) return json({ message: 'Please complete the verification and try again.' }, 400)
  }
  const isDevelopment = env.VAZHI_ENVIRONMENT === 'development'
  if ((!env.EDGE_INGRESS_SIGNING_SECRET || !env.RATE_LIMIT_SALT) && !isDevelopment) {
    return json({ message: 'This request is unavailable.' }, 503)
  }

  const headers = new Headers({ 'content-type': 'application/json' })
  if (env.EDGE_INGRESS_SIGNING_SECRET) {
    headers.set(
      'x-vazhi-edge-signature',
      await edgeIngressSignature(rawBody, env.EDGE_INGRESS_SIGNING_SECRET),
    )
  }
  if (env.RATE_LIMIT_SALT) {
    headers.set(
      'x-vazhi-rate-key',
      await opaqueRateLimitKey(request.headers.get('cf-connecting-ip'), env.RATE_LIMIT_SALT),
    )
  }
  const origin = env.CONVEX_HTTP_URL.replace(/\/$/, '')
  let response: Response
  try {
    response = await fetch(`${origin}${path}`, { method: 'POST', headers, body: rawBody, signal: AbortSignal.timeout(15_000) })
  } catch { return json({ message: 'Vazhi is temporarily unavailable. Please try again.' }, 502) }
  return new Response(response.body, {
    status: response.status,
    headers: {
      'content-type': response.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  })
}

type Page = { html: string; status: number }
const notFound: Page = {
  status: 404,
  html: '<title>Page not found | Vazhi</title><meta name="robots" content="noindex">',
}
// The page still loads and retries in the browser, so keep the default tags.
const upstreamUnavailable: Page = { status: 200, html: '' }

const staticPages: Record<string, { title: string; description: string; noIndex?: boolean }> = {
  '/': { title: 'Vazhi — Ask the Way', description: 'Capture places. Ask your people. Plan a day. A private travel journal with editable itineraries.' },
  '/download': { title: 'Download Vazhi for iPhone', description: 'Capture places, ask your people, and plan a day with Vazhi. Android is coming soon.' },
  '/privacy': { title: 'Privacy | Vazhi', description: 'What Vazhi keeps on your iPhone, what it syncs, and what you choose to share.' },
  '/terms': { title: 'Terms | Vazhi', description: 'The terms for using Vazhi and its shared links and guides.' },
  '/support': { title: 'Support | Vazhi', description: 'Get help with Vazhi, your account, or something you shared.' },
  '/report': { title: 'Report content | Vazhi', description: 'Tell Vazhi about a guide or Ask link that should be reviewed.' },
  '/legal/privacy': { title: 'Privacy | Vazhi', description: 'What Vazhi keeps on your iPhone, what it syncs, and what you choose to share.', noIndex: true },
  '/legal/terms': { title: 'Terms | Vazhi', description: 'The terms for using Vazhi and its shared links and guides.', noIndex: true },
  '/requests': { title: 'Your requests | Vazhi', description: 'Read and sort the recommendations people sent you.', noIndex: true },
  '/sign-in': { title: 'Sign in | Vazhi', description: 'Sign in to Vazhi.', noIndex: true },
}

async function requestMetadata(url: URL, env: Env): Promise<Page> {
  const origin = publicOrigin(env)
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/$/, '') : url.pathname
  const page = Object.hasOwn(staticPages, path) ? staticPages[path] : undefined
  if (page) return { status: 200, html: metadata({ ...page, canonicalURL: `${origin}${path}` }) }

  const askMatch = path.match(/^\/ask\/([^/]+)$/)
  const profileMatch = url.pathname.match(/^\/@([a-z0-9_]{3,24})\/?$/i)
  const guideMatch = url.pathname.match(/^\/@([a-z0-9_]{3,24})\/([a-z0-9-]{3,64})\/?$/i)
  const convexOrigin = env.CONVEX_HTTP_URL?.replace(/\/$/, '')
  if (!askMatch && !profileMatch && !guideMatch) return notFound
  if (path === '/ask/demo-malaysia' || path === '/ask/demo-malaysia-closed') return { status: 200, html: metadata({
    title: 'Try Ask the Way | Vazhi', description: 'Going to Malaysia in November — where should I go?',
    canonicalURL: `${origin}/ask/demo-malaysia`, noIndex: path !== '/ask/demo-malaysia',
  }) }
  if (!convexOrigin) return upstreamUnavailable
  // Only a definite "no" from the backend is a 404; an outage is not.
  const missing = (response: Response) => response.status === 404 ? notFound : upstreamUnavailable

  try {
    if (askMatch) {
      const slug = askMatch[1]
      const response = await fetch(`${convexOrigin}/api/ask?slug=${encodeURIComponent(slug)}`)
      if (!response.ok) return missing(response)
      const ask = await response.json() as PublicAsk
      return { status: 200, html: metadata({
        title: `${metadataText(ask.destination, 'Travel', 80)} · Ask the Way | Vazhi`,
        description: metadataText(ask.prompt, 'Recommend a place worth their time.', 200),
        canonicalURL: `${origin}/ask/${encodeURIComponent(slug)}`,
        // A personal question shared by link should not turn up in search.
        noIndex: true,
      }) }
    }

    if (guideMatch) {
      const [, handle, slug] = guideMatch
      const requestedVersion = url.searchParams.get('version')
      let versionQuery = ''
      let canonicalQuery = ''
      if (requestedVersion !== null) {
        const versionNumber = Number(requestedVersion)
        if (!Number.isSafeInteger(versionNumber) || versionNumber <= 0) return notFound
        versionQuery = `&version=${encodeURIComponent(String(versionNumber))}`
        canonicalQuery = `?version=${encodeURIComponent(String(versionNumber))}`
      }
      const response = await fetch(`${convexOrigin}/api/listing?handle=${encodeURIComponent(handle)}&slug=${encodeURIComponent(slug)}${versionQuery}`)
      if (!response.ok) return missing(response)
      const guide = await response.json() as PublicGuide
      const title = metadataText(guide.title, 'Vazhi guide', 120)
      const safeHandle = metadataText(guide.handle, handle, 24)
      const versionLabel = requestedVersion === null ? '' : ` · version ${guide.versionNumber}`
      return { status: 200, html: metadata({
        title: `${title}${versionLabel} · @${safeHandle} | Vazhi`,
        description: metadataText(guide.subtitle, metadataText(guide.disclaimer, metadataText(guide.destination, 'A versioned Vazhi guide.', 120), 220), 220),
        canonicalURL: `${origin}/@${encodeURIComponent(handle)}/${encodeURIComponent(slug)}${canonicalQuery}`,
        noIndex: guide.visibility === 'unlisted',
      }) }
    }

    const handle = profileMatch![1]
    const response = await fetch(`${convexOrigin}/api/profile?handle=${encodeURIComponent(handle)}`)
    if (!response.ok) return missing(response)
    const profile = await response.json() as PublicProfile
    const safeHandle = metadataText(profile.handle, handle, 24)
    const displayName = metadataText(profile.displayName, `@${safeHandle}`, 80)
    return { status: 200, html: metadata({
      title: `${displayName} · @${safeHandle} | Vazhi`,
      description: metadataText(profile.bio, 'Owner-approved, versioned travel guides on Vazhi.', 220),
      canonicalURL: `${origin}/@${encodeURIComponent(handle)}`,
    }) }
  } catch { return upstreamUnavailable }
}

// Vite emits hashed module files and no inline scripts. Styles are allowed
// inline because React and Turnstile set style attributes.
function contentSecurityPolicy(env: Env) {
  let convexOrigin = ''
  try { convexOrigin = env.CONVEX_HTTP_URL ? new URL(env.CONVEX_HTTP_URL).origin : '' } catch { /* omitted */ }
  return [
    "default-src 'self'", "base-uri 'self'", "object-src 'none'", "frame-ancestors 'none'", "form-action 'self'",
    "script-src 'self' https://challenges.cloudflare.com", "frame-src https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'", "img-src 'self' data: https:", "font-src 'self' data:",
    `connect-src 'self' https://challenges.cloudflare.com ${convexOrigin}`.trim(),
  ].join('; ')
}

function secured(response: Response, env: Env) {
  const headers = new Headers(response.headers)
  headers.set('strict-transport-security', 'max-age=31536000')
  headers.set('x-content-type-options', 'nosniff')
  headers.set('referrer-policy', 'strict-origin-when-cross-origin')
  headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()')
  if (headers.get('content-type')?.includes('text/html')) {
    headers.set('x-frame-options', 'DENY')
    // Vite's dev server needs inline scripts and a local backend.
    if (env.VAZHI_ENVIRONMENT !== 'development' && import.meta.env.MODE !== 'development') headers.set('content-security-policy', contentSecurityPolicy(env))
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

const sitemapPaths = ['/', '/download', '/privacy', '/terms', '/support', '/report']

const worker = {
  async fetch(request: Request, env: Env) {
    return secured(await route(request, env), env)
  },
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  if (url.pathname.startsWith('/api/auth/') || url.pathname.startsWith('/api/owner/') || url.pathname.startsWith('/api/native/')) {
    return forwardAuth(request, env)
  }
  if (url.pathname === '/api/recommendations' || url.pathname === '/api/reports' || url.pathname === '/places/search') {
    if (request.method !== 'POST') return json({ message: 'Not found.' }, 404)
    return forwardSignedPublicIngress(url.pathname, request, env)
  }
  if (url.pathname.startsWith('/api/')) return json({ message: 'Not found.' }, 404)
  if (url.pathname === '/robots.txt') {
    return new Response(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /requests\nDisallow: /sign-in\n\nSitemap: ${publicOrigin(env)}/sitemap.xml\n`, {
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' },
    })
  }
  if (url.pathname === '/sitemap.xml') {
    const urls = sitemapPaths.map(path => `<url><loc>${escapeHTML(`${publicOrigin(env)}${path}`)}</loc></url>`).join('')
    return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`, {
      headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' },
    })
  }
  if (url.pathname === '/download' && request.method === 'GET') {
    const userAgent = request.headers.get('user-agent') ?? ''
    if (/iPhone|iPad|iPod/i.test(userAgent) && env.IOS_APP_STORE_URL?.startsWith('https://')) {
      return new Response(null, { status: 302, headers: { location: env.IOS_APP_STORE_URL } })
    }
  }

  // Real files (scripts, styles, images) first. The asset binding answers 404
  // for everything else, because unknown addresses must not look like pages.
  // Shared links often arrive with an encoded `@`; the page itself decodes it.
  if (/^\/%40/i.test(url.pathname)) url.pathname = `/@${url.pathname.slice(4)}`
  const isPage = url.pathname === '/' || url.pathname === '/index.html' || /^\/(?:ask\/|@)/.test(url.pathname)
  if (!isPage) {
    const asset = await env.ASSETS.fetch(request)
    if (asset.status !== 404) return asset
    const wantsPage = (request.method === 'GET' || request.method === 'HEAD') && !/\.[a-z0-9]{2,5}$/i.test(url.pathname)
    if (!wantsPage) return asset
  }

  // Link-preview bots often send `Accept: */*`, so never require text/html.
  const page = await requestMetadata(url.pathname === '/index.html' ? new URL('/', url) : url, env)
  const index = await env.ASSETS.fetch(new Request(new URL('/', url)))
  const headers = new Headers(index.headers)
  headers.set('content-type', 'text/html; charset=utf-8')
  headers.delete('etag')
  if (/^\/ask\/[^/]+$/.test(url.pathname) && page.status === 200 && page.html && env.EDGE_INGRESS_SIGNING_SECRET) {
    const existing = await readContributorCookie(
      cookieValue(request.headers.get('cookie'), 'vazhi_sender'),
      env.EDGE_INGRESS_SIGNING_SECRET,
    )
    if (!existing) {
      const token = await makeContributorCookie(env.EDGE_INGRESS_SIGNING_SECRET)
      headers.append('set-cookie', `vazhi_sender=${encodeURIComponent(token)}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`)
    }
    headers.set('cache-control', 'private, no-store')
  }
  const html = await index.text()
  return new Response(page.html ? html.replace(/<!-- vazhi:meta:start -->[\s\S]*?<!-- vazhi:meta:end -->/, () => page.html) : html, {
    status: index.ok ? page.status : index.status, headers,
  })
}

export default worker
