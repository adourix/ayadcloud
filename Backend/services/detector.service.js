

/**
 * detector.service.js  v4  — Bulletproof Detection Engine
 *
 * Rules:
 *   1. EVERY detected type has a Dockerfile — no silent nulls
 *   2. User's own Dockerfile is IGNORED — we always generate ours
 *      (prevents "wrong Dockerfile" bugs when repos have broken Dockerfiles)
 *   3. React/Vite/Next never fall through to express/node
 *   4. Laravel only if artisan + composer.json BOTH exist
 *   5. Detection is ground-truth: runs after clone, reads actual files
 *
 * Detection priority (high → low):
 *   nextjs → vite → react → laravel → express → node → fastapi → flask → python → static → unknown
 *
 * Note: 'dockerfile' type removed intentionally — we always generate our own.
 */

'use strict'

const fs   = require('fs')
const path = require('path')

// ── File system helpers ────────────────────────────────────────────────────

function readJson(filePath) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')) } catch { return null }
}

function readText(filePath) {
  try { return fs.readFileSync(filePath, 'utf8') } catch { return '' }
}

function exists(p) { return fs.existsSync(p) }

function isFile(p) {
  try { return fs.statSync(p).isFile() } catch { return false }
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory() } catch { return false }
}

// ── Signal tables ──────────────────────────────────────────────────────────

const FULLSTACK_SINGLE_DEPS = [
  'next', 'nuxt', 'nuxt3', '@nuxt/core',
  'gatsby', 'remix', '@remix-run/node', '@remix-run/react',
  'astro', 'blitz', '@redwoodjs/core',
]

const FE_DEPS = [
  'react', 'react-dom', 'react-scripts',
  'vue', '@vue/cli-service',
  'svelte', '@sveltejs/kit',
  '@angular/core',
  'preact', 'solid-js', 'qwik', 'lit',
]

const VITE_DEPS = [
  'vite', '@vitejs/plugin-react', '@vitejs/plugin-vue',
  '@vitejs/plugin-svelte', '@sveltejs/vite-plugin-svelte',
]

const BE_NODE_DEPS = [
  'express', 'fastify', 'koa', '@hapi/hapi',
  'restify', 'polka', 'micro',
  '@nestjs/core', '@feathersjs/feathers',
  'moleculer', '@adonisjs/core',
]

const PY_FASTAPI = ['fastapi', 'uvicorn', 'starlette', 'litestar']
const PY_FLASK   = ['flask', 'gunicorn', 'quart']
const PY_DJANGO  = ['django']

// ── Python dependency validation ──────────────────────────────────────────

/**
 * Parse requirements.txt and pyproject.toml to extract dependency names.
 * Used to validate that critical dependencies are present before building.
 */
