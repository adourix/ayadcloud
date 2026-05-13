const jwt = require('jsonwebtoken')

/**
 * Auth middleware — verifies Bearer JWT on every protected route.
 *
 * Sets req.userId for downstream route handlers.
 * JWT must be signed with JWT_SECRET and must not be expired.
 */
module.exports = (req, res, next) => {
  const authHeader = req.headers.authorization
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authorization header missing or malformed' })
  }

  const token = authHeader.split(' ')[1]

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET)
    req.userId = decoded.id
    next()
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expired — please log in again' })
    }
    return res.status(401).json({ error: 'Invalid token' })
  }
}
