import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { ExternalLink, Copy, Terminal, Square, Play, RotateCcw, Trash2, Check, Clock } from 'lucide-react'
import StatusBadge from './StatusBadge'
import api from '../api/axios'

export default function AppCard({ app, onRefresh }) {
  const nav = useNavigate()
  const [copied, setCopied]     = useState(false)
  const [uptime, setUptime]     = useState(null)
  const [acting, setActing]     = useState(false)

  const url = `https://${app.subdomain}.ayadcloud.com`

  // Fetch uptime for running apps
  useEffect(() => {
    if (app.status !== 'running') { setUptime(null); return }
    let alive = true
    async function fetchUptime() {
      try {
        const { data } = await api.get(`/apps/${app.subdomain}/uptime`)
        if (alive) setUptime(data.uptime)
      } catch {}
    }
    fetchUptime()
    const id = setInterval(fetchUptime, 30_000)
    return () => { alive = false; clearInterval(id) }
  }, [app.subdomain, app.status])

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {}
  }

  async function doAction(action) {
    if (acting) return
    if (action === 'delete' && !confirm(`Delete "${app.subdomain}"? This is permanent.`)) return
    setActing(true)
    try {
      if (action === 'start')   await api.post(`/apps/${app.subdomain}/start`)
      if (action === 'stop')    await api.post(`/apps/${app.subdomain}/stop`)
      if (action === 'redeploy') await api.post(`/apps/${app.subdomain}/redeploy`)
      if (action === 'delete')  await api.delete(`/apps/${app.subdomain}`)
      await onRefresh()
    } catch (err) {
      alert(err.response?.data?.error || 'Action failed')
    } finally {
      setActing(false)
    }
  }

  const isBuilding = app.status === 'building' || app.status === 'pending'
  const isRunning  = app.status === 'running'
  const isStopped  = app.status === 'stopped'
  const isFailed   = app.status === 'failed'

  return (
    <div className="group relative rounded-2xl border border-border bg-card shadow-card hover:border-muted transition-all duration-300 flex flex-col overflow-hidden animate-fade-up">

      {/* Top accent line — only when running */}
      {isRunning && (
        <div className="absolute top-0 left-0 right-0 h-px bg-gradient-to-r from-transparent via-accent/60 to-transparent" />
      )}

      <div className="p-5 flex-1">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="min-w-0">
            <button
              onClick={() => nav(`/apps/${app.subdomain}`)}
              className="font-semibold text-bright hover:text-accent transition-colors text-sm truncate block max-w-[160px]"
            >
              {app.subdomain}
            </button>
            <p className="text-xs text-dim mt-0.5 font-mono truncate max-w-[180px]">
              {app.appType || 'app'}
            </p>
          </div>
          <StatusBadge status={app.status} />
        </div>

        {/* Uptime / error */}
        <div className="flex items-center gap-1.5 text-xs text-dim mb-4">
          <Clock size={11} />
          {isRunning && uptime
            ? <span>up {uptime}</span>
            : isBuilding
            ? <span className="text-building">Building...</span>
            : isFailed
            ? <span className="text-failed truncate max-w-[200px]">{app.errorMessage?.slice(0,60) || 'Deploy failed'}</span>
            : <span>—</span>
          }
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2">

          {/* Open app */}
          {isRunning && (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-accent/10 text-accent border border-accent/20 hover:bg-accent/20 hover:border-accent/40 transition-all font-medium"
            >
              <ExternalLink size={11} />
              Open
            </a>
          )}

          {/* Copy URL */}
          <button
            onClick={copyUrl}
            className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-muted text-dim hover:text-text hover:bg-muted/80 transition-all"
          >
            {copied ? <Check size={11} className="text-accent" /> : <Copy size={11} />}
            {copied ? 'Copied' : 'Copy'}
          </button>

          {/* Terminal */}
          {isRunning && (
            <button
              onClick={() => nav(`/apps/${app.subdomain}?tab=terminal`)}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-muted text-dim hover:text-text hover:bg-muted/80 transition-all"
            >
              <Terminal size={11} />
              Terminal
            </button>
          )}
        </div>
      </div>

      {/* Footer actions */}
      <div className="px-5 py-3 border-t border-border flex items-center gap-1.5 bg-surface/30">

        {isStopped && (
          <ActionBtn icon={Play} label="Start" onClick={() => doAction('start')} loading={acting} color="text-running" />
        )}
        {isRunning && (
          <ActionBtn icon={Square} label="Stop" onClick={() => doAction('stop')} loading={acting} color="text-stopped" />
        )}
        {(isFailed || isStopped) && app.repo && (
          <ActionBtn icon={RotateCcw} label="Redeploy" onClick={() => doAction('redeploy')} loading={acting} />
        )}
        <div className="flex-1" />
        {!isBuilding && (
          <ActionBtn icon={Trash2} label="Delete" onClick={() => doAction('delete')} loading={acting} color="text-failed hover:bg-failed/10" />
        )}
      </div>
    </div>
  )
}

function ActionBtn({ icon: Icon, label, onClick, loading, color = 'text-dim hover:text-text' }) {
  return (
    <button
      onClick={onClick}
      disabled={loading}
      className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg hover:bg-muted transition-all disabled:opacity-40 ${color}`}
    >
      <Icon size={11} />
      {label}
    </button>
  )
}
