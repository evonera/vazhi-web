/** Production and preview public ingress fails closed when secrets are absent. */
export function developmentIngressSalt(
  environment: string | undefined,
  configuredSalt: string | undefined,
): string | undefined {
  if (configuredSalt) return configuredSalt
  return environment === 'development' ? 'development-only' : undefined
}

export function mayBypassTurnstile(
  environment: string | undefined,
  configuredSecret: string | undefined,
): boolean {
  return !configuredSecret && environment === 'development'
}

/**
 * One IPv6 customer usually controls a whole /64, so limiting single
 * addresses would let them rotate freely. IPv4 addresses are kept whole.
 */
export function clientNetwork(ip: string) {
  const address = ip.trim().toLowerCase()
  if (!address.includes(':')) return address
  const mapped = address.match(/^(?:::ffff:)(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return mapped[1]
  const [head, tail] = address.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
  return `${groups.slice(0, 4).map(group => (group || '0').replace(/^0+(?=.)/, '')).join(':')}::/64`
}

/** A stable per-edge-client key that never persists or forwards the raw IP. */
export async function opaqueRateLimitKey(remoteIP: string | null, salt: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(salt),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(remoteIP ? clientNetwork(remoteIP) : 'unknown'),
  )
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
