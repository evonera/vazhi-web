import { useCallback, useEffect, useRef, useState } from 'react'
import { SignedOutError } from '../lib/auth'
import { categoryLabel } from '../lib/contracts'
import { reportReasons } from '../lib/contracts'
import { ownerRequestsAPI, type OwnerRecommendation, type OwnerRequest } from '../lib/ownerRequests'

const messageFor = (reason: unknown) => reason instanceof Error && reason.message !== 'Failed to fetch'
  ? reason.message : 'Vazhi could not be reached. Check your connection and try again.'

export type InboxState =
  | { kind: 'loading' } | { kind: 'signedOut' }
  | { kind: 'failed'; message: string } | { kind: 'ready'; requests: OwnerRequest[] }

export function useOwnerRequests() {
  const [state, setState] = useState<InboxState>({ kind: 'loading' })
  const load = useCallback((signal?: AbortSignal) => {
    setState({ kind: 'loading' })
    ownerRequestsAPI.list(signal)
      .then(requests => { if (!signal?.aborted) setState({ kind: 'ready', requests }) })
      .catch(reason => {
        if (signal?.aborted) return
        setState(reason instanceof SignedOutError ? { kind: 'signedOut' } : { kind: 'failed', message: messageFor(reason) })
      })
  }, [])
  useEffect(() => {
    const abort = new AbortController()
    load(abort.signal)
    return () => abort.abort()
  }, [load])
  return { state, retry: () => load() }
}

export function RequestCard({ initial }: { initial: OwnerRequest }) {
  const [request, setRequest] = useState(initial)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const panelID = `replies-${request.id}`

  async function toggleStatus() {
    const status = request.status === 'open' ? 'closed' : 'open'
    setBusy(true); setError(null)
    try { await ownerRequestsAPI.setStatus(request.id, status); setRequest(current => ({ ...current, status })) }
    catch (reason) { setError(messageFor(reason)) }
    finally { setBusy(false) }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(new URL(`/ask/${request.slug}`, window.location.origin).href)
      setCopied(true); window.setTimeout(() => setCopied(false), 2_000)
    } catch { setError('The link could not be copied. Open it and copy the address instead.') }
  }

  return <article className="request-card">
    <div className="request-card-header">
      <span className={`status-pill status-pill--${request.status}`}>{request.status === 'open' ? 'Open' : 'Closed'}</span>
      <span className="request-count">{request.recommendationCount} {request.recommendationCount === 1 ? 'recommendation' : 'recommendations'}</span>
    </div>
    <h2>{request.destination}</h2>
    <p className="request-prompt">{request.prompt}</p>
    <div className="request-card-footer">
      <div className="request-card-actions">
        <button type="button" className="text-link" aria-expanded={open} aria-controls={panelID} onClick={() => setOpen(value => !value)}>{open ? 'Hide replies' : 'Read replies'}</button>
        <a className="text-link" href={`/ask/${request.slug}`}>Open public link ↗</a>
        <button type="button" className="text-link" onClick={() => void copy()}><span aria-live="polite">{copied ? 'Copied' : 'Copy link'}</span></button>
      </div>
      <button type="button" className="text-link" disabled={busy} onClick={() => void toggleStatus()}>{request.status === 'open' ? 'Close link' : 'Reopen link'}</button>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div id={panelID} hidden={!open}>{open && <Replies requestID={request.id} />}</div>
  </article>
}

