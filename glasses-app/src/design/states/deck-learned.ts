// Design states: Deck & what it learned. Inside a pitch, in the order a speaker meets it: the Deck tab
// (#/talk/:id/material) and its add screens (paste, note, sample), one source's screen, What it learned
// (#/talk/:id/outline) with fixes, Facts that disagree (#/talk/:id/conflicts), Team (#/talk/:id/team), and
// Before you start (#/talk/:id/before-start, from Start's "What's recorded ›"). Each is a DesignState
// (../types.ts) over the base world (../world.ts): the Campus Crate pitch, changed by the helpers below.
import type { Correction, SourceDetail, SourceSummary, SourceUnit } from '../../phone/api'
import { click, open, sleep, typeInto, waitFor } from '../helpers'
import type { DesignState } from '../types'
import {
  ABHI,
  ago,
  CAMPUS,
  campusPrep,
  correction,
  DECK,
  MAYA,
  CAMPUS_SLIDES,
  ORDERS_CONFLICT,
  prepEmpty,
  prepPending,
  slideImage,
  type ApiWorld,
  type Conflict,
  type Teammate,
} from '../world'

const P = `#/talk/${CAMPUS}`
type Edit = (w: ApiWorld) => void
/** Several world edits in a row, as one state `api`. */
const using = (...edits: Edit[]) => (w: ApiWorld) => {
  for (const e of edits) e(w)
}

// ── extra material for Campus Crate ─────────────────────────────────────────

const SCRIPT = 'src-campus-script'
const PPTX = 'src-campus-pptx'
const SCANNED = 'src-campus-scanned'
const DOCX = 'src-campus-docx'
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/** Maya's spoken script, as pasted (pasteToUnits: "Notes:" paragraphs are her own reminders). Two numbers
 *  disagree with the deck on purpose: 15 vs 20 minutes, 4,000 vs 4,100 students. */
const SCRIPT_PARAS = [
  'Hi, I’m Maya, and this is Campus Crate. Quick question: who here has run out of milk at eleven at night?',
  'Students lose more than three hours a week to errands. The nearest supermarket is 2.4 miles away, and 68% of first-years don’t have a car.',
  'So we built a dark store on campus. Student couriers on e-bikes deliver to any dorm in 15 minutes, for $1.99, no minimum.',
  'Ten weeks in, 4,000 students have signed up and we’re doing 1,200 orders a week. 41% order again within a week.',
  'Notes: pause after the orders number. Look at the judges, not the slide.',
  'Every order makes us $4.10 after the courier is paid. We break even at 2,000 orders a week.',
  'We’re raising $500K to open three more campuses by next fall.',
]
const SCRIPT_UNITS: SourceUnit[] = SCRIPT_PARAS.map((p, i) =>
  p.startsWith('Notes: ') ? { ref: `notes ${i + 1}`, kind: 'speaker_notes', text: p.slice(7), readable: true } : { ref: `para ${i + 1}`, kind: 'paragraph', text: p, readable: true },
)

const summaryOf = (d: SourceDetail, over: Partial<SourceSummary> = {}): SourceSummary => ({
  source_id: d.source_id,
  name: d.name,
  format: d.format,
  revision: d.revision,
  units: d.units.length,
  unreadable: d.units.filter(u => !u.readable).length,
  preview: d.units.find(u => u.readable && u.text)?.text.replace(/\n/g, ' ').slice(0, 140) ?? '',
  updated_at: d.updated_at,
  cover: null,
  ...over,
})
const addSource = (w: ApiWorld, d: SourceDetail, over: Partial<SourceSummary> = {}) => {
  w.sourceDetails[d.source_id] = d
  w.sources[CAMPUS] = [...(w.sources[CAMPUS] ?? []).filter(s => s.source_id !== d.source_id), summaryOf(d, over)]
}