function parsePythonDeps(reqs, pyproject) {
  const deps = new Set()

  // Parse requirements.txt — skip comments, version specs, extras
  for (const line of reqs.split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#') || t.startsWith('-')) continue
    const name = t.split(/[>=<!\[;]/)[0].trim().toLowerCase().replace(/-/g, '_')
    if (name) deps.add(name)
  }

  // Parse pyproject.toml [tool.poetry.dependencies] or [project] dependencies
  const pyDepsMatch = pyproject.match(/dependencies\s*=\s*\[([^\]]+)\]/s)
  if (pyDepsMatch) {
    for (const dep of pyDepsMatch[1].split(',')) {
      const name = dep.trim().replace(/['"]/g,'').split(/[>=<!\[;]/)[0].trim().toLowerCase().replace(/-/g,'_')
      if (name && !name.includes('python')) deps.add(name)
    }
  }

  return deps
}

/**
 * Validate Python app has required dependencies installed.
 * Returns array of warnings (not fatal — pip may resolve them).
 */
function validatePythonDeps(ctx, requiredDeps) {
  const deps = parsePythonDeps(
    readText(ctx.rel('requirements.txt')),
    readText(ctx.rel('pyproject.toml'))
  )
  const warnings = []
  for (const dep of requiredDeps) {
    const normalized = dep.toLowerCase().replace(/-/g, '_')
    if (!deps.has(normalized)) {
      warnings.push(`⚠️  "${dep}" not found in requirements.txt — may fail at runtime`)
    }
  }
  return warnings
}

// ── Build context ──────────────────────────────────────────────────────────

function buildContext(appPath) {
  const rel = (f) => path.join(appPath, f)

  const pkg  = readJson(rel('package.json'))
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}), ...(pkg?.peerDependencies || {}) }
  const scripts = pkg?.scripts || {}

  const pyReqs    = readText(rel('requirements.txt'))
  const pyProject = readText(rel('pyproject.toml'))
  const pyDeps    = (pyReqs + '\n' + pyProject).toLowerCase()

  const composerJson = readJson(rel('composer.json'))

  return {
    appPath,
    rel,

    // Presence flags
    hasPackageJson:  isFile(rel('package.json')),
    hasRequirements: isFile(rel('requirements.txt')) || isFile(rel('pyproject.toml')),
    hasIndexHtml:    isFile(rel('index.html')),
    hasDistDir:      isDir(rel('dist')),
    hasBuildDir:     isDir(rel('build')),
    hasNextConfig:   ['next.config.js', 'next.config.mjs', 'next.config.ts'].some(f => isFile(rel(f))),
    hasViteConfig:   ['vite.config.js', 'vite.config.ts', 'vite.config.mjs'].some(f => isFile(rel(f))),
    hasProcfile:     isFile(rel('Procfile')),
    hasGoMod:        isFile(rel('go.mod')),
    hasCargoToml:    isFile(rel('Cargo.toml')),

    // Laravel-specific — BOTH must exist for Laravel detection
    hasArtisan:      isFile(rel('artisan')),
    hasComposerJson: isFile(rel('composer.json')),
    composerJson,

    // Package manager — determines install command
    packageManager: isFile(rel('pnpm-lock.yaml')) ? 'pnpm'
                  : isFile(rel('yarn.lock'))       ? 'yarn'
                  : 'npm',

    // Parsed data
    pkg, deps, scripts,
    pyDeps,

    hasDep:    (d)  => Boolean(deps[d]),
    hasAnyDep: (ds) => ds.some(d => Boolean(deps[d])),
    hasScript: (s)  => Boolean(scripts[s]),

    // Monorepo
    isMonorepo: Boolean(
      pkg?.workspaces ||
      isFile(rel('lerna.json')) ||
      isFile(rel('pnpm-workspace.yaml')) ||
      isFile(rel('nx.json'))
    ),

    // Procfile start command
    procfileStart: (() => {
      const pf = readText(rel('Procfile'))
      const m  = pf.match(/^web:\s*(.+)$/m)
      return m ? m[1].trim() : null
    })(),
  }
}

// ── Install command helper ─────────────────────────────────────────────────

function installCmd(pm, omitDev = false) {
  const devFlag = omitDev
    ? (pm === 'npm' ? ' --omit=dev' : ' --prod')
    : ''
  switch (pm) {
    case 'pnpm':
      return `npm install -g pnpm && (pnpm install --frozen-lockfile${devFlag} || pnpm install${devFlag})`
    case 'yarn':
      return `npm install -g yarn && (yarn install --frozen-lockfile${devFlag} || yarn install${devFlag})`
    default:
      return `[ -f package-lock.json ] && npm ci --prefer-offline${devFlag} || npm install --legacy-peer-deps${devFlag}`
  }
}

// ── Entry point resolver ───────────────────────────────────────────────────

function resolveNodeStart(ctx) {
  if (ctx.scripts.start)   return ctx.scripts.start
  if (ctx.procfileStart)   return ctx.procfileStart

  const candidates = [
    'src/index.js', 'src/server.js', 'src/app.js', 'src/main.js',
    'server.js', 'app.js', 'index.js', 'main.js',
    'dist/index.js', 'dist/server.js',
    'bin/www', 'bin/server.js',
  ]
  for (const f of candidates) {
    if (isFile(ctx.rel(f))) return `node ${f}`
  }

  if (ctx.pkg?.main && isFile(ctx.rel(ctx.pkg.main))) {
    return `node ${ctx.pkg.main}`
  }

  return 'node src/index.js'
}

// ── Dockerfile templates ───────────────────────────────────────────────────

/**
 * Each generator receives ctx and returns a Dockerfile string.
 * EVERY type MUST have an entry here — no nulls allowed.

 */

