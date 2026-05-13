const CONFIG = {
  running:  { label: 'Running',  dot: 'bg-running',  text: 'text-running',  bg: 'bg-running/10',  pulse: true  },
  building: { label: 'Building', dot: 'bg-building', text: 'text-building', bg: 'bg-building/10', pulse: true  },
  pending:  { label: 'Pending',  dot: 'bg-pending',  text: 'text-pending',  bg: 'bg-pending/10',  pulse: true  },
  stopped:  { label: 'Stopped',  dot: 'bg-stopped',  text: 'text-stopped',  bg: 'bg-stopped/10',  pulse: false },
  failed:   { label: 'Failed',   dot: 'bg-failed',   text: 'text-failed',   bg: 'bg-failed/10',   pulse: false },
  deleting: { label: 'Deleting', dot: 'bg-dim',      text: 'text-dim',      bg: 'bg-muted',       pulse: true  },
}

export default function StatusBadge({ status, size = 'sm' }) {
  const cfg = CONFIG[status] || CONFIG.stopped
  const sz  = size === 'lg' ? 'text-sm px-3 py-1' : 'text-xs px-2 py-0.5'

  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full font-medium ${sz} ${cfg.bg} ${cfg.text}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${cfg.dot} ${cfg.pulse ? 'animate-pulse' : ''}`} />
      {cfg.label}
    </span>
  )
}
