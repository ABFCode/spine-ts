import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findChromium } from '../scripts/runtime-discovery.mjs'

describe('development environment doctor', () => {
  // spawns each tool to read its version, which is slow on a busy machine
  it('passes required checks and reports every optional runtime', { timeout: 30000 }, () => {
    const output = execFileSync(process.execPath, [resolve('scripts/doctor.mjs')], {
      cwd: resolve('.'),
      env: { ...process.env, TMPDIR: '/tmp' },
      encoding: 'utf8',
    })
    expect(output).toContain('OK       Node:')
    expect(output).toContain('OK       pnpm:')
    expect(output).toContain('OK       temporary directory:')
    expect(output).toContain('Java:')
    expect(output).toContain('epubcheck:')
    expect(output).toContain('Chromium:')
    expect(output).toContain('Bun:')
    expect(output).toContain('Deno:')
    expect(output).toContain('doctor: required prerequisites ready')
  })

  it('fails clearly when the pinned pnpm is not runnable', () => {
    const result = spawnSync(process.execPath, [resolve('scripts/doctor.mjs')], {
      cwd: resolve('.'),
      env: { ...process.env, PATH: '/usr/bin:/bin', TMPDIR: '/tmp' },
      encoding: 'utf8',
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('FAIL     pnpm: not runnable from PATH')
    expect(result.stderr).toContain('doctor: 1 required prerequisite failure(s)')
  })

  it('never offers a Windows Playwright browser to Linux/WSL', () => {
    const home = mkdtempSync(join(tmpdir(), 'spine-browser-discovery-'))
    try {
      const release = join(home, '.cache/ms-playwright/chromium-9999')
      const windows = join(release, 'chrome-win/chrome.exe')
      mkdirSync(join(release, 'chrome-win'), { recursive: true })
      writeFileSync(windows, '')
      chmodSync(windows, 0o755)
      expect(findChromium({ home, platform: 'linux', env: { PATH: '' }, system: false })).toBeNull()
      expect(findChromium({ home, platform: 'win32', env: { PATH: '' }, system: false })).toBe(windows)

      const linux = join(release, 'chrome-linux64/chrome')
      mkdirSync(join(release, 'chrome-linux64'), { recursive: true })
      writeFileSync(linux, '')
      chmodSync(linux, 0o755)
      expect(findChromium({ home, platform: 'linux', env: { PATH: '' }, system: false })).toBe(linux)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