const DOCKERFILES = {

  // ── Next.js ─────────────────────────────────────────────────────────────
  nextjs: (ctx) => {
    const pm  = ctx.packageManager
    const ins = installCmd(pm)
    return `\
FROM node:22.12-alpine AS deps
WORKDIR /app
COPY package*.json ./
${pm === 'pnpm' ? 'COPY pnpm-lock.yaml* ./' : pm === 'yarn' ? 'COPY yarn.lock* ./' : 'COPY package-lock.json* ./'}
RUN ${ins}

FROM node:22.12-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_OPTIONS=--max-old-space-size=1536
RUN npm run build

FROM node:22.12-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
COPY --from=builder /app/.next       ./.next
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/public ./public
EXPOSE 3000
CMD ["node_modules/.bin/next", "start", "-p", "3000"]
`},

  // ── Vite ────────────────────────────────────────────────────────────────
 vite: (ctx) => {
  const pm = ctx.packageManager
  const ins = installCmd(pm)
  

  const buildCmd =
    pm === 'pnpm'
      ? 'pnpm run build'
      : pm === 'yarn'
      ? 'yarn build'
      : 'npm run build'

  return `\
FROM node:22.12-alpine AS build

WORKDIR /app

COPY package*.json ./
COPY package-lock.json* yarn.lock* pnpm-lock.yaml* ./

RUN ${ins}

COPY . .

ENV CI=false
ENV NODE_OPTIONS=--max-old-space-size=1536

RUN ${buildCmd}

RUN test -d /app/dist || test -d /app/build || \
  (echo "No build output found" && exit 1)

FROM nginx:stable-alpine

RUN rm -f /etc/nginx/conf.d/default.conf

RUN echo 'server {' > /etc/nginx/conf.d/default.conf && \
    echo '  listen 80;' >> /etc/nginx/conf.d/default.conf && \
    echo '  server_name _;' >> /etc/nginx/conf.d/default.conf && \
    echo '  root /usr/share/nginx/html;' >> /etc/nginx/conf.d/default.conf && \
    echo '  index index.html;' >> /etc/nginx/conf.d/default.conf && \
    echo '  location / {' >> /etc/nginx/conf.d/default.conf && \
    echo '    try_files $uri $uri/ /index.html;' >> /etc/nginx/conf.d/default.conf && \
    echo '  }' >> /etc/nginx/conf.d/default.conf && \
    echo '}' >> /etc/nginx/conf.d/default.conf

COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
`
},
  // ── React (CRA) ─────────────────────────────────────────────────────────
  react: (ctx) => {
    const pm  = ctx.packageManager
    const ins = installCmd(pm)
    return `\
FROM node:22.12-alpine AS build
WORKDIR /app
COPY package*.json ./
COPY package-lock.json* yarn.lock* pnpm-lock.yaml* ./
RUN ${ins}
COPY . .
ENV CI=false
ENV DISABLE_ESLINT_PLUGIN=true
ENV SKIP_PREFLIGHT_CHECK=true
ENV NODE_OPTIONS=--max-old-space-size=1536
RUN npm run build
RUN test -d /app/build || (echo "BUILD FAILED: build/ not found. Ensure react-scripts build succeeds locally first." && exit 1)

FROM nginx:stable-alpine
RUN rm -f /etc/nginx/conf.d/default.conf
RUN echo 'server{' > /etc/nginx/conf.d/app.conf && \
    echo '  listen 80;' >> /etc/nginx/conf.d/app.conf && \
    echo '  root /usr/share/nginx/html;' >> /etc/nginx/conf.d/app.conf && \
    echo '  index index.html index.htm;' >> /etc/nginx/conf.d/app.conf && \
    echo '  gzip on;' >> /etc/nginx/conf.d/app.conf && \
    echo '  gzip_types text/plain text/css application/json application/javascript;' >> /etc/nginx/conf.d/app.conf && \
    echo '  location / { try_files $uri $uri/ /index.html =404; }' >> /etc/nginx/conf.d/app.conf && \
    echo '}' >> /etc/nginx/conf.d/app.conf
COPY --from=build /app/build /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
`},

  // ── Laravel ─────────────────────────────────────────────────────────────
  laravel: (_ctx) => `\
FROM php:8.2-fpm-alpine AS base
RUN apk add --no-cache nginx curl unzip git libzip-dev libpng-dev libjpeg-turbo-dev \\
    && docker-php-ext-install pdo pdo_mysql zip gd opcache
COPY --from=composer:2 /usr/bin/composer /usr/bin/composer

WORKDIR /var/www/html

COPY composer.json composer.lock* ./
RUN composer install --no-dev --no-interaction --optimize-autoloader --no-scripts

COPY . .
RUN composer run-script post-autoload-dump 2>/dev/null || true
RUN cp .env.example .env 2>/dev/null || true
RUN php artisan key:generate --force 2>/dev/null || true
RUN php artisan config:cache  2>/dev/null || true
RUN php artisan route:cache   2>/dev/null || true
RUN php artisan view:cache    2>/dev/null || true

RUN chown -R www-data:www-data /var/www/html/storage /var/www/html/bootstrap/cache

RUN printf '[www]\\nuser = www-data\\ngroup = www-data\\nlisten = 127.0.0.1:9000\\npm.max_children = 5\\n' > /usr/local/etc/php-fpm.d/www.conf

RUN printf 'server{listen 80;root /var/www/html/public;index index.php;location /{try_files \\$uri \\$uri/ /index.php?\\$query_string;}location ~\\.php\${fastcgi_pass 127.0.0.1:9000;fastcgi_index index.php;include fastcgi_params;fastcgi_param SCRIPT_FILENAME \\$document_root\\$fastcgi_script_name;}}' > /etc/nginx/http.d/default.conf

EXPOSE 80
CMD sh -c "php-fpm -D && nginx -g 'daemon off;'"
`,

  // ── Express ─────────────────────────────────────────────────────────────
  express: (ctx) => {
    const pm         = ctx.packageManager
    const ins        = installCmd(pm)
    const startScript = resolveNodeStart(ctx)
    return `\
FROM node:22.12-alpine
WORKDIR /app
COPY package*.json ./
RUN ${ins}
COPY . .
ENV PORT=3000
EXPOSE 3000
CMD ["sh", "-c", "${startScript.replace(/"/g, '\\"')}"]
`},

  // ── Node (generic) ──────────────────────────────────────────────────────
  node: (ctx) => {
    const pm          = ctx.packageManager
    const ins         = installCmd(pm)
    const startScript = resolveNodeStart(ctx)
    const hasBuild    = ctx.hasScript('build')
    return `\
FROM node:22.12-alpine
WORKDIR /app
COPY package*.json ./
RUN ${ins}
COPY . .
${hasBuild ? `ENV NODE_ENV=production\nRUN npm run build` : ''}
ENV PORT=3000
EXPOSE 3000
CMD ["sh", "-c", "${startScript.replace(/"/g, '\\"')}"]
`},

  // ── FastAPI ─────────────────────────────────────────────────────────────
  fastapi: (_ctx) => `\
FROM python:3.12-slim
WORKDIR /app
ENV PORT=8000
COPY requirements.txt* pyproject.toml* ./
RUN pip install --no-cache-dir -r requirements.txt 2>/dev/null || \\
    pip install --no-cache-dir fastapi "uvicorn[standard]"
COPY . .
EXPOSE 8000
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port \${PORT:-8000}"]
`,

  // ── Flask ────────────────────────────────────────────────────────────────
  flask: (ctx) => {
    // Auto-detect Flask entry point
    // Common patterns: app.py, wsgi.py, flasky.py, application.py, run.py
    // Gunicorn module:callable format: filename_without_ext:app_variable
    const appPath = ctx.appPath
    const candidates = ['app', 'wsgi', 'application', 'run', 'server', 'main']
    const pyFiles   = candidates.filter(n => {
      try { return require('fs').existsSync(require('path').join(appPath, n + '.py')) } catch { return false }
    })
    // Pick first found, fallback to 'app'
    const entryModule = pyFiles[0] || 'app'
    return `\
FROM python:3.12-slim
WORKDIR /app
ENV PORT=5000
ENV FLASK_ENV=production
COPY requirements.txt* pyproject.toml* ./
RUN pip install --no-cache-dir -r requirements.txt 2>/dev/null || \
    pip install --no-cache-dir flask gunicorn
COPY . .
EXPOSE 5000
# Try common entry points: detected=${entryModule}, then fallbacks
CMD ["sh", "-c", "gunicorn --bind 0.0.0.0:\${PORT:-5000} ${entryModule}:app 2>/dev/null || gunicorn --bind 0.0.0.0:\${PORT:-5000} ${entryModule}:application 2>/dev/null || python ${entryModule}.py"]
`},

  // ── Django ───────────────────────────────────────────────────────────────
  django: (_ctx) => `\
FROM python:3.12-slim
WORKDIR /app
ENV PORT=8000
COPY requirements.txt* pyproject.toml* ./
RUN pip install --no-cache-dir -r requirements.txt 2>/dev/null || \\
    pip install --no-cache-dir django gunicorn
COPY . .
RUN python manage.py collectstatic --noinput 2>/dev/null || true
EXPOSE 8000
CMD ["sh", "-c", "gunicorn --bind 0.0.0.0:\${PORT:-8000} config.wsgi:application 2>/dev/null || gunicorn --bind 0.0.0.0:\${PORT:-8000} app.wsgi:application 2>/dev/null || python manage.py runserver 0.0.0.0:\${PORT:-8000}"]
`,

  // ── Generic Python ───────────────────────────────────────────────────────
  python: (_ctx) => `\
FROM python:3.12-slim
WORKDIR /app
ENV PORT=8000
COPY requirements.txt* pyproject.toml* ./
RUN pip install --no-cache-dir -r requirements.txt 2>/dev/null || true
COPY . .
EXPOSE 8000
CMD ["python", "main.py"]
`,

  // ── Static HTML ──────────────────────────────────────────────────────────
  static: (_ctx) => `\
FROM nginx:stable-alpine
RUN rm -f /etc/nginx/conf.d/default.conf
RUN printf 'server{listen 80;root /usr/share/nginx/html;index index.html;location /{try_files \\$uri \\$uri/ /index.html;}}' > /etc/nginx/conf.d/app.conf
COPY . /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
`,

  // ── Unknown — fallback that always works ─────────────────────────────────
  // Should never reach this in practice if detection is correct
  unknown: (_ctx) => `\
FROM node:22.12-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --legacy-peer-deps 2>/dev/null || true
COPY . .
ENV PORT=3000
EXPOSE 3000
CMD ["sh", "-c", "npm start 2>/dev/null || node index.js 2>/dev/null || node src/index.js"]
`,
}

