import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // Proxy /api calls to backend during development
      '/api': {
        target: 'http://192.168.1.101:3000',
        changeOrigin: true,
      }
    }
  }
})
