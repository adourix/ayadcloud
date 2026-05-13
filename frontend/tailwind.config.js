/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"DM Sans"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'monospace'],
      },
      colors: {
        canvas:  '#080810',
        surface: '#0e0e1a',
        card:    '#13131f',
        border:  '#1e1e2e',
        muted:   '#2a2a3e',
        dim:     '#6b6b8a',
        text:    '#e2e2f0',
        bright:  '#ffffff',
        // Accent — electric teal
        accent: {
          DEFAULT: '#00e5b0',
          dim:     '#00b88a',
          glow:    'rgba(0,229,176,0.15)',
        },
        // Status colors
        running: '#00e5b0',
        stopped: '#f59e0b',
        failed:  '#f43f5e',
        building:'#818cf8',
        pending: '#818cf8',
      },
      boxShadow: {
        card:   '0 0 0 1px #1e1e2e, 0 4px 24px rgba(0,0,0,0.4)',
        glow:   '0 0 20px rgba(0,229,176,0.2)',
        'glow-sm': '0 0 10px rgba(0,229,176,0.15)',
      },
      animation: {
        'fade-up':    'fadeUp 0.4s ease forwards',
        'fade-in':    'fadeIn 0.3s ease forwards',
        'pulse-slow': 'pulse 3s ease-in-out infinite',
        'shimmer':    'shimmer 1.8s infinite',
        'spin-slow':  'spin 3s linear infinite',
      },
      keyframes: {
        fadeUp: {
          '0%':   { opacity: 0, transform: 'translateY(12px)' },
          '100%': { opacity: 1, transform: 'translateY(0)' },
        },
        fadeIn: {
          '0%':   { opacity: 0 },
          '100%': { opacity: 1 },
        },
        shimmer: {
          '0%':   { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
      },
    },
  },
  plugins: [],
}
