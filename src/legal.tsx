import { supportEmail, supportMailto } from './lib/site'

const updated = '22 December 2026'

export function PrivacyContent() {
  return <div className="legal-content">
    <p className="legal-updated">Updated {updated}</p>
    <p>Vazhi is a private travel journal with optional sharing. This notice describes the iPhone app and this website. Contact <a href={supportMailto('Vazhi')}>{supportEmail}</a> about privacy or a data request.</p>
    <h2>What stays on your device</h2>
    <p>Journeys, Moments, photos, and voice recordings start in the app's local storage. You can capture without an account. Journal sync sends selected Journey and Moment text, place identifiers or coordinates, the time zone where each Moment was captured, and media type indicators; it does not upload your journal photo or voice-recording files, so they exist only on the iPhone that made them. When you sign in on another iPhone, synced Journeys and Moments are copied to it without photos or recordings. Deleting a synced Journey or Moment removes it from our server and leaves a marker containing only its random identifier, so an older copy cannot be uploaded again. If you asked friends for tips in a deleted Journey, the question, its destination and the replies stay in your inbox until you delete your account. If you sign in, synced records are associated with your account. Optional video imports are a separate upload, described below.</p>
    <h2>Private saved places, Lists, and exports</h2>
    <p>Saved places are ideas for later, not a record of visits. Guest places and Lists stay on the device. When signed in, your personal labels, notes, categories, List details and memberships, place identifiers, provenance, and independently supplied locations sync privately through Convex. Copying guest places into an account requires confirmation. Photos stay device-local. Google names, addresses, and photos are not kept as a permanent library; temporary Google coordinates expire within 30 days and are excluded from private sync.</p>
    <p>CSV and KML files are parsed on your device and saved only after you confirm the preview. Vazhi does not scrape or automatically synchronize your Google Maps saved lists. Opening Maps shares the chosen destination with the external maps application; it does not copy your Lists into that account. Calendar exports include only the itinerary events you select, without private journal notes, photos, or audio. The single-event editor is provided by iOS; batch creation requests calendar write-only access. Exported calendar events are separate copies: later itinerary edits do not update them. Schedules and export receipts remain device-local in this release.</p>
    <h2>What you choose to share</h2>
    <p>An Ask the Way link displays the question and destination to anyone with the link. Recommendations submitted through it, including a contributor's chosen name or handle, place, note, and reference link, are shown to the request owner. A contributor can choose to submit anonymously. To prevent repeat abuse and honor owner blocks, the Ask the Way form uses a signed, random browser identifier stored in a secure, HttpOnly cookie for up to one year; Vazhi stores only a one-way hash with a recommendation. This is a browser-level abuse control, not an account identity: clearing browser data or using another browser can create a new identifier. A public profile or guide appears only after its owner explicitly publishes it; published guide text and approved stops can be seen by anyone with the link or, for public profiles, by visitors to the profile. Do not include private addresses or sensitive details in content you share.</p>
    <h2>Services used to provide Vazhi</h2>
    <p>Available sign-in methods use Apple, Google, Discord, or email to create and access your account. Convex stores account information and the cloud records you choose to sync, import, or publish. Google Maps Platform handles place lookup and routing; searches and route stops are sent to Google when you use those features. Cloudflare serves the website and protects public forms with Turnstile and rate limiting. RevenueCat receives an account identifier and purchase information to verify and manage App Store subscription access. These services may process technical request data needed to operate and protect the service.</p>
    <h2>Optional video imports and AI</h2>
    <p>When you choose to import a reel link or upload a video for place extraction, the source link and selected video are sent to Vazhi's backend. Uploaded video is held temporarily in Convex Storage. Modal runs the processing that extracts audio and selected frames, transcribes speech, and suggests place names using self-hosted models. Candidate names are sent to Google Places to find matching public venues. Review the suggestions before saving; extraction can be wrong. Imported source clips are not published as part of your journal or a guide.</p>
    <p>Temporary uploaded originals are removed after processing, a failed import, import or account deletion, or periodic cleanup of abandoned jobs. An already-running processing task may finish after deletion, but a deleted import cannot be restored by its result. Temporary working files used for audio and frame processing are cleared by the processing jobs. Place suggestions and source evidence remain with your import until you remove it or delete the account.</p>
    <p>On-device highlights and itinerary assistance use Apple's on-device model when available. They do not send those notes to a cloud AI provider. If you approve optional cloud fallback for highlights, text notes and place names from non-audio Moments are sent through Vazhi's backend to OpenAI to create highlights, summaries, tags, and tips. Voice transcripts, photos, audio, dates, coordinates, and Journey details are excluded. Vazhi asks for permission before sending that text. Cloud AI is optional and unavailable when its service is not configured.</p>
    <h2>Storage, control, and contact</h2>
    <p>Account deletion also removes account-owned saved places, Lists, memberships, pending private-place sync operations, and local account category metadata. Intentionally retained guest journals are not silently erased. A published guide must be withdrawn successfully before its local itinerary is deleted; if the service is unavailable, retry while online.</p>
    <p>Local content can be removed from the app. Shared links can be closed, and published guides can be withdrawn. Closing a link stops new recommendations; it does not automatically erase records already received. To delete your cloud account and its associated content, use Profile → Settings → Delete cloud account in the iPhone app and confirm the request. Cloud cleanup runs after deletion; local journals remain as guest content on your device until you remove them. Subscription and transaction records held by Apple or RevenueCat may be retained for purchase verification or legal obligations. Apple subscriptions must be managed separately; deleting a Vazhi account does not cancel a subscription. For access requests or help, email <a href={supportMailto('Vazhi privacy request')}>{supportEmail}</a>.</p>
    <p>Vazhi does not sell personal data or use advertising trackers. The app does not request background location. Location is used when you choose to attach or select a place.</p>
  </div>
}

