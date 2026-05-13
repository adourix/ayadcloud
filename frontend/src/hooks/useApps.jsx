import { useState, useEffect, useCallback } from 'react'
import api from '../api/axios'

export function useApps() {
  const [apps, setApps]       = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError]     = useState(null)

  const fetchApps = useCallback(async () => {
    try {
      const { data } = await api.get('/apps')
      setApps(data)
      setError(null)
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to load apps')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchApps()
    // Poll every 5s to catch status changes (building → running)
    const id = setInterval(fetchApps, 5000)
    return () => clearInterval(id)
  }, [fetchApps])

  return { apps, loading, error, refetch: fetchApps }
}

export function useAppStatus(subdomain) {
  const [status, setStatus]   = useState(null)
  const [loading, setLoading] = useState(true)

  const fetch = useCallback(async () => {
    if (!subdomain) return
    try {
      const { data } = await api.get(`/apps/${subdomain}/status`)
      setStatus(data)
    } catch {
      // silently ignore — component may have unmounted
    } finally {
      setLoading(false)
    }
  }, [subdomain])

  useEffect(() => {
    fetch()
    const id = setInterval(fetch, 2000)
    return () => clearInterval(id)
  }, [fetch])

  return { status, loading, refetch: fetch }
}

export function useAppLogs(subdomain) {
  const [logs, setLogs]       = useState([])
  const [loading, setLoading] = useState(true)

  const fetch = useCallback(async () => {
    if (!subdomain) return
    try {
      const { data } = await api.get(`/apps/${subdomain}/logs?lines=100`)
      const all = [
        ...(data.buildLogs   || []),
        ...(data.runtimeLogs?.length ? ['── runtime ──', ...data.runtimeLogs] : []),
      ]
      setLogs(all)
    } catch {
      // silent
    } finally {
      setLoading(false)
    }
  }, [subdomain])

  useEffect(() => {
    fetch()
    const id = setInterval(fetch, 2000)
    return () => clearInterval(id)
  }, [fetch])

  return { logs, loading, refetch: fetch }
}
