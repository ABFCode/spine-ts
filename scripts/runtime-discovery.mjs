// Shared local-runtime discovery for `pnpm doctor` and the real-browser
// benchmark. Discovery is read-only: it reports what is already installed and
// never downloads or mutates developer tooling.
import { accessSync, constants, existsSync, readdirSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { homedir } from 'node:os'

function executable(path) {
  if (!path || !existsSync(path)) return false
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Resolve a command from PATH without spawning a shell. */
export function findOnPath(command, envPath = process.env.PATH ?? '') {
  // pnpm/npm shims are .cmd files on native Windows; executable products are
  // usually .exe. Check both (plus the other standard PATHEXT forms) without
  // spawning a shell.
  const names = process.platform === 'win32'
    ? [command, `${command}.cmd`, `${command}.exe`, `${command}.bat`, `${command}.com`]
    : [command]
  for (const dir of envPath.split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = join(dir, name)
      if (executable(candidate)) return candidate
    }
  }
  return null
}

/** env override -> Playwright cache -> system/WSL browser. */
export function findChromium(opts = {}) {
  const env = opts.env ?? process.env
  const home = opts.home ?? homedir()
  const platform = opts.platform ?? process.platform
  if (env.SPINE_CHROME && executable(env.SPINE_CHROME)) return env.SPINE_CHROME

  const cache = join(home, '.cache', 'ms-playwright')
  if (existsSync(cache)) {
    const entries = readdirSync(cache).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    for (const entry of entries) {
      const candidates = platform === 'win32'
        ? [
            join(cache, entry, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
            join(cache, entry, 'chrome-win64', 'chrome.exe'),
            join(cache, entry, 'chrome-win', 'chrome.exe'),
          ]
        : platform === 'darwin'
          ? [
              join(cache, entry, 'chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
              join(cache, entry, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
              join(cache, entry, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
            ]
          : [
              join(cache, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
              join(cache, entry, 'chrome-linux64', 'chrome'),
              join(cache, entry, 'chrome-linux', 'headless_shell'),
              join(cache, entry, 'chrome-linux', 'chrome'),
            ]
      for (const candidate of candidates) {
        if (executable(candidate)) return candidate
      }
    }
  }

  const system = opts.system === false ? [] : platform === 'win32'
    ? ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe']
    : platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : [
          findOnPath('google-chrome', env.PATH),
          findOnPath('chromium', env.PATH),
          findOnPath('chromium-browser', env.PATH),
          '/usr/bin/google-chrome',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
        ]
  for (const candidate of system) {
    if (candidate && executable(candidate)) return candidate
  }
  return null
}

/** Find optional alternate runtimes, including explicit and portable paths. */
export function findRuntime(name, opts = {}) {
  const env = opts.env ?? process.env
  const home = opts.home ?? homedir()
  const override = env[`SPINE_${name.toUpperCase()}`]
  const candidates = name === 'bun'
    ? [
        override,
        findOnPath('bun', env.PATH),
        join(home, '.bun', 'bin', 'bun'),
        '/tmp/spine-runtimes/bun/bun-linux-x64/bun',
      ]
    : [
        override,
        findOnPath('deno', env.PATH),
        join(home, '.deno', 'bin', 'deno'),
        '/tmp/spine-runtimes/deno/deno',
      ]
  return candidates.find((candidate) => candidate && executable(candidate)) ?? null
}
