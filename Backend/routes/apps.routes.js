/**
 * apps.routes.js
 *
 * All app management endpoints:
 *   GET    /api/apps                  — list user's apps
 *   POST   /api/apps/deploy           — deploy from GitHub (async, returns 202)
 *   GET    /api/apps/queue            — queue status
 *   GET    /api/apps/:sub/status      — get deploy/run status
 *   GET    /api/apps/:sub/logs        — build + runtime logs
 *   GET    /api/apps/:sub/logs/stream — SSE live log stream
 *   GET    /api/apps/:sub/metrics     — CPU/RAM stats
 *   POST   /api/apps/:sub/start       — start stopped app
 *   POST   /api/apps/:sub/stop        — stop running app
 *   POST   /api/apps/:sub/redeploy    — re-run deploy from same repo
 *   DELETE /api/apps/:sub             — delete app (container + image + files + nginx)
 */

const router = require('express').Router()
const crypto = require('crypto')
const auth   = require('../middleware/auth')
const App     = require('../models/App')
const Counter = require('../models/Counter')
const docker  = require('../services/docker.service')
const nginx   = require('../services/nginx.service')
const queue   = require('../services/queue.service')

router.use(auth)

// Helper: sanitize subdomain param
function safeSub(raw) {
  return (raw || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 30)
}

// ── GET / — List apps ──────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const apps = await App.find({ userId: req.userId })
      .select('-buildLogs')    // Don't send potentially large log arrays in list
      .sort({ createdAt: -1 })
    res.json(apps)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── GET /queue — Queue status ───────────────────────────────
// NOTE: This route must come BEFORE /:sub routes to avoid "queue" being
//       treated as a subdomain parameter.
router.get('/queue', (_req, res) => {
  res.json(queue.getStatus())
})

// ── POST /scan-repo ─────────────────────────────────────────
// Scans a repo URL (no clone) and returns:
//   - mode:       'single' | 'multi'
//   - confidence: 'high' | 'medium' | 'low' | 'unknown'
//   - appType:    detected type for single-container apps
//   - frontend/backend: { path, type } for multi-container
//   - envVars:    parsed from .env.example
//   - notes:      warnings / suggestions
//
// Accepts optional { overrideMode: 'auto'|'single'|'multi' }
router.post('/scan-repo', async (req, res) => {
  let { repo, overrideMode = 'auto' } = req.body
  if (!repo) return res.status(400).json({ error: 'repo is required' })

  // Normalize URL — extract clean clone URL and subdir info
  let parsed = null
  try {
    const { parseRepoUrl } = require('../services/url-parser.service')
    parsed = parseRepoUrl(repo)
    repo   = parsed.original  // pass original to scanner (it does its own parsing)
  } catch (parseErr) {
    return res.status(400).json({ error: parseErr.message })
  }

  if (!['auto', 'single', 'multi'].includes(overrideMode)) {
    return res.status(400).json({ error: 'overrideMode must be auto, single, or multi' })
  }

  try {
    const { scanRepo } = require('../services/repo-scanner.service')
    const result = await scanRepo(repo, overrideMode)
    res.json({
      ...result,
      // Legacy compat fields for existing frontend code
      found:              result.envVars.length > 0,
      isMultiContainer:   result.mode === 'multi',
      detectionConfidence: result.confidence,
      // Subdir/branch info from URL parsing
      isSubdir:           parsed?.isSubdir || false,
      subdir:             parsed?.subdir   || '',
      branch:             parsed?.branch   || 'HEAD',
      cloneUrl:           parsed?.cloneUrl || repo,
    })
  } catch (err) {
    console.error('scan-repo error:', err.message)
    // Non-fatal — return safe fallback so deploy can still proceed
    res.json({
      mode:               'single',
      confidence:         'unknown',
      appType:            'unknown',
      envVars:            [],
      found:              false,
      isMultiContainer:   false,
      detectionConfidence:'unknown',
      notes:              ['Scan failed — type will be auto-detected after deploy starts.'],
      override:           false,
    })
  }
})

