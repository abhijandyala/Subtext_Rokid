// A new pitch, made on the phone (Rokid Step 5: upload deck → it learns your points and numbers → Start).
// The main button picks the deck: the pitch is created (named after the file unless a name is typed),
// the deck is read and saved, and the phone goes straight to "What it learned". "Try the sample pitch"
// does the same with the demo-day sample. One PUT /talks/:id (notes-service relays it to the assistant
// as talk_upsert), then the material. "Add the deck later" is the old way: create, then the Deck step.
// On screen: the glasses, one field (your name), the rest folded under Options, one button.
import type { PhoneApi, Talk } from './api'
import { h, render } from './dom'
import { icon } from './icons'
import { glassesHero } from './hero'
import { actions, field, oneLiner, page, primaryButton, screenTitle, sheet, textButton, topBar } from './ui'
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
    if (!Number.isFinite(m) || m < 1 || m > 240) return 'Time limit: 1 to 240 minutes, or leave it empty.'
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
  ensureNewTalkStyles()
  const name = h('input', { placeholder: 'Your first name', maxlength: '40', autocomplete: 'given-name' })
  const title = h('input', { placeholder: 'The deck’s file name', maxlength: '120', autocomplete: 'off' })
  const minutes = h('input', { type: 'number', inputmode: 'numeric', min: '1', max: '240', placeholder: 'No limit', class: 'ph-secs' })
  const running = c.running()
  const onGlasses = h('input', { type: 'checkbox', class: 'ph-switch' })
  onGlasses.checked = !running && !!c.useTalk
  onGlasses.disabled = running || !c.useTalk
  const status = h('p', { class: 'ui-note', role: 'status' })
  const fileIn = h('input', { type: 'file', accept: '.pdf,application/pdf,.pptx,.docx', class: 'ph-hidden' })
  const upload = primaryButton('Upload your deck', undefined, { icon: 'Upload' })
  const sample = textButton('Try the sample pitch')
  const later = textButton('Add the deck later')
  const buttons = [upload, sample, later]
  const warn = (text: string) => ((status.className = 'ui-note warn'), (status.textContent = text))
  const busy = (on: boolean, label?: string) => {
    for (const b of buttons) b.disabled = on
    if (label) status.className = 'ui-note'
    if (label) status.textContent = label
  }

  /** Creates the pitch; returns its context for saving material, or null after showing why not. */
  async function create(fallbackTitle: string): Promise<MaterialContext | null> {
    const made = newTalkBody(title.value, name.value, minutes.value, fallbackTitle)
    if (typeof made === 'string') {
      warn(made)
      // The problem is in a folded option: open it so the field is in view.
      if (name.value.trim()) options.open = true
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
      warn(`Couldn’t create it: ${err instanceof Error ? err.message : String(err)}`)
      return null
    }
  }

  upload.addEventListener('click', () => {
    // Check the name first, so the picker doesn't open only to fail afterwards.
    if (!name.value.trim()) {
      warn('Add your first name: you wear the glasses.')
      return void name.focus()
    }
    fileIn.click()
  })
  fileIn.addEventListener('change', async () => {
    const file = fileIn.files?.[0]
    fileIn.value = ''
    if (!file) return
    const problem = fileProblem(file)
    if (problem) return void warn(problem)
    const mc = await create(nameFromFile(file.name))
    if (!mc) return
    await saveFile(mc, file, null, status)
    // Still here: reading or saving failed. The pitch exists; its Deck step can try again.
    if (status.textContent && location.hash.startsWith('#/new')) {
      busy(false)
      status.className = 'ui-note warn'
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

  // Name, time limit and "on the glasses" are optional: folded, so the screen is one field and one button.
  const options = h(
    'details',
    { class: 'nt-options', open: running },
    h('summary', null, 'Options', h('span', { class: 'nt-chev', 'aria-hidden': 'true' }, icon('ChevronRight', 16))),
    h(
      'div',
      { class: 'nt-options-body' },
      field('Pitch name', title),
      field('Time limit (minutes)', minutes),
      h('label', { class: 'nt-toggle' }, h('span', null, 'Use it on the glasses', running && h('span', { class: 'nt-toggle-sub' }, 'Busy until the running pitch ends')), onGlasses),
    ),
  )

  render(
    main,
    page(
      topBar({ back: '#/', backLabel: 'Pitches' }),
      glassesHero({ size: 'large' }),
      sheet(
        screenTitle('New pitch'),
        oneLiner('A PDF works best. PowerPoint and Word too.'),
        field('You wear the glasses', name),
        options,
        status,
        actions(upload, sample, later),
        fileIn,
      ),
    ),
  )
  name.focus()
}

function ensureNewTalkStyles() {
  if (document.getElementById('ph-newtalk-style')) return
  const style = h('style', { id: 'ph-newtalk-style' })
  style.textContent = `
    .nt-options { border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
    .nt-options summary { list-style: none; display: flex; align-items: center; justify-content: space-between; min-height: 46px; font-size: 15px; font-weight: 500; color: var(--muted); cursor: pointer; }
    .nt-options summary::-webkit-details-marker { display: none; }
    .nt-chev { display: grid; transition: transform .2s; color: var(--faint); }
    .nt-chev .ph-ic { vertical-align: 0; }
    .nt-options[open] .nt-chev { transform: rotate(90deg); }
    .nt-options-body { display: grid; gap: 14px; padding: 2px 0 16px; }
    #phone label.nt-toggle { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 15px; color: var(--text); }
    .nt-toggle > span { display: grid; gap: 2px; }
    .nt-toggle-sub { font-size: 13px; color: var(--muted); }
    @media (prefers-reduced-motion: reduce) { .nt-chev { transition: none; } }
  `
  document.head.appendChild(style)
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
