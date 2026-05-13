require('dotenv').config()
const http      = require('http')
const express   = require('express')
const mongoose  = require('mongoose')
const cors      = require('cors')

const app    = express()
const server = http.createServer(app)   // WS shares this server on same port

// ── Middleware ──────────────────────────────────────────────
app.use(cors({
  origin: (origin, cb) => {
    // Allow requests with no origin (mobile apps, curl, Postman)
    if (!origin) return cb(null, true)
    const allowed = [
      process.env.FRONTEND_ORIGIN || 'https://ayadcloud.com',
      'https://localhost:5173',
      'https://127.0.0.1:5173',
      'https://192.168.1.104',        // nginx server on LAN
      `https://${process.env.NGINX_IP || '192.168.1.104'}`,
    ]
    if (allowed.includes(origin)) return cb(null, true)
    cb(new Error(`CORS: origin "${origin}" not allowed`))
  },
  credentials: true
}))
// Webhook route needs raw body for HMAC verification
// Must be registered BEFORE express.json() parses the body
app.use('/api/apps/:sub/webhook', express.json({
  limit: '1mb',
  verify: (req, _res, buf) => { req.rawBody = buf }
}))

app.use(express.json({ limit: '1mb' }))
app.use(express.urlencoded({ extended: true }))

// Request logger
app.use((req, _res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`)
  next()
})

// ── MongoDB — connect with retry ────────────────────────────
async function connectDB(retries = 5) {
  try {
    await mongoose.connect(process.env.MONGO_URI, {
      serverSelectionTimeoutMS: 5000,
      maxPoolSize: 10,
      minPoolSize: 2
    })
    console.log('✅ MongoDB connected')
  } catch (err) {
    if (retries > 0) {
      console.error(`❌ MongoDB connection failed: ${err.message} — retrying in 5s (${retries} left)`)
      await new Promise(r => setTimeout(r, 5000))
      return connectDB(retries - 1)
    }
    console.error('❌ MongoDB connection permanently failed. Exiting.')
    process.exit(1)
  }
}

connectDB()

// ── Docker paas-net — ensure network exists at startup ──────
const { ensureNetwork } = require('./services/docker.service')
ensureNetwork()
  .then(() => console.log('✅ Docker paas-net ready'))
  .catch(err => console.error('⚠️  Could not ensure paas-net:', err.message))

// ── Routes ──────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    mongo: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected'
  })
})

app.use('/api/auth', require('./routes/auth.routes'))
app.use('/api/apps', require('./routes/apps.routes'))

// 404 handler
app.use((_req, res) => {
  res.status(404).json({ error: 'Route not found' })
})

// Global error handler
app.use((err, _req, res, _next) => {
  console.error('Unhandled error:', err)
  res.status(500).json({ error: 'Internal server error' })
})

// ── WebSocket Terminal Server ────────────────────────────────
require('./services/terminal.service')(server)
console.log('✅ WebSocket terminal server attached')

// ── Start ────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000
server.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 AyadCloud backend running on port ${PORT}`)
  console.log(`🔌 WebSocket terminal: ws://localhost:${PORT}/ws/terminal`)
})

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('SIGTERM received — shutting down gracefully')
  await mongoose.disconnect()
  process.exit(0)
})