// ── POST /deploy — Async deploy from GitHub ────────────────
router.post('/deploy', async (req, res) => {
  try {
    const { repo, subdomain } = req.body

    // ── Input validation ───────────────────────────────
    if (!repo || !subdomain) {
      return res.status(400).json({ error: '"repo" and "subdomain" are required' })
    }

    // Validate URL early (gives better error before queuing)
    if (!repo || typeof repo !== 'string' || repo.trim().length < 10) {
      return res.status(400).json({ error: 'Invalid repo URL' })
    }
    try {
      const { parseRepoUrl } = require('../services/url-parser.service')
      const parsed = parseRepoUrl(repo.trim())
      if (parsed.isSubdir) {
        console.log(`[deploy] Subfolder deploy: ${parsed.subdir} from ${parsed.cloneUrl}`)
      }
    } catch (parseErr) {
      return res.status(400).json({ error: parseErr.message })
    }

    const safe = subdomain.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 30)
    if (!safe || safe.length < 2) {
      return res.status(400).json({
        error: 'Subdomain must be at least 2 characters (a-z, 0-9, hyphens only)'
      })
    }

    // ── Uniqueness check ───────────────────────────────
    const existing = await App.findOne({ subdomain: safe })
    if (existing) {
      return res.status(409).json({
        error: `Subdomain "${safe}" is already in use`,
        existingStatus: existing.status
      })
    }

    // ── Per-user concurrent deploy limit ───────────────
    // Prevent a single user from filling the queue
    const activeBuilds = await App.countDocuments({
      userId: req.userId,
      status: { $in: ['pending', 'building'] }
    })
    if (activeBuilds >= 2) {
      return res.status(429).json({
        error: 'You already have 2 apps building. Wait for them to finish before deploying another.'
      })
    }

    // ── Allocate port (atomic) ─────────────────────────
    const port          = await Counter.nextPort()
    const containerName = `ayad-${safe}`

    // ── Parse env vars from request body ──────────────
    // User filled these in from the .env.example scan
    const rawEnvVars = Array.isArray(req.body.envVars) ? req.body.envVars : []
    const envVars = rawEnvVars
      .filter(e => e.key && /^[A-Za-z_][A-Za-z0-9_]*$/.test(e.key) && e.value !== undefined)
      .map(e => ({ key: e.key.trim(), value: String(e.value) }))
      .slice(0, 50)

    // ── Create DB record ───────────────────────────────
    const app = await App.create({
      userId:        req.userId,
      subdomain:     safe,
      containerName,
      port,
      repo,
      envVars,
      status:        'pending'
    })

    // ── Enqueue deploy job ─────────────────────────────
    await queue.enqueue({
      appId:         app._id.toString(),
      subdomain:     safe,
      containerName,
      port,
      repo,
      envVars
    })

    // ── Respond immediately (202 Accepted) ─────────────
    res.status(202).json({
      message:   'Deploy job queued. Your app will be live in a few minutes.',
      appId:     app._id,
      subdomain: safe,
      url:       `https://${safe}.ayadcloud.com`,
      statusUrl: `/api/apps/${safe}/status`,
      logsUrl:   `/api/apps/${safe}/logs`
    })

  } catch (err) {
    console.error('Deploy error:', err)
    res.status(500).json({ error: err.message })
  }
})

