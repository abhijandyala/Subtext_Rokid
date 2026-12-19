// Rokid Step 3, card 04: what Railway relies on. Listening address, an absolute STATE_DIR (a volume at
// /data), a clean exit on SIGTERM, and the railway.json and package.json settings that go with them.
import { afterEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { startServer } from '../src/server'

const root = fileURLToPath(new URL('..', import.meta.url))
const fixture = join(root, 'fixtures/demo-talk.json')
const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c()
})

describe('listening address', () => {
  it('by default answers on IPv4 and IPv6 (Railway public and private networking)', async () => {
    const s = await startServer({ port: 0, ai: false, log: () => {}, token: undefined })
    cleanups.push(() => s.close())
    expect((await fetch(`http://127.0.0.1:${s.port}/health`)).status).toBe(200)
    expect((await fetch(`http://[::1]:${s.port}/health`)).status).toBe(200)
  })

  it('HOST narrows it to one address', async () => {
    const s = await startServer({ port: 0, host: '127.0.0.1', ai: false, log: () => {}, token: undefined })
    cleanups.push(() => s.close())
    expect((await fetch(`http://127.0.0.1:${s.port}/health`)).status).toBe(200)
    await expect(fetch(`http://[::1]:${s.port}/health`)).rejects.toThrow()
  })
})

describe('STATE_DIR as an absolute path', () => {
  it('creates the folder and keeps point ids there, as a Railway volume at /data would', async () => {
    const base = mkdtempSync(join(tmpdir(), 'speech-state-'))
    cleanups.push(() => rmSync(base, { recursive: true, force: true }))
    const stateDir = join(base, 'data') // absolute, and doesn't exist yet
    const s = await startServer({ port: 0, ai: false, log: () => {}, token: undefined, stateDir, preload: [fixture] })
    cleanups.push(() => s.close())
    await new Promise(r => setTimeout(r, 100))
    expect(existsSync(stateDir)).toBe(true)
    expect(readdirSync(stateDir).some(f => f.startsWith('point-ids-'))).toBe(true)
  })
})

describe('shutdown', () => {
  it('exits 0 on SIGTERM, with a socket still open', async () => {
    const tsx = join(root, 'node_modules/.bin/tsx')
    // No --env-file: nothing from .env, no token; STATE_DIR=off writes nothing.
    const child = spawn(tsx, ['src/main.ts', '--port', '0'], { cwd: root, env: { PATH: process.env.PATH, STATE_DIR: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', d => (out += d))
    child.stderr.on('data', d => (out += d))
    const exited = new Promise<number | null>(r => child.on('exit', code => r(code)))
    for (let i = 0; i < 200 && !/listening on ws:\/\/localhost:(\d+)/.test(out); i++) await new Promise(r => setTimeout(r, 25))
    const port = Number(/listening on ws:\/\/localhost:(\d+)/.exec(out)?.[1])
    expect(port).toBeGreaterThan(0)

    const ws = new WebSocket(`ws://127.0.0.1:${port}/session`)
    await new Promise(r => ws.on('open', r))
    const closed = new Promise(r => ws.on('close', r))
    const t0 = Date.now()
    child.kill('SIGTERM')
    expect(await exited).toBe(0)
    await closed
    expect(Date.now() - t0).toBeLessThan(3000)
    expect(out).toContain('SIGTERM: shutting down')
  }, 15_000)
})

describe('Railway settings', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const railway = JSON.parse(readFileSync(join(root, 'railway.json'), 'utf8'))

  it('pins Node to what the code needs (openai: 22+, --env-file-if-exists: 22.9+, vitest: 22.12+)', () => {
    expect(pkg.engines.node).toBe('>=22.12.0')
  })

  it('keeps a lockfile npm 10 (Node 22, which Railway runs) accepts for npm ci', () => {
    // npm 11 leaves out rolldown's optional @emnapi peers, and npm 10's `npm ci` then refuses the lockfile
    // ("Missing: @emnapi/core@2.0.0-beta.2"). Regenerate with npm 10 if this fails (see the Step 3 plan).
    const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
    expect(lock.packages['node_modules/@emnapi/core']).toBeDefined()
    expect(lock.packages['node_modules/@emnapi/runtime']).toBeDefined()
  })

  it('has tsx as a runtime dependency, since npm start runs it', () => {
    expect(pkg.dependencies.tsx).toBeDefined()
    expect(pkg.devDependencies.tsx).toBeUndefined()
    expect(pkg.scripts.start).toMatch(/^tsx /)
  })

  it('builds and starts speech-service from the repo root (it imports glasses-app/src/contract)', () => {
    expect(railway.build.buildCommand).toBe('npm ci --prefix speech-service')
    expect(railway.deploy.startCommand).toBe('cd speech-service && exec node --import tsx --env-file-if-exists=.env src/main.ts')
    expect(railway.deploy.healthcheckPath).toBe('/health')
    expect(railway.build.watchPatterns).toEqual(['/speech-service/**', '/glasses-app/src/contract/**'])
    const contract = readFileSync(join(root, 'src/contract.ts'), 'utf8')
    expect(contract).toContain("'../../glasses-app/src/contract/")
  })

  it('starts node itself, not through npm or a shell, so a stop exits cleanly instead of reading as a crash', () => {
    // Dec 16 and Dec 18, 2026: each deploy emailed "Deployment crashed" for the deployment it replaced. A
    // container stop sends SIGTERM to every process; the shell and npm around the service died on it before
    // the service's own handler (src/main.ts) could exit 0. `exec node` leaves the service as the only
    // process, and the same start, run as the package's start script, still works locally.
    const start = railway.deploy.startCommand
    expect(start).toMatch(/&& exec node /)
    expect(start).not.toMatch(/\bnpm\b/)
    expect(start).not.toMatch(/(^|&&)\s*(exec\s+)?tsx\b/) // tsx's own launcher is a parent process too
    expect(start).toContain('--import tsx')
    expect(start.split('exec ')[1]).toBe(`node --import tsx ${pkg.scripts.start.replace(/^tsx /, '')}`)
  })

  it('gives Railpack the same start command in railpack.json (it ignores railway.json and the root package.json has no start)', () => {
    // First deploy (Dec 4, 2026) failed with Railpack's "No start command detected": the uploaded folder's
    // top-level package.json is the repo root's, which has no start script, and Railway didn't hand
    // railway.json's startCommand to Railpack. railpack.json is copied to the folder's top level with railway.json.
    const railpack = JSON.parse(readFileSync(join(root, 'railpack.json'), 'utf8'))
    expect(railpack.deploy.startCommand).toBe(railway.deploy.startCommand)
  })

  it('installs speech-service in Railpack\'s build step, after its own commands (railway.json\'s buildCommand was ignored too)', () => {
    // Second deploy: Railpack ran only the root install, so the start failed with "tsx: not found".
    // "..." keeps Railpack's generated build commands (the source copy) and appends ours.
    const railpack = JSON.parse(readFileSync(join(root, 'railpack.json'), 'utf8'))
    expect(railpack.steps.build.commands).toEqual(['...', railway.build.buildCommand])
  })
})
