const router  = require('express').Router()
const User    = require('../models/User')
const bcrypt  = require('bcrypt')
const jwt     = require('jsonwebtoken')

// ── Simple in-memory rate limiter for auth endpoints ────────
// Tracks failed attempts per IP. No Redis needed at this scale.
// Resets every 15 minutes. Blocks after 10 failures.
const failMap = new Map()
setInterval(() => failMap.clear(), 15 * 60 * 1000)

function authRateLimit(req, res, next) {
  const ip      = req.ip || req.connection.remoteAddress || 'unknown'
  const fails   = failMap.get(ip) || 0
  if (fails >= 10) {
    return res.status(429).json({
      error: 'Too many failed attempts. Try again in 15 minutes.'
    })
  }
  next()
}

function recordFail(req) {
  const ip = req.ip || req.connection.remoteAddress || 'unknown'
  failMap.set(ip, (failMap.get(ip) || 0) + 1)
}

// ── POST /api/auth/register ────────────────────────────────
router.post('/register', authRateLimit, async (req, res) => {
  try {
    const { email, password } = req.body

    if (!email || !password) {
      return res.status(400).json({ error: 'email and password are required' })
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' })
    }

    const exists = await User.findOne({ email: email.toLowerCase().trim() })
    if (exists) {
      return res.status(409).json({ error: 'An account with that email already exists' })
    }

    const hash = await bcrypt.hash(password, 12)
    await User.create({ email: email.toLowerCase().trim(), password: hash })

    res.status(201).json({ message: 'Account created. You can now log in.' })
  } catch (err) {
    console.error('Register error:', err)
    res.status(500).json({ error: 'Registration failed' })
  }
})

// ── POST /api/auth/login ───────────────────────────────────
router.post('/login', authRateLimit, async (req, res) => {
  try {
    const { email, password } = req.body

    if (!email || !password) {
      return res.status(400).json({ error: 'email and password are required' })
    }

    // .select('+password') needed because password has select:false in schema
    const user = await User.findOne({ email: email.toLowerCase().trim() }).select('+password')

    // Constant-time comparison path — always run bcrypt even on missing user
    // to prevent timing-based user enumeration attacks
    const dummyHash = '$2b$12$invalidhashfortimingprotection000000000000000000000000'
    const hash      = user ? user.password : dummyHash
    const valid     = await bcrypt.compare(password, hash)

    if (!user || !valid) {
      recordFail(req)
      return res.status(401).json({ error: 'Invalid email or password' })
    }

    // FIX vs original: token now has explicit expiry (was never-expiring before)
    const token = jwt.sign(
      { id: user._id },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
    )

    res.json({
      token,
      user: { id: user._id, email: user.email }
    })
  } catch (err) {
    console.error('Login error:', err)
    res.status(500).json({ error: 'Login failed' })
  }
})

// ── GET /api/auth/me ───────────────────────────────────────
// Lets the frontend verify a stored token is still valid on page load
router.get('/me', require('../middleware/auth'), async (req, res) => {
  try {
    const user = await User.findById(req.userId)
    if (!user) return res.status(404).json({ error: 'User not found' })
    res.json({ id: user._id, email: user.email })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

module.exports = router
