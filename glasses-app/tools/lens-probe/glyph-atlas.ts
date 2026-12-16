// Captures the G2 lens font from the simulator, glyph by glyph, so rehearse mode can draw the lens exactly
// as the simulator does (same pixels, same advances and kerning). Run against the simulator on probe.html:
//   npx evenhub-simulator 'http://localhost:5173/probe.html?probe=ws://localhost:8811' --automation-port 9898
//   npm run lens:atlas
// Writes src/lens/g2-font.png (green glyphs on transparent, one cell each) and src/lens/g2-font.json.
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import glyphData from '../../src/lens/glyphs.json'
import type { TextSlotSpec } from '../../src/bridge/types'
import { connectProbe } from './probe-server'

const BANDS = [0, 72, 144, 216]
const CELL_H = 32 // a 27 px line plus room for descenders
const OVERHANG = 4 // ink may reach past the advance
const advances = glyphData.advances as Record<string, number>
const chars = Object.keys(advances).filter(c => c.trim() !== '' && !glyphData.blank.includes(c))
const CELL_W = Math.max(...chars.map(c => advances[c])) + 2 * OVERHANG
const COLS = 24
const rows = Math.ceil(chars.length / COLS)
const atlas = new Uint8Array(COLS * CELL_W * rows * CELL_H * 4)
const atlasW = COLS * CELL_W

const probe = await connectProbe({ port: 8811, simUrl: 'http://127.0.0.1:9898', timeoutMs: 60_000 })
const slots: TextSlotSpec[] = BANDS.map((y, i) => ({ name: `b${i}`, x: OVERHANG, y, width: 576 - OVERHANG, height: 40, padding: 0, capture: i === 3, initialText: ' ' }))
await probe.page(slots)
let leaks = 0
for (let i = 0; i < chars.length; i += 4) {
  const group = chars.slice(i, i + 4)
  await probe.set(Object.fromEntries(BANDS.map((_, b) => [`b${b}`, group[b] ?? ' '])))
  const img = await probe.screenshot(160)
  group.forEach((_c, b) => {
    const n = i + b
    const cx = (n % COLS) * CELL_W
    const cy = Math.floor(n / COLS) * CELL_H
    for (let y = 0; y < CELL_H; y++)
      for (let x = 0; x < img.width; x++) {
        const a = img.data[((BANDS[b] + y) * img.width + x) * 4 + 3]
        if (!a) continue
        if (x >= CELL_W) { leaks++; continue } // ink beyond the cell: report, don't wrap into the next one
        const o = ((cy + y) * atlasW + cx + x) * 4
        atlas[o + 1] = 255
        atlas[o + 3] = a
      }
  })
  process.stdout.write(`\r[atlas] ${Math.min(chars.length, i + 4)}/${chars.length}`)
}
console.log(leaks ? `\n[atlas] ${leaks} lit pixels fell outside their cell` : '\n[atlas] every glyph fits its cell')

function png(w: number, h: number, rgba: Uint8Array) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'ascii'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) Buffer.from(rgba.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}
writeFileSync(fileURLToPath(new URL('../../src/lens/g2-font.png', import.meta.url)), png(atlasW, rows * CELL_H, atlas))
writeFileSync(
  fileURLToPath(new URL('../../src/lens/g2-font.json', import.meta.url)),
  JSON.stringify({ source: 'evenhub-simulator lens screenshots, brightness 4, captured by tools/lens-probe/glyph-atlas.ts', capturedAt: new Date().toISOString(), cellW: CELL_W, cellH: CELL_H, originX: OVERHANG, cols: COLS, chars: chars.join('') }) + '\n',
)
console.log(`[atlas] wrote ${chars.length} glyphs, ${atlasW}×${rows * CELL_H}`)
await probe.close()
process.exit(0)
