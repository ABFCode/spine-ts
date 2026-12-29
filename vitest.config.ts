import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  // the examples import the package by its name, as a user does
  resolve: {
    alias: [
      { find: /^@abfcode\/spine$/, replacement: new URL('./src/index.ts', import.meta.url).pathname },
      { find: /^@abfcode\/spine\/(write|text)$/, replacement: new URL('./src/api/$1/index.ts', import.meta.url).pathname },
      { find: /^@abfcode\/spine\/(kindle|dom)$/, replacement: new URL('./src/api/$1.ts', import.meta.url).pathname },
    ],
  },
  test: {
    // jsdom provides a global DOMParser for the parser.
    environment: 'jsdom',
    // Interrupted mutation runs can leave complete test copies behind. Never
    // let those generated sandboxes multiply or destabilize the real suite.
    exclude: [...configDefaults.exclude, '.stryker-tmp/**'],
  },
})
