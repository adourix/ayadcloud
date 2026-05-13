/**
 * repo-scanner.service.js  v3
 *
 * Production-grade pre-clone repository detection engine.
 *
 * Design:
 *   - All network checks run in parallel (Promise.all everywhere)
 *   - HEAD requests only for existence, GET only for type disambiguation
 *   - 32KB cap on file fetches to handle huge package.json files
 *   - Two-pass: root scan + pair scan simultaneously
 *   - Confidence reflects actual signal quality, never faked
 *
 * Supported hosts:   GitHub, GitLab, Bitbucket
 * Supported stacks:  Node/React/Vue/Svelte/Next/Nuxt/Remix/Gatsby,
 *                    Python/FastAPI/Flask/Django, Go, Rust, Static HTML
 *
 * Output schema:
 * {
 *   mode:        'single' | 'multi',
 *   confidence:  'high' | 'medium' | 'low' | 'unknown',
 *   appType:     string,              // single-container only
 *   frontend?:   { path, type },      // multi only
 *   backend?:    { path, type },      // multi only
 *   envVars:     [{ key, example }],
 *   notes:       string[],
 *   override:    boolean
 * }
 */

'use strict'

const https = require('https')
const http  = require('http')

// ── Signal tables ──────────────────────────────────────────────────────────

const MULTI_PAIRS = [
  { fe: 'frontend',  be: 'backend'  },
  { fe: 'frontend',  be: 'api'      },
  { fe: 'client',    be: 'server'   },
  { fe: 'client',    be: 'api'      },
  { fe: 'web',       be: 'api'      },
  { fe: 'web',       be: 'backend'  },
  { fe: 'apps/web',  be: 'apps/api' },
  { fe: 'packages/web', be: 'packages/api' },
  { fe: 'packages/frontend', be: 'packages/backend' },
  { fe: 'packages/frontend', be: 'packages/api'     },
]

const DEPLOYABLE_FILES = [
  'package.json',
  'Dockerfile',
  'requirements.txt',
  'pyproject.toml',
  'go.mod',
  'Cargo.toml',
  'index.html',      // static sites
  'composer.json',   // PHP
]

// Fullstack frameworks that ARE single-container — must not trigger multi
const FULLSTACK_SINGLE_DEPS = [
  'next', 'nuxt', 'nuxt3', '@nuxt/core',
  'gatsby', '@gatsby/core',
  'remix', '@remix-run/node', '@remix-run/react',
  '@redwoodjs/core', 'blitz',
  'astro',
]

const FE_DEPS = [
  'react', 'react-dom', 'react-scripts',
  'vue', '@vue/cli-service',
  'svelte', '@sveltejs/kit',
  'angular', '@angular/core',
  'preact', 'solid-js', 'qwik',
  'vite', '@vitejs/plugin-react', '@vitejs/plugin-vue', '@vitejs/plugin-svelte',
  'parcel', 'webpack', 'rollup',
  'lit', '@lit/reactive-element',
]

const BE_NODE_DEPS = [
  'express', 'fastify', 'koa', 'hapi', '@hapi/hapi',
  'restify', 'polka', 'micro',
  'nest', '@nestjs/core',
  'feathers', '@feathersjs/feathers',
  'sails', 'loopback', '@loopback/core',
  'moleculer', 'adonis', '@adonisjs/core',
]

const PY_BE_DEPS = [
  'fastapi', 'flask', 'django', 'tornado',
  'falcon', 'starlette', 'aiohttp',
  'bottle', 'sanic', 'litestar',
]

const TIMEOUT_MS = 4000

// ── HTTP primitives ─────────────────────────────────────────────────────────

