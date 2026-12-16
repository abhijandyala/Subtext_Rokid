// A new pitch, made on the phone (Rokid Step 5: upload deck → it learns your points and numbers → Start).
// The main button picks the deck: the pitch is created (named after the file unless a name is typed),
// the deck is read and saved, and the phone goes straight to "What it learned". "Try the sample pitch"
// does the same with the demo-day sample. One PUT /talks/:id (notes-service relays it to the assistant
// as talk_upsert), then the material. "Add material later" is the old way: create, then the Deck tab.
import type { PhoneApi, Talk } from './api'
import { h, render } from './dom'
import { icon } from './icons'
import { fileProblem, saveFile, saveSample, type MaterialContext } from './material'
import { nameFromFile } from './extract'

export interface NewTalkContext {
  api: PhoneApi
  go: (hash: string) => void
  /** Put a talk on the glasses; false while a talk is running. */
  useTalk: ((talkId: string, wearer: string | null) => boolean) | null
  running: () => boolean
}

/** Short random IDs. getRandomValues works on plain http (a phone on Wi-Fi); randomUUID doesn't. */
export function newId(prefix: string): string {
  const b = crypto.getRandomValues(new Uint8Array(5))
  return `${prefix}-${[...b].map(x => x.toString(16).padStart(2, '0')).join('')}`
}

/** What the service needs for a new pitch, from the form. `fallbackTitle` (the deck's file name) is used
 *  when no name is typed. Returns a problem to show instead, if any. */
export function newTalkBody(title: string, name: string, minutes: string, fallbackTitle = ''): { body: Record<string, unknown>; talkId: string; wearer: string } | string {
  const t = title.trim() || fallbackTitle.trim()
  const n = name.trim()
  if (!n) return 'Add your first name: you wear the glasses.'
  if (!t) return 'Give the pitch a name.'
  let limit: number | null = null
  if (minutes.trim()) {
    const m = Number(minutes)
    if (!Number.isFinite(m) || m < 1 || m > 240) return 'The time limit is in minutes, from 1 to 240. Or leave it empty.'
    limit = Math.round(m * 60)
  }
  const talkId = newId('talk')
  const wearer = newId('p')
  return {
    talkId,
    wearer,
    body: { title: t.slice(0, 120), presenters: [{ presenter_id: wearer, name: n.slice(0, 40), wears_glasses: true }], wearer_presenter_id: wearer, time_limit_s: limit },
  }
}

/** Where the New pitch screen goes once the deck is saved: what the assistant learned from it. */
export function learnedHash(talkId: string, read: string): string {
  return `#/talk/${encodeURIComponent(talkId)}/outline?flash=${encodeURIComponent(`Deck read (${read}).`)}`
}

export const SAMPLE_PITCH_TITLE = 'Campus Crate · demo day (sample)'

