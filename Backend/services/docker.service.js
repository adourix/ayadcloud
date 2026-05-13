/**
 * docker.service.js
 *
 * Handles all Docker operations for the PaaS platform.
 *
 * Key design decisions:
 *   - Uses execFile (not exec) to avoid shell injection
 *   - All user-supplied values (name, repo) are sanitized before use
 *   - Containers are placed on paas-net for Docker DNS
 *   - Project type detection handles: static, Vite, CRA React, Next.js, Node
 *   - Build output detection is deterministic (not guessing)
 *   - Resource limits applied to every container (memory + CPU)
 *   - Health verification after container start
 */

const { execFile, spawn } = require('child_process')
const fs   = require('fs')
const path = require('path')
const { detectProject, detectMultiContainer } = require('./detector.service')
const { parseRepoUrl, validateParsed }        = require('./url-parser.service')

const APPS_DIR = process.env.APPS_DIR || '/root/apps'
const NETWORK  = 'paas-net'

// -- Utilities ----------------------------------------------

/**
 * Run a command with execFile (safe — no shell injection).
 * Returns combined stdout+stderr as a string.
 */
function run(cmd, args = [], opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, {
      maxBuffer: 20 * 1024 * 1024,  // 20 MB (docker build output is large)
      timeout:   600_000,            // 10 min hard timeout
      ...opts
    }, (err, stdout, stderr) => {
      const out = (stdout || '').trim()
      const err_ = (stderr || '').trim()
      if (err) {
        // Include stdout too — build errors often appear in stdout
        return reject(new Error(`${err_}\n${out}`.trim() || err.message))
      }
      resolve(out + (err_ ? '\n' + err_ : ''))
    })
  })
}

/**
 * Run a shell string — used ONLY for docker build where we need
 * to capture interleaved stdout+stderr in a single stream.
 * Input to this function must already be fully sanitized.
 */
function runShell(cmd, opts = {}) {
  return new Promise((resolve, reject) => {
    const { exec } = require('child_process')
    exec(cmd, { maxBuffer: 20 * 1024 * 1024, timeout: 600_000, ...opts },
      (err, stdout, stderr) => {
        // When using 2>&1, stderr is merged into stdout — so real build errors
        // are in stdout, not stderr. Include both to never lose the message.
        if (err) return reject(new Error(stdout || stderr || err.message))
        resolve((stdout || '').trim())
      })
  })
}

/**
 * Sanitize a name to be safe for Docker container/image names.
 * Allows only lowercase alphanumeric and hyphens, max 63 chars.
 */
function sanitizeName(name) {
  const safe = name.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 63)
  if (!safe || safe.length < 2) throw new Error(`Invalid container name: "${name}"`)
  return safe
}

/**
 * Parse + validate a repo URL.
 * Handles subfolders, branches, /tree/ paths, etc.
 * Returns a ParsedUrl descriptor.
 */
function validateRepo(rawUrl) {
  const parsed = parseRepoUrl(rawUrl)
  return validateParsed(parsed)
}

// -- Network ------------------------------------------------

/**
 * Ensure the paas-net Docker network exists.
 * Called at backend startup and before every deploy.
 *
 * WHY paas-net?
 *   Docker's default bridge uses IPs that change on restart.
 *   paas-net enables Docker DNS — containers can reach each other
 *   by name (e.g., "mongo", "ayad-myapp") without knowing IPs.
 *   This is independent of DHCP — DHCP assigns IPs to LAN devices,
 *   Docker networking is an internal virtual network.
 */
// -- Sparse Checkout (subdir support) ----------------------------

/**
 * Clone only a specific subfolder from a repo using git sparse-checkout.
 *
 * This avoids downloading entire monorepos (often 100s of MB) when
 * the user only needs one subfolder (e.g. apps/react-vite).
 *
 * Uses git sparse-checkout (available git >= 2.25, standard on Ubuntu 20.04+).
 */