function headCheck(url) {
  return new Promise(resolve => {
    const client = url.startsWith('https') ? https : http
    const req = client.request(url, {
      method: 'HEAD', timeout: TIMEOUT_MS,
      headers: { 'User-Agent': 'AyadCloud-Scanner/3.0' }
    }, res => resolve(res.statusCode === 200))
    req.on('error',   () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
    req.end()
  })
}

function fetchText(url) {
  return new Promise(resolve => {
    const client = url.startsWith('https') ? https : http
    const req = client.get(url, {
      timeout: TIMEOUT_MS,
      headers: { 'User-Agent': 'AyadCloud-Scanner/3.0' }
    }, res => {
      if (res.statusCode !== 200) { res.destroy(); resolve(null); return }
      let body = ''
      res.on('data', chunk => {
        body += chunk
        if (body.length > 32768) { res.destroy(); resolve(body) }
      })
      res.on('end', () => resolve(body || null))
    })
    req.on('error',   () => resolve(null))
    req.on('timeout', () => { req.destroy(); resolve(null) })
  })
}

// ── Raw URL builder ─────────────────────────────────────────────────────────

function buildRawUrlFn(repoUrl) {
  const clean = repoUrl.replace(/\.git$/, '').replace(/\/$/, '')
  const gh = clean.match(/github\.com\/([^/]+\/[^/]+)/)
  if (gh) return path => `https://raw.githubusercontent.com/${gh[1]}/HEAD/${path}`
  const gl = clean.match(/gitlab\.com\/(.+)/)
  if (gl) return path => `${clean}/-/raw/HEAD/${path}`
  const bb = clean.match(/bitbucket\.org\/([^/]+\/[^/]+)/)
  if (bb) return path => `https://bitbucket.org/${bb[1]}/raw/HEAD/${path}`
  return null
}

// ── Parsers ─────────────────────────────────────────────────────────────────

function parsePkg(content) {
  if (!content) return null
  try {
    const p    = JSON.parse(content)
    const deps = { ...(p.dependencies||{}), ...(p.devDependencies||{}), ...(p.peerDependencies||{}) }
    return {
      name:      p.name    || '',
      scripts:   p.scripts || {},
      main:      p.main,
      deps,
      hasDep:    d  => Boolean(deps[d]),
      hasAnyDep: ds => ds.some(d => Boolean(deps[d])),
      hasScript: s  => Boolean(p.scripts?.[s]),
    }
  } catch { return null }
}

function classifyPkg(pkg) {
  if (!pkg) return { type: 'unknown', role: 'unknown', confidence: 'low' }

  // 1. Fullstack single (must check before FE/BE to avoid false multi)
  if (pkg.hasAnyDep(FULLSTACK_SINGLE_DEPS)) {
    const t = pkg.hasDep('next')    ? 'nextjs'
            : pkg.hasDep('nuxt') || pkg.hasDep('@nuxt/core') ? 'nuxt'
            : pkg.hasDep('gatsby')  ? 'gatsby'
            : pkg.hasDep('remix') || pkg.hasDep('@remix-run/node') ? 'remix'
            : pkg.hasDep('astro')   ? 'astro'
            : 'fullstack'
    return { type: t, role: 'fullstack', confidence: 'high' }
  }

  const isFE = pkg.hasAnyDep(FE_DEPS)
  const isBE = pkg.hasAnyDep(BE_NODE_DEPS)

  // 2. Pure frontend
  if (isFE && !isBE) {
    const t = (pkg.hasDep('vite') || pkg.hasDep('@vitejs/plugin-react') || pkg.hasDep('@vitejs/plugin-vue'))
            ? 'vite'
            : pkg.hasDep('react') || pkg.hasDep('react-scripts') || pkg.hasDep('react-dom')
            ? 'react'
            : pkg.hasDep('vue')     ? 'vue'
            : pkg.hasDep('svelte')  ? 'svelte'
            : pkg.hasDep('@angular/core') ? 'angular'
            : 'frontend'
    return { type: t, role: 'frontend', confidence: 'high' }
  }

  // 3. Pure backend
  if (isBE && !isFE) {
    const t = pkg.hasDep('express')       ? 'express'
            : pkg.hasDep('fastify')       ? 'fastify'
            : pkg.hasDep('koa')           ? 'koa'
            : pkg.hasDep('@nestjs/core')  ? 'nestjs'
            : pkg.hasDep('@hapi/hapi')    ? 'hapi'
            : 'node'
    return { type: t, role: 'backend', confidence: 'high' }
  }

 if (isFE && isBE) {
  // لو فيه build script → ده React frontend
  if (pkg.hasScript('build')) {
    return { type: 'react', role: 'frontend', confidence: 'high' }
  }

  return { type: 'node', role: 'fullstack', confidence: 'medium' }
}

  // 5. Generic Node
  if (pkg.hasScript('start') || pkg.hasScript('dev') || pkg.hasScript('serve')) {
    return { type: 'node', role: 'backend', confidence: 'medium' }
  }

  return { type: 'unknown', role: 'unknown', confidence: 'low' }
}

function classifyPython(content) {
  if (!content) return { type: 'python', role: 'backend', confidence: 'medium' }
  const lc   = content.toLowerCase()
  const type = PY_BE_DEPS.find(d => lc.includes(d)) || 'python'
  return { type, role: 'backend', confidence: type !== 'python' ? 'high' : 'medium' }
}

// ── Service validator ───────────────────────────────────────────────────────

async function validateService(rawUrl, dirPath) {
  const prefix = dirPath ? `${dirPath}/` : ''

  // Existence checks in parallel
  const checks = await Promise.all(
    DEPLOYABLE_FILES.map(f =>
      headCheck(rawUrl(`${prefix}${f}`)).then(ok => ({ file: f, ok }))
    )
  )

  const found        = checks.filter(c => c.ok).map(c => c.file)
  const hasDockerfile  = found.includes('Dockerfile')
  const hasPkg         = found.includes('package.json')
  const hasPyReqs      = found.includes('requirements.txt') || found.includes('pyproject.toml')
  const hasGo          = found.includes('go.mod')
  const hasRust        = found.includes('Cargo.toml')
  const hasStaticHtml  = found.includes('index.html')

  if (found.length === 0) return null

  // Type classification
  let cls = { type: 'unknown', role: 'unknown', confidence: 'low' }

  if (hasPkg) {
    const content = await fetchText(rawUrl(`${prefix}package.json`))
    cls = classifyPkg(parsePkg(content))
  } else if (hasPyReqs) {
    const f       = found.includes('requirements.txt') ? 'requirements.txt' : 'pyproject.toml'
    const content = await fetchText(rawUrl(`${prefix}${f}`))
    cls = classifyPython(content)
  } else if (hasGo) {
    cls = { type: 'go', role: 'backend', confidence: 'high' }
  } else if (hasRust) {
    cls = { type: 'rust', role: 'backend', confidence: 'high' }
  } else if (hasDockerfile) {
    // Dockerfile only — can't know type without cloning, but it's valid
    cls = { type: 'dockerfile', role: 'unknown', confidence: 'low' }
  } else if (hasStaticHtml) {
    cls = { type: 'static', role: 'frontend', confidence: 'high' }
  }

  return {
    valid:        true,
    path:         dirPath || '.',
    type:         cls.type,
    role:         cls.role,
    confidence:   cls.confidence,
    hasDockerfile,
    foundFiles:   found,
  }
}

// ── .env.example parser ─────────────────────────────────────────────────────

async function parseEnvExample(rawUrl, basePath) {
  const prefix  = basePath ? `${basePath}/` : ''
  const content = await fetchText(rawUrl(`${prefix}.env.example`))
  if (!content) return []
  const vars = []
  for (const line of content.split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const eq  = t.indexOf('=')
    if (eq === -1) continue
    const key = t.slice(0, eq).trim()
    const ex  = t.slice(eq + 1).trim()
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) vars.push({ key, example: ex })
  }
  return vars
}

