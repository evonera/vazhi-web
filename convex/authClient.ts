import { verifyEdgeIngressSignature } from '../src/lib/edgeIngressSignature'
import { opaqueRateLimitKey } from '../src/lib/publicIngress'

/** Internal only: any value a caller sends is discarded before use. */
export const trustedClientHeader = 'x-vazhi-trusted-client'
export const edgeClientHeader = 'x-vazhi-edge-client'
export const edgeClientSignatureHeader = 'x-vazhi-edge-client-signature'

/** Better Auth only accepts IP-shaped identities, so carry 64 hash bits in one. */
function asAddress(opaqueKey: string) {
  return `${opaqueKey.slice(0, 16).match(/.{4}/g)!.join(':')}::`
}

type RequestMeta = { meta?: { getRequestMetadata?: () => Promise<{ ip: string | null }> } }

/**
 * Identify who is calling, for rate limiting only. Browser traffic arrives
 * through our Worker, which signs a hash of the visitor's address. The iPhone
 * app calls Convex directly, where the platform reports the connection's own.
 */
export async function trustedClientAddress(ctx: RequestMeta, request: Request): Promise<string | null> {
  const edgeSecret = process.env.EDGE_INGRESS_SIGNING_SECRET
  const edgeClient = request.headers.get(edgeClientHeader)
  if (edgeSecret && edgeClient && /^[a-f0-9]{64}$/.test(edgeClient) && await verifyEdgeIngressSignature({
    rawBody: `auth-client:${edgeClient}`,
    signatureHeader: request.headers.get(edgeClientSignatureHeader),
    signingSecret: edgeSecret,
  })) return asAddress(edgeClient)

  const salt = process.env.RATE_LIMIT_SALT ?? process.env.BETTER_AUTH_SECRET
  const ip = await ctx.meta?.getRequestMetadata?.().then(meta => meta.ip, () => null)
  return ip && salt ? asAddress(await opaqueRateLimitKey(ip, salt)) : null
}

/** Attach the verified identity before Better Auth reads the request. */
export function withTrustedClient<Ctx, Auth extends { handler: (request: Request) => Promise<Response> }>(
  createAuth: (ctx: Ctx) => Auth,
): (ctx: Ctx) => Auth {
  return (ctx) => {
    const auth = createAuth(ctx)
    return {
      ...auth,
      handler: async (request: Request) => {
        const headers = new Headers(request.headers)
        const client = await trustedClientAddress(ctx as RequestMeta, request)
        headers.delete(trustedClientHeader)
        if (client) headers.set(trustedClientHeader, client)
        return auth.handler(new Request(request, { headers }))
      },
    }
  }
}