/** The pasted script (text, version 1). */
const withScript: Edit = w => addSource(w, { source_id: SCRIPT, name: 'Campus Crate · script', format: 'text', revision: 1, updated_at: ago(70), units: structuredClone(SCRIPT_UNITS) })
/** The investor version of the deck as a PowerPoint, uploaded twice (version 2); no cover picture. */
const withPptx: Edit = w => {
  // A slide's speaker notes come right after it ("notes 4"), as pptxToUnits reads them.
  const units: SourceUnit[] = ['Campus Crate\nGroceries to your dorm in 20 minutes', 'Problem\n3+ hours a week on errands', 'Solution\nA dark store on campus', 'Traction\n1,200 orders a week', 'Business model\n$4.10 contribution per order', 'Team\nMaya, Abhi and 14 couriers', 'The ask\n$500K pre-seed'].flatMap(
    (text, i): SourceUnit[] => [
      { ref: `slide ${i + 1}`, kind: 'slide', text, readable: true },
      ...(i === 3 ? [{ ref: 'notes 4', kind: 'speaker_notes' as const, text: 'Say the repeat rate slowly.', readable: true }] : []),
    ],
  )
  addSource(w, { source_id: PPTX, name: 'Campus Crate · investor version', format: 'pptx', revision: 2, updated_at: ago(45), units, pages: [] })
}
/** The PowerPoint's slides as the phone drew them at upload (office-draw.ts), one picture per slide. */
const withPptxPictures: Edit = w => {
  const slides = CAMPUS_SLIDES.slice(0, 7)
  w.sourceDetails[PPTX].pages = slides.map((_, i) => i)
  w.pageImages[PPTX] = slides.map((sl, i) => slideImage(sl, i + 1, '#2f6fdb'))
}
/** A scanned PDF: three pages that are only pictures, none of it readable, no picture saved. */
const withScanned: Edit = w =>
  addSource(w, {
    source_id: SCANNED,
    name: 'Press clippings (scanned)',
    format: 'pdf',
    revision: 1,
    updated_at: ago(12),
    units: [1, 2, 3].map((n): SourceUnit => ({ ref: `page ${n}`, kind: 'page', text: '', readable: false })),
    pages: [],
  })
/** The deck with gaps: slide 8 is a picture (can't be read), and a blank slide 9 was left in (empty). */
const withGaps: Edit = w => {
  const d = w.sourceDetails[DECK]
  d.units = d.units.map(u => (u.ref === 'slide 8' ? { ...u, text: '', readable: false } : u))
  d.units.push({ ref: 'slide 9', kind: 'slide', text: '', readable: true })
  d.pages = d.units.map((_, i) => i)
  w.pageImages[DECK] = [...w.pageImages[DECK].slice(0, 8), slideImage({ kicker: '', title: '', lines: [] }, 9)]
  w.sources[CAMPUS] = w.sources[CAMPUS].map(s => (s.source_id === DECK ? { ...s, units: d.units.length, unreadable: 1 } : s))
  const p = w.prep[CAMPUS]
  if (p.prep) p.prep.unreadable = [{ source_id: DECK, revision: 1, ref: 'slide 8' }]
}
/** Nothing uploaded yet, nothing learned. */
const emptyDeck: Edit = w => {
  w.sources[CAMPUS] = []
  w.prep[CAMPUS] = prepEmpty()
}
/** The script as a Word file, laid out as pages (docx-preview) from a .docx built here with JSZip. The file
 *  route answers after a short delay, by which time the document is built (JSON is read at answer time). */
const withDocx: Edit = w => {
  addSource(w, { source_id: DOCX, name: 'Campus Crate · script (Word)', format: 'docx', revision: 1, updated_at: ago(30), units: structuredClone(SCRIPT_UNITS), file: true })
  let data = ''
  void scriptDocx().then(b => (data = b), err => console.warn('[design] docx not built', err))
  w.routes.push({ method: 'GET', path: `/talks/:id/sources/${DOCX}/file`, reply: { delayMs: 1200, body: { mime: DOCX_MIME, get data() { return data } } } })
}

