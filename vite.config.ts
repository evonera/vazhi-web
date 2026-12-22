import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { cloudflare } from '@cloudflare/vite-plugin'

// The Worker answers every address, so that unknown ones are real 404s. In
// development Vite serves its own modules, which must not reach the Worker.
const viteModules = ['!/@vite/*', '!/@react-refresh', '!/@id/*', '!/@fs/*', '!/src/*', '!/node_modules/*']

export default defineConfig(({ command }) => ({
  plugins: [react(), cloudflare({
    config: worker => {
      const first = worker.assets?.run_worker_first
      if (command === 'serve' && Array.isArray(first)) first.push(...viteModules)
    },
  })],
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
}))