// ── Pair scoring ────────────────────────────────────────────────────────────

function scorePair(feResult, beResult) {
  // Reject if either side is fullstack-single (e.g. Next.js in frontend/)
  const FULLSTACK_TYPES = ['nextjs','nuxt','gatsby','remix','astro','fullstack']
  if (FULLSTACK_TYPES.includes(feResult.type)) return -1
  if (FULLSTACK_TYPES.includes(beResult.type)) return -1

  let score = 0

  // Role correctness
  if (feResult.role === 'frontend') score += 10
  if (beResult.role === 'backend')  score += 10

  // Partial role credit
  if (feResult.role === 'unknown' && !FULLSTACK_TYPES.includes(feResult.type)) score += 2
  if (beResult.role === 'unknown' && !FULLSTACK_TYPES.includes(beResult.type)) score += 2

  // Confidence bonus
  const confScore = c => c === 'high' ? 3 : c === 'medium' ? 1 : 0
  score += confScore(feResult.confidence)
  score += confScore(beResult.confidence)

  // Type specificity bonus
  if (!['unknown','dockerfile'].includes(feResult.type)) score += 2
  if (!['unknown','dockerfile'].includes(beResult.type)) score += 2

  return score
}

function pairConfidence(feResult, beResult, score) {
  if (score < 0) return null   // invalid pair
  const rolesMatch = feResult.role === 'frontend' && beResult.role === 'backend'
  if (rolesMatch && feResult.confidence === 'high' && beResult.confidence === 'high') return 'high'
  if (rolesMatch && (feResult.confidence !== 'low' || beResult.confidence !== 'low')) return 'medium'
  if (score >= 15) return 'medium'
  return 'low'
}

