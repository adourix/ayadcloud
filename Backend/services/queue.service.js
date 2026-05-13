/**
 * queue.service.js
 *
 * In-process async deploy queue backed by MongoDB for status persistence.
 *
 * Why a queue?
 *   docker build can take 2–10 minutes. Running it inside an HTTP handler
 *   means the request times out (nginx default 60s), the client gets a 504,
 *   and there is no way to check progress. The queue decouples the HTTP
 *   response from the actual work:
 *
 *     POST /api/apps/deploy → 202 Accepted { appId, statusUrl }
 *     GET  /api/apps/:sub/status → { status: 'building' | 'running' | 'failed' }
 *
 * Architecture:
 *   - Single FIFO queue (one build runs at a time — safe for a single-host setup)
 *   - On startup, any apps stuck in 'building' state (crash recovery) are re-queued
 *   - EventEmitter for internal notifications (future webhook support)
 *
 * Production upgrade path:
 *   Replace this with Bull (Redis-backed) for multi-worker support.
 *   The job interface here is designed to be compatible with a Bull job payload.
 */

const EventEmitter = require('events')
const mongoose     = require('mongoose')
const App          = require('../models/App')
const docker       = require('./docker.service')
const nginx        = require('./nginx.service')

class DeployQueue extends EventEmitter {
  constructor() {
    super()
    this.queue     = []
    this.running   = false
    this.activeJob = null

    // Tie startup tasks to mongoose 'connected' — guarantees DB is ready.
    const onConnected = () => {
      setImmediate(() => this.recoverStuckBuilds())
      setImmediate(() => this.rebuildNginxOnStartup())
      // Crash watcher: every 30s check if running containers actually crashed
      this._crashWatcher = setInterval(() => this.syncContainerStates(), 30_000)
    }

    if (mongoose.connection.readyState === 1) {
      onConnected()
    } else {
      mongoose.connection.once('connected', onConnected)
    }
  }

  // ── Public: enqueue a deploy job ─────────────────────────

  /**
   * @param {Object} job
   * @param {string} job.appId         — MongoDB App._id
   * @param {string} job.subdomain     — e.g. "myapp"
   * @param {string} job.containerName — e.g. "ayad-myapp"
   * @param {number} job.port          — allocated host port
   * @param {string} job.repo          — validated HTTPS repo URL
   */
  async enqueue(job) {
    // HARD GUARD — never queue a job without a repo URL
    if (!job.repo || typeof job.repo !== 'string' || job.repo.trim().length < 10) {
      console.error(`❌ Rejected job for "${job.subdomain}": no repo URL`)
      if (job.appId) {
        await App.findByIdAndUpdate(job.appId, {
          status:       'failed',
          errorMessage: 'No repo URL. Delete this app and redeploy with a GitHub URL.'
        }).catch(() => {})
      }
      return
    }

    this.queue.push(job)
    console.log(`📋 Deploy queued: ${job.subdomain} (queue depth: ${this.queue.length})`)
    if (!this.running) {
      setImmediate(() => this._processNext())
    }
  }

  // ── Public: queue/status info ────────────────────────────

  getStatus() {
    return {
      running:        this.running,
      activeJob:      this.activeJob ? this.activeJob.subdomain : null,
      pending:        this.queue.map(j => j.subdomain),
      queueLength:    this.queue.length
    }
  }

  // ── Internal: job processor ──────────────────────────────

