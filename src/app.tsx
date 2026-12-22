import { FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { categoryLabel, type Place, type PublicAskRequest, type PublicListing, type PublicProfile, recommendationCategories, type RecommendationCategory } from './lib/contracts'
import { publicAskAPI, publicGuideAPI } from './lib/api'
import { OwnerSignInPage, OwnerAccountControls } from './components/OwnerAuth'
import { TurnstileField } from './components/TurnstileField'
import { clearPendingRecommendationID, pendingRecommendationID } from './lib/recommendationSubmission'
import { PrivacyContent, ReportContent, SupportContent, TermsContent } from './legal'
import { RequestCard, useOwnerRequests } from './components/RequestsInbox'
import { supportEmail } from './lib/site'

const demoRequest: PublicAskRequest = { slug: 'demo-malaysia', prompt: 'Going to Malaysia in November — where should I go?', destination: 'Malaysia', journeyTitle: 'Malaysia in November', status: 'open' }
const closedDemoRequest: PublicAskRequest = { ...demoRequest, slug: 'demo-malaysia-closed', status: 'closed' }
const demoRequests = new Map<string, PublicAskRequest>([
  [demoRequest.slug, demoRequest],
  [closedDemoRequest.slug, closedDemoRequest],
])
const downloadURL = new URL('/download', window.location.origin).toString()

function currentSlug(): string | null { return window.location.pathname.match(/^\/ask\/([^/]+)$/)?.[1] ?? null }
function currentProfileRoute(): { handle: string; slug?: string } | null {
  let pathname: string
  try { pathname = decodeURIComponent(window.location.pathname) } catch { return null }
  const match = pathname.match(/^\/@([a-z0-9_]{3,24})(?:\/([a-z0-9-]{3,64}))?\/?$/i)
  return match ? { handle: match[1], slug: match[2] } : null
}

export function App() {
  const slug = currentSlug()
  const profileRoute = currentProfileRoute()
  if (slug) return <AskPage slug={slug} />
  if (profileRoute?.slug) {
    const versionParameter = new URLSearchParams(window.location.search).get('version')
    const version = versionParameter === null ? undefined : Number(versionParameter)
    return <PublicGuidePage handle={profileRoute.handle} slug={profileRoute.slug} versionNumber={version} />
  }
  if (profileRoute) return <PublicProfilePage handle={profileRoute.handle} />
  const path = window.location.pathname.replace(/(.)\/$/, '$1')
  switch (path) {
    case '/': case '/index.html': return <LandingPage />
    case '/privacy': case '/legal/privacy': return <LegalPage title="Privacy" content={<PrivacyContent />} />
    case '/terms': case '/legal/terms': return <LegalPage title="Terms" content={<TermsContent />} />
    case '/support': return <LegalPage title="Support" content={<SupportContent />} />
    case '/report': return <LegalPage title="Report content" content={<ReportContent />} />
    case '/sign-in': return <OwnerSignInPage />
    case '/requests': return <RequestsPage />
    case '/download': return <DownloadPage />
    default: return <NotFoundPage />
  }
}

function SiteHeader({ campaign = false }: { campaign?: boolean }) {
  return <header className={`site-header ${campaign ? 'site-header--campaign' : ''}`}>
    <a className="wordmark" href="/" aria-label="Vazhi home">vazhi<span aria-hidden="true">.</span></a>
    <nav aria-label="Primary navigation"><a href="/#product">Product</a><a href="/#safety">Safety</a><a href="/privacy">Privacy</a><a href="/support">Support</a></nav>
    <a className="header-download" href="/download">iPhone launch <span aria-hidden="true">↗</span></a>
  </header>
}

function LandingPage() {
  return <main className="campaign-page">
    <section className="campaign-hero">
      <div className="campaign-frame">
        <SiteHeader campaign />
        <div className="hero-container">
          <div className="hero-copy">
            <h1>Capture places.<br />Ask your people.<br />Plan a day.</h1>
            <p className="hero-lede">Save the small moments you notice, gather trusted recommendations from friends, and turn the places you love into a private itinerary you’ll actually follow.</p>
            <div className="hero-actions">
              <a className="button button--light" href="/download">iPhone launch details <span aria-hidden="true">↗</span></a>
              <a className="button button--quiet" href="/ask/demo-malaysia">Try Ask the Way <span aria-hidden="true">→</span></a>
            </div>
            <p className="platform-note">iPhone app coming soon</p>
          </div>
          <HeroArtifact />
        </div>
      </div>
      <a className="scroll-cue" href="#product">See how it works <span aria-hidden="true">↓</span></a>
    </section>

    <section id="product" className="product-intro content-band">
      <h2>Three rituals for remembering where to go.</h2>
      <p>Vazhi keeps the energetic part of travel planning social, then keeps the useful part quietly yours.</p>
    </section>

    <section className="feature-grid" aria-label="How Vazhi works">
      <article className="feature-card">
        <div className="feature-visual ritual-capture" aria-hidden="true">
          <div className="capture-pill">
            <span>Toh Soon Cafe · Campbell St</span>
            <div className="capture-audio-wave"><span /><span /><span /><span /><span /></div>
          </div>
          <p className="capture-note">"Toasted Hainan bread over charcoal embers. Sit in the narrow alley between shophouses."</p>
        </div>
        <h3>Save the little things you notice.</h3>
        <p>Before you organize, just notice. Take a photo, leave a voice note, or pin the café you want to remember. Capture works offline with one thumb, before you’re ready to plan.</p>
      </article>

      <article className="feature-card">
        <div className="feature-visual ritual-ask" aria-hidden="true">
          <div className="ask-link-pill">
            <span>Malaysia in November</span>
            <span className="ask-link-badge">Ask link</span>
          </div>
          <div className="ask-quote-preview">
            <strong>Priya:</strong> "Village Park in Petaling Jaya for breakfast. Go early for the nasi lemak ayam goreng."
          </div>
        </div>
        <h3>Ask people who get your taste.</h3>
        <p>Skip generic blog lists and sponsored pins. Make one beautiful link for your story. Friends add a place, a reason, and a little local context — no download needed.</p>
      </article>

      <article className="feature-card">
        <div className="feature-visual ritual-route" aria-hidden="true">
          <div className="route-step">
            <span className="route-index">1</span>
            <span>Toh Soon Cafe · Kopi & Toast</span>
          </div>
          <span className="route-leg-duration">12 min walk · 850 m</span>
          <div className="route-step">
            <span className="route-index">2</span>
            <span>Armenian Street · Heritage Walk</span>
          </div>
        </div>
        <h3>Turn good tips into a day that flows.</h3>
        <p>Choose what matters, reorder the stops, and check realistic travel estimates. Keep your itinerary private or deliberately publish a curated guide.</p>
      </article>
    </section>

    <section className="ask-demo" aria-labelledby="demo-title">
      <div className="ask-demo-copy">
        <h2 id="demo-title">One link. A much better trip.</h2>
        <p>Post a question, get named recommendations, and decide exactly what makes it onto your itinerary. Friends can also choose to reply anonymously.</p>
        <a className="text-cta" href="/ask/demo-malaysia">Open the Malaysia demo <span aria-hidden="true">→</span></a>
      </div>
      <div className="prompt-preview" aria-label="Example Ask the Way request">
        <div className="prompt-header">
          <p className="mini-brand">vazhi. <span>Ask the Way</span></p>
          <span className="prompt-tag">Malaysia</span>
        </div>
        <p className="prompt-question">Going to Malaysia in November — where should I go?</p>
        <div className="prompt-preview-sample">
          <strong>Priya recommended Village Park Restaurant, Petaling Jaya</strong>
          <p>"Go early for the nasi lemak ayam goreng; the sambal is sweet-spicy perfection."</p>
        </div>
        <a href="/ask/demo-malaysia">Recommend a place <span aria-hidden="true">↗</span></a>
      </div>
    </section>

    <section id="safety" className="safety-band">
      <h2>Private by default.<br />Social on purpose.</h2>
      <div className="safety-points">
        <div className="safety-point-card">
          <strong>Share a question, not your whole journal.</strong>
          <p>Ask the Way links show your question and destination, not your private Moments or camera roll.</p>
        </div>
        <div className="safety-point-card">
          <strong>Friends choose how to reply.</strong>
          <p>They can leave a name or submit anonymously. No app, account, or sign-in is needed to help.</p>
        </div>
        <div className="safety-point-card">
          <strong>You close the link.</strong>
          <p>Stop new recommendations any time. Itineraries stay private unless you deliberately publish a guide.</p>
        </div>
      </div>
      <a className="text-cta" href="/privacy">Read our privacy notice <span aria-hidden="true">→</span></a>
    </section>

    <section className="download-band" aria-labelledby="download-title">
      <div>
        <h2 id="download-title">The next good place is already waiting.</h2>
        <p>Scan for iPhone launch details. Android is coming soon.</p>
        <div className="download-actions">
          <a className="button button--dark" href="/download">iPhone launch details <span aria-hidden="true">↗</span></a>
          <span className="coming-soon">Android · coming soon</span>
        </div>
      </div>
      <a className="qr-card" href="/download" aria-label="Open Vazhi download page">
        <QRCodeSVG value={downloadURL} size={154} bgColor="#f6f1eb" fgColor="#090909" level="M" includeMargin />
        <span>SCAN FOR LAUNCH DETAILS</span>
      </a>
    </section>
    <SiteFooter />
  </main>
}

function HeroArtifact() {
  return <div className="hero-artifact device-stack" aria-label="Vazhi travel journal and Ask dispatch preview">
    <div className="journal-sheet" aria-hidden="true">
      <div className="journal-header">
        <span className="journal-location"><span className="journal-location-dot" /> Penang · 5.418° N, 100.335° E</span>
        <span className="journal-timestamp">Saturday · 07:14</span>
      </div>
      <h2>Toh Soon Cafe</h2>
      <p className="journal-body">Toasted Hainan bread over charcoal embers. Sit in the narrow alley between heritage shophouses; order kopi o with soft-boiled eggs.</p>
      <div className="journal-footer">
        <span className="journal-chip">Voice note · 0:38</span>
        <span>Saved to: Morning in Penang</span>
      </div>
    </div>
    <div className="dispatch-sheet" aria-hidden="true">
      <div className="dispatch-title-row">
        <strong>Ask the Way</strong>
        <span className="dispatch-destination">Malaysia</span>
      </div>
      <p className="dispatch-prompt">"Going to Malaysia in November — where should I go?"</p>
      <div className="dispatch-replies">
        <div className="dispatch-reply">
          <strong>Priya:</strong>
          <span>Village Park in Petaling Jaya. Go early, before the queue.</span>
        </div>
        <div className="dispatch-reply">
          <strong>Farhan:</strong>
          <span>In Penang, walk Armenian Street to the Clan Jetties at sunset.</span>
        </div>
      </div>
      <div className="dispatch-meta">
        <span>2 tips received</span>
        <span>You choose what to keep</span>
      </div>
    </div>
  </div>
}

function SiteFooter() { return <footer className="site-footer"><a className="wordmark" href="/">vazhi<span aria-hidden="true">.</span></a><nav aria-label="Footer navigation"><a href="/#product">Product</a><a href="/#safety">Safety</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/support">Support</a><a href="/report">Report</a></nav><p>Made for the paths worth taking.</p></footer> }

function AskPage({ slug }: { slug: string }) {
  const demo = demoRequests.get(slug)
  const [request, setRequest] = useState<PublicAskRequest | null>(demo ?? null); const [loading, setLoading] = useState(!demo); const [error, setError] = useState<string | null>(null)
  useEffect(() => { if (demo) return; publicAskAPI.getRequest(slug).then(setRequest).catch((receivedError: Error) => setError(receivedError.message)).finally(() => setLoading(false)) }, [demo, slug])
  if (loading) return <main className="route-page route-page--centered"><p role="status">Opening Vazhi request…</p></main>
  if (error || !request) return <main className="route-page route-page--centered"><h1>This request is unavailable.</h1><p>{error ?? 'Ask the owner for a new link.'}</p><a href="/" className="button">Meet Vazhi</a></main>
  if (request.status === 'closed') return <main className="route-page route-page--centered"><span className="status-pill">Vazhi · Closed link</span><h1>This request is closed.</h1><p>The owner has stopped accepting recommendations.</p><a href="/" className="button">Meet Vazhi</a></main>
  return <main className="ask-page"><div className="ask-page__gradient"><div className="ask-page__shell"><AskHeader request={request} /><RecommendationForm request={request} demo={Boolean(demo)} /></div></div><SiteFooter /></main>
}

function AskHeader({ request }: { request: PublicAskRequest }) { return <header className="ask-header"><a className="wordmark" href="/">vazhi<span aria-hidden="true">.</span></a><div className="destination-badge">FOR {request.destination}</div><h1>{request.prompt}</h1><p>Know somewhere worth their time? Add one place and tell them why.</p></header> }

function RecommendationForm({ request, demo }: { request: PublicAskRequest; demo: boolean }) {
  const submitting = useRef(false)
  const [anonymous, setAnonymous] = useState(false); const [name, setName] = useState(''); const [handle, setHandle] = useState(''); const [category, setCategory] = useState<RecommendationCategory>('food'); const [query, setQuery] = useState(''); const [results, setResults] = useState<Place[]>([]); const [selectedPlace, setSelectedPlace] = useState<Place | null>(null); const [note, setNote] = useState(''); const [referenceURL, setReferenceURL] = useState(''); const [turnstileToken, setTurnstileToken] = useState<string | null>(demo ? 'demo' : null); const [turnstileResetKey, setTurnstileResetKey] = useState(0); const [status, setStatus] = useState<'idle' | 'submitting' | 'success'>('idle'); const [error, setError] = useState<string | null>(null)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [manualName, setManualName] = useState('')
  useEffect(() => {
    if (query.trim().length < 3 || selectedPlace) { setResults([]); setSearchError(null); return }
    let cancelled = false
    const timeout = window.setTimeout(() => {
      const search = demo
        ? Promise.resolve([{ provider: 'google' as const, providerPlaceID: 'demo-village-park', name: 'Village Park Restaurant', address: 'Damansara Utama, Petaling Jaya, Malaysia', latitude: 3.136, longitude: 101.619, primaryType: 'restaurant' }])
        : publicAskAPI.searchPlaces(query, request.slug)
      search.then((places) => { if (!cancelled) { setResults(places); setSearchError(null) } })
        .catch(() => { if (!cancelled) { setResults([]); setSearchError('Place search is unavailable. Suggest the place by name below; the owner can resolve it later.') } })
    }, 300)
    return () => { cancelled = true; window.clearTimeout(timeout) }
  }, [demo, query, request.slug, selectedPlace])
  const canSubmit = Boolean(selectedPlace && note.trim() && (anonymous || name.trim()) && turnstileToken && status !== 'submitting'); const placeLabel = useMemo(() => selectedPlace ? [selectedPlace.name, selectedPlace.address].filter(Boolean).join(' · ') : '', [selectedPlace])
  function selectManualPlace() {
    if (!manualName.trim()) { setError('Add the place name so the owner can find it.'); return }
    setError(null)
    setSelectedPlace({ provider: 'unresolved', name: manualName.trim() })
    setResults([])
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current || !selectedPlace || !note.trim() ||
        (!anonymous && !name.trim()) || !turnstileToken) return
    submitting.current = true
    setError(null)
    setStatus('submitting')
    try {
      if (!demo) {
        const submission = {
          anonymous,
          contributorName: anonymous ? undefined : name.trim(),
          contributorHandle: anonymous ? undefined : handle.trim() || undefined,
          category,
          place: selectedPlace,
          note: note.trim(),
          referenceURL: referenceURL.trim() || undefined,
        }
        const clientSubmissionID = await pendingRecommendationID(request.slug, submission)
        await publicAskAPI.submit(request.slug, { ...submission, clientSubmissionID, turnstileToken })
        clearPendingRecommendationID(request.slug, clientSubmissionID)
      }
      setStatus('success')
    } catch (receivedError) {
      setError(receivedError instanceof Error ? receivedError.message : 'Please try again.')
      setStatus('idle')
      if (!demo) { setTurnstileToken(null); setTurnstileResetKey((key) => key + 1) }
    } finally {
      submitting.current = false
    }
  }
  if (status === 'success') return <section className="success-card" aria-live="polite"><p className="success-mark" aria-hidden="true">✓</p><h2>Recommendation sent.</h2><p>Your recommendation stays private to the trip owner until they choose what to use.</p><a className="button" href="/">Make your own Vazhi request <span aria-hidden="true">↗</span></a></section>
  return <form className="recommendation-card" onSubmit={submit}><div className="recommendation-card__title"><span aria-hidden="true">✦</span><h2>Recommend a place.</h2></div><fieldset><legend>Who are you?</legend><label className="checkbox"><input type="checkbox" checked={anonymous} onChange={(event) => setAnonymous(event.target.checked)} /> <span>Submit anonymously</span></label>{!anonymous && <label>Your first name<input required maxLength={40} autoComplete="given-name" value={name} onChange={(event) => setName(event.target.value)} /></label>}{!anonymous && <label>Instagram handle <span className="optional">optional</span><input maxLength={50} placeholder="@yourhandle" value={handle} onChange={(event) => setHandle(event.target.value)} /></label>}</fieldset><fieldset><legend>The good stuff</legend><label>Category<select value={category} onChange={(event) => setCategory(event.target.value as RecommendationCategory)}>{recommendationCategories.map((item) => <option key={item} value={item}>{categoryLabel[item]}</option>)}</select></label><label>Find a place<input required value={selectedPlace ? placeLabel : query} placeholder={`Search in ${request.destination}`} onChange={(event) => { setSelectedPlace(null); setQuery(event.target.value) }} /></label>{searchError && <p className="form-error" role="alert">{searchError}</p>}{results.length > 0 && <div className="results" aria-label="Place results">{results.map((place) => <button key={`${place.provider}-${place.providerPlaceID ?? place.name}`} type="button" onClick={() => { setSelectedPlace(place); setResults([]) }}><strong>{place.name}</strong><span>{place.address}</span>{place.provider === 'google' && <span className="provider-attribution" translate="no">Google Maps</span>}</button>)}</div>}{selectedPlace?.provider === 'google' && <p className="provider-attribution" translate="no">Google Maps</p>}{selectedPlace && <button type="button" className="clear-place" onClick={() => { setSelectedPlace(null); setQuery('') }}>Change selected place</button>}<details className="pin-fallback"><summary>Can’t find the place? Suggest it by name</summary><p>Add a public venue or landmark, never someone’s home. The owner will resolve its location before routing.</p><label>Place name<input value={manualName} maxLength={100} onChange={(event) => setManualName(event.target.value)} /></label><button type="button" className="button" onClick={selectManualPlace}>Use this suggestion</button></details><label>Why is it worth it?<textarea required maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} placeholder="What should they order, notice, or avoid?" /><span className="field-hint tabular-nums">{note.length} / 500</span></label><label>Reference link <span className="optional">optional, https only</span><input type="url" pattern="https://.*" title="Start the link with https://" maxLength={2048} placeholder="https://…" value={referenceURL} onChange={(event) => setReferenceURL(event.target.value)} /></label></fieldset>{!demo && <TurnstileField onToken={setTurnstileToken} resetKey={turnstileResetKey} />}{error && <p className="form-error" role="alert">{error}</p>}<button className="button button--submit" disabled={!canSubmit} type="submit">{status === 'submitting' ? 'Sending…' : 'Send recommendation'} <span aria-hidden="true">↗</span></button><p className="fine-print">Private to this trip owner. Do not submit someone’s home or sensitive location.</p><p className="fine-print">By sharing, you agree to our <a href="/terms">Terms</a>. Abusive, inappropriate, or commercial recommendations may be hidden or removed. Report content in Vazhi; reports are reviewed by our team.</p></form>
}

