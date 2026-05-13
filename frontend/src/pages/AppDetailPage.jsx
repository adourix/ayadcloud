import { useState, useEffect, useRef } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import {
  ArrowLeft, ExternalLink, Copy, Check, RefreshCw,
  Play, Square, RotateCcw, Trash2, Terminal as TermIcon,
  FileText, Activity, AlertCircle, Loader, Clock, Package
} from 'lucide-react'
import Navbar from '../components/Navbar'
import StatusBadge from '../components/StatusBadge'
import Terminal from '../components/Terminal'
import api from '../api/axios'

const TABS = [
  { id: 'logs',     icon: FileText,  label: 'Logs'     },
  { id: 'terminal', icon: TermIcon,  label: 'Terminal' },
  { id: 'info',     icon: Activity,  label: 'Info'     },
]

export default function AppDetailPage() {
  const { subdomain }             = useParams()
  const nav                       = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()

  const [app, setApp]             = useState(null)
  const [appLoading, setAppLoading] = useState(true)
  const [appError, setAppError]   = useState(null)
  const [uptime, setUptime]       = useState(null)
  const [metrics, setMetrics]     = useState(null)
  const [logs, setLogs]           = useState([])
  const [logsLoading, setLogsLoading] = useState(false)
  const [copied, setCopied]       = useState(false)
  const [acting, setActing]       = useState(false)
  const [actionError, setActionError] = useState(null)
  const logsRef                   = useRef(null)

  const tab    = searchParams.get('tab') || 'logs'
  const setTab = (t) => setSearchParams({ tab: t })

  // ── Fetch app status ───────────────────────────────────────
  async function fetchApp() {
    try {
      const { data } = await api.get(`/apps/${subdomain}/status`)
      setApp(data)
      setAppError(null)
    } catch (err) {
      setAppError(err.response?.data?.error || 'Failed to load app')
    } finally {
      setAppLoading(false)
    }
  }

  // ── Fetch logs ─────────────────────────────────────────────
  async function fetchLogs() {
    setLogsLoading(true)
    try {
      const { data } = await api.get(`/apps/${subdomain}/logs?lines=150`)
      const all = [
        ...(data.buildLogs || []),
        ...(data.runtimeLogs?.length ? ['─── runtime ───', ...data.runtimeLogs] : [])
      ].filter(l => l !== undefined)
      setLogs(all)
      // Auto-scroll
      setTimeout(() => {
        if (logsRef.current) logsRef.current.scrollTop = logsRef.current.scrollHeight
      }, 50)
    } catch {} finally {
      setLogsLoading(false)
    }
  }

  // ── Fetch uptime ───────────────────────────────────────────
  async function fetchUptime() {
    try {
      const { data } = await api.get(`/apps/${subdomain}/uptime`)
      setUptime(data.uptime)
    } catch {}
  }

  // ── Fetch metrics ──────────────────────────────────────────
  async function fetchMetrics() {
    try {
      const { data } = await api.get(`/apps/${subdomain}/metrics`)
      if (data.metrics) setMetrics(data.metrics)
    } catch {}
  }

  // ── Polling ────────────────────────────────────────────────
  useEffect(() => {
    fetchApp()
    const id = setInterval(fetchApp, 4000)
    return () => clearInterval(id)
  }, [subdomain])  // eslint-disable-line

  useEffect(() => {
    if (tab === 'logs') {
      fetchLogs()
      const id = setInterval(fetchLogs, 3000)
      return () => clearInterval(id)
    }
    if (tab === 'info') {
      fetchUptime(); fetchMetrics()
      const id = setInterval(() => { fetchUptime(); fetchMetrics() }, 5000)
      return () => clearInterval(id)
    }
  }, [tab, subdomain]) // eslint-disable-line

  // ── Actions ────────────────────────────────────────────────
  async function doAction(action) {
    if (acting) return
    if (action === 'delete' && !confirm(`Delete "${subdomain}"? This cannot be undone.`)) return
    setActing(true)
    setActionError(null)
    try {
      if (action === 'start')    await api.post(`/apps/${subdomain}/start`)
      if (action === 'stop')     await api.post(`/apps/${subdomain}/stop`)
      if (action === 'redeploy') await api.post(`/apps/${subdomain}/redeploy`)
      if (action === 'delete')   { await api.delete(`/apps/${subdomain}`); nav('/'); return }
      await fetchApp()
    } catch (err) {
      setActionError(err.response?.data?.error || 'Action failed')
    } finally {
      setActing(false)
    }
  }

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(`https://${subdomain}.ayadcloud.com`)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {}
  }

  const isRunning  = app?.status === 'running'
  const isStopped  = app?.status === 'stopped'
  const isBuilding = app?.status === 'building' || app?.status === 'pending'
  const isFailed   = app?.status === 'failed'

  return (
    <div className="min-h-screen bg-canvas">
      <Navbar />

      <main className="max-w-5xl mx-auto px-6 py-8">

        {/* Back + header */}
        <div className="flex items-center gap-3 mb-6 animate-fade-up">
          <button onClick={() => nav('/')} className="p-2 rounded-xl text-dim hover:text-text hover:bg-muted border border-border transition-all">
            <ArrowLeft size={14} />
          </button>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-xl font-semibold text-bright">{subdomain}</h1>
              {app && <StatusBadge status={app.status} size="lg" />}
              {appLoading && !app && <div className="skeleton h-6 w-20 rounded-full" />}
            </div>
            <p className="text-xs text-dim mt-0.5 font-mono">
              https://{subdomain}.ayadcloud.com
            </p>
          </div>

          {/* Header actions */}
          <div className="flex items-center gap-2 flex-shrink-0">
            {isRunning && (
              <a href={`https://${subdomain}.ayadcloud.com`} target="_blank" rel="noopener noreferrer"
                className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl bg-accent/10 text-accent border border-accent/20 hover:bg-accent/20 transition-all font-medium">
                <ExternalLink size={12} /> Open
              </a>
            )}
            <button onClick={copyUrl}
              className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl bg-muted text-dim hover:text-text transition-all border border-border">
              {copied ? <Check size={12} className="text-accent" /> : <Copy size={12} />}
              {copied ? 'Copied' : 'Copy URL'}
            </button>
            <button onClick={fetchApp}
              className="p-2 rounded-xl text-dim hover:text-text hover:bg-muted border border-border transition-all">
              <RefreshCw size={13} />
            </button>
          </div>
        </div>

        {/* Action error */}
        {actionError && (
          <div className="flex items-center gap-2 rounded-xl bg-failed/10 border border-failed/20 px-4 py-3 mb-4 animate-fade-in">
            <AlertCircle size={13} className="text-failed shrink-0" />
            <p className="text-sm text-failed/80">{actionError}</p>
            <button onClick={() => setActionError(null)} className="ml-auto text-dim hover:text-text text-xs">Dismiss</button>
          </div>
        )}

        {/* Action bar */}
        <div className="flex items-center gap-2 mb-6 p-3 rounded-xl border border-border bg-card animate-fade-up">
          {isStopped && <ActionBtn icon={Play}      label="Start"    onClick={() => doAction('start')}    loading={acting} color="text-running" />}
          {isRunning && <ActionBtn icon={Square}    label="Stop"     onClick={() => doAction('stop')}     loading={acting} color="text-stopped" />}
          {(isFailed || isStopped) && app?.repo && (
            <ActionBtn icon={RotateCcw} label="Redeploy" onClick={() => doAction('redeploy')} loading={acting} color="text-building" />
          )}
          {isBuilding && (
            <span className="flex items-center gap-1.5 text-xs text-building px-3 py-1.5">
              <Loader size={11} className="animate-spin" /> Building...
            </span>
          )}
          <div className="flex-1" />
          <ActionBtn icon={Trash2} label="Delete app" onClick={() => doAction('delete')} loading={acting} color="text-failed hover:bg-failed/10" />
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 mb-5 p-1 rounded-xl bg-surface border border-border w-fit animate-fade-up">
          {TABS.map(t => {
            const disabled = t.id === 'terminal' && !isRunning
            return (
              <button
                key={t.id}
                onClick={() => !disabled && setTab(t.id)}
                disabled={disabled}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium transition-all
                  ${tab === t.id ? 'bg-card text-bright shadow-sm' : 'text-dim hover:text-text'}
                  ${disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
              >
                <t.icon size={12} />
                {t.label}
                {t.id === 'terminal' && !isRunning && (
                  <span className="text-[10px] text-dim ml-0.5">(offline)</span>
                )}
              </button>
            )
          })}
        </div>

        {/* ── LOGS TAB ───────────────────────────────────── */}
        {tab === 'logs' && (
          <div className="animate-fade-in">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs text-dim">{logs.length} lines</span>
              <button onClick={fetchLogs} className="flex items-center gap-1 text-xs text-dim hover:text-text transition-all">
                <RefreshCw size={10} /> Refresh
              </button>
            </div>
            {logsLoading && logs.length === 0 ? (
              <div className="flex items-center justify-center h-40 rounded-xl border border-border bg-canvas">
                <Loader size={16} className="text-dim animate-spin" />
              </div>
            ) : logs.length === 0 ? (
              <div className="flex items-center justify-center h-40 rounded-xl border border-border bg-canvas text-dim text-sm">
                No logs yet
              </div>
            ) : (
              <div ref={logsRef} className="log-box">
                {logs.map((line, i) => (
                  <div key={i} className={`${line.startsWith('─') ? 'text-dim py-1' : ''}`}>
                    {line || ' '}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ── TERMINAL TAB ──────────────────────────────── */}
        {tab === 'terminal' && isRunning && (
          <div className="h-[480px] animate-fade-in">
            <Terminal subdomain={subdomain} />
          </div>
        )}

        {/* ── INFO TAB ──────────────────────────────────── */}
        {tab === 'info' && (
          <div className="space-y-4 animate-fade-in">
            <InfoGrid app={app} uptime={uptime} metrics={metrics} />
          </div>
        )}

      </main>
    </div>
  )
}

function ActionBtn({ icon: Icon, label, onClick, loading, color = 'text-dim hover:text-text' }) {
  return (
    <button onClick={onClick} disabled={loading}
      className={`inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg hover:bg-muted transition-all disabled:opacity-40 ${color}`}>
      {loading ? <Loader size={11} className="animate-spin" /> : <Icon size={11} />}
      {label}
    </button>
  )
}

function InfoGrid({ app, uptime, metrics }) {
  if (!app) return <div className="skeleton h-32 rounded-xl" />

  const rows = [
    { label: 'Subdomain',      value: app.subdomain },
    { label: 'App type',       value: app.appType || '—' },
    { label: 'Status',         value: <StatusBadge status={app.status} /> },
    { label: 'Uptime',         value: uptime ? `↑ ${uptime}` : '—', icon: Clock },
    { label: 'Deployed at',    value: app.deployedAt ? new Date(app.deployedAt).toLocaleString() : '—' },
    { label: 'Container',      value: app.containerName || '—', mono: true },
  ]

  return (
    <>
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        {rows.map((r, i) => (
          <div key={i} className={`flex items-center px-5 py-3.5 ${i < rows.length - 1 ? 'border-b border-border' : ''}`}>
            <span className="text-xs text-dim w-32 shrink-0 flex items-center gap-1.5">
              {r.icon && <r.icon size={11} />}
              {r.label}
            </span>
            <span className={`text-sm text-text ${r.mono ? 'font-mono text-xs' : ''}`}>
              {r.value}
            </span>
          </div>
        ))}
      </div>

      {metrics && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: 'CPU',     value: metrics.cpu },
            { label: 'Memory',  value: metrics.memPerc },
            { label: 'Mem use', value: metrics.mem?.split('/')[0]?.trim() },
            { label: 'Net I/O', value: metrics.netIO?.split('/')[0]?.trim() },
          ].map(m => (
            <div key={m.label} className="rounded-xl border border-border bg-card px-4 py-3.5">
              <p className="text-xs text-dim mb-1 flex items-center gap-1.5">
                <Package size={10} />{m.label}
              </p>
              <p className="text-lg font-semibold text-bright font-mono">{m.value || '—'}</p>
            </div>
          ))}
        </div>
      )}

      {app.errorMessage && (
        <div className="rounded-xl border border-failed/20 bg-failed/5 px-4 py-3.5">
          <p className="text-xs text-dim mb-1 flex items-center gap-1.5">
            <AlertCircle size={11} /> Last error
          </p>
          <p className="text-xs text-failed/80 font-mono whitespace-pre-wrap leading-relaxed">
            {app.errorMessage}
          </p>
        </div>
      )}
    </>
  )
}