async function scriptDocx(): Promise<string> {
  const { default: JSZip } = await import('jszip')
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const para = (t: string, bold = false, size = 24) => `<w:p><w:pPr><w:spacing w:after="200"/></w:pPr><w:r><w:rPr>${bold ? '<w:b/>' : ''}<w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`
  const body = [para('Campus Crate · demo day script', true, 36), ...SCRIPT_PARAS.map(p => para(p))].join('')
  const zip = new JSZip()
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`)
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  return zip.generateAsync({ type: 'base64' })
}

/** The sample pitch's PDF (public/fixtures) never arrives, or isn't there. Patches this frame's fetch before
 *  the mock is installed, so the mock passes other URLs on to this. */
const fixture = (file: string, mode: 'hang' | 'missing'): Edit => () => {
  const real = window.fetch.bind(window)
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (href.includes(`/fixtures/${file}`)) return mode === 'hang' ? new Promise<Response>(() => {}) : Promise.resolve(new Response('Not found', { status: 404 }))
    return real(input, init)
  }
}

/** A stand-in microphone for "Say it" (voice.ts): getUserMedia and MediaRecorder answer without a real mic.
 *  `finish` false: the clip never ends, so "Recording…" stays. true: a clip ends at once and goes to the
 *  laptop, whose voice route (mock.ts) heard "twelve hundred". */
const fakeMic = (finish: boolean): Edit => () => {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [] }) } })
  class FakeRecorder {
    state: 'inactive' | 'recording' = 'inactive'
    mimeType = 'audio/webm'
    ondataavailable: ((e: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null
    start() {
      this.state = 'recording'
      if (finish) setTimeout(() => this.stop(), 50)
    }
    stop() {
      if (!finish || this.state !== 'recording') return
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob(['clip'], { type: 'audio/webm' }) })
      this.onstop?.()
    }
  }
  ;(window as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder
}

// ── what it learned, conflicts ──────────────────────────────────────────────

const deckRef = (n: number, excerpt: string) => ({ source_id: DECK, revision: 1, ref: `slide ${n}`, excerpt })
const scriptRef = (n: number, excerpt: string) => ({ source_id: SCRIPT, revision: 1, ref: `para ${n}`, excerpt })
const SIGNUPS: Conflict = {
  conflict_id: 'cf-signups',
  subject: 'Students signed up',
  options: [
    { value: '4,100', source: deckRef(4, '4,100 students signed up in 10 weeks') },
    { value: '4,000', source: scriptRef(4, '4,000 students have signed up') },
  ],
  version: 1,
  decision: null,
}
const DELIVERY: Conflict = {
  conflict_id: 'cf-delivery',
  subject: 'Delivery time',
  options: [
    { value: '20 minutes', source: deckRef(3, '20-minute delivery to any dorm') },
    { value: '15 minutes', source: scriptRef(3, 'deliver to any dorm in 15 minutes') },
  ],
  version: 1,
  decision: null,
}
const conflicts = (list: Conflict[]): Edit => w => {
  w.prep[CAMPUS] = campusPrep({ conflicts: structuredClone(list), unresolved: list.filter(k => !k.decision).length })
}
const pointFix = (point_id: string, over: Partial<Correction>): Correction => correction({ correction_id: `cr-${point_id}`, conflict_id: null, point_id, ...over })

// ── team ────────────────────────────────────────────────────────────────────

const mate = (user: number, name: string, status: Teammate['status'], hoursAgo: number, to = MAYA): Teammate => ({ user, name, recipient_presenter_id: to, status, paired_at: ago(60 * hoursAgo) })
/** Just made: Maya alone, no time limit, no teammates, her Telegram not linked. */
const soloTeam: Edit = w => {
  w.talks = w.talks.map(t => (t.talk_id === CAMPUS ? { ...t, presenters: [{ presenter_id: MAYA, name: 'Maya', wears_glasses: true }], wearer_presenter_id: MAYA, time_limit_s: null, section_budgets: [] } : t))
  w.teammates[CAMPUS] = []
  w.speaker[CAMPUS] = { linked: false }
}

/** A QR-looking picture for the invite (not a real code: the canvas only needs its look). */
function fakeQr(): string {
  const n = 29
  let seed = 20261216
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed / 0x7fffffff)
  const cells: string[] = []
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const corner = (x < 8 && y < 8) || (x >= n - 8 && y < 8) || (x < 8 && y >= n - 8)
      let dark: boolean
      if (corner) {
        const fx = x < 8 ? x : x - (n - 7)
        const fy = y < 8 ? y : y - (n - 7)
        dark = fx >= 0 && fx <= 6 && fy >= 0 && fy <= 6 && (fx === 0 || fx === 6 || fy === 0 || fy === 6 || (fx >= 2 && fx <= 4 && fy >= 2 && fy <= 4))
      } else if (x === 6 || y === 6) dark = (x + y) % 2 === 0
      else dark = rnd() < 0.48
      if (dark) cells.push(`M${x + 2} ${y + 2}h1v1h-1z`)
    }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + 4} ${n + 4}" shape-rendering="crispEdges"><rect width="${n + 4}" height="${n + 4}" fill="#fff"/><path fill="#000" d="${cells.join('')}"/></svg>`
}