function PublicProfilePage({ handle }: { handle: string }) {
  const [profile, setProfile] = useState<PublicProfile | null>(null); const [error, setError] = useState<string | null>(null)
  useEffect(() => { publicGuideAPI.getProfile(handle).then(setProfile).catch(() => setError('This profile is unavailable.')) }, [handle])
  if (error) return <UnavailableGuide />
  if (!profile) return <main className="route-page route-page--centered"><p role="status">Opening guide maker…</p></main>
  return <main className="guide-page"><SiteHeader /><section className="guide-profile"><span className="status-pill">@{profile.handle}</span><h1>{profile.displayName ?? `@${profile.handle}`}</h1>{profile.bio && <p className="lede">{profile.bio}</p>}<p className="guide-privacy">Only owner-approved, versioned guides appear here. Private journals stay private.</p><div className="guide-list">{profile.listings.length === 0 ? <p>No public guides yet.</p> : profile.listings.map((listing) => <a className="guide-listing" key={listing.slug} href={`/@${profile.handle}/${listing.slug}`}><div className="destination-badge">{listing.destination} · {listing.stopCount} stops</div><h2>{listing.title}</h2>{listing.subtitle && <p>{listing.subtitle}</p>}<span>Open guide ↗</span></a>)}</div></section><SiteFooter /></main>
}