// ── GET /:sub/status ───────────────────────────────────────
// Returns DB state only — crash watcher in queue.service syncs
// Docker state every 30s so this is always accurate without
// spawning a docker process on every 4-second frontend poll.
router.get('/:sub/status', async (req, res) => {
  try {
    const safe = safeSub(req.params.sub)
    const app  = await App.findOne({ subdomain: safe, userId: req.userId })
    if (!app) return res.status(404).json({ error: 'App not found' })

    res.json({
      appId:        app._id,
      subdomain:    app.subdomain,
      url:          `https://${app.subdomain}.ayadcloud.com`,
      status:       app.status,
      appType:      app.appType,
      errorMessage: app.errorMessage,
      createdAt:    app.createdAt,
      deployedAt:   app.deployedAt,
      stoppedAt:    app.stoppedAt
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── GET /:sub/uptime ───────────────────────────────────────
router.get('/:sub/uptime', async (req, res) => {
  try {
    const safe = safeSub(req.params.sub)
    const app  = await App.findOne({ subdomain: safe, userId: req.userId })
    if (!app) return res.status(404).json({ error: 'App not found' })

    if (app.status !== 'running' || !app.deployedAt) {
      return res.json({ uptime: null, status: app.status })
    }

    const ms      = Date.now() - new Date(app.deployedAt).getTime()
    const seconds = Math.floor(ms / 1000)
    const minutes = Math.floor(seconds / 60)
    const hours   = Math.floor(minutes / 60)
    const days    = Math.floor(hours / 24)

    let human
    if (days > 0)         human = `${days}d ${hours % 24}h`
    else if (hours > 0)   human = `${hours}h ${minutes % 60}m`
    else if (minutes > 0) human = `${minutes}m ${seconds % 60}s`
    else                  human = `${seconds}s`

    res.json({ uptime: human, ms, deployedAt: app.deployedAt, status: app.status })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})


router.get('/:sub/logs', async (req, res) => {
  try {
    const safe  = safeSub(req.params.sub)
    const app   = await App.findOne({ subdomain: safe, userId: req.userId })
    if (!app) return res.status(404).json({ error: 'App not found' })

    const lines     = Math.min(parseInt(req.query.lines) || 100, 500)
    let runtimeLogs = []

    if (app.status === 'running') {
      try {
        const raw   = await docker.logs(app.containerName, lines)
        runtimeLogs = raw.split('\n').filter(Boolean)
      } catch (dockerErr) {
        runtimeLogs = [`[log error] ${dockerErr.message}`]
      }
    }

    res.json({
      buildLogs:   app.buildLogs   || [],
      runtimeLogs,
      status:      app.status,
      errorMessage: app.errorMessage
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── GET /:sub/logs/stream — Server-Sent Events ─────────────
router.get('/:sub/logs/stream', async (req, res) => {
  try {
    const safe = safeSub(req.params.sub)
    const app  = await App.findOne({ subdomain: safe, userId: req.userId })
    if (!app) return res.status(404).json({ error: 'App not found' })

    if (app.status !== 'running') {
      return res.status(400).json({
        error: `App is "${app.status}" — live log streaming requires a running app`
      })
    }

    // SSE headers
    res.setHeader('Content-Type',      'text/event-stream')
    res.setHeader('Cache-Control',     'no-cache, no-transform')
    res.setHeader('Connection',        'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')  // Disable nginx proxy buffering for SSE
    res.flushHeaders()

    // Send a heartbeat comment every 15s to keep the connection alive
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15_000)

    // Spawn docker logs -f
    const lines = Math.min(parseInt(req.query.tail) || 50, 200)
    const proc  = docker.streamLogs(app.containerName, lines)

    const sendLine = (chunk) => {
      chunk.toString().split('\n').forEach(line => {
        if (line) res.write(`data: ${line}\n\n`)
      })
    }

    proc.stdout.on('data', sendLine)
    proc.stderr.on('data', sendLine)

    proc.on('close', (code) => {
      clearInterval(heartbeat)
      res.write(`event: close\ndata: {"code":${code}}\n\n`)
      res.end()
    })

    proc.on('error', (err) => {
      clearInterval(heartbeat)
      res.write(`event: error\ndata: ${err.message}\n\n`)
      res.end()
    })

    // Clean up on client disconnect
    req.on('close', () => {
      clearInterval(heartbeat)
      try { proc.kill('SIGTERM') } catch {}
    })

  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── GET /:sub/metrics ──────────────────────────────────────
router.get('/:sub/metrics', async (req, res) => {
  try {
    const safe = safeSub(req.params.sub)
    const app  = await App.findOne({ subdomain: safe, userId: req.userId })
    if (!app) return res.status(404).json({ error: 'App not found' })

    if (app.status !== 'running') {
      return res.json({ status: app.status, metrics: null })
    }

    const metrics = await docker.stats(app.containerName)
    res.json({ status: 'running', metrics })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── POST /:sub/start ───────────────────────────────────────
router.post('/:sub/start', async (req, res) => {
  try {
    const safe = safeSub(req.params.sub)
    const app  = await App.findOne({ subdomain: safe, userId: req.userId })
    if (!app) return res.status(404).json({ error: 'App not found' })

    if (app.status === 'building') {
      return res.status(409).json({ error: 'App is currently building — please wait' })
    }
    if (app.status === 'running') {
      return res.status(409).json({ error: 'App is already running' })
    }

    await docker.start(app.containerName)
    await nginx.add(`${app.subdomain}.ayadcloud.com`, app.port)

    app.status    = 'running'
    app.stoppedAt = undefined
    await app.save()

    res.json({
      message: 'App started',
      url:     `https://${app.subdomain}.ayadcloud.com`
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── POST /:sub/stop ────────────────────────────────────────
router.post('/:sub/stop', async (req, res) => {
  try {
    const safe = safeSub(req.params.sub)
    const app  = await App.findOne({ subdomain: safe, userId: req.userId })
    if (!app) return res.status(404).json({ error: 'App not found' })

    if (app.status === 'building') {
      return res.status(409).json({ error: 'Cannot stop an app while it is building' })
    }
    if (app.status === 'stopped') {
      return res.status(409).json({ error: 'App is already stopped' })
    }

    await docker.stop(app.containerName)
    await nginx.remove(`${app.subdomain}.ayadcloud.com`)

    app.status    = 'stopped'
    app.stoppedAt = new Date()
    await app.save()

    res.json({ message: 'App stopped' })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── POST /:sub/redeploy ────────────────────────────────────
router.post('/:sub/redeploy', async (req, res) => {
  try {
    const safe = safeSub(req.params.sub)
    const app  = await App.findOne({ subdomain: safe, userId: req.userId })
    if (!app) return res.status(404).json({ error: 'App not found' })

    if (app.status === 'building') {
      return res.status(409).json({ error: 'Already building — please wait' })
    }
    if (!app.repo || app.repo.trim().length < 10) {
      // Mark failed immediately — don't leave it in limbo
      await App.findByIdAndUpdate(app._id, {
        status: 'failed',
        errorMessage: 'No repo URL on file. Delete this app and create a new one with a GitHub URL.'
      })
      return res.status(400).json({
        error: 'No repo URL on file for this app. Delete it and redeploy with a GitHub URL.'
      })
    }

    // Remove from nginx first (will be re-added after build)
    try { await nginx.remove(`${app.subdomain}.ayadcloud.com`) } catch {}

    await App.findByIdAndUpdate(app._id, {
      status: 'pending',
      errorMessage: null,
      buildLogs: []
    })

    await queue.enqueue({
      appId:         app._id.toString(),
      subdomain:     safe,
      containerName: app.containerName,
      port:          app.port,
      repo:          app.repo,
      envVars:       app.envVars || []   // carry forward existing env vars
    })

    res.status(202).json({
      message:   'Redeploy queued',
      statusUrl: `/api/apps/${safe}/status`
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── DELETE /:sub — Full cleanup ────────────────────────────
router.delete('/:sub', async (req, res) => {
  try {
    const safe = safeSub(req.params.sub)
    const app  = await App.findOne({ subdomain: safe, userId: req.userId })
    if (!app) return res.status(404).json({ error: 'App not found' })

    if (app.status === 'building') {
      return res.status(409).json({ error: 'Cannot delete while building' })
    }

    // Mark deleting in DB
    app.status = 'deleting'
    await app.save()

    // Parallel cleanup — don't let one failure block the others
    const [containerResult, nginxResult] = await Promise.allSettled([
      docker.remove(app.containerName),
      nginx.remove(`${app.subdomain}.ayadcloud.com`)
    ])

    if (containerResult.status === 'rejected') {
      console.warn(`Delete warning (docker): ${containerResult.reason?.message}`)
    }
    if (nginxResult.status === 'rejected') {
      console.warn(`Delete warning (nginx): ${nginxResult.reason?.message}`)
    }

    // Remove from DB
    await App.deleteOne({ _id: app._id })

    res.json({ message: `App "${safe}" deleted successfully` })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── GET /:sub/env — list env vars (keys only, no values) ──
router.get('/:sub/env', async (req, res) => {
  try {
    const safe = safeSub(req.params.sub)
    const app  = await App.findOne({ subdomain: safe, userId: req.userId })
    if (!app) return res.status(404).json({ error: 'App not found' })
    // Return keys only — values are sensitive, shown only on explicit PUT
    res.json({ envVars: (app.envVars || []).map(e => ({ key: e.key })) })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── PUT /:sub/env — set env vars (replaces all) ────────────
// Body: { envVars: [{ key: "DATABASE_URL", value: "postgres://..." }] }
// Changes take effect on next redeploy.
router.put('/:sub/env', async (req, res) => {
  try {
    const safe    = safeSub(req.params.sub)
    const app     = await App.findOne({ subdomain: safe, userId: req.userId })
    if (!app) return res.status(404).json({ error: 'App not found' })

    const { envVars } = req.body
    if (!Array.isArray(envVars)) {
      return res.status(400).json({ error: 'envVars must be an array of { key, value } objects' })
    }

    // Validate — keys must be valid env var names
    for (const e of envVars) {
      if (!e.key || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(e.key)) {
        return res.status(400).json({
          error: `Invalid env var key: "${e.key}". Use letters, numbers, underscores only.`
        })
      }
    }

    // Limit to 50 env vars per app
    if (envVars.length > 50) {
      return res.status(400).json({ error: 'Maximum 50 environment variables per app.' })
    }

    await App.findByIdAndUpdate(app._id, {
      envVars: envVars.map(e => ({ key: e.key.trim(), value: String(e.value) }))
    })

    res.json({
      message: `${envVars.length} env var(s) saved. Redeploy the app to apply changes.`,
      count:   envVars.length
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── POST /:sub/webhook/setup — generate webhook secret ─────
router.post('/:sub/webhook/setup', async (req, res) => {
  try {
    const safe = safeSub(req.params.sub)
    const app  = await App.findOne({ subdomain: safe, userId: req.userId })
    if (!app) return res.status(404).json({ error: 'App not found' })
    if (!app.repo) return res.status(400).json({ error: 'App has no repo URL' })

    const secret = crypto.randomBytes(32).toString('hex')
    await App.findByIdAndUpdate(app._id, { webhookSecret: secret })

    // Extract owner/repo from URL for GitHub instructions
    const match   = app.repo.match(/github\.com\/([^/]+\/[^/]+?)(\.git)?$/)
    const repoPath = match ? match[1] : null

    res.json({
      secret,
      webhookUrl:    `https://ayadcloud.com/api/apps/${safe}/webhook`,
      instructions: repoPath ? [
        `1. Go to https://github.com/${repoPath}/settings/hooks`,
        `2. Click "Add webhook"`,
        `3. Payload URL: https://ayadcloud.com/api/apps/${safe}/webhook`,
        `4. Content type: application/json`,
        `5. Secret: (shown above — copy it now, it won't be shown again)`,
        `6. Events: Just the push event`,
        `7. Save — your app will auto-deploy on every git push to main/master`
      ] : ['Add this URL to your repo webhook settings']
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// ── POST /:sub/webhook — GitHub push event handler ─────────
// No auth middleware — GitHub calls this. Uses HMAC to verify.
router.post('/:sub/webhook', async (req, res) => {
  try {
    const safe = safeSub(req.params.sub)
    // Fetch app with webhookSecret (select: false field)
    const app  = await App.findOne({ subdomain: safe }).select('+webhookSecret')
    if (!app || !app.webhookSecret) {
      return res.status(404).json({ error: 'Webhook not configured for this app' })
    }

    // ── Verify GitHub HMAC signature ────────────────────
    const sig     = req.headers['x-hub-signature-256'] || ''
    const rawBody = JSON.stringify(req.body)
    const expected = 'sha256=' + crypto
      .createHmac('sha256', app.webhookSecret)
      .update(rawBody)
      .digest('hex')

    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      return res.status(401).json({ error: 'Invalid webhook signature' })
    }

    // ── Only trigger on push to main or master ──────────
    const event  = req.headers['x-github-event']
    const branch = req.body?.ref?.replace('refs/heads/', '')

    if (event !== 'push') {
      return res.json({ message: `Ignored event: ${event}` })
    }
    if (!['main', 'master'].includes(branch)) {
      return res.json({ message: `Ignored push to branch: ${branch}` })
    }

    // ── Don't trigger if already building ───────────────
    if (app.status === 'building' || app.status === 'pending') {
      return res.json({ message: 'Already building — skipped' })
    }

    // ── Enqueue redeploy ────────────────────────────────
    console.log(`🔔 Webhook triggered redeploy: ${safe} (branch: ${branch})`)

    // Remove from nginx (will re-add after build)
    try { await require('../services/nginx.service').remove(`${safe}.ayadcloud.com`) } catch {}

    await App.findByIdAndUpdate(app._id, { status: 'pending', errorMessage: null, buildLogs: [] })

    await require('../services/queue.service').enqueue({
      appId:         app._id.toString(),
      subdomain:     safe,
      containerName: app.containerName,
      port:          app.port,
      repo:          app.repo,
      envVars:       app.envVars || []
    })

    res.json({ message: `Redeploy triggered for ${safe}` })
  } catch (err) {
    console.error('Webhook error:', err.message)
    res.status(500).json({ error: 'Webhook processing failed' })
  }
})

module.exports = router
