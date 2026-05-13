import { useState } from 'react'
import { Plus, Layers, RefreshCw, AlertCircle, Rocket } from 'lucide-react'
import Navbar from '../components/Navbar'
import AppCard from '../components/AppCard'
import DeployModal from '../components/DeployModal'
import { SkeletonCard } from '../components/Skeleton'
import { useApps } from '../hooks/useApps'

export default function DashboardPage() {
  const { apps, loading, error, refetch } = useApps()
  const [showDeploy, setShowDeploy] = useState(false)

  const running  = apps.filter(a => a.status === 'running').length
  const building = apps.filter(a => a.status === 'building' || a.status === 'pending').length

  return (
    <div className="min-h-screen bg-canvas">
      <Navbar />

      {/* Background */}
      <div className="fixed inset-0 bg-[linear-gradient(rgba(0,229,176,0.02)_1px,transparent_1px),linear-gradient(90deg,rgba(0,229,176,0.02)_1px,transparent_1px)] bg-[size:48px_48px] pointer-events-none" />

      <main className="relative max-w-6xl mx-auto px-6 py-8">

        {/* Header */}
        <div className="flex items-center justify-between mb-8 animate-fade-up">
          <div>
            <h1 className="text-2xl font-semibold text-bright">Dashboard</h1>
            <p className="text-sm text-dim mt-0.5">
              {loading ? 'Loading...' : (
                apps.length === 0
                  ? 'No apps deployed yet'
                  : `${apps.length} app${apps.length !== 1 ? 's' : ''} — ${running} running${building ? `, ${building} building` : ''}`
              )}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={refetch}
              className="p-2 rounded-xl text-dim hover:text-text hover:bg-muted border border-border transition-all"
              title="Refresh"
            >
              <RefreshCw size={14} />
            </button>
            <button
              onClick={() => setShowDeploy(true)}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-accent text-canvas text-sm font-semibold hover:bg-accent-dim transition-all shadow-glow-sm"
            >
              <Plus size={14} />
              Deploy app
            </button>
          </div>
        </div>

        {/* Error */}
        {error && (
          <div className="flex items-center gap-2.5 rounded-xl bg-failed/10 border border-failed/20 px-4 py-3 mb-6 animate-fade-in">
            <AlertCircle size={14} className="text-failed shrink-0" />
            <p className="text-sm text-failed/80">{error}</p>
            <button onClick={refetch} className="ml-auto text-xs text-failed/60 hover:text-failed underline">Retry</button>
          </div>
        )}

        {/* Loading skeletons */}
        {loading && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {[...Array(3)].map((_, i) => (
              <div key={i} className={`delay-${i * 75}`}><SkeletonCard /></div>
            ))}
          </div>
        )}

        {/* Empty state */}
        {!loading && !error && apps.length === 0 && (
          <div className="flex flex-col items-center justify-center py-24 animate-fade-up">
            <div className="w-16 h-16 rounded-2xl bg-muted border border-border flex items-center justify-center mb-5">
              <Layers size={24} className="text-dim" />
            </div>
            <h2 className="text-bright font-semibold mb-2">No apps yet</h2>
            <p className="text-dim text-sm mb-6 text-center max-w-xs">
              Deploy your first app from a GitHub repository. It takes about 2 minutes.
            </p>
            <button
              onClick={() => setShowDeploy(true)}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-accent text-canvas text-sm font-semibold hover:bg-accent-dim transition-all shadow-glow-sm"
            >
              <Rocket size={14} />
              Deploy your first app
            </button>
          </div>
        )}

        {/* App grid */}
        {!loading && apps.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {apps.map((app, i) => (
              <div key={app._id || app.subdomain} className={`delay-${Math.min(i, 5) * 75} animate-fade-up`} style={{ animationDelay: `${i * 60}ms` }}>
                <AppCard app={app} onRefresh={refetch} />
              </div>
            ))}
          </div>
        )}
      </main>

      {/* Deploy modal */}
      {showDeploy && (
        <DeployModal
          onClose={() => setShowDeploy(false)}
          onDeployed={() => { refetch(); setShowDeploy(false) }}
        />
      )}
    </div>
  )
}