function PublicGuidePage({ handle, slug, versionNumber }: { handle: string; slug: string; versionNumber?: number }) {
  const [listing, setListing] = useState<PublicListing | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reporting, setReporting] = useState(false)
  const [reported, setReported] = useState(false)
  const [reportError, setReportError] = useState<string | null>(null)
  const [sendingReport, setSendingReport] = useState(false)
  const reportInFlight = useRef(false)
  useEffect(() => { publicGuideAPI.getListing(handle, slug, versionNumber).then(setListing).catch(() => setError('This guide is unavailable.')) }, [handle, slug, versionNumber])
  if (error) return <UnavailableGuide />
  if (!listing) return <main className="route-page route-page--centered"><p role="status">Opening guide…</p></main>
  async function sendReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (reportInFlight.current || !listing) return
    reportInFlight.current = true
    setSendingReport(true)
    setReportError(null)
    const form = new FormData(event.currentTarget)
    try {
      await publicGuideAPI.reportListing(listing.slug, String(form.get('reason') ?? ''), String(form.get('detail') ?? ''))
      setReported(true)
      setReporting(false)
    } catch {
      setReportError(`Your report could not be sent. Please try again or email ${supportEmail}.`)
    } finally {
      reportInFlight.current = false
      setSendingReport(false)
    }
  }
  return <main className="guide-page"><SiteHeader /><div className="guide-bridge-band"><div className="guide-bridge-shell"><span className="destination-badge">Vazhi for iPhone</span><p>Follow this route and save places on your trip.</p><a className="button button--quiet" href="/download">Get app details <span aria-hidden="true">↗</span></a></div></div><article className="guide-detail">
    <div className="destination-badge">@{listing.handle} · version {listing.versionNumber}</div>
    <h1>{listing.title}</h1><p className="guide-place">{listing.destination}</p>
    {listing.subtitle && <p className="lede">{listing.subtitle}</p>}
    <p className="guide-disclaimer">{listing.disclaimer}</p>
    <ol className="guide-stops">{listing.stops.map((stop) => <PublicGuideStop key={stop.orderIndex} stop={stop} />)}</ol>
    {!reporting && !reported && <button className="text-link" onClick={() => { setReportError(null); setReporting(true) }}>Report this guide</button>}
    {reporting && <form className="report-form" onSubmit={sendReport} aria-busy={sendingReport}>
      <label>Reason<select name="reason" required defaultValue="" disabled={sendingReport}><option value="" disabled>Select a reason</option><option>Private or sensitive location</option><option>Copyright or impersonation</option><option>Unsafe or misleading travel information</option><option>Other</option></select></label>
      <label>Details <span className="optional">optional</span><textarea name="detail" maxLength={1000} disabled={sendingReport} /></label>
      {reportError && <p className="form-error" role="alert">{reportError}</p>}
      <div className="report-form__actions"><button className="button button--submit" disabled={sendingReport}>{sendingReport ? 'Sending report…' : 'Send report'}</button><button className="text-link" type="button" disabled={sendingReport} onClick={() => { setReportError(null); setReporting(false) }}>Cancel</button></div>
    </form>}
    {reported && <p className="form-success" role="status">Thanks — your report was received.</p>}
  </article><SiteFooter /></main>
}

