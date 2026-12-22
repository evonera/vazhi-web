import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'

const crons = cronJobs()

// Uploaded clips cannot linger if a worker or client disappears mid-job.
crons.interval('prune stale reel imports', { hours: 1 }, internal.imports.pruneStale, {})

// Emails go to OPERATIONS_ALERT_EMAIL; without it these only write a log line.
crons.interval('alert on server failures', { hours: 1 }, internal.operations.sendFailureDigest, {})
crons.cron('remind about open reports', '0 4 * * *', internal.operations.remindOpenReports, {})

export default crons
