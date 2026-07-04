import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // jsdom provides a global DOMParser for the parser.
    environment: 'jsdom',
  },
})
