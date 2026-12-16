import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

interface DesignNote { id: string; title: string; text: string; at: string }

/** Dev only: the design canvas's notes (design.html), kept in design-notes.json next to this file (gitignored).
 *  GET /__design/notes → the list; POST {id, title, text} → adds one; DELETE /__design/notes?at=<ISO> → removes it. */
function designNotes(): Plugin {
  return {
    name: 'design-notes',
    apply: 'serve',
    configureServer(server) {
      const file = join(server.config.root, 'design-notes.json')
      const read = (): DesignNote[] => {
        try {
          const list = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
          return Array.isArray(list) ? list : []
        } catch {
          return []
        }
      }
      const write = (list: DesignNote[]) => {
        writeFileSync(`${file}.tmp`, `${JSON.stringify(list, null, 2)}\n`)
        renameSync(`${file}.tmp`, file)
      }
      const send = (res: ServerResponse, status: number, body: unknown) => {
        res.statusCode = status
        res.setHeader('content-type', 'application/json')
        res.setHeader('cache-control', 'no-store')
        res.end(JSON.stringify(body))
      }
      const bodyOf = (req: IncomingMessage) =>
        new Promise<string>((resolve, reject) => {
          let data = ''
          req.setEncoding('utf8')
          req.on('data', (c: string) => {
            data += c
            if (data.length > 100_000) reject(new Error('too large'))
          })
          req.on('end', () => resolve(data))
          req.on('error', reject)
        })
      server.middlewares.use('/__design/notes', (req, res) => {
        void (async () => {
          try {
            const url = new URL(req.url ?? '/', 'http://localhost')
            if (req.method === 'GET') return send(res, 200, read())
            if (req.method === 'POST') {
              const b = JSON.parse(await bodyOf(req)) as Partial<DesignNote>
              if (typeof b.id !== 'string' || typeof b.text !== 'string' || !b.text.trim()) return send(res, 400, { error: 'need {id, title, text}' })
              const note: DesignNote = { id: b.id, title: typeof b.title === 'string' ? b.title : b.id, text: b.text.trim(), at: new Date().toISOString() }
              write([...read(), note])
              return send(res, 201, note)
            }
            if (req.method === 'DELETE') {
              const at = url.searchParams.get('at')
              if (!at) return send(res, 400, { error: 'need ?at=' })
              const list = read()
              const left = list.filter(n => n.at !== at)
              if (left.length !== list.length) write(left)
              return send(res, 200, left)
            }
            return send(res, 405, { error: 'GET, POST or DELETE' })
          } catch (err) {
            return send(res, 500, { error: String(err instanceof Error ? err.message : err) })
          }
        })()
      })
    },
  }
}

export default defineConfig({
  plugins: [designNotes()],
  // allowedHosts: a temporary Cloudflare tunnel, so a phone off this Wi-Fi can open the app for the demo video.
  server: { host: true, port: 5173, allowedHosts: ['.trycloudflare.com'] },
  build: { target: 'esnext' },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts', 'tools/**/*.test.ts'],
  },
})
