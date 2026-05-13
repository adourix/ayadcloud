/**
 * terminal.service.js
 *
 * Secure browser-based terminal via WebSocket + node-pty + docker exec.
 *
 * WHY node-pty instead of child_process.spawn?
 *   spawn('docker', ['exec', '-i', ...]) gives a raw pipe — no PTY.
 *   The shell runs but arrow keys, backspace, colors, tab completion
 *   all break because there's no pseudo-terminal driver.
 *   node-pty allocates a real PTY (like SSH does), so the shell
 *   behaves exactly as it would in a real terminal window.
 *
 * Security model:
 *   1. WS connect → must auth within 10s or dropped
 *   2. {type:"auth", token} → JWT verified → userId extracted
 *   3. {type:"init", subdomain} → App.findOne({subdomain, userId})
 *      Container name comes ONLY from DB, never from client input
 *   4. One session per userId:subdomain
 *   5. Idle 10 min → auto kill
 */

const WebSocket = require('ws')
const jwt       = require('jsonwebtoken')
const pty       = require('node-pty')
const App       = require('../models/App')

const IDLE_MS = 10 * 60 * 1000
const PING_MS = 30 * 1000

const sessions = new Map()

function sessionKey(userId, subdomain) { return `${userId}:${subdomain}` }

function send(ws, obj) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj))
}

function killSession(key) {
  const s = sessions.get(key)
  if (!s) return
  clearTimeout(s.idleTimer)
  clearInterval(s.pingTimer)
  try { s.ptyProcess.kill() } catch {}
  try { s.ws.close(1000, 'Session ended') } catch {}
  sessions.delete(key)
  console.log(`🔌 Terminal session closed: ${key}`)
}

function resetIdle(key) {
  const s = sessions.get(key)
  if (!s) return
  clearTimeout(s.idleTimer)
  s.idleTimer = setTimeout(() => {
    const session = sessions.get(key)
    if (session) {
      send(session.ws, { type: 'error', message: 'Session closed: idle timeout (10 min)' })
      killSession(key)
    }
  }, IDLE_MS)
}

module.exports = function attachTerminal(httpServer) {
  const wss = new WebSocket.Server({ server: httpServer, path: '/ws/terminal' })

  wss.on('connection', (ws) => {
    let userId = null
    let appKey = null
    let authed = false
    let inited = false

    const authTimeout = setTimeout(() => {
      if (!authed) ws.close(4001, 'Authentication timeout')
    }, 10_000)

    ws.on('message', async (raw) => {
      let msg
      try { msg = JSON.parse(raw.toString()) }
      catch { ws.close(4000, 'Invalid JSON'); return }

      // ── Step 1: Auth ──────────────────────────────────────
      if (!authed) {
        if (msg.type !== 'auth' || !msg.token) {
          ws.close(4001, 'First message must be auth')
          return
        }
        try {
          const decoded = jwt.verify(msg.token, process.env.JWT_SECRET)
          userId = decoded.id
          authed = true
          clearTimeout(authTimeout)
          send(ws, { type: 'auth_ok' })
        } catch {
          ws.close(4001, 'Invalid or expired token')
        }
        return
      }

      // ── Step 2: Init ──────────────────────────────────────
      if (!inited) {
        if (msg.type !== 'init' || !msg.subdomain) {
          ws.close(4002, 'Second message must be init')
          return
        }

        const subdomain = msg.subdomain.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 30)

        let app
        try { app = await App.findOne({ subdomain, userId }) }
        catch { ws.close(4003, 'Database error'); return }

        if (!app) { ws.close(4003, 'App not found or access denied'); return }

        if (app.status !== 'running') {
          send(ws, { type: 'error', message: `App is "${app.status}" — terminal requires running container` })
          ws.close(4004, 'App not running')
          return
        }

        appKey = sessionKey(userId, subdomain)
        if (sessions.has(appKey)) {
          const existing = sessions.get(appKey)
          send(existing.ws, { type: 'error', message: 'Session replaced by new connection' })
          killSession(appKey)
        }

        // Container name from DB only — NEVER from client
        const containerName = app.containerName
        console.log(`🖥️  Terminal: ${appKey} → ${containerName}`)

        let ptyProcess
        try {
          ptyProcess = pty.spawn('docker', ['exec', '-it', containerName, 'sh'], {
            name: 'xterm-256color',
            cols: msg.cols || 80,
            rows: msg.rows || 24,
            cwd:  process.env.HOME || '/root',
            env:  { TERM: 'xterm-256color', COLORTERM: 'truecolor' },
          })
        } catch (err) {
          send(ws, { type: 'error', message: `Failed to start terminal: ${err.message}` })
          ws.close(4005, 'PTY spawn failed')
          return
        }

        const idleTimer = setTimeout(() => killSession(appKey), IDLE_MS)
        const pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.ping()
        }, PING_MS)

        sessions.set(appKey, { ws, ptyProcess, idleTimer, pingTimer })
        inited = true

        // PTY output → WebSocket
        ptyProcess.onData((data) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'output', data }))
          }
        })

        ptyProcess.onExit(({ exitCode }) => {
          send(ws, { type: 'exit', code: exitCode })
          killSession(appKey)
        })

        send(ws, { type: 'ready', subdomain, containerName })
        return
      }

      // ── Step 3: Input / resize ────────────────────────────
      resetIdle(appKey)
      const session = sessions.get(appKey)
      if (!session) return

      if (msg.type === 'input' && typeof msg.data === 'string') {
        try { session.ptyProcess.write(msg.data.slice(0, 4096)) } catch {}
      } else if (msg.type === 'resize') {
        const cols = Math.min(Math.max(parseInt(msg.cols) || 80, 10), 512)
        const rows = Math.min(Math.max(parseInt(msg.rows) || 24, 2),  256)
        try { session.ptyProcess.resize(cols, rows) } catch {}
      }
    })

    ws.on('close', () => { clearTimeout(authTimeout); if (appKey) killSession(appKey) })
    ws.on('error', (err) => {
      console.error(`WS error (${appKey || 'unauthed'}):`, err.message)
      clearTimeout(authTimeout)
      if (appKey) killSession(appKey)
    })
  })

  setInterval(() => {
    if (sessions.size > 0) console.log(`🖥️  Active terminal sessions: ${sessions.size}`)
  }, 60_000)

  return wss
}