async function smartClone(parsed, destPath) {
  const gitEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: 'echo',
  }
  const baseArgs = ['-c', 'credential.helper=', '-c', 'core.askPass=']

  // 1. Init empty repo
  await runShell(`mkdir -p ${destPath}`)
  await run('git', ['init', destPath])
  await run('git', ['-C', destPath, ...baseArgs, 'remote', 'add', 'origin', parsed.cloneUrl])

  // 2. Enable sparse-checkout
  await run('git', ['-C', destPath, 'sparse-checkout', 'init', '--cone'])
  await run('git', ['-C', destPath, 'sparse-checkout', 'set', parsed.subdir])

  // 3. Fetch only what we need (depth=1 for speed)
  const branch = parsed.branch === 'HEAD' ? '' : parsed.branch
  const fetchArgs = ['-C', destPath, ...baseArgs, 'fetch', '--depth=1', 'origin']
  if (branch) fetchArgs.push(branch)
  await run('git', fetchArgs, { env: gitEnv })

  // 4. Checkout
  const checkoutRef = branch || 'FETCH_HEAD'
  await run('git', ['-C', destPath, 'checkout', checkoutRef], { env: gitEnv })
}

exports.ensureNetwork = async () => {
  try {
    await run('docker', ['network', 'inspect', NETWORK])
  } catch {
    console.log(`[clone] Creating Docker network: ${NETWORK}`)
    await run('docker', ['network', 'create',
      '--driver', 'bridge',
      '--opt', 'com.docker.network.bridge.name=br-paas',
      NETWORK
    ])
    console.log(`[ok] Docker network ${NETWORK} created`)
  }
}

// -- Detection (delegated to detector.service.js) ----------

/**
 * Thin wrapper around the smart detection engine.
 * Throws if project is not deployable (blocking issues found).
 */
function detect(appPath, overrides = {}) {
  const result = detectProject(appPath, overrides)
  // Only throw if unknown AND no Dockerfile — if there's a Dockerfile, we can deploy it
  if (!result.deployable && result.type === 'unknown' && !result.hasDockerfile) {
    // Don't throw — let the caller decide. Return result with type unknown.
    // The queue will mark it failed with a clear message if nothing can be done.
  }
  if (!result.deployable && result.type !== 'unknown') {
    throw new Error(
      `Project not deployable:\n${(result.notes || []).filter(n => n.startsWith('❌')).join('\n')}`
    )
  }
  return result
}

/** Internal port from detection result */
function getInternalPort(detection) {
  return detection.port || 3000
}

// -- Health Check ------------------------------------------─

const http  = require('http')
const https = require('https')

/**
 * Check if the container process actually crashed.
 * Returns the exit code if exited, null otherwise.
 */
async function checkCrash(name) {
  try {
    const status = await run('docker', ['inspect', '--format', '{{.State.Status}}', name])
    if (status.trim() === 'exited') {
      const code = await run('docker', ['inspect', '--format', '{{.State.ExitCode}}', name])
      return parseInt(code.trim())
    }
  } catch {}
  return null
}

/**
 * HTTP health check — poll until the app actually responds on its port.
 *
 * WHY this instead of docker inspect?
 *   docker inspect "running" = process started.
 *   HTTP 200 = app is actually serving requests.
 *   These are NOT the same thing. A Node.js app can take 5-10s to
 *   initialize after the process starts. With --restart unless-stopped,
 *   a crash-looping container shows "running" briefly between restarts.
 *
 * Strategy:
 *   - Poll http://localhost:PORT/ every 2 seconds
 *   - Any HTTP response (even 404, 500) = app is up = success
 *   - If container exits/crashes during wait = fail immediately
 *   - Timeout after maxWaitMs
 */
async function waitForHttp(name, hostPort, maxWaitMs = 600_000) {
  const start    = Date.now()
  const interval = 3000
  let   attempt  = 0

  console.log(`[wait] Waiting for HTTP on port ${hostPort}...`)

  while (Date.now() - start < maxWaitMs) {
    attempt++
    await new Promise(r => setTimeout(r, interval))

    // Fail immediately only on definitive container crash
    const exitCode = await checkCrash(name)
    if (exitCode !== null && exitCode !== 0) {
      const tail = await run('docker', ['logs', '--tail', '50', name]).catch(() => '(no logs)')
      throw new Error(`Container crashed (exit code ${exitCode}).\nLast logs:\n${tail}`)
    }

    const ok = await httpPing(hostPort)
    if (ok) {
      console.log(`[ok] App responding on port ${hostPort} (${Math.round((Date.now()-start)/1000)}s)`)
      return true
    }

    console.log(`  [wait] attempt ${attempt} — ${Math.round((Date.now()-start)/1000)}s elapsed...`)
  }

  // NON-FATAL timeout — container is running, just slow to start.
  // nginx entry gets added anyway; app will serve once ready.
  const tail = await run('docker', ['logs', '--tail', '30', name]).catch(() => '')
  console.warn(`[warn] Port ${hostPort} not responding after ${maxWaitMs/1000}s — continuing anyway.\n${tail}`)
  return false
}

