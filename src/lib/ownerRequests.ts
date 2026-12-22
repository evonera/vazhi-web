import { getConvexAccessToken, SignedOutError } from './auth'
import type { Place, RecommendationCategory } from './contracts'

export type OwnerRequest = {
  id: string; slug: string; prompt: string; destination: string
  status: 'open' | 'closed'; recommendationCount: number
}
export type OwnerRecommendation = {
  id: string; anonymous: boolean; contributorName?: string; contributorHandle?: string
  category: RecommendationCategory; place: Place; note: string; referenceURL?: string
  status: 'pending' | 'accepted' | 'ignored'; canBlockContributor: boolean; submittedAt: number
}
export const reportReasons = ['Inappropriate or offensive', 'Spam or commercial', 'Unsafe or dangerous advice'] as const

/** Owner calls always go through the same-origin Worker with a fresh token. */
async function owner<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const token = await getConvexAccessToken()
  const response = await fetch(`/api/owner/${path}`, {
    method, signal,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (response.status === 401) throw new SignedOutError()
  const result = await response.json().catch(() => null) as { message?: string } | null
  if (!response.ok) throw new Error(result?.message ?? 'Something went wrong. Please try again.')
  return result as T
}

export const ownerRequestsAPI = {
  list: (signal?: AbortSignal) => owner<OwnerRequest[]>('ask-requests', 'GET', undefined, signal),
  setStatus: (requestID: string, status: 'open' | 'closed') => owner('ask-requests', 'PATCH', { requestID, status }),
  recommendations: (requestID: string) =>
    owner<OwnerRecommendation[]>(`recommendations?requestID=${encodeURIComponent(requestID)}&placesVersion=2`),
  sort: (recommendationID: string, status: 'accepted' | 'ignored') => owner('recommendations', 'PATCH', { recommendationID, status }),
  report: (recommendationID: string, reason: string) => owner('recommendation-reports', 'POST', { recommendationID, reason }),
  block: (recommendationID: string) => owner('recommendation-blocks', 'POST', { recommendationID }),
}
