import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
          'vendor-motion': ['framer-motion'],
          'vendor-d3': ['d3-force'],
          'vendor-markdown': ['marked', 'dompurify'],
        },
      },
    },
    chunkSizeWarningLimit: 900,
  },
})