export function newTalkScreen(main: HTMLElement, c: NewTalkContext) {
  const name = h('input', { placeholder: 'Your first name', maxlength: '40', autocomplete: 'given-name' })
  const title = h('input', { placeholder: 'Optional: the deck’s file name is used', maxlength: '120', autocomplete: 'off' })
  const minutes = h('input', { type: 'number', inputmode: 'numeric', min: '1', max: '240', placeholder: 'e.g. 3', class: 'ph-secs' })
  const running = c.running()
  const onGlasses = h('input', { type: 'checkbox' })
  onGlasses.checked = !running && !!c.useTalk
  onGlasses.disabled = running || !c.useTalk
  const status = h('p', { class: 'ph-warn-text', role: 'status' })
  const fileIn = h('input', { type: 'file', accept: '.pdf,application/pdf,.pptx,.docx', class: 'ph-hidden' })
  const upload = h('button', { class: 'primary ph-big ph-wide' }, icon('Upload'), 'Upload your pitch deck')
  const sample = h('button', { class: 'ph-wide' }, 'Try the sample pitch')
  const later = h('button', { class: 'ph-linkish' }, 'Create it and add material later ›')
  const buttons = [upload, sample, later]
  const busy = (on: boolean, label?: string) => {
    for (const b of buttons) b.disabled = on
    if (label) status.className = 'ph-muted'
    if (label) status.textContent = label
  }

  /** Creates the pitch; returns its context for saving material, or null after showing why not. */
  async function create(fallbackTitle: string): Promise<MaterialContext | null> {
    const made = newTalkBody(title.value, name.value, minutes.value, fallbackTitle)
    if (typeof made === 'string') {
      status.className = 'ph-warn-text'
      status.textContent = made
      if (!name.value.trim()) name.focus()
      return null
    }
    busy(true, 'Creating your pitch…')
    try {
      await c.api.call<Talk>('PUT', `/talks/${encodeURIComponent(made.talkId)}`, made.body)
      if (onGlasses.checked) c.useTalk?.(made.talkId, made.wearer)
      return { api: c.api, talkId: made.talkId, go: c.go, next: (_id, read) => learnedHash(made.talkId, read) }
    } catch (err) {
      busy(false)
      status.className = 'ph-warn-text'
      status.textContent = `Couldn’t create it: ${err instanceof Error ? err.message : String(err)}`
      return null
    }
  }

  upload.addEventListener('click', () => {
    // Check the name first, so the picker doesn't open only to fail afterwards.
    if (!name.value.trim()) {
      status.className = 'ph-warn-text'
      status.textContent = 'Add your first name: you wear the glasses.'
      return void name.focus()
    }
    fileIn.click()
  })
  fileIn.addEventListener('change', async () => {
    const file = fileIn.files?.[0]
    fileIn.value = ''
    if (!file) return
    const problem = fileProblem(file)
    if (problem) return void ((status.className = 'ph-warn-text'), (status.textContent = problem))
    const mc = await create(nameFromFile(file.name))
    if (!mc) return
    await saveFile(mc, file, null, status)
    // Still here: reading or saving failed. The pitch exists; its Deck tab can try again.
    if (status.textContent && location.hash.startsWith('#/new')) {
      busy(false)
      status.className = 'ph-warn-text'
      render(status, status.textContent, ' ', h('a', { href: `#/talk/${encodeURIComponent(mc.talkId)}/material` }, 'Open the pitch'))
    }
  })
  sample.addEventListener('click', async () => {
    const mc = await create(SAMPLE_PITCH_TITLE)
    if (!mc) return
    await saveSample(mc, 'sample-pitch', null, status)
    if (location.hash.startsWith('#/new')) busy(false)
  })
  later.addEventListener('click', async () => {
    const mc = await create('')
    if (mc) c.go(`#/talk/${encodeURIComponent(mc.talkId)}/material`)
  })

  render(
    main,
    h('a', { href: '#/', class: 'ph-back' }, '‹ Pitches'),
    h('h1', null, 'New pitch'),
    h('p', { class: 'ph-lede' }, 'Upload your deck. Subtext learns your points and numbers, then you press Start.'),
    h(
      'section',
      { class: 'ph-card ph-grid' },
      h('label', null, 'Your first name (you wear the glasses)', name),
      h('label', null, 'Pitch name', title),
      h('label', null, 'Time limit in minutes (optional)', minutes),
      h('label', { class: 'ph-inline' }, onGlasses, 'Use it on the glasses'),
      running && h('p', { class: 'ph-muted' }, 'A pitch is running: the glasses stay on it until it ends.'),
      upload,
      fileIn,
      h('p', { class: 'ph-muted' }, 'A PDF works best: export it from Google Slides, Keynote, PowerPoint or Canva. PowerPoint and Word files work too.'),
      sample,
      status,
      later,
    ),
  )
  name.focus()
}

/** One tap from the pitches list (Rokid plan 5 #7): the sample pitch with a 2:00 limit, its deck saved the
 *  same way New pitch saves it, then "What it learned". Problems show in `status`. */
export async function createSamplePitch(c: Pick<NewTalkContext, 'api' | 'go' | 'useTalk' | 'running'>, status: HTMLElement): Promise<void> {
  const made = newTalkBody(SAMPLE_PITCH_TITLE, 'You', '2')
  if (typeof made === 'string') return void (status.textContent = made)
  status.textContent = 'Making the sample pitch…'
  try {
    await c.api.call<Talk>('PUT', `/talks/${encodeURIComponent(made.talkId)}`, made.body)
  } catch (err) {
    status.textContent = `Couldn’t create it: ${err instanceof Error ? err.message : String(err)}`
    return
  }
  if (!c.running()) c.useTalk?.(made.talkId, made.wearer)
  await saveSample({ api: c.api, talkId: made.talkId, go: c.go, next: (_id, read) => learnedHash(made.talkId, read) }, 'sample-pitch', null, status)
}