  async _processNext() {
    if (this.queue.length === 0) {
      this.running   = false
      this.activeJob = null
      console.log('✅ Queue idle')
      return
    }

    this.running   = true
    const job      = this.queue.shift()
    this.activeJob = job

    console.log(`🚀 Starting deploy: ${job.subdomain} (port: ${job.port})`)

    try {
      // ── Mark building ──────────────────────────────────
      // Guard — repo is required for all deploy jobs
      if (!job.repo) {
        throw new Error(
          'No repo URL provided. ' +
          'This app was created without a repo — delete it and deploy again with a GitHub URL.'
        )
      }

      await App.findByIdAndUpdate(job.appId, {
        status:       'building',
        errorMessage: null,
        buildLogs:    [`[${new Date().toISOString()}] Deploy started`]
      })

      // ── Docker deploy ───────────────────────────────────
      const { appType, logs } = await docker.deploy(
        job.containerName,
        job.port,
        job.repo,
        job.envVars || []
      )

      // ── Register with nginx ─────────────────────────────
      await nginx.add(`${job.subdomain}.ayadcloud.com`, job.port)

      // ── Mark running ────────────────────────────────────
      // Keep last 200 log lines to avoid bloating MongoDB
      const trimmedLogs = logs.slice(-200)
      await App.findByIdAndUpdate(job.appId, {
        status:     'running',
        appType,
        buildLogs:  trimmedLogs,
        deployedAt: new Date()
      })

      console.log(`✅ Deploy successful: https://${job.subdomain}.ayadcloud.com`)
      this.emit('success', { appId: job.appId, subdomain: job.subdomain })

    } catch (err) {
      console.error(`❌ Deploy failed: ${job.subdomain} — ${err.message}`)

      // Best-effort cleanup on failure
      try { await docker.remove(job.containerName) } catch (cleanupErr) {
        console.warn(`⚠️  Cleanup warning: ${cleanupErr.message}`)
      }

      await App.findByIdAndUpdate(job.appId, {
        status:       'failed',
        errorMessage: err.message,
        buildLogs:    [
          `[${new Date().toISOString()}] Deploy failed`,
          err.message
        ]
      })

      this.emit('failure', {
        appId:     job.appId,
        subdomain: job.subdomain,
        error:     err.message
      })
    }

    // Process the next job (tail-recursive via setImmediate)
    setImmediate(() => this._processNext())
  }

  // ── Crash recovery ────────────────────────────────────────

  /**
   * On server restart, any apps left in 'building' state were interrupted.
   * Mark them as 'failed' so users see an honest status rather than
   * being stuck in "building" forever.
   */
  async recoverStuckBuilds() {
    try {
      const stuck = await App.updateMany(
        { status: 'building' },
        {
          status:       'failed',
          errorMessage: 'Server restarted during build. Please redeploy.'
        }
      )
      if (stuck.modifiedCount > 0) {
        console.log(`⚠️  Recovered ${stuck.modifiedCount} stuck build(s)`)
      }
    } catch (err) {
      console.error('Failed to recover stuck builds:', err.message)
    }
  }

  // ── Nginx rebuild on startup ─────────────────────────────
  /**
   * On backend start, rebuild the nginx map from MongoDB.
   * This fixes the case where nginx was manually edited or the
   * map drifted from DB state (e.g. after server reboot).
   */
  async rebuildNginxOnStartup() {
    try {
      const apps = await App.find({ status: 'running' })
      if (apps.length === 0) return
      await nginx.rebuildMap(apps)
      console.log(`✅ Nginx map rebuilt on startup: ${apps.length} running apps`)
    } catch (err) {
      // Non-fatal — log and continue. App may still work from existing map.
      console.error('⚠️  Nginx rebuild on startup failed:', err.message)
    }
  }

  // ── Crash watcher ─────────────────────────────────────────
  /**
   * Every 30 seconds: check all DB-running apps against real Docker state.
   * If a container exited or disappeared, update DB status to 'failed'.
   * This ensures MongoDB is always the truth, not just what deploy() last set.
   */
  async syncContainerStates() {
    let apps
    try {
      apps = await App.find({ status: 'running' })
    } catch { return }

    for (const app of apps) {
      try {
        const state = await docker.containerStatus(app.containerName)
        if (state === 'not_found' || state === 'exited' || state === 'dead') {
          console.warn(`💀 Container ${app.containerName} is ${state} — updating DB status`)
          await App.findByIdAndUpdate(app._id, {
            status:       'failed',
            errorMessage: `Container ${state} unexpectedly. Check logs or redeploy.`
          })
          // Remove from nginx map since it's no longer serving
          try {
            await nginx.remove(`${app.subdomain}.ayadcloud.com`)
          } catch {}
        }
      } catch {}
    }
  }

}

module.exports = new DeployQueue()