// ── steps after mount ───────────────────────────────────────────────────────

/** Open one point of What it learned and press one of its buttons (`point`: text in that point, e.g. 'Orders · 1,200'). */
async function onPoint(doc: Document, point: string, label: string) {
  const li = await waitFor(doc, '.ph-point', point)
  const find = () => [...li.querySelectorAll('button')].find(x => x.textContent?.trim() === label)
  // A point's actions show once it's opened (tap the point).
  if (!find()) {
    li.querySelector<HTMLElement>('.dl-point-head')?.click()
    await sleep(60)
  }
  const b = find()
  if (!b) throw new Error(`[design] no “${label}” on “${point}”`)
  b.click()
  await sleep(120)
}

/** Pick the deck in the Deck tab's (hidden) file input, as if chosen in the file picker. */
async function pickDeck(doc: Document) {
  const input = await waitFor<HTMLInputElement>(doc, '.dl-tab input[type=file]')
  const res = await fetch(`${import.meta.env.BASE_URL}fixtures/demo-day-pitch.pdf`)
  const file = new File([await res.arrayBuffer()], 'Campus-Crate-demo-day.pdf', { type: 'application/pdf' })
  const dt = new DataTransfer()
  dt.items.add(file)
  input.files = dt.files
  input.dispatchEvent(new Event('change'))
  await waitFor(doc, '.dl-status', /Drawing page|Saving/, 15000)
}

/** Click a two-tap button whose first tap reverts after 5 s, and keep it armed (drop that one timer). */
async function armAndHold(doc: Document, selector: string, text: string) {
  const btn = await waitFor(doc, selector, text)
  const win = doc.defaultView as Window & typeof globalThis
  const real = win.setTimeout
  win.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => (ms === 5000 ? 0 : (real as (...a: unknown[]) => number)(fn, ms, ...args))) as typeof win.setTimeout
  try {
    btn.click()
  } finally {
    win.setTimeout = real
  }
  await sleep(60)
}

// ── the states ──────────────────────────────────────────────────────────────

