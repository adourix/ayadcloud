const mongoose = require('mongoose')

const BASE_PORT = 5000
const MAX_PORT  = 9000

const CounterSchema = new mongoose.Schema({
  _id: String,
  seq: { type: Number, default: 0 }
})

/**
 * Atomically allocate the next available port.
 *
 * Uses findOneAndUpdate with $inc so concurrent deploys
 * can never receive the same port — the increment is atomic
 * inside MongoDB even under load.
 *
 * Port range: BASE_PORT (5000) → MAX_PORT (9000)
 * Wraps around if exhausted (very unlikely at this scale).
 * Does a final DB check to guard against rare wrap-around collisions.
 */
CounterSchema.statics.nextPort = async function () {
  const counter = await this.findOneAndUpdate(
    { _id: 'port_seq' },
    { $inc: { seq: 1 } },
    { upsert: true, new: true }
  )

  const range  = MAX_PORT - BASE_PORT
  const port   = BASE_PORT + (counter.seq % range)

  // Guard against wrap-around collision (should be extremely rare)
  const App = require('./App')
  const conflict = await App.findOne({ port })
  if (conflict) {
    // Recurse — will land on the next incremented value
    return this.nextPort()
  }

  return port
}

module.exports = mongoose.model('Counter', CounterSchema)
