import { readFileSync } from 'node:fs'
import { test, expect } from 'vitest'

test('browser OAuth callbacks reach the Worker and unknown pages are not served as the homepage', () => {
  const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')) as {
    assets?: { not_found_handling?: string; run_worker_first?: string[] }
  }

  expect(config.assets?.not_found_handling).toBe('none')
  expect(config.assets?.run_worker_first).toEqual(['/*', '!/assets/*'])
})
