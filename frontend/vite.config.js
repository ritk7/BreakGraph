import { defineConfig } from 'vite'
import tailwind from '@tailwindcss/vite'

const proxy = { '/api': { target: 'http://127.0.0.1:8765', changeOrigin: true } }

export default defineConfig({
  plugins: [tailwind()],
  server: { host: '127.0.0.1', proxy },
  preview: { host: '127.0.0.1', proxy },
})