// ── Main entry point ────────────────────────────────────────────────────────

async function scanRepo(repoUrl, overrideMode = 'auto') {
  const notes  = []
  const rawUrl = buildRawUrlFn(repoUrl)

  if (!rawUrl) {
    const fallbackMode = overrideMode !== 'auto' ? overrideMode : 'single'
    return {
      mode:       fallbackMode,
      confidence: 'unknown',
      appType:    'unknown',
      envVars:    [],
      notes:      ['Cannot access repo — private or unsupported host. Type auto-detected after clone.'],
      override:   overrideMode !== 'auto',
    }
  }

  // ── Run all checks in parallel ────────────────────────────
  const [rootResult, pairResults, rootEnvVars] = await Promise.all([
    validateService(rawUrl, ''),
    Promise.all(MULTI_PAIRS.map(async ({ fe, be }) => {
      const [feR, beR] = await Promise.all([
        validateService(rawUrl, fe),
        validateService(rawUrl, be),
      ])
      return { fe, be, feR, beR }
    })),
    parseEnvExample(rawUrl, ''),
  ])

  // ── Force single override ─────────────────────────────────
  if (overrideMode === 'single') {
    notes.push('Mode forced to single-container by user.')
    return {
      mode:       'single',
      confidence: rootResult?.confidence || 'low',
      appType:    rootResult?.type || 'unknown',
      envVars:    rootEnvVars,
      notes,
      override:   true,
    }
  }

  // ── Score all valid pairs ─────────────────────────────────
  const scoredPairs = pairResults
    .filter(p => p.feR?.valid && p.beR?.valid)
    .map(p => {
      const score = scorePair(p.feR, p.beR)
      const conf  = pairConfidence(p.feR, p.beR, score)
      return { ...p, score, conf }
    })
    .filter(p => p.score >= 0 && p.conf !== null)
    .sort((a, b) => b.score - a.score)

  const best = scoredPairs[0]

  // ── Multi-container decision ──────────────────────────────
  const goMulti = best && (
    overrideMode === 'multi' ||
    best.conf === 'high'     ||
    best.conf === 'medium'
  )

  if (goMulti) {
    if (best.conf === 'low') {
      notes.push(`Low confidence: roles unclear (fe:${best.feR.role}, be:${best.beR.role}). Override to "single" if incorrect.`)
    }

    // Fetch .env.example from service dirs too
    const [feEnv, beEnv] = await Promise.all([
      parseEnvExample(rawUrl, best.fe),
      parseEnvExample(rawUrl, best.be),
    ])
    const envVars = [...rootEnvVars, ...feEnv, ...beEnv]
      .filter((v, i, a) => a.findIndex(x => x.key === v.key) === i)

    return {
      mode:       'multi',
      confidence: best.conf,
      frontend:   { path: best.fe, type: best.feR.type },
      backend:    { path: best.be, type: best.beR.type },
      envVars,
      notes,
      override:   overrideMode === 'multi',
    }
  }

  // ── Force multi with no confirmed structure ───────────────
  if (overrideMode === 'multi') {
    notes.push('Multi forced but no frontend+backend structure confirmed. Will attempt detection after clone.')
    return {
      mode:       'multi',
      confidence: 'low',
      envVars:    rootEnvVars,
      notes,
      override:   true,
    }
  }

  // ── Single-container ──────────────────────────────────────
  const appType    = rootResult?.type      || 'unknown'
  const confidence = rootResult?.confidence || 'unknown'

  // Special warnings
  if (appType === 'nextjs') {
    notes.push('Next.js detected — deploying as single container (SSR requires a Node server).')
  }

  if (confidence === 'low') {
    notes.push(`Low confidence: inferred "${appType}". Use override if incorrect.`)
  }

  if (confidence === 'unknown') {
    notes.push('Could not determine app type — will auto-detect after clone.')
  }

  // Warn if there were valid pairs but we chose single
  if (scoredPairs.length > 0 && scoredPairs[0].conf === 'low') {
    notes.push(`Possible multi-container structure in "${scoredPairs[0].fe}/" + "${scoredPairs[0].be}/" — roles unclear. Set override to "multi" if this is a fullstack repo.`)
  }

  return {
    mode:       'single',
    confidence,
    appType,
    envVars:    rootEnvVars,
    notes,
    override:   false,
  }
}

module.exports = { scanRepo }
