/**
 * Terminal.jsx — xterm.js + node-pty WebSocket terminal
 *
 * Security handshake (enforced server-side):
 *   1. WS connect
 *   2. → {type:"auth", token}
 *   3. ← {type:"auth_ok"}
 *   4. → {type:"init", subdomain, cols, rows}
 *   5. ← {type:"ready"}
 *   6. Bidirectional streaming
 */

import { useEffect, useRef, useState, useCallback } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { AlertCircle, Loader, TerminalSquare, RefreshCw, X } from 'lucide-react'
import '@xterm/xterm/css/xterm.css'

const WS_URL = import.meta.env.VITE_WS_URL || `ws://${window.location.hostname}:3000`

export default function Terminal({ subdomain, onClose }) {
  const containerRef = useRef(null)
  const xtermRef     = useRef(null)
  const fitRef       = useRef(null)
  const wsRef        = useRef(null)
  const [phase, setPhase]   = useState('connecting')
  const [errMsg, setErrMsg] = useState('')

  const cleanup = useCallback(() => {
    if (wsRef.current)   { wsRef.current.close();   wsRef.current   = null }
    if (xtermRef.current){ xtermRef.current.dispose(); xtermRef.current = null }
    fitRef.current = null
  }, [])

  const connect = useCallback(() => {
    cleanup()
    setPhase('connecting')
    setErrMsg('')

    const token = localStorage.getItem('token')
    if (!token) { setPhase('error'); setErrMsg('Not authenticated.'); return }

    // ── Init xterm ───────────────────────────────────────
    const term = new XTerm({
      theme: {
        background:   '#080810',
        foreground:   '#c8d0e0',
        cursor:       '#00e5b0',
        cursorAccent: '#080810',
        selectionBackground: 'rgba(0,229,176,0.2)',
        black:   '#1e1e2e', red:     '#f43f5e',
        green:   '#00e5b0', yellow:  '#f59e0b',
        blue:    '#818cf8', magenta: '#c084fc',
        cyan:    '#38bdf8', white:   '#e2e8f0',
        brightBlack: '#2a2a3e', brightWhite: '#ffffff',
      },
      fontFamily:       '"JetBrains Mono", "Fira Code", "Cascadia Code", monospace',
      fontSize:         13,
      lineHeight:       1.5,
      cursorBlink:      true,
      cursorStyle:      'bar',
      scrollback:       1000,
      convertEol:       true,
      allowProposedApi: true,
    })

    const fit = new FitAddon()
    term.loadAddon(fit)
    xtermRef.current = term
    fitRef.current   = fit

    if (containerRef.current) {
      term.open(containerRef.current)
      requestAnimationFrame(() => { try { fit.fit() } catch {} })
    }

    // ── WebSocket ────────────────────────────────────────
    const ws = new WebSocket(`${WS_URL}/ws/terminal`)
    wsRef.current = ws

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'auth', token }))
    }

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data)

        switch (msg.type) {

          case 'auth_ok':
            // Send init with current terminal dimensions
            const cols = xtermRef.current?.cols || 80
            const rows = xtermRef.current?.rows || 24
            ws.send(JSON.stringify({ type: 'init', subdomain, cols, rows }))
            break

          case 'ready':
            setPhase('ready')
            term.writeln('\x1b[32m Connected to ' + msg.subdomain + '\x1b[0m')
            term.writeln('\x1b[2m─────────────────────────────────\x1b[0m')

            // Wire xterm input → WS
            term.onData((data) => {
              if (wsRef.current?.readyState === WebSocket.OPEN) {
                wsRef.current.send(JSON.stringify({ type: 'input', data }))
              }
            })
            break

          case 'output':
            term.write(msg.data)
            break

          case 'exit':
            term.writeln(`\r\n\x1b[2m[Process exited with code ${msg.code}]\x1b[0m`)
            setPhase('closed')
            break

          case 'error':
            term.writeln(`\r\n\x1b[31m[${msg.message}]\x1b[0m`)
            setPhase('error')
            setErrMsg(msg.message)
            break
        }
      } catch {}
    }

    ws.onclose = (event) => {
      const reasons = {
        4001: 'Authentication failed',
        4002: 'Invalid init message',
        4003: 'App not found or access denied',
        4004: 'App is not running — start it first',
        4005: 'Failed to spawn terminal process',
      }
      const msg = reasons[event.code] || event.reason || 'Connection closed'
      if (event.code !== 1000 && event.code !== 1001) {
        setPhase('error')
        setErrMsg(msg)
        if (xtermRef.current) xtermRef.current.writeln(`\r\n\x1b[31m[${msg}]\x1b[0m`)
      } else {
        setPhase('closed')
      }
    }

    ws.onerror = () => {
      setPhase('error')
      setErrMsg('Cannot connect to backend WebSocket. Is the backend running?')
    }

  }, [subdomain, cleanup])

  // Resize observer — send new dimensions to server on every resize
  useEffect(() => {
    if (!containerRef.current) return
    const obs = new ResizeObserver(() => {
      if (!fitRef.current || !xtermRef.current) return
      try {
        fitRef.current.fit()
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({
            type: 'resize',
            cols: xtermRef.current.cols,
            rows: xtermRef.current.rows,
          }))
        }
      } catch {}
    })
    obs.observe(containerRef.current)
    return () => obs.disconnect()
  }, [phase])

  useEffect(() => { connect(); return cleanup }, [connect, cleanup])

  return (
    <div className="flex flex-col h-full rounded-xl overflow-hidden border border-border bg-[#080810]">

      {/* Toolbar */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-border bg-surface/60 shrink-0">
        <div className="flex items-center gap-2">
          <TerminalSquare size={13} className="text-accent" />
          <span className="text-xs font-mono text-dim">{subdomain} — sh</span>
          {phase === 'connecting' && (
            <span className="flex items-center gap-1 text-xs text-building">
              <Loader size={10} className="animate-spin" /> connecting...
            </span>
          )}
          {phase === 'ready' && <span className="w-1.5 h-1.5 rounded-full bg-running animate-pulse" />}
          {(phase === 'error' || phase === 'closed') && <span className="w-1.5 h-1.5 rounded-full bg-failed" />}
        </div>

        <div className="flex items-center gap-1">
          {(phase === 'error' || phase === 'closed') && (
            <button onClick={connect} className="flex items-center gap-1 text-xs text-dim hover:text-text px-2 py-1 rounded hover:bg-muted transition-all">
              <RefreshCw size={11} /> Reconnect
            </button>
          )}
          {onClose && (
            <button onClick={onClose} className="text-dim hover:text-text p-1 rounded hover:bg-muted transition-all">
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Error banner */}
      {phase === 'error' && errMsg && (
        <div className="flex items-center gap-2 px-4 py-2 bg-failed/5 border-b border-failed/20 shrink-0">
          <AlertCircle size={12} className="text-failed shrink-0" />
          <p className="text-xs text-failed/80">{errMsg}</p>
        </div>
      )}

      {/* xterm mount point */}
      <div
        ref={containerRef}
        className="flex-1 overflow-hidden"
        style={{ padding: '8px' }}
      />
    </div>
  )
}