function Replies({ requestID }: { requestID: string }) {
  const [replies, setReplies] = useState<OwnerRecommendation[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const latest = useRef(0)
  const load = useCallback(() => {
    // Only the newest request may update the list, so a slow earlier answer
    // cannot bring back a reply that was just hidden.
    const turn = ++latest.current
    setError(null)
    ownerRequestsAPI.recommendations(requestID)
      .then(rows => { if (turn === latest.current) setReplies(rows) })
      .catch(reason => { if (turn === latest.current) setError(messageFor(reason)) })
  }, [requestID])
  useEffect(() => { load(); return () => { latest.current += 1 } }, [load])

  if (error) return <p className="form-error" role="alert">{error} <button type="button" className="text-link" onClick={load}>Try again</button></p>
  if (!replies) return <p role="status">Loading replies…</p>
  return <>
    <p role="status" className="reply-notice">{notice}</p>
    {replies.length === 0 ? <p className="request-empty">No replies to show yet. Share the link with people who know the place.</p>
      : <ul className="reply-list">{replies.map(reply => <Reply key={reply.id} reply={reply}
          onSorted={status => setReplies(rows => rows?.map(row => row.id === reply.id ? { ...row, status } : row) ?? null)}
          onHidden={message => { setNotice(message); load() }} />)}</ul>}
  </>
}

function Reply({ reply, onSorted, onHidden }: {
  reply: OwnerRecommendation; onSorted: (status: 'accepted' | 'ignored') => void; onHidden: (message: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [confirmingBlock, setConfirmingBlock] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function run(action: () => Promise<unknown>, done: () => void) {
    setBusy(true); setError(null)
    try { await action(); done() } catch (reason) { setError(messageFor(reason)) } finally { setBusy(false) }
  }
  const isGoogle = reply.place.provider === 'google'
  // Google names are not stored, so link to the place instead of guessing.
  const mapURL = isGoogle && reply.place.providerPlaceID
    ? `https://www.google.com/maps/search/?api=1&query=Google%20Maps&query_place_id=${encodeURIComponent(reply.place.providerPlaceID)}` : null
  const author = reply.anonymous ? 'Anonymous' : reply.contributorName || 'Someone'

  return <li className="reply">
    <div className="request-card-header">
      <strong>{author}{!reply.anonymous && reply.contributorHandle ? ` · ${reply.contributorHandle}` : ''}</strong>
      <span className="request-count">{categoryLabel[reply.category]}{reply.status === 'pending' ? '' : reply.status === 'accepted' ? ' · Accepted' : ' · Ignored'}</span>
    </div>
    <p className="reply-place">{mapURL ? <a href={mapURL} target="_blank" rel="noopener noreferrer">View place on Google Maps ↗</a> : reply.place.name}</p>
    <p className="reply-note">{reply.note}</p>
    {reply.referenceURL && <p><a href={reply.referenceURL} target="_blank" rel="noopener noreferrer nofollow">Open their link ↗</a></p>}
    <div className="request-card-actions">
      <button type="button" className="text-link" disabled={busy || reply.status === 'accepted'} onClick={() => void run(() => ownerRequestsAPI.sort(reply.id, 'accepted'), () => onSorted('accepted'))}>Accept</button>
      <button type="button" className="text-link" disabled={busy || reply.status === 'ignored'} onClick={() => void run(() => ownerRequestsAPI.sort(reply.id, 'ignored'), () => onSorted('ignored'))}>Ignore</button>
      <details className="reply-safety"><summary>Report or block</summary>
        <div>
          {reportReasons.map(reason => <button key={reason} type="button" className="text-link" disabled={busy}
            onClick={() => void run(() => ownerRequestsAPI.report(reply.id, reason), () => onHidden('Reported and hidden. Thank you.'))}>{reason}</button>)}
          {reply.canBlockContributor && (confirmingBlock ? <>
            <p>Block this person? Their replies will be hidden, and blocking can’t be undone yet.</p>
            <button type="button" className="text-link" disabled={busy}
              onClick={() => void run(() => ownerRequestsAPI.block(reply.id), () => onHidden('Blocked. You won’t see replies from this person’s browser.'))}>Yes, block</button>
            <button type="button" className="text-link" disabled={busy} onClick={() => setConfirmingBlock(false)}>Cancel</button>
          </> : <button type="button" className="text-link" disabled={busy} onClick={() => setConfirmingBlock(true)}>Block this person</button>)}
        </div>
      </details>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
  </li>
}
