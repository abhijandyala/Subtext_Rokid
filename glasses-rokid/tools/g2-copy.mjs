// Copies the Even G2 app's cue rules and audio frame format into lib/g2/, because an AIUI
// agent can't import from outside its own folder. The copies are generated, never edited:
//   npm run sync-g2      writes lib/g2/*.ts
//   npm test             (lib/g2-sync.test.ts) fails if a copy no longer matches its original
// Only two things change:
//   - import lines: paths get the .ts extension Ink and Node need, and an import mixing values
//     and `type` names is split in two (AIUI's TypeScript can't mix them);
//   - two TypeScript features Ink's compiler leaves in, so QuickJS refuses the whole module and
//     the page doesn't load (found with probes in aix preview, Dec 9; docs/rokid/aiui-notes.md):
//     class member modifiers (`private`, `readonly`, `public`, `protected`) are dropped, and an
//     optional parameter `name?: T` becomes `name: T | undefined`. Both only matter to tsc.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const ROKID = join(here, '..')
export const G2 = join(ROKID, '..', 'glasses-app', 'src')

/** [original under glasses-app/src, copy under glasses-rokid/lib/g2] */
export const FILES = [
  ['contract/events.ts', 'events.ts'],
  ['contract/audio-frame.ts', 'audio-frame.ts'],
  ['contract/settings.ts', 'settings.ts'],
  ['session/state.ts', 'state.ts'],
  ['session/derive.ts', 'derive.ts'],
  ['session/model.ts', 'model.ts'],
]

const PATHS = {
  '../contract/events': './events.ts',
  '../lens/view': '../view.ts',
  './derive': './derive.ts',
  './state': './state.ts',
}

function rewriteImport(line) {
  const m = /^import (type )?\{([^}]*)\} from '([^']+)'$/.exec(line)
  if (!m) return line
  const [, allType, names, from] = m
  const path = PATHS[from]
  if (!path) throw new Error(`g2-copy: no mapping for import '${from}'`)
  if (allType) return `import type {${names}} from '${path}'`
  const parts = names.split(',').map(s => s.trim()).filter(Boolean)
  const values = parts.filter(p => !p.startsWith('type '))
  const types = parts.filter(p => p.startsWith('type ')).map(p => p.slice(5))
  const out = []
  if (values.length) out.push(`import { ${values.join(', ')} } from '${path}'`)
  if (types.length) out.push(`import type { ${types.join(', ')} } from '${path}'`)
  return out.join('\n')
}

/** The copy's text for one original. */
const MODIFIERS = /^(\s+)((?:(?:private|public|protected|readonly)\s+)+)/
// A parameter right after "(" or ", " (not a property inside an inline { … } type).
const OPTIONAL_PARAM = /([(]|, )(\w+)\?: ([^,)]+)/g

export function copyOf(original, from) {
  const body = original
    .split('\n')
    .map(l => (l.startsWith('import ') ? rewriteImport(l) : l.replace(MODIFIERS, '$1').replace(OPTIONAL_PARAM, '$1$2: $3 | undefined')))
    .join('\n')
  return `// GENERATED from glasses-app/src/${from} by glasses-rokid/tools/g2-copy.mjs. Don't edit: change the\n// original, then run \`npm run sync-g2\`. lib/g2-sync.test.ts checks the copy still matches.\n${body}`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(join(ROKID, 'lib', 'g2'), { recursive: true })
  for (const [from, to] of FILES) {
    writeFileSync(join(ROKID, 'lib', 'g2', to), copyOf(readFileSync(join(G2, from), 'utf8'), from))
    console.log(`lib/g2/${to} ← glasses-app/src/${from}`)
  }
}
