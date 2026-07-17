import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // jsdom provides a global DOMParser for the parser.
    environment: 'jsdom',
    // Interrupted mutation runs can leave complete test copies behind. Never
    // let those generated sandboxes multiply or destabilize the real suite.
    exclude: [...configDefaults.exclude, '.stryker-tmp/**'],
  },
})