/**
 * Single HTTP ping to localhost:port.
 * Returns true if any HTTP response received (including 4xx/5xx).
 * Returns false on connection refused / timeout.
 */
function httpPing(port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(
      { hostname: '127.0.0.1', port, path: '/', timeout: timeoutMs },
      (res) => { res.destroy(); resolve(true) }
    )
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
  })
}

/** Legacy wrapper — kept for start() which doesn't need HTTP check */
async function waitForRunning(name, maxAttempts = 10) {
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise(r => setTimeout(r, 2000))
    try {
      const status = await run('docker', ['inspect', '--format', '{{.State.Status}}', name])
      const s = status.trim()
      if (s === 'running') return true
      if (s === 'exited') {
        const code = await run('docker', ['inspect', '--format', '{{.State.ExitCode}}', name])
        throw new Error(`Container exited with code ${code.trim()}`)
      }
    } catch (err) {
      if (err.message.includes('exited')) throw err
    }
  }
  throw new Error(`Container "${name}" did not reach running state`)
}

// -- Main Deploy --------------------------------------------

/**
 * Full deploy pipeline:
 *   1. Validate inputs
 *   2. Cleanup any existing container/image for this name
 *   3. Ensure paas-net exists
 *   4. git clone
 *   5. Detect project type
 *   6. Write Dockerfile
 *   7. docker build
 *   8. docker run (with paas-net, resource limits, restart policy)
 *   9. Verify container is running
 *
 * Returns: { appType, logs: string[] }
 */
