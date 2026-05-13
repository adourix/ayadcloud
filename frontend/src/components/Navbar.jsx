import { Link, useNavigate } from 'react-router-dom'
import { LogOut, Layers, User } from 'lucide-react'
import useAuthStore from '../store/authStore'

export default function Navbar() {
  const { user, logout } = useAuthStore()
  const nav = useNavigate()

  function handleLogout() {
    logout()
    nav('/login')
  }

  return (
    <header className="sticky top-0 z-40 border-b border-border bg-surface/80 backdrop-blur-md">
      <div className="max-w-6xl mx-auto px-6 h-14 flex items-center justify-between">

        {/* Logo */}
        <Link to="/" className="flex items-center gap-2.5 group">
          <div className="w-7 h-7 rounded-lg bg-accent/10 border border-accent/30 flex items-center justify-center group-hover:border-accent/60 transition-colors">
            <Layers size={14} className="text-accent" />
          </div>
          <span className="font-semibold text-bright text-sm tracking-tight">
            Ayad<span className="text-accent">Cloud</span>
          </span>
        </Link>

        {/* Right side */}
        <div className="flex items-center gap-4">
          {user && (
            <div className="flex items-center gap-2 text-xs text-dim">
              <div className="w-6 h-6 rounded-full bg-muted border border-border flex items-center justify-center">
                <User size={11} className="text-dim" />
              </div>
              <span className="hidden sm:block truncate max-w-[160px]">{user.email}</span>
            </div>
          )}
          <button
            onClick={handleLogout}
            className="flex items-center gap-1.5 text-xs text-dim hover:text-text transition-colors px-2.5 py-1.5 rounded-lg hover:bg-muted"
          >
            <LogOut size={13} />
            <span>Logout</span>
          </button>
        </div>

      </div>
    </header>
  )
}