// ── Detectors ─────────────────────────────────────────────────────────────

const DETECTORS = [

  // ── Next.js ────────────────────────────────────────────────────────────
  {
    name: 'nextjs',
    detect(ctx) {
      if (!ctx.hasPackageJson) return null
      if (!ctx.hasDep('next') && !ctx.hasNextConfig) return null
      if (!ctx.hasScript('build')) return null
      return { type: 'nextjs', port: 3000, start: ctx.scripts.start || 'next start -p 3000' }
    },
  },

{
  name: 'astro',
  detect(ctx) {
    if (!ctx.hasPackageJson) return null

    if (!ctx.hasDep('astro')) return null

    return {
      type: 'vite',
      port: 80,
      start: null
    }
  },
},

  // ── Vite ────────────────────────────────────────────────────────────────
  {
    name: 'vite',
    detect(ctx) {
      if (!ctx.hasPackageJson) return null
      const isVite = ctx.hasAnyDep(VITE_DEPS) ||
                     ctx.hasViteConfig ||
                     (ctx.hasScript('build') && (ctx.scripts.build||'').includes('vite'))
      if (!isVite) return null
      if (ctx.hasDep('next') || ctx.hasNextConfig) return null
      return { type: 'vite', port: 80, start: null }
    },
  },

  // ── React (CRA) ─────────────────────────────────────────────────────────
  {
    name: 'react',
    detect(ctx) {
      if (!ctx.hasPackageJson) return null
      if (!ctx.hasDep('react') && !ctx.hasDep('react-dom')) return null
      // Vite-based React handled by vite detector
      if (ctx.hasAnyDep(VITE_DEPS) || ctx.hasViteConfig) return null
      // Next.js handled by nextjs detector
      if (ctx.hasDep('next') || ctx.hasNextConfig) return null
      // Must have a build script — React is ALWAYS built, never run raw
      // If no build script: NOT a deployable React app — let it fall to node/unknown
      if (!ctx.hasScript('build')) return null
      // Reject if express is the MAIN app (react just as a template dep, no build output)
      // Heuristic: if start script has 'express' or 'server' and NO react-scripts dep → express wins
      if (ctx.hasDep('express') && !ctx.hasDep('react-scripts') &&
          !ctx.hasAnyDep(['@craco/craco','react-app-rewired'])) {
        // Both react AND express — check if build produces frontend assets
        // If build script runs react-scripts → react, otherwise → express
        const buildScript = ctx.scripts.build || ''
        if (!buildScript.includes('react-scripts') && !buildScript.includes('react-app')) return null
      }
      return { type: 'react', port: 80, start: null }
    },
  },

  // ── Laravel ─────────────────────────────────────────────────────────────
  // STRICT: BOTH artisan AND composer.json must exist at root
  {
    name: 'laravel',
    detect(ctx) {
      if (!ctx.hasArtisan)      return null   // not Laravel without artisan
      if (!ctx.hasComposerJson) return null   // not valid without composer.json

      // Extra check: composer.json must require laravel/framework
      const req = ctx.composerJson?.require || {}
      if (!req['laravel/framework'] && !req['laravel/lumen-framework']) return null

      return { type: 'laravel', port: 80, start: null }
    },
  },

  // ── Express ─────────────────────────────────────────────────────────────
  {
    name: 'express',
    detect(ctx) {
      if (!ctx.hasPackageJson) return null
      if (!ctx.hasDep('express')) return null
      // React repos with express as utility dep are React apps, not Express APIs
      if ((ctx.hasDep('react') || ctx.hasDep('react-dom')) && ctx.hasScript('build')) return null
      // Vite/Next take priority
      if (ctx.hasAnyDep(VITE_DEPS) || ctx.hasViteConfig) return null
      if (ctx.hasDep('next') || ctx.hasNextConfig) return null
      const start = resolveNodeStart(ctx)
      return { type: 'express', port: 3000, start }
    },
  },

  // ── Node (generic JS backend) ────────────────────────────────────────────
  {
    name: 'node',
    detect(ctx) {
      if (!ctx.hasPackageJson) return null
      // All frontend frameworks handled above
      if (ctx.hasDep('react') || ctx.hasDep('react-dom')) {
        if (ctx.hasScript('build') && !ctx.hasDep('next')) return null
      }
      if (ctx.hasAnyDep(VITE_DEPS) || ctx.hasViteConfig) return null
      if (ctx.hasDep('next') || ctx.hasNextConfig) return null
      const start = resolveNodeStart(ctx)
      return { type: 'node', port: 3000, start }
    },
  },

  // ── FastAPI ─────────────────────────────────────────────────────────────
  {
    name: 'fastapi',
    detect(ctx) {
      if (!ctx.hasRequirements) return null
      if (!PY_FASTAPI.some(d => ctx.pyDeps.includes(d))) return null
      const notes = validatePythonDeps(ctx, ['fastapi', 'uvicorn'])
      return { type: 'fastapi', port: 8000, start: null, notes }
    },
  },

  // ── Flask ────────────────────────────────────────────────────────────────
  {
    name: 'flask',
    detect(ctx) {
      if (!ctx.hasRequirements) return null
      if (!PY_FLASK.some(d => ctx.pyDeps.includes(d))) return null
      // Ensure it's not Django (Django can also use gunicorn)
      if (PY_DJANGO.some(d => ctx.pyDeps.includes(d))) return null
      return { type: 'flask', port: 5000, start: null }
    },
  },

  // ── Django ───────────────────────────────────────────────────────────────
  {
    name: 'django',
    detect(ctx) {
      if (!ctx.hasRequirements) return null
      if (!PY_DJANGO.some(d => ctx.pyDeps.includes(d))) return null
      return { type: 'django', port: 8000, start: null }
    },
  },

  // ── Generic Python ───────────────────────────────────────────────────────
  {
    name: 'python',
    detect(ctx) {
      if (!ctx.hasRequirements) return null
      return { type: 'python', port: 8000, start: null }
    },
  },

  // ── Static HTML ──────────────────────────────────────────────────────────
  {
    name: 'static',
    detect(ctx) {
      if (ctx.hasIndexHtml || ctx.hasDistDir) {
        return { type: 'static', port: 80, start: null }
      }
      return null
    },
  },
]