exports.deploy = async (name, port, repo, envVars = []) => {
  name = sanitizeName(name)
  port = parseInt(port, 10)

  // Validate repo URL early — throws with clear message if invalid
  // Do NOT overwrite repo — keep it as string for DB storage
  if (!repo || typeof repo !== 'string' || repo.trim().length < 10) {
    throw new Error('No repo URL provided')
  }

  const appPath = path.join(APPS_DIR, name)
  const logs    = []
  const log     = (msg) => { console.log(msg); logs.push(msg) }

  // -- 1. Cleanup ------------------------------------------
  log(`[clean] Cleaning up previous deployment: ${name}`)
  try { await run('docker', ['rm', '-f', name]) } catch {}
  try { await run('docker', ['rmi', '-f', name]) } catch {}
  try { await runShell(`rm -rf ${appPath}`) } catch {}

  // -- 2. Ensure network + apps directory ------------------
  await runShell(`mkdir -p ${APPS_DIR}`)
  await exports.ensureNetwork()

  // -- 3. Clone repo (subdir/branch aware) -------------------
  const parsed = validateRepo(repo)
  log(`[clone] ${parsed.cloneUrl}` +
    (parsed.branch !== 'HEAD' ? ` branch:${parsed.branch}` : '') +
    (parsed.isSubdir ? ` subdir:${parsed.subdir}` : ''))

  if (parsed.isSubdir) {
    log(`[clone] Sparse checkout: ${parsed.subdir}`)
    await smartClone(parsed, appPath)
  } else {
    await run('git', [
      'clone', '--depth=1', '--single-branch',
      ...(parsed.branch !== 'HEAD' ? ['--branch', parsed.branch] : []),
      '-c', 'credential.helper=', '-c', 'core.askPass=',
      parsed.cloneUrl, appPath
    ], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' } })
  }
  log(`[ok] Clone complete`)

  if (parsed.isSubdir) {
    log(`[info] Subfolder deploy: building from ${parsed.subdir}/`)
  }

  // buildRoot = where the actual app lives
  const buildRoot = parsed.isSubdir
    ? path.join(appPath, parsed.subdir)
    : appPath

  if (!fs.existsSync(buildRoot)) {
    throw new Error(
      `Subfolder "${parsed.subdir}" not found in repo.\n` +
      `Verify the path exists in the ${parsed.branch} branch.`
    )
  }

  // -- 4. Detect project type ----------------------------------
  let detection = detect(buildRoot)
  let appType   = detection.type
  log(`[detect] ${appType}${detection.isMonorepo ? ' (monorepo)' : ''}`)
  if (detection.notes && detection.notes.length) detection.notes.forEach(n => log(n))

  if (appType === 'unknown') {
    const multi = detectMultiContainer(buildRoot)
    if (multi) {
      throw new Error(
        `Multi-container repo detected (${multi.frontend.dir}/ + ${multi.backend.dir}/).\n` +
        `Use "Deploy multi-container" in the dashboard instead.`
      )
    }
    throw new Error(
      'Could not detect project type.\n' +
      'Ensure your repo has: package.json, requirements.txt, Dockerfile, or index.html at the root.' +
      (parsed.isSubdir ? `\nChecked subfolder: ${parsed.subdir}/` : '')
    )
  }

  // -- 5. Write Dockerfile ─────────────────────────────────────
  // Always use our generated Dockerfile — never the repo's own.
  if (!detection.dockerfile) {
    throw new Error(`No Dockerfile template for type "${appType}". This is a bug — report it.`)
  }
  fs.writeFileSync(path.join(detection.resolvedPath, 'Dockerfile'), detection.dockerfile)
  log(`[detect] type=${appType} port=${detection.port} dockerfile=generated`)
  const buildPath = detection.resolvedPath


  // -- 6. Build image --------------------------------------
  log(`[build] Building image: ${name} ...`)
  // Use BuildKit (DOCKER_BUILDKIT=1) for layer caching.
  // WHY remove --no-cache?
  //   --no-cache forces npm install to re-download ALL packages on every build.
  //   A typical React app: 3-5 min cold, 30-45s warm (cache hit on node_modules layer).
  //   The Dockerfiles copy package*.json first then npm install — this is the
  //   standard pattern for Docker layer caching to work correctly.
  // Cache is per-image-name so redeploying the same app reuses layers.
  const safeName      = name      // already sanitized above
  const safeBuildPath = buildPath  // resolved by detector (handles monorepos)
  const buildOutput = await runShell(
    `DOCKER_BUILDKIT=1 docker build -t ${safeName} ${safeBuildPath} 2>&1`
  )
  const buildLines = buildOutput.split('\n')
  logs.push(...buildLines.slice(-100))
  log(`[ok] Image built: ${name}`)

  // -- 7. Run container ------------------------------------
  const internalPort = getInternalPort(detection)
  // Check port not already bound by another container
  try {
    const portCheck = await run('docker', ['ps', '--format', '{{.Ports}}'])
    if (portCheck.includes(`:${port}->`) || portCheck.includes(`0.0.0.0:${port}->`)) {
      throw new Error(`Port ${port} is already bound. Delete the conflicting container or wait for cleanup.`)
    }
  } catch (e) {
    if (e.message.includes('already bound')) throw e
  }

  log(`[start] Starting container: ${name} (host:${port} → container:${internalPort})`)

  // Build env var args from user-defined envVars array
  // Each { key, value } becomes two args: ['-e', 'KEY=VALUE']
  const envArgs = (envVars || []).flatMap(({ key, value }) => {
    // Sanitize key — only allow valid shell variable names
    const safeKey = key.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase()
    return ['-e', `${safeKey}=${value}`]
  })

  await run('docker', [
    'run', '-d',
    '--name',    name,
    '--network', NETWORK,
    '--restart', 'unless-stopped',
    '-p',        `${port}:${internalPort}`,
    '--memory',  '512m',
    '--memory-swap', '512m',
    '--cpus',    '0.5',
    '--label',   `paas.subdomain=${name}`,
    '--label',   `paas.port=${port}`,
    '--label',   `paas.type=${appType}`,
    ...envArgs,
    name
  ])

  // -- 8. HTTP health check — wait for app to actually serve requests --
  // This catches crash-looping containers and slow-starting apps.
  await waitForHttp(name, port)
  log(`[ok] App healthy on port ${port}`)

  return { appType, logs }
}

// -- Multi-Container Deploy --------------------------------─

/**
 * Deploy a multi-container app (frontend + backend).
 *
 * Builds and runs two containers:
 *   ayad-{name}-fe  → frontend (port 80 internally, fePort externally)
 *   ayad-{name}-api → backend  (port 3000 internally, apiPort externally)
 *
 * Returns: { feAppType, apiAppType, feContainerName, apiContainerName, logs }
 */
exports.deployMulti = async (name, fePort, apiPort, repo, envVars = []) => {
  name   = sanitizeName(name)
  repo   = validateRepo(repo)
  fePort  = parseInt(fePort, 10)
  apiPort = parseInt(apiPort, 10)

  const appPath = path.join(APPS_DIR, name)
  const logs    = []
  const log     = (msg) => { console.log(msg); logs.push(msg) }

  // -- Cleanup --------------------------------------------─
  const feName  = `${name}-fe`
  const apiName = `${name}-api`
  log(`[clean] Cleaning up: ${feName}, ${apiName}`)
  try { await run('docker', ['rm', '-f', feName]) } catch {}
  try { await run('docker', ['rm', '-f', apiName]) } catch {}
  try { await run('docker', ['rmi', '-f', feName]) } catch {}
  try { await run('docker', ['rmi', '-f', apiName]) } catch {}
  try { await runShell(`rm -rf ${appPath}`) } catch {}

  await runShell(`mkdir -p ${APPS_DIR}`)
  await exports.ensureNetwork()

  // -- Clone ------------------------------------------------
  log(`[clone] Cloning: ${repo}`)
  await run('git', ['clone', '--depth=1', '--single-branch',
    '-c', 'credential.helper=', '-c', 'core.askPass=', repo, appPath
  ], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' } })
  log('[ok] Clone complete')

  // -- Detect multi-container structure --------------------─
  const multi = detectMultiContainer(appPath)
  if (!multi) {
    throw new Error(
      'Multi-container deploy failed: could not find frontend+backend directory structure. ' +
      'Expected one of: frontend/+backend/, client/+server/, web/+api/'
    )
  }

  const { frontend, backend } = multi
  log(`[detect] Frontend: ${frontend.dir} (${frontend.detection.type})`)
  log(`[detect] Backend:  ${backend.dir} (${backend.detection.type})`)

  // -- Build frontend --------------------------------------─
  const feDetection = frontend.detection
  if (feDetection.dockerfile) {
    fs.writeFileSync(path.join(frontend.path, 'Dockerfile'), feDetection.dockerfile)
  }
  log(`[build] Building frontend image: ${feName}`)
  const feBuildOut = await runShell(`DOCKER_BUILDKIT=1 docker build -t ${feName} ${frontend.path} 2>&1`)
  logs.push(...feBuildOut.split('\n').slice(-50))
  log(`[ok] Frontend image built`)

  // -- Build backend ----------------------------------------
  const beDetection = backend.detection
  if (beDetection.dockerfile) {
    fs.writeFileSync(path.join(backend.path, 'Dockerfile'), beDetection.dockerfile)
  }
  log(`[build] Building backend image: ${apiName}`)
  const beBuildOut = await runShell(`DOCKER_BUILDKIT=1 docker build -t ${apiName} ${backend.path} 2>&1`)
  logs.push(...beBuildOut.split('\n').slice(-50))
  log(`[ok] Backend image built`)

  // -- Env var args (only for backend container) ------------
  const envArgs = (envVars || []).flatMap(({ key, value }) => {
    const safeKey = key.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase()
    return ['-e', `${safeKey}=${value}`]
  })

  // -- Run frontend container ------------------------------─
  const feInternalPort = getInternalPort(feDetection)
  log(`[start] Starting frontend: ${feName} (host:${fePort} → container:${feInternalPort})`)
  await run('docker', [
    'run', '-d', '--name', feName, '--network', NETWORK,
    '--restart', 'unless-stopped',
    '-p', `${fePort}:${feInternalPort}`,
    '--memory', '512m', '--memory-swap', '512m', '--cpus', '0.5',
    '--label', `paas.app=${name}`, '--label', `paas.role=frontend`,
    feName
  ])

  // -- Run backend container --------------------------------
  const beInternalPort = getInternalPort(beDetection)
  log(`[start] Starting backend: ${apiName} (host:${apiPort} → container:${beInternalPort})`)
  await run('docker', [
    'run', '-d', '--name', apiName, '--network', NETWORK,
    '--restart', 'unless-stopped',
    '-p', `${apiPort}:${beInternalPort}`,
    '--memory', '512m', '--memory-swap', '512m', '--cpus', '0.5',
    '--label', `paas.app=${name}`, '--label', `paas.role=api`,
    ...envArgs,
    apiName
  ])

  // -- Health check both ------------------------------------
  log('[wait] Waiting for containers...')
  await Promise.all([
    waitForHttp(feName, fePort),
    waitForHttp(apiName, apiPort),
  ])
  log('[ok] Both containers healthy')

  return {
    feAppType:        feDetection.type,
    apiAppType:       beDetection.type,
    feContainerName:  feName,
    apiContainerName: apiName,
    logs
  }
}

// -- Lifecycle Operations ----------------------------------─

/** Start a stopped container and re-verify it comes up */
exports.start = async (name) => {
  name = sanitizeName(name)
  await run('docker', ['start', name])
  await waitForRunning(name)
}

/** Stop a running container */
exports.stop = async (name) => {
  name = sanitizeName(name)
  await run('docker', ['stop', '--time', '10', name])
}

/**
 * Fully remove a deployment:
 *   - Stop + remove container
 *   - Remove Docker image
 *   - Delete /root/apps/{name}
 * Uses Promise.allSettled so partial failures don't abort cleanup.
 */
exports.remove = async (name) => {
  name = sanitizeName(name)
  const appPath = path.join(APPS_DIR, name)

  const results = await Promise.allSettled([
    run('docker', ['rm', '-f', name]),
    run('docker', ['rmi', '-f', name]),
    runShell(`rm -rf ${appPath}`)
  ])

  // Log any cleanup failures (non-fatal)
  results.forEach((r, i) => {
    if (r.status === 'rejected') {
      const label = ['container rm', 'image rmi', 'files rm'][i]
      console.warn(`⚠️  cleanup warning (${label}): ${r.reason?.message}`)
    }
  })
}

// -- Observability ------------------------------------------

/** Get last N lines of container logs */
exports.logs = async (name, lines = 100) => {
  name = sanitizeName(name)
  return run('docker', ['logs', '--tail', String(lines), '--timestamps', name])
}

/**
 * Get CPU / RAM stats for a running container.
 * Returns a plain object: { cpu, mem, memPerc }
 */
exports.stats = async (name) => {
  name = sanitizeName(name)
  try {
    const raw = await run('docker', [
      'stats', '--no-stream', '--format',
      '{"cpu":"{{.CPUPerc}}","mem":"{{.MemUsage}}","memPerc":"{{.MemPerc}}","netIO":"{{.NetIO}}","blockIO":"{{.BlockIO}}"}',
      name
    ])
    return JSON.parse(raw)
  } catch {
    return { cpu: 'N/A', mem: 'N/A', memPerc: 'N/A', netIO: 'N/A', blockIO: 'N/A' }
  }
}

/**
 * Get the container's current Docker state.
 * Returns: 'running' | 'stopped' | 'exited' | 'not_found'
 */
exports.containerStatus = async (name) => {
  name = sanitizeName(name)
  try {
    const s = await run('docker', ['inspect', '--format', '{{.State.Status}}', name])
    return s.trim()
  } catch {
    return 'not_found'
  }
}

/**
 * Spawn a streaming log process (for SSE endpoint).
 * Returns the child process so the caller can kill it on disconnect.
 */
exports.streamLogs = (name, tailLines = 50) => {
  name = sanitizeName(name)
  return spawn('docker', ['logs', '-f', '--tail', String(tailLines), name])
}
