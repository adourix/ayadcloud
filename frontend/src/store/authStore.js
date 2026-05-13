import { create } from 'zustand'
import api from '../api/axios'

const useAuthStore = create((set) => ({
  token: localStorage.getItem('token') || null,
  user:  JSON.parse(localStorage.getItem('user') || 'null'),
  loading: false,
  error: null,

  login: async (email, password) => {
    set({ loading: true, error: null })
    try {
      const { data } = await api.post('/auth/login', { email, password })
      localStorage.setItem('token', data.token)
      localStorage.setItem('user', JSON.stringify(data.user))
      set({ token: data.token, user: data.user, loading: false })
      return { ok: true }
    } catch (err) {
      const msg = err.response?.data?.error || 'Login failed'
      set({ error: msg, loading: false })
      return { ok: false, error: msg }
    }
  },

  register: async (email, password) => {
    set({ loading: true, error: null })
    try {
      await api.post('/auth/register', { email, password })
      set({ loading: false })
      return { ok: true }
    } catch (err) {
      const msg = err.response?.data?.error || 'Registration failed'
      set({ error: msg, loading: false })
      return { ok: false, error: msg }
    }
  },

  logout: () => {
    localStorage.removeItem('token')
    localStorage.removeItem('user')
    set({ token: null, user: null })
  },

  clearError: () => set({ error: null }),
}))

export default useAuthStore