export const states: DesignState[] = [
  // Deck tab
  {
    id: 'deck-empty',
    group: 'deck-learned',
    title: 'Deck · nothing uploaded',
    route: `${P}/material`,
    api: using(emptyDeck),
    note: 'A new pitch: no files, nothing learned; Done goes home.',
  },
  {
    id: 'deck-formats-open',
    group: 'deck-learned',
    title: 'Deck · what can I add?',
    route: `${P}/material`,
    api: using(emptyDeck),
    after: d => open(d, 'details.dl-formats', 'What can I add?').then(() => {}),
  },
  {
    id: 'deck-uploading',
    group: 'deck-learned',
    title: 'Deck · reading your deck',
    route: `${P}/material`,
    api: using(emptyDeck, w => void w.routes.push({ method: 'PUT', path: '/talks/:id/sources/:sid/pages/:idx', reply: 'hang' })),
    after: pickDeck,
    note: 'The real PDF read by pdf.js; saving the first page picture never answers, so it stays mid-way.',
  },
  {
    id: 'deck-sample-loading',
    group: 'deck-learned',
    title: 'Sample pitch · loading',
    route: `${P}/add/sample-pitch`,
    api: using(emptyDeck, fixture('demo-day-pitch.pdf', 'hang')),
    note: 'The sample PDF never arrives (this frame never reports ready).',
  },
  {
    id: 'deck-sample-failed',
    group: 'deck-learned',
    title: 'Sample pitch · couldn’t load',
    route: `${P}/add/sample-pitch`,
    api: using(emptyDeck, fixture('demo-day-pitch.pdf', 'missing')),
  },
  {
    id: 'deck-paste-text',
    group: 'deck-learned',
    title: 'Paste text',
    route: `${P}/paste`,
  },
  {
    id: 'deck-paste-filled',
    group: 'deck-learned',
    title: 'Paste text · script pasted',
    route: `${P}/paste`,
    after: async d => {
      await typeInto(d, '.ph-main input', 'Campus Crate · script')
      await typeInto(d, '.ph-main textarea', SCRIPT_PARAS.join('\n\n'))
    },
  },
  {
    id: 'deck-paste-note',
    group: 'deck-learned',
    title: 'Add a note',
    route: `${P}/paste/note`,
  },
  {
    id: 'deck-with-files',
    group: 'deck-learned',
    title: 'Deck · three files',
    route: `${P}/material`,
    api: using(withScript, withPptx),
    note: 'A PDF (its cover), pasted text and a PowerPoint (their first words); points learned, so Done goes to Start.',
  },
  {
    id: 'deck-unreadable-file',
    group: 'deck-learned',
    title: 'Deck · files that can’t be read',
    route: `${P}/material`,
    api: using(withGaps, withScanned),
    note: 'The deck has one picture-only slide; a scanned PDF has no text at all.',
  },
  // One source
  {
    id: 'deck-source-pdf',
    group: 'deck-learned',
    title: 'Source · PDF slide by slide',
    route: `${P}/source/${DECK}`,
    api: using(withGaps),
    note: 'Slide 8 is a picture (can’t be read), slide 9 is blank.',
  },
  {
    id: 'deck-source-type-page',
    group: 'deck-learned',
    title: 'Source · typing a slide’s text',
    route: `${P}/source/${DECK}`,
    api: using(withGaps),
    after: d => click(d, '.ph-unit button', 'Type its text').then(() => {}),
  },
  {
    id: 'deck-source-saved-at',
    group: 'deck-learned',
    title: 'Source · saved, opened at slide 4',
    route: `${P}/source/${DECK}?read=${encodeURIComponent('8 slides: 8 with text')}&at=${encodeURIComponent('slide 4')}`,
    note: '?read= says Saved; ?at= (a link from What it learned) marks slide 4. Its “What the AI reads” fold stays shut: the app opens only a fold around the slide (a Word file’s), not the slide’s own.',
  },
  {
    id: 'deck-source-text',
    group: 'deck-learned',
    title: 'Source · pasted text',
    route: `${P}/source/${SCRIPT}`,
    api: using(withScript),
  },
  {
    id: 'deck-paste-replace',
    group: 'deck-learned',
    title: 'Source · edit as a new version',
    route: `${P}/paste/replace/${SCRIPT}`,
    api: using(withScript),
  },
  {
    id: 'deck-source-docx',
    group: 'deck-learned',
    title: 'Source · Word file as pages',
    route: `${P}/source/${DOCX}`,
    api: using(withDocx),
    note: 'The pages appear about a second late (docx-preview lays them out on the phone).',
  },
  {
    id: 'deck-source-pptx',
    group: 'deck-learned',
    title: 'Source · PowerPoint with speaker notes',
    route: `${P}/source/${PPTX}`,
    api: using(withPptx, withPptxPictures),
    note: 'Each slide as the phone drew it at upload, its text folded under it; slide 4’s speaker notes show as “your notes”. Version 2.',
  },
  {
    id: 'deck-source-remove-armed',
    group: 'deck-learned',
    title: 'Source · remove, tap again',
    route: `${P}/source/${SCRIPT}`,
    api: using(withScript),
    after: d => click(d, 'button.danger', 'Remove file').then(() => {}),
  },
  {
    id: 'deck-flash-removed',
    group: 'deck-learned',
    title: 'Deck · file removed',
    route: `${P}/material?flash=${encodeURIComponent('Removed “Campus Crate · script”.')}`,
    api: using(withPptx),
  },
  {
    id: 'deck-source-removed',
    group: 'deck-learned',
    title: 'Source · removed',
    route: `${P}/source/src-campus-gone`,
  },

  // What it learned
  {
    id: 'learned-no-deck',
    group: 'deck-learned',
    title: 'What it learned · no deck yet',
    route: `${P}/outline`,
    api: using(emptyDeck),
  },
  {
    id: 'learned-reading',
    group: 'deck-learned',
    title: 'What it learned · reading',
    route: `${P}/outline`,
    api: w => void (w.prep[CAMPUS] = prepPending()),
    note: 'Looks again every 1.5 s while the assistant reads.',
  },
  {
    id: 'learned-waiting',
    group: 'deck-learned',
    title: 'What it learned · assistant offline',
    route: `${P}/outline`,
    api: w => {
      w.prep[CAMPUS] = prepEmpty({ assistant: 'offline' })
      if (w.health) w.health.assistant = 'offline'
    },
  },
  {
    id: 'learned-no-assistant',
    group: 'deck-learned',
    title: 'What it learned · no assistant',
    route: `${P}/outline`,
    api: w => {
      w.prep[CAMPUS] = prepEmpty({ assistant: 'off' })
      if (w.health) w.health.assistant = 'off'
    },
  },
  {
    id: 'learned-flash',
    group: 'deck-learned',
    title: 'What it learned · deck just read',
    route: `${P}/outline?flash=${encodeURIComponent('Deck read (8 slides: 8 with text).')}`,
    note: 'Where New pitch lands after the upload.',
  },
  {
    id: 'learned-points',
    group: 'deck-learned',
    title: 'What it learned · points',
    route: `${P}/outline`,
    api: using(withGaps),
    note: '11 points in 6 sections, each linked to its slide; slide 8 couldn’t be read.',
  },
  {
    id: 'learned-fixing',
    group: 'deck-learned',
    title: 'What it learned · fixing a point',
    route: `${P}/outline`,
    after: d => onPoint(d, 'Orders · 1,200', 'Fix'),
  },
  {
    id: 'learned-fix-readback',
    group: 'deck-learned',
    title: 'What it learned · confirm a fix',
    route: `${P}/outline`,
    after: async d => {
      await onPoint(d, 'Orders · 1,200', 'Fix')
      await typeInto(d, '.ph-point .ph-editing input', 'Orders · 1,250 a week')
      await click(d, '.ph-point .ph-editing button', 'Check')
    },
  },
  {
    id: 'learned-drop-readback',
    group: 'deck-learned',
    title: 'What it learned · stop using a point',
    route: `${P}/outline`,
    after: d => onPoint(d, 'Next · second dark store', 'Don’t use'),
  },
  {
    id: 'learned-done-blocked',
    group: 'deck-learned',
    title: 'What it learned · Done during a fix',
    route: `${P}/outline`,
    after: async d => {
      await onPoint(d, 'Orders · 1,200', 'Fix')
      await click(d, '.ph-donebar button', 'Looks right')
      await waitFor(d, '.ph-donebar [role=status]', 'Finish or cancel')
    },
    note: 'Done with a Fix still open: the bar asks to finish or cancel it first.',
  },
  {
    id: 'learned-corrections',
    group: 'deck-learned',
    title: 'What it learned · fixes saved, sent, in use',
    route: `${P}/outline`,
    api: w => {
      w.prep[CAMPUS].corrections = [
        pointFix('pt-orders', { resolution: 'custom_value', value: 'Orders · 1,250 a week', status: 'sent', at: Date.now() - 40_000 }),
        pointFix('pt-fee', { resolution: 'custom_value', value: 'Pricing · $1.99 delivery, free over $25', status: 'in_use', at: Date.now() - 3_600_000 }),
        pointFix('pt-store2', { resolution: 'exclude', option_index: null, status: 'saved', at: Date.now() - 10_000 }),
      ]
    },
    note: 'Looks again every 1.5 s while a fix is saved or sent.',
  },
  {
    id: 'learned-simulated',
    group: 'deck-learned',
    title: 'What it learned · simulated assistant',
    route: `${P}/outline`,
    api: using(withScript, w => {
      w.prep[CAMPUS] = campusPrep({ simulated: true, conflicts: [structuredClone(ORDERS_CONFLICT), structuredClone(SIGNUPS)], unresolved: 2 })
      if (w.health) w.health.assistant_simulated = true
    }),
    note: 'The SIMULATED banner, the AI simulated pill, and 2 facts that disagree.',
  },

  // Facts that disagree
  {
    id: 'conflicts-checking',
    group: 'deck-learned',
    title: 'Facts that disagree · checking',
    route: `${P}/conflicts`,
    api: w => void (w.prep[CAMPUS] = prepPending()),
  },
  {
    id: 'conflicts-none',
    group: 'deck-learned',
    title: 'Facts that disagree · none',
    route: `${P}/conflicts`,
    api: conflicts([]),
  },
  {
    id: 'conflicts-unresolved',
    group: 'deck-learned',
    title: 'Facts that disagree · three open',
    route: `${P}/conflicts`,
    api: using(withScript, conflicts([ORDERS_CONFLICT, SIGNUPS, DELIVERY])),
    note: 'The deck against itself (slides 4 and 7), and the deck against the script.',
  },
  {
    id: 'conflicts-confirm',
    group: 'deck-learned',
    title: 'Facts that disagree · confirm a choice',
    route: `${P}/conflicts`,
    api: using(withScript, conflicts([ORDERS_CONFLICT, SIGNUPS])),
    after: d => click(d, '.ph-option button[aria-label^="Use 1,200"]').then(() => {}),
  },
  {
    id: 'conflicts-other-value',
    group: 'deck-learned',
    title: 'Facts that disagree · another value',
    route: `${P}/conflicts`,
    api: using(withScript, conflicts([ORDERS_CONFLICT, SIGNUPS])),
    after: d => click(d, '.dl-fact button', 'Other value').then(() => {}),
  },
  {
    id: 'conflicts-voice-recording',
    group: 'deck-learned',
    title: 'Facts that disagree · saying a value',
    route: `${P}/conflicts`,
    api: using(withScript, conflicts([ORDERS_CONFLICT, SIGNUPS]), fakeMic(false)),
    after: d => click(d, '.dl-fact button', 'Say it').then(() => {}),
    note: 'After “Say it”: recording until Done (it stops by itself after 6 s). The microphone is a stand-in here.',
  },
  {
    id: 'conflicts-voice-readback',
    group: 'deck-learned',
    title: 'Facts that disagree · what you said',
    route: `${P}/conflicts`,
    api: using(withScript, conflicts([ORDERS_CONFLICT, SIGNUPS]), fakeMic(true)),
    after: async d => {
      await click(d, '.dl-fact button', 'Say it')
      await waitFor(d, '.ph-readback', 'You said')
    },
    note: 'The laptop heard “twelve hundred” and proposes the deck’s 1,200: read back, saved only on Confirm.',
  },
  {
    id: 'conflicts-stale',
    group: 'deck-learned',
    title: 'Facts that disagree · changed in Telegram',
    route: `${P}/conflicts`,
    api: using(withScript, conflicts([ORDERS_CONFLICT, SIGNUPS]), w => {
      // A teammate settled it in Telegram a moment before Confirm: the laptop refuses the stale choice.
      w.routes.push({
        method: 'POST',
        path: '/talks/:id/corrections',
        reply: () => {
          const latest = correction({ option_index: 1, via: 'telegram', status: 'in_use', version: 2, at: Date.now() - 20_000 })
          const p = w.prep[CAMPUS]
          p.conflicts = p.conflicts.map(k => (k.conflict_id === ORDERS_CONFLICT.conflict_id ? { ...k, version: 2, decision: latest } : k))
          p.unresolved = p.conflicts.filter(k => !k.decision).length
          return { status: 409, body: { error: 'stale', latest } }
        },
      })
    }),
    after: async d => {
      await click(d, '.ph-option button[aria-label^="Use 1,200"]')
      await click(d, '.ph-readback button', 'Confirm')
      await waitFor(d, '[role=alert]', 'Telegram')
    },
  },
  {
    id: 'conflicts-resolved',
    group: 'deck-learned',
    title: 'Facts that disagree · all decided',
    route: `${P}/conflicts`,
    api: using(
      withScript,
      conflicts([
        { ...ORDERS_CONFLICT, version: 2, decision: correction({ option_index: 0, via: 'phone', status: 'in_use', at: Date.now() - 120_000 }) },
        { ...SIGNUPS, version: 2, decision: correction({ correction_id: 'cr-2', conflict_id: SIGNUPS.conflict_id, resolution: 'custom_value', option_index: null, value: '4,100 students', via: 'telegram', status: 'sent', at: Date.now() - 25_000 }) },
        { ...DELIVERY, version: 2, decision: correction({ correction_id: 'cr-3', conflict_id: DELIVERY.conflict_id, resolution: 'exclude', option_index: null, via: 'phone', status: 'in_use', at: Date.now() - 600_000 }) },
      ]),
      w => void (w.notion = { configured: true }),
    ),
    note: 'One per kind: a source’s value, your own value (from Telegram, sent), not used. Notion is set up.',
  },

  // Team
  {
    id: 'team-new',
    group: 'deck-learned',
    title: 'Team · just you, nothing set',
    route: `${P}/team`,
    api: using(soloTeam, w => void (w.prep[CAMPUS] = prepPending())),
    note: 'One presenter, no time limit, the outline still coming, no teammates.',
  },
  {
    id: 'team-full',
    group: 'deck-learned',
    title: 'Team · two presenters, timed',
    route: `${P}/team`,
    api: w => {
      w.teammates[CAMPUS] = [mate(5501, 'Abhi', 'active', 24), mate(5502, 'Priya', 'active', 6), mate(5503, 'Sam', 'removed', 30), mate(5504, 'Jordan', 'blocked', 50, ABHI)]
    },
    note: 'Maya wears the glasses; 4 minutes, every section budgeted; Maya’s Telegram is linked.',
  },
  {
    id: 'team-add-presenter',
    group: 'deck-learned',
    title: 'Team · adding a presenter',
    route: `${P}/team`,
    after: async d => {
      await click(d, 'button', 'Add a presenter')
      const last = [...d.querySelectorAll<HTMLInputElement>('input[aria-label="Presenter name"]')].at(-1)!
      last.value = 'Priya'
      last.dispatchEvent(new Event('input', { bubbles: true }))
      last.dispatchEvent(new Event('change', { bubbles: true })) // the section pickers take the new name
      await sleep(60)
    },
    note: 'A new row with Remove. Nothing is saved until “Save team and timing” (or Done).',
  },
  {
    id: 'team-saved',
    group: 'deck-learned',
    title: 'Team · saved',
    route: `${P}/team`,
    after: async d => {
      // The app redraws the tab 1.5 s after saving, which clears the message: skip that one timer here.
      const win = d.defaultView as Window & typeof globalThis
      const real = win.setTimeout
      win.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => (ms === 1500 ? 0 : (real as (...a: unknown[]) => number)(fn, ms, ...args))) as typeof win.setTimeout
      try {
        await click(d, 'button', 'Save team and timing')
        await waitFor(d, '.ui-note.ok', 'Saved')
      } finally {
        win.setTimeout = real
      }
    },
    note: 'After “Save team and timing”. The app redraws the tab 1.5 s later; this frame keeps the message.',
  },
  {
    id: 'team-invite',
    group: 'deck-learned',
    title: 'Team · teammate invite',
    route: `${P}/team`,
    api: w => void w.routes.push({ method: 'POST', path: '/talks/:id/invites', reply: { body: { url: 'https://t.me/subtext_notes_bot?start=inv_7Kq2Xb', qr_svg: fakeQr(), expires_at: new Date(Date.now() + 15 * 60_000).toISOString() } } }),
    after: async d => {
      // With teammates listed, the invite form opens first (one tap), then the invite is made.
      if (!d.querySelector('.dl-invite-form')) await click(d, 'button', 'Invite a teammate')
      await click(d, '.dl-invite-form button', 'Invite a teammate')
    },
    note: 'Checks every 2.5 s for the teammate joining.',
  },
  {
    id: 'team-speaker-link',
    group: 'deck-learned',
    title: 'Team · link your Telegram',
    route: `${P}/team`,
    api: w => void (w.speaker[CAMPUS] = { linked: false }),
    after: d => click(d, 'button', 'Make a link').then(() => {}),
  },
  {
    id: 'team-old-service',
    group: 'deck-learned',
    title: 'Team · older laptop service',
    route: `${P}/team`,
    api: w => {
      w.routes.push({ method: 'GET', path: '/talks/:id/speaker', reply: { status: 404, body: { error: 'not found' } } })
      w.routes.push({ method: 'GET', path: '/talks/:id/teammates', reply: { status: 503, body: { error: 'The Telegram bot isn’t running on the laptop.' } } })
    },
  },
  {
    id: 'team-delete-armed',
    group: 'deck-learned',
    title: 'Team · delete, tap again',
    route: `${P}/team`,
    after: d => armAndHold(d, 'button.danger', 'Delete this pitch'),
    note: 'The app disarms after 5 s; this frame keeps it armed.',
  },

  // From Start: what's recorded
  {
    id: 'before-start',
    group: 'deck-learned',
    title: 'Before you start · what’s recorded',
    route: `${P}/before-start`,
  },
]