export function TermsContent() {
  return <div className="legal-content">
    <p className="legal-updated">Updated {updated}</p>
    <p>Vazhi helps you record places, ask for recommendations, and assemble travel itineraries. You are responsible for what you choose to capture, submit, or publish.</p>
    <h2>Shared content</h2>
    <p>Only share content you have the right to use. Do not publish another person's private location, impersonate someone, or submit unlawful, abusive, or misleading material. Shared Ask the Way links expose the question and destination; published guides and public profiles are visible as described in our <a href="/privacy">Privacy notice</a>. We may remove reported content or restrict misuse.</p>
    <h2>Travel information</h2>
    <p>Recommendations, AI suggestions, place information, and routes can be incomplete or outdated. Check opening hours, access, safety conditions, and route suitability independently before you travel. Walking, cycling, and two-wheeler routes may be incomplete.</p>
    <h2>Subscriptions</h2>
    <p>Optional iPhone subscriptions are purchased and managed through Apple's App Store. The price, duration, renewal terms, and any available trial are shown before purchase. Payment is charged to your Apple account. Subscriptions renew automatically unless canceled before the current subscription period ends. Manage or cancel an active subscription through your Apple account; use Restore Purchases in the app to recover access.</p>
    <h2>Availability and changes</h2>
    <p>Features may change or be unavailable during outages. We may update these terms as the service develops and will post the current version here. Contact <a href={supportMailto('Vazhi')}>{supportEmail}</a> with a question about the service.</p>
  </div>
}

export function ReportContent() {
  return <div className="legal-content">
    <p>To report a published guide, open that guide and select <strong>Report this guide</strong>. The form lets you flag a private or sensitive location, impersonation, unsafe information, or another concern. Reports go to our moderation queue and are not shown on the guide.</p>
    <p>For an Ask the Way link or any other urgent content concern, email <a href={supportMailto('Vazhi content report')}>{supportEmail}</a> with the link and a short description. Do not include more personal information than needed to explain the issue.</p>
  </div>
}

export function SupportContent() {
  return <div className="legal-content">
    <p>Need help with Vazhi, your account, or something you shared? Email <a href={supportMailto('Vazhi support')}>{supportEmail}</a>. Tell us which iPhone and iOS version you use, and what you expected to happen. Please don’t send passwords or private journal entries.</p>
    <h2>Common questions</h2>
    <h3>Where are my photos and voice notes?</h3>
    <p>They stay on the iPhone that captured them and are not uploaded. Keep that iPhone backed up with iCloud or a computer.</p>
    <h3>How do I stop an Ask link?</h3>
    <p>Open <a href="/requests">Your requests</a> or the Inbox in the app and close the link.</p>
    <h3>How do I delete my account?</h3>
    <p>In the app, open Profile, then Settings, then Delete cloud account. This does not cancel an App Store subscription; manage that in your Apple account settings.</p>
    <h3>How do I report something?</h3>
    <p>See <a href="/report">Report content</a>.</p>
  </div>
}