// ── Monorepo sub-package resolver ──────────────────────────────────────────

function resolveMonorepo(ctx) {
  const candidates = [
    'packages/app', 'packages/web', 'packages/frontend', 'packages/api',
    'apps/web', 'apps/frontend', 'apps/api', 'apps/app',
    'frontend', 'web', 'client', 'server', 'api',
  ]
  for (const c of candidates) {
    const sub = path.join(ctx.appPath, c)
    if (isDir(sub) && exists(path.join(sub, 'package.json'))) return sub
  }
  return null
}

// ── Multi-container detector ───────────────────────────────────────────────

const MULTI_PAIRS = [
  { fe: 'frontend', be: 'backend' }, { fe: 'frontend', be: 'api' },
  { fe: 'client',   be: 'server'  }, { fe: 'client',   be: 'api' },
  { fe: 'web',      be: 'api'     }, { fe: 'web',       be: 'backend' },
  { fe: 'apps/web', be: 'apps/api'},
]

function detectMultiContainer(appPath) {
  for (const { fe, be } of MULTI_PAIRS) {
    const fePath = path.join(appPath, fe)
    const bePath = path.join(appPath, be)
    if (isDir(fePath) && isDir(bePath)) {
      const feDetection = detectProject(fePath)
      const beDetection = detectProject(bePath)
      console.log(`[detect] Multi-container: ${fe}(${feDetection.type}) + ${be}(${beDetection.type})`)
      return { isMultiContainer: true, frontend: { path: fePath, dir: fe, detection: feDetection }, backend: { path: bePath, dir: be, detection: beDetection } }
    }
  }
  return null
}

