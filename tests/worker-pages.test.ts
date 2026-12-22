import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import worker, { type Env } from '../src/worker'

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const env: Env = {
  ASSETS: { fetch: async request => new URL(request.url).pathname === '/' ? new Response(html, { headers: { 'content-type': 'text/html' } }) : new Response(null, { status: 404 }) },
  CONVEX_HTTP_URL: 'https://backend.convex.site', PUBLIC_WEB_ORIGIN: 'https://vazhi.test',
}
const get = (path: string, overrides: Partial<Env> = {}, accept = '*/*') => worker.fetch(new Request(`https://vazhi.test${path}`, { headers: { accept } }), { ...env, ...overrides })
afterEach(() => vi.unstubAllGlobals())

test('known pages have their own title and unknown ones are real 404s', async () => {
  const titles = new Set<string>()
  for (const path of ['/', '/download', '/privacy', '/terms', '/support', '/report']) {
    const response = await get(path)
    expect(response.status).toBe(200)
    titles.add((await response.text()).match(/<title>(.*?)<\/title>/)![1])
  }
  expect(titles.size).toBe(6)
  for (const path of ['/nope', '/privacy/extra', '/ask/', '/constructor']) {
    const response = await get(path)
    expect(response.status, path).toBe(404)
    expect(await response.text()).toContain('noindex')
  }
  expect((await get('/missing.png')).status).toBe(404)
  expect((await get('/api/unknown')).status).toBe(404)
})

test('a missing guide is a 404 but a backend outage is not', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
  expect((await get('/@asha/penang-walk')).status).toBe(404)
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down') }))
  expect((await get('/@asha/penang-walk')).status).toBe(200)
  // Encoded links open the same guide.
  expect((await get('/%40asha/penang-walk')).status).toBe(200)
})

test('shared pages carry a large PNG preview, and private links stay out of search', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ slug: 'abc', prompt: 'Cost $& or $1?', destination: 'Penang' }))))
  const body = await (await get('/ask/abc')).text()
  expect(body).toContain('<meta property="og:image" content="https://vazhi.test/share-card.png">')
  expect(body).toContain('summary_large_image')
  expect(body).toContain('noindex')
  // Replacement patterns in user text must stay literal.
  expect(body).toContain('Cost $&amp; or $1?')
  const png = readFileSync(new URL('../public/share-card.png', import.meta.url))
  expect(png.subarray(1, 4).toString()).toBe('PNG')
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630])
})

test('security headers, robots and sitemap are served', async () => {
  const page = await get('/')
  expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  expect(page.headers.get('content-security-policy')).toContain('connect-src \'self\' https://challenges.cloudflare.com https://backend.convex.site')
  expect(page.headers.get('strict-transport-security')).toBeTruthy()
  expect(page.headers.get('x-content-type-options')).toBe('nosniff')
  expect(await (await get('/robots.txt')).text()).toContain('Sitemap: https://vazhi.test/sitemap.xml')
  expect(await (await get('/sitemap.xml')).text()).toContain('<loc>https://vazhi.test/support</loc>')
})

test('an unreachable backend returns readable JSON, and large bodies stop early', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('private detail') }))
  const post = (path: string, body: string) => worker.fetch(new Request(`https://vazhi.test${path}`, { method: 'POST', body, headers: { 'content-type': 'application/json' } }), { ...env, VAZHI_ENVIRONMENT: 'development' })
  const failed = await post('/api/reports', '{}')
  expect(failed.status).toBe(502)
  expect(await failed.text()).not.toContain('private detail')
  expect((await post('/api/reports', 'x'.repeat(17_000))).status).toBe(413)
  expect((await post('/api/auth/sign-in/email', 'x'.repeat(33_000))).status).toBe(413)
})

test('auth traffic carries a signed, hashed visitor identity', async () => {
  const upstream = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response('{}')); vi.stubGlobal('fetch', upstream)
  await worker.fetch(new Request('https://vazhi.test/api/auth/get-session', { headers: { 'cf-connecting-ip': '203.0.113.7', 'x-vazhi-edge-client': 'forged' } }), { ...env, EDGE_INGRESS_SIGNING_SECRET: 's', RATE_LIMIT_SALT: 'r' })
  const headers = new Headers(upstream.mock.calls[0][1]?.headers)
  expect(headers.get('x-vazhi-edge-client')).toMatch(/^[a-f0-9]{64}$/)
  expect(headers.get('x-vazhi-edge-client-signature')).toMatch(/^t=\d+,v1=/)
  expect(JSON.stringify([...headers])).not.toContain('203.0.113.7')
})
