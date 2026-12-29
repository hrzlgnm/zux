// Copyright 2026 hrzlgnm
// SPDX-License-Identifier: MIT

import { svelte } from '@sveltejs/vite-plugin-svelte'
import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  // Coverage has to compile the components to count them, for the browser:
  // server output drops `$effect` bodies.
  plugins: [svelte()],
  environments: { ssr: { consumer: 'client' } },
  test: {
    // Playwright specs live in e2e/ and must not run under vitest.
    exclude: [...configDefaults.exclude, 'e2e/**'],
    reporters: ['default', 'junit'],
    outputFile: {
      junit: './test-results/junit.xml',
    },
    // Only with --coverage. Files no test loads count as uncovered.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{js,ts,svelte}'],
      exclude: ['src/**/*.test.ts'],
      reporter: ['text-summary', 'lcovonly'],
    },
  },
})