// ── Deployability validator ────────────────────────────────────────────────

function buildSuggestions(type, notes) {
  const fixes = [...notes]
  if (type === 'unknown') {
    fixes.push('❌ Could not detect project type.')
    fixes.push('   Add one of: package.json · requirements.txt · composer.json+artisan · index.html · Dockerfile')
  }
  return fixes
}

// ── Main entry ─────────────────────────────────────────────────────────────

/**
 * detectProject(appPath, overrides?)
 *
 * @returns {DetectionResult}
 *   {
 *     type, port, start, install, build,
 *     outputDir, dockerfile, resolvedPath,
 *     isMonorepo, notes, deployable
 *   }
 */
function detectProject(appPath, overrides = {}) {
  let ctx = buildContext(appPath)

  // Monorepo: try to find a deployable sub-package
  let resolvedPath = appPath
  if (ctx.isMonorepo) {
    const subPath = resolveMonorepo(ctx)
    if (subPath) {
      console.log(`[detect] Monorepo → sub-package: ${path.relative(appPath, subPath)}`)
      resolvedPath = subPath
      ctx = buildContext(subPath)
      ctx.isMonorepo    = true
      ctx.monorepoRoot  = appPath
    }
  }

  // Run detectors
  let result = null
  for (const detector of DETECTORS) {
    const match = detector.detect(ctx)
    if (match) {
      result = match
      console.log(`[detect] Type: ${match.type} (via "${detector.name}")`)
      break
    }
  }

  // Unknown fallback — always produces a result (never throws)
  if (!result) {
    result = { type: 'unknown', port: 3000, start: null }
    console.log(`[detect] Type: unknown — no detector matched`)
  }

  // Apply user overrides
  if (overrides.start) result.start = overrides.start
  if (overrides.port)  result.port  = parseInt(overrides.port)
  if (overrides.build) result.build = overrides.build

  // Generate Dockerfile — ALWAYS from our templates, never from repo
  // This prevents users' broken or incompatible Dockerfiles from causing deploy failures
  const gen        = DOCKERFILES[result.type] || DOCKERFILES.unknown
  const dockerfile = gen(ctx)

  if (!dockerfile) {
    // This should NEVER happen — every type has a template
    throw new Error(`INTERNAL: No Dockerfile template for type "${result.type}". This is a bug.`)
  }

  const notes = buildSuggestions(result.type, result.notes || [])

  return {
    type:         result.type,
    port:         result.port || 3000,
    start:        result.start || null,
    install:      result.install || null,
    build:        result.build || null,
    outputDir:    result.outputDir || null,
    dockerfile,
    resolvedPath,
    isMonorepo:   ctx.isMonorepo || false,
    notes,
    deployable:   result.type !== 'unknown',
  }
}

module.exports = { detectProject, detectMultiContainer, buildContext }
