import { useState, useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Mail, Lock, Loader, AlertCircle, CheckCircle, Layers } from 'lucide-react'
import useAuthStore from '../store/authStore'

export default function RegisterPage() {
  const nav = useNavigate()
  const { register, loading, error, clearError, token } = useAuthStore()
  const [email, setEmail]       = useState('')
  const [password, setPassword] = useState('')
  const [done, setDone]         = useState(false)

  useEffect(() => { if (token) nav('/') }, [token, nav])
  useEffect(() => () => clearError(), [clearError])

  async function submit(e) {
    e.preventDefault()
    const res = await register(email, password)
    if (res.ok) setDone(true)
  }

  return (
    <div className="min-h-screen bg-canvas flex flex-col items-center justify-center px-4">
      <div className="fixed inset-0 bg-[linear-gradient(rgba(0,229,176,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(0,229,176,0.03)_1px,transparent_1px)] bg-[size:48px_48px] pointer-events-none" />
      <div className="fixed top-0 left-1/2 -translate-x-1/2 w-[600px] h-[300px] bg-accent/5 blur-[120px] rounded-full pointer-events-none" />

      <div className="relative w-full max-w-sm animate-fade-up">
        <div className="flex items-center justify-center gap-2.5 mb-8">
          <div className="w-8 h-8 rounded-xl bg-accent/10 border border-accent/30 flex items-center justify-center">
            <Layers size={15} className="text-accent" />
          </div>
          <span className="font-semibold text-bright">Ayad<span className="text-accent">Cloud</span></span>
        </div>

        <div className="rounded-2xl border border-border bg-card shadow-card p-7">
          {done ? (
            <div className="text-center py-2">
              <div className="w-12 h-12 rounded-full bg-accent/10 border border-accent/20 flex items-center justify-center mx-auto mb-4">
                <CheckCircle size={22} className="text-accent" />
              </div>
              <h2 className="text-bright font-semibold mb-2">Account created!</h2>
              <p className="text-dim text-sm mb-5">You can now sign in to your dashboard.</p>
              <Link
                to="/login"
                className="block w-full py-2.5 rounded-xl bg-accent text-canvas text-sm font-semibold hover:bg-accent-dim transition-all text-center"
              >
                Go to login
              </Link>
            </div>
          ) : (
            <>
              <h1 className="text-xl font-semibold text-bright mb-1">Create account</h1>
              <p className="text-sm text-dim mb-6">Start deploying in minutes</p>

              <form onSubmit={submit} className="space-y-4">
                <Field icon={Mail} label="Email" type="email" value={email} onChange={setEmail} placeholder="you@example.com" disabled={loading} />
                <Field icon={Lock} label="Password" type="password" value={password} onChange={setPassword} placeholder="8+ characters" disabled={loading} />

                {error && (
                  <div className="flex items-center gap-2 rounded-xl bg-failed/10 border border-failed/20 px-3 py-2.5">
                    <AlertCircle size={13} className="text-failed shrink-0" />
                    <p className="text-xs text-failed/90">{error}</p>
                  </div>
                )}

              <button
  type="button"   // 👈 مهم جدًا
  onClick={submit}
  disabled={loading}
  className="w-full py-2.5 mt-1 rounded-xl bg-accent text-canvas text-sm font-semibold"
>
  {loading ? "Creating..." : "Create account"}
</button>
              </form>
            </>
          )}
        </div>

        {!done && (
          <p className="text-center text-sm text-dim mt-5">
            Already have an account?{' '}
            <Link to="/login" className="text-accent hover:underline">Sign in</Link>
          </p>
        )}
      </div>
    </div>
  )
}

function Field({ icon: Icon, label, value, onChange, type, placeholder, disabled }) {
  return (
    <div>
      <label className="block text-xs font-medium text-dim mb-1.5">{label}</label>
      <div className="relative">
        <Icon size={13} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-dim" />
        <input
          type={type} value={value} onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder} required disabled={disabled}
          className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-surface border border-border text-text text-sm placeholder:text-dim/40 focus:outline-none focus:border-accent/50 focus:ring-1 focus:ring-accent/20 transition-all disabled:opacity-50"
        />
      </div>
    </div>
  )
}
