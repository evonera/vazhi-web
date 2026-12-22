import { createAuthClient } from 'better-auth/react'
const baseURL = window.location.origin

export const authClient = createAuthClient({ baseURL })

/** Distinguishes "please sign in" from an outage, which needs a retry. */
export class SignedOutError extends Error {
  constructor() { super('Sign in to continue.') }
}

export async function getConvexAccessToken() {
  const response = await fetch(`${baseURL}/api/auth/convex/token`, { credentials: 'include' })
  if (response.status === 401 || response.status === 403) throw new SignedOutError()
  if (!response.ok) throw new Error('Vazhi is temporarily unavailable. Please try again.')
  return (await response.json() as { token: string }).token
}