function PublicGuideStop({ stop }: { stop: PublicListing['stops'][number] }) {
  const isGoogle = stop.placeSource === 'google'
  const googleMapsURL = isGoogle && stop.placeProviderID
    ? `https://www.google.com/maps/search/?api=1&query=Google%20Maps&query_place_id=${encodeURIComponent(stop.placeProviderID)}`
    : null
  return <li>
    <div className="guide-stop-header">
      <span className="status-pill">Stop {stop.orderIndex + 1}{stop.isApproximateLocation ? ' · approximate' : ''}</span>
      {googleMapsURL && <a className="guide-map-link" href={googleMapsURL} target="_blank" rel="noopener noreferrer">View place on Google Maps ↗</a>}
    </div>
    <h2>{stop.title}</h2>
    {!isGoogle && (stop.placeName || stop.locality) && <p className="guide-place">{stop.placeName ?? stop.locality}</p>}
    {stop.notes && <p className="guide-stop-notes">{stop.notes}</p>}
  </li>
}

function UnavailableGuide() { return <main className="route-page route-page--centered"><h1>This guide is unavailable.</h1><p>It may be private, unpublished, or no longer available.</p><a href="/" className="button button--light">Meet Vazhi <span aria-hidden="true">↗</span></a></main> }

function DownloadPage() {
  return <main className="download-page">
    <SiteHeader />
    <section className="download-page__container">
      <div className="download-page__hero">
        <div className="destination-badge">Vazhi for iPhone · Launch details</div>
        <h1>Vazhi for iPhone is almost here.</h1>
        <p>A quiet, private travel journal and recommendation companion for your iPhone. Capture moments locally, transcribe voice notes on-device, and turn good tips into a day you can follow.</p>
        <div className="download-page__actions">
          <a className="button button--light" href="/ask/demo-malaysia">Try the public demo <span aria-hidden="true">↗</span></a>
          <a className="button button--quiet" href="/#product">See how it works <span aria-hidden="true">↓</span></a>
        </div>
        <p className="platform-note">Android · coming soon</p>
      </div>
      <div className="download-page__qr-sheet">
        <div className="qr-card">
          <QRCodeSVG value={downloadURL} size={154} bgColor="#f6f1eb" fgColor="#090909" level="M" includeMargin />
          <span>Scan with your iPhone Camera to open launch details</span>
        </div>
      </div>
    </section>
    <SiteFooter />
  </main>
}
function RequestsPage() {
  const { state, retry } = useOwnerRequests()
  if (state.kind === 'loading') return <main className="route-page route-page--centered"><p role="status">Loading your requests…</p></main>
  if (state.kind === 'signedOut') return <main className="route-page route-page--centered"><h1>Sign in to see your requests.</h1><p>Use the same account as the Vazhi app on your iPhone.</p><a className="button button--light" href="/sign-in">Sign in</a></main>
  if (state.kind === 'failed') return <main className="route-page route-page--centered"><h1>Your requests didn’t load.</h1><p role="alert">{state.message}</p><button className="button button--light" onClick={retry}>Try again</button></main>
  return <main className="dashboard-page"><SiteHeader /><div className="dashboard-page__shell">
    <h1>Your requests</h1>
    <p className="lede">Read and sort recommendations here. Accepted places are ready to add to an itinerary in Vazhi on your iPhone.</p>
    <section className="request-list" aria-label="Your Ask the Way requests">
      {state.requests.length === 0 ? <p className="request-empty">No requests yet. Create one from a Journey in Vazhi on your iPhone.</p>
        : state.requests.map(request => <RequestCard key={request.id} initial={request} />)}
    </section>
    <OwnerAccountControls />
  </div><SiteFooter /></main>
}

function NotFoundPage() { return <main className="route-page route-page--centered"><h1>We can’t find that page.</h1><p>The link may be incomplete or out of date.</p><a href="/" className="button button--light">Go to Vazhi</a></main> }

function LegalPage({ title, content }: { title: string; content: ReactNode }) { return <main className="legal-page"><SiteHeader /><section><h1>{title}</h1>{content}</section><SiteFooter /></main> }
