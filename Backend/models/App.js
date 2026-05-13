const mongoose = require('mongoose')

/**
 * App — one record per deployed application.
 *
 * Replaces the old `User.apps` embedded array.
 * Having a separate collection lets us:
 *   - index by status / userId independently
 *   - update a single app without loading the whole User document
 *   - run aggregations and admin queries efficiently
 */
const AppSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },

  // Unique public-facing subdomain (e.g. "myapp" → myapp.ayadcloud.com)
  subdomain: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
    match: /^[a-z0-9][a-z0-9-]{1,29}$/
  },

  // Docker container name (e.g. "ayad-myapp")
  containerName: {
    type: String,
    required: true,
    unique: true
  },

  // Host port — for single-container apps, this is THE port.
  // For multi-container apps, this is the FRONTEND port.
  port: {
    type: Number,
    required: true,
    unique: true,
    min: 1024,
    max: 65535
  },

  // Multi-container support
  // When isMultiContainer=true: port = frontend, apiPort = backend
  // Nginx routes: /     → 192.168.1.101:port
  //               /api/ → 192.168.1.101:apiPort
  isMultiContainer:    { type: Boolean, default: false },
  apiPort:             { type: Number, min: 1024, max: 65535 },
  apiContainerName:    { type: String },
  apiAppType:          { type: String },

  // GitHub / GitLab HTTPS clone URL
  repo: { type: String },

  // Optional subfolder within the repo (e.g. 'apps/react-vite')
  subdir: { type: String, default: '' },

  // Detected project type (set after successful build)
  appType: {
    type: String,
    enum: ['static', 'react', 'vite', 'nextjs', 'node', 'express', 'fastapi', 'flask', 'django', 'laravel', 'python', 'dockerfile', 'unknown'],
    default: 'unknown'
  },

  // Lifecycle status
  status: {
    type: String,
    enum: ['pending', 'building', 'running', 'stopped', 'failed', 'deleting'],
    default: 'pending',
    index: true
  },

  // Human-readable error if status === 'failed'
  errorMessage: { type: String },

  // User-defined environment variables injected into container at runtime.
  // Values are stored as-is — advise users not to store secrets here
  // without understanding the risk (MongoDB access = env var access).
  // Format: [{ key: 'DATABASE_URL', value: 'postgres://...' }]
  envVars: [{
    key:   { type: String, required: true, trim: true },
    value: { type: String, default: '' }
  }],

  // GitHub webhook secret for auto-deploy on push
  // Generated per-app, stored hashed
  webhookSecret: { type: String, select: false },

  // Build + deploy log lines (last ~200 lines kept)
  buildLogs: [{ type: String }],

  createdAt:  { type: Date, default: Date.now },
  deployedAt: { type: Date },
  stoppedAt:  { type: Date }
})

module.exports = mongoose.model('App', AppSchema)
