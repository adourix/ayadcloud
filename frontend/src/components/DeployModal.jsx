/**
 * DeployModal.jsx — Full deploy flow with pre-clone detection
 *
 * Flow:
 *   1. User enters repo URL → auto-scan (debounced 800ms)
 *   2. Scan returns: mode, confidence, detected types, env vars, notes
 *   3. Confidence badge shown — LOW triggers override selector
 *   4. User can manually override: auto | single | multi
 *   5. Override re-triggers scan with new overrideMode
 *   6. Submit → correct endpoint chosen automatically
 */
import { useState, useRef, useCallback } from 'react'
import {
  X, GitBranch, Globe, Rocket, CheckCircle, AlertCircle,
  Loader, Search, ChevronDown, ChevronUp, Layers, Server,
  Plus, Trash2, AlertTriangle, Info, Zap, ArrowRight
} from 'lucide-react'
import api from '../api/axios'

// Confidence display config
const CONF = {
  high:    { label: 'High',    cls: 'text-running  bg-running/10  border-running/20',  icon: '✓' },
  medium:  { label: 'Medium',  cls: 'text-stopped  bg-stopped/10  border-stopped/20',  icon: '~' },
  low:     { label: 'Low',     cls: 'text-failed   bg-failed/10   border-failed/20',   icon: '!' },
  unknown: { label: 'Unknown', cls: 'text-dim      bg-muted       border-border',       icon: '?' },
}

// Friendly app type labels
const TYPE_LABEL = {
  nextjs: 'Next.js', nuxt: 'Nuxt', gatsby: 'Gatsby',
  remix: 'Remix', astro: 'Astro', vite: 'Vite',
  react: 'React (CRA)', vue: 'Vue', svelte: 'Svelte',
  angular: 'Angular', express: 'Express', fastify: 'Fastify',
  nestjs: 'NestJS', koa: 'Koa', node: 'Node.js',
  fastapi: 'FastAPI', flask: 'Flask', django: 'Django',
  python: 'Python', go: 'Go', rust: 'Rust',
  static: 'Static HTML', dockerfile: 'Dockerfile', unknown: 'Unknown',
}

export default function DeployModal({ onClose, onDeployed }) {
  const [repo, setRepo]             = useState('')
  const [subdomain, setSubdomain]   = useState('')
  const [override, setOverride]     = useState('auto')   // 'auto'|'single'|'multi'

  // Scan state
  const [scanning, setScanning]     = useState(false)
  const [subdirInfo, setSubdirInfo] = useState(null)  // { subdir, branch } from URL parse
  const [scanDone, setScanDone]     = useState(false)
  const [scanResult, setScanResult] = useState(null)

  // Env vars
  const [envVars, setEnvVars]       = useState([])
  const [showEnv, setShowEnv]       = useState(false)

  // Submit
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult]         = useState(null)
  const [error, setError]           = useState('')

  const debounceRef = useRef(null)

  // Effective mode = override (if set) or scan result
  const effectiveMode = scanResult ? scanResult.mode : 'single'

  // ── Repo change ──────────────────────────────────────────
  function handleRepoChange(val) {
    setRepo(val)
    setScanDone(false)
    setScanResult(null)
    setSubdirInfo(null)
    setError('')

    if (!subdomain) {
      const m = val.replace(/\.git$/, '').match(/\/([^/]+)$/)
      if (m) {
        setSubdomain(
          m[1].toLowerCase().replace(/[^a-z0-9-]/g, '-')
            .replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 30)
        )
      }
    }

    clearTimeout(debounceRef.current)
    const isKnown = /github\.com|gitlab\.com|bitbucket\.org/.test(val)
    if (isKnown && val.length > 20) {
      debounceRef.current = setTimeout(() => doScan(val, override), 800)
    }
  }

  // ── Scan ─────────────────────────────────────────────────
  const doScan = useCallback(async (repoUrl, overrideMode) => {
    const url = (repoUrl || repo).trim()
    if (!url) return
    setScanning(true)
    setError('')
    try {
      const { data } = await api.post('/apps/scan-repo', {
        repo: url,
        overrideMode: overrideMode || 'auto'
      })
      setScanResult(data)
      // Pre-populate env vars from scan
      if (data.envVars?.length > 0) {
        setEnvVars(data.envVars.map(e => ({ key: e.key, example: e.example || '', value: '' })))
        setShowEnv(true)
      }
      setScanDone(true)
    } catch {
      setScanDone(true)
    } finally {
      setScanning(false)
    }
  }, [repo])

  // Re-scan when override changes
  function handleOverrideChange(val) {
    setOverride(val)
    if (repo.trim()) doScan(repo, val)
  }

  // ── Env var helpers ──────────────────────────────────────
  const updateKey = (i, v) => setEnvVars(p => p.map((e, x) => x===i ? {...e, key: v.toUpperCase().replace(/[^A-Z0-9_]/g,'_')} : e))
  const updateVal = (i, v) => setEnvVars(p => p.map((e, x) => x===i ? {...e, value: v} : e))
  const removeVar = (i)    => setEnvVars(p => p.filter((_,x) => x!==i))
  const addVar    = ()     => setEnvVars(p => [...p, { key: '', example: '', value: '' }])

  // ── Submit ───────────────────────────────────────────────
  async function submit(e) {
    e.preventDefault()
    if (!repo.trim() || !subdomain.trim() || submitting) return
    setSubmitting(true)
    setError('')

    const payload = {
      repo:      repo.trim(),
      subdomain: subdomain.trim(),
      envVars:   envVars.filter(e => e.key.trim()).map(e => ({ key: e.key.trim(), value: e.value }))
    }
    const endpoint = effectiveMode === 'multi' ? '/apps/deploy-multi' : '/apps/deploy'

    try {
      const { data } = await api.post(endpoint, payload)
      setResult(data)
      onDeployed?.()
    } catch (err) {
      setError(err.response?.data?.error || 'Deploy failed. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  const conf    = CONF[scanResult?.confidence || 'unknown']
  const showLow = scanDone && ['low','unknown'].includes(scanResult?.confidence)

  // ── Render ───────────────────────────────────────────────
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        onClick={result || submitting ? undefined : onClose} />

      <div className="relative w-full max-w-lg rounded-2xl border border-border bg-card shadow-card animate-fade-up max-h-[90vh] flex flex-col">

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-accent/10 border border-accent/30 flex items-center justify-center">
              <Rocket size={13} className="text-accent" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-bright">Deploy new app</h2>
              <p className="text-xs text-dim">GitHub / GitLab / Bitbucket</p>
            </div>
          </div>
          {!submitting && (
            <button onClick={onClose} className="text-dim hover:text-text p-1 rounded-lg hover:bg-muted transition-colors">
              <X size={15} />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="overflow-y-auto flex-1 p-6">

          {/* ── Success ── */}
          {result ? (
            <div className="text-center py-4">
              <div className="w-12 h-12 rounded-full bg-accent/10 border border-accent/20 flex items-center justify-center mx-auto mb-4">
                <CheckCircle size={22} className="text-accent" />
              </div>
              <h3 className="text-bright font-semibold mb-2">Deploy queued!</h3>
              <p className="text-dim text-xs mb-4 leading-relaxed">{result.message}</p>
              <div className="space-y-1.5 mb-5 text-left">
                {result.url && (
                  <div className="flex items-center gap-2 rounded-lg bg-accent/5 border border-accent/20 px-3 py-2">
                    <Server size={11} className="text-accent shrink-0" />
                    <span className="font-mono text-xs text-accent truncate">{result.url}</span>
                  </div>
                )}
                {result.apiUrl && (
                  <div className="flex items-center gap-2 rounded-lg bg-building/5 border border-building/20 px-3 py-2">
                    <Layers size={11} className="text-building shrink-0" />
                    <span className="font-mono text-xs text-building truncate">{result.apiUrl}</span>
                    <span className="text-[10px] text-dim ml-auto shrink-0">API</span>
                  </div>
                )}
              </div>
              <button onClick={onClose} className="w-full py-2.5 rounded-xl bg-accent/10 border border-accent/30 text-accent text-sm font-medium hover:bg-accent/20 transition-all">
                Back to dashboard
              </button>
            </div>

          ) : (

            <form onSubmit={submit} className="space-y-5">

              {/* ── Repo URL ── */}
              <div>
                <label className="block text-xs font-medium text-dim mb-1.5">Repository URL</label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <GitBranch size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-dim pointer-events-none" />
                    <input
                      type="url"
                      value={repo}
                      onChange={e => handleRepoChange(e.target.value)}
                      placeholder="https://github.com/user/repo"
                      required
                      disabled={submitting}
                      className="w-full pl-9 pr-4 py-2.5 rounded-xl bg-surface border border-border text-text text-sm placeholder:text-dim/40 focus:outline-none focus:border-accent/50 focus:ring-1 focus:ring-accent/20 transition-all disabled:opacity-50"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => doScan(repo, override)}
                    disabled={!repo.trim() || scanning || submitting}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-muted border border-border text-dim hover:text-text text-xs transition-all disabled:opacity-40 shrink-0"
                  >
                    {scanning ? <Loader size={12} className="animate-spin" /> : <Search size={12} />}
                    Scan
                  </button>
                </div>

                {/* ── Detection result panel ── */}
                {scanDone && scanResult && (
                  <div className="mt-3 rounded-xl border border-border bg-surface/50 overflow-hidden">

                    {/* Mode + confidence */}
                    <div className="flex items-center justify-between px-3 py-2.5 border-b border-border">
                      <div className="flex items-center gap-2 flex-wrap">

                        {/* Mode badge */}
                        <span className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-medium border ${
                          effectiveMode === 'multi'
                            ? 'bg-building/10 text-building border-building/20'
                            : 'bg-accent/10 text-accent border-accent/20'
                        }`}>
                          {effectiveMode === 'multi'
                            ? <><Layers size={10} /> Multi-container</>
                            : <><Server size={10} /> Single container</>
                          }
                        </span>

                        {/* Confidence badge */}
                        <span className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border font-medium ${conf.cls}`}>
                          {conf.icon} {conf.label}
                        </span>

                        {/* Env vars badge */}
                        {envVars.length > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-muted text-dim border border-border">
                            <Zap size={9} /> {envVars.length} env var{envVars.length!==1?'s':''}
                          </span>
                        )}
                        {/* Subdir badge */}
                        {subdirInfo && (
                          <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-muted text-dim border border-border font-mono">
                            📁 {subdirInfo.subdir}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Detected types */}
                    {effectiveMode === 'multi' && scanResult.frontend && scanResult.backend ? (
                      <div className="px-3 py-2 flex items-center gap-3 text-xs flex-wrap">
                        <div className="flex items-center gap-1.5">
                          <span className="text-dim">Frontend:</span>
                          <span className="text-text font-medium">{TYPE_LABEL[scanResult.frontend.type] || scanResult.frontend.type}</span>
                          <span className="text-dim text-[10px]">({scanResult.frontend.path}/)</span>
                        </div>
                        <ArrowRight size={10} className="text-dim shrink-0" />
                        <div className="flex items-center gap-1.5">
                          <span className="text-dim">Backend:</span>
                          <span className="text-text font-medium">{TYPE_LABEL[scanResult.backend.type] || scanResult.backend.type}</span>
                          <span className="text-dim text-[10px]">({scanResult.backend.path}/)</span>
                        </div>
                      </div>
                    ) : scanResult.appType && scanResult.appType !== 'unknown' ? (
                      <div className="px-3 py-2 text-xs">
                        <span className="text-dim">Detected: </span>
                        <span className="text-text font-medium">{TYPE_LABEL[scanResult.appType] || scanResult.appType}</span>
                      </div>
                    ) : null}

                    {/* Routing preview for multi */}
                    {effectiveMode === 'multi' && subdomain && (
                      <div className="px-3 py-2 border-t border-border space-y-1">
                        <p className="text-[10px] text-dim uppercase tracking-wide font-medium mb-1">Routing</p>
                        <div className="flex items-center gap-2 text-xs font-mono">
                          <span className="text-dim w-8">/</span>
                          <span className="text-text">{subdomain}.ayadcloud.com/</span>
                          <span className="ml-auto text-[10px] text-accent bg-accent/10 px-1.5 py-0.5 rounded">FE</span>
                        </div>
                        <div className="flex items-center gap-2 text-xs font-mono">
                          <span className="text-dim w-8">/api</span>
                          <span className="text-text">{subdomain}.ayadcloud.com/api/</span>
                          <span className="ml-auto text-[10px] text-building bg-building/10 px-1.5 py-0.5 rounded">BE</span>
                        </div>
                      </div>
                    )}

                    {/* Notes / warnings */}
                    {scanResult.notes?.length > 0 && (
                      <div className="px-3 py-2 border-t border-border space-y-1">
                        {scanResult.notes.map((n, i) => (
                          <div key={i} className="flex items-start gap-1.5 text-xs text-dim">
                            <Info size={10} className="mt-0.5 shrink-0" />
                            <span className="leading-relaxed">{n}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* ── Low confidence override selector ── */}
                {showLow && (
                  <div className="mt-3 rounded-xl border border-stopped/30 bg-stopped/5 px-3 py-3">
                    <div className="flex items-center gap-1.5 mb-2">
                      <AlertTriangle size={12} className="text-stopped shrink-0" />
                      <span className="text-xs font-medium text-stopped">
                        Detection uncertain — confirm type manually:
                      </span>
                    </div>
                    <div className="flex gap-2">
                      {['auto','single','multi'].map(opt => (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => handleOverrideChange(opt)}
                          className={`flex-1 py-1.5 rounded-lg text-xs font-medium transition-all border ${
                            override === opt
                              ? 'bg-accent text-canvas border-accent'
                              : 'bg-surface text-dim border-border hover:border-muted hover:text-text'
                          }`}
                        >
                          {opt === 'auto' ? '⚡ Auto' : opt === 'single' ? '□ Single' : '⊞ Multi'}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* ── Subdomain ── */}
              <div>
                <label className="block text-xs font-medium text-dim mb-1.5">Subdomain</label>
                <div className="relative">
                  <Globe size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-dim pointer-events-none" />
                  <input
                    type="text"
                    value={subdomain}
                    onChange={e => setSubdomain(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g,'').slice(0,30))}
                    placeholder="my-app"
                    required
                    disabled={submitting}
                    maxLength={30}
                    className="w-full pl-9 pr-[155px] py-2.5 rounded-xl bg-surface border border-border text-text text-sm placeholder:text-dim/40 focus:outline-none focus:border-accent/50 focus:ring-1 focus:ring-accent/20 transition-all disabled:opacity-50"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-dim font-mono pointer-events-none">
                    .ayadcloud.com
                  </span>
                </div>
              </div>

              {/* ── Env vars ── */}
              <div className="rounded-xl border border-border overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowEnv(v => !v)}
                  className="flex items-center justify-between w-full px-4 py-3 text-xs font-medium text-dim hover:text-text hover:bg-muted/50 transition-colors"
                >
                  <span className="flex items-center gap-2">
                    Environment variables
                    {envVars.length > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-accent/10 text-accent text-[10px] font-semibold">
                        {envVars.length}
                      </span>
                    )}
                  </span>
                  {showEnv ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </button>

                {showEnv && (
                  <div className="px-4 pb-4 pt-2 border-t border-border bg-surface/30 space-y-2">
                    {envVars.length === 0 && (
                      <p className="text-xs text-dim py-1">No variables yet — scan your repo or add manually.</p>
                    )}
                    {envVars.map((ev, i) => (
                      <div key={i} className="flex gap-2 items-center">
                        <input
                          value={ev.key}
                          onChange={e => updateKey(i, e.target.value)}
                          placeholder="KEY"
                          disabled={submitting}
                          className="w-32 shrink-0 px-2.5 py-1.5 rounded-lg bg-canvas border border-border text-text text-xs font-mono placeholder:text-dim/40 focus:outline-none focus:border-accent/40 transition-all"
                        />
                        <input
                          value={ev.value}
                          onChange={e => updateVal(i, e.target.value)}
                          placeholder={ev.example || 'value'}
                          disabled={submitting}
                          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-canvas border border-border text-text text-xs placeholder:text-dim/30 focus:outline-none focus:border-accent/40 transition-all"
                        />
                        <button type="button" onClick={() => removeVar(i)}
                          className="text-dim hover:text-failed transition-colors p-1 shrink-0">
                          <Trash2 size={11} />
                        </button>
                      </div>
                    ))}
                    <button type="button" onClick={addVar} disabled={submitting}
                      className="flex items-center gap-1.5 text-xs text-dim hover:text-text transition-colors px-1 py-1">
                      <Plus size={11} /> Add variable
                    </button>
                  </div>
                )}
              </div>

              {/* ── Error ── */}
              {error && (
                <div className="flex items-start gap-2 rounded-xl bg-failed/10 border border-failed/20 px-3 py-2.5">
                  <AlertCircle size={13} className="text-failed mt-0.5 shrink-0" />
                  <p className="text-xs text-failed/90 leading-relaxed">{error}</p>
                </div>
              )}

              {/* ── Submit ── */}
              <button
                type="submit"
                disabled={!repo.trim() || !subdomain.trim() || submitting}
                className="w-full py-2.5 rounded-xl bg-accent text-canvas text-sm font-semibold hover:bg-accent-dim transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-glow-sm"
              >
                {submitting
                  ? <><Loader size={13} className="animate-spin" /> Queuing deploy...</>
                  : effectiveMode === 'multi'
                    ? <><Layers size={13} /> Deploy multi-container</>
                    : <><Rocket size={13} /> Deploy app</>
                }
              </button>

            </form>
          )}
        </div>
      </div>
    </div>
  )
}
