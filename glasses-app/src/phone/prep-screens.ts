// Section 3 P4 + P5: "What the AI knows" and "Fix conflicting facts".
// Both read GET /talks/:id/prep (the latest result that matches the current
// material) and write decisions with POST /talks/:id/corrections. Every
// decision gets a read-back before it's saved (PRD p.8), carries the version
// the speaker saw (a stale one is refused with the latest), and shows when it
// takes effect: Saved → Sent → In use (brief p.1).
import { ApiError, type Correction, type PhoneApi, type PrepView, type SourceRefView, type SourceSummary, type Talk } from './api'
import { h, render } from './dom'
import { icon } from './icons'
import { collapse, expand, turn } from './motion'
import { canRecord, recordClip, toBase64 } from './voice'
import { notionButton } from './review'
import { note, pill } from './ui'
import { buttonRow, ensureDeckStyles, heroEmpty, quietLink, smallButton } from './deck-ui'

export interface PrepContext {
  api: PhoneApi
  talk: Talk
  prep: PrepView
  sources: SourceSummary[]
  go(hash: string): void
  /** Re-read and redraw this tab. */
  refresh(): void
  glasses: GlassesControl
  /** Done saves these first (unsaved team and timing); each returns a problem to show, or null. */
  beforeDone?: Array<() => Promise<string | null>>
}

/** The glasses session (main.ts). Only the talk the glasses are set up for can start. */
export interface GlassesControl {
  readonly talkId: string
  running(): boolean
  /** Switch the glasses to this talk; returns a problem to show, or null. Absent where it can't switch. */
  useHere?: (talk: Talk) => string | null
  /** Switch to this talk quietly (no notice, no redraw), e.g. right before Rehearse on this device. */
  pick?: (talk: Talk) => boolean
  /** Starts (or opens the before-Start notice first, unless `noticeShown`); returns a problem to show, or null. */
  start(noticeShown?: boolean): Promise<string | null>
}

type Conflict = PrepView['conflicts'][number]
type Point = NonNullable<PrepView['prep']>['sections'][number]['points'][number]

const talkPath = (c: PrepContext) => `#/talk/${encodeURIComponent(c.talk.talk_id)}`
const sourceName = (c: PrepContext, id: string) => c.sources.find(s => s.source_id === id)?.name ?? 'a removed source'
/** A slide link that comes back here: `from` is this screen, so the file screen's back and Done return to it. */
const sourceLink = (c: PrepContext, r: SourceRefView) => `${talkPath(c)}/source/${encodeURIComponent(r.source_id)}?at=${encodeURIComponent(r.ref)}&from=${encodeURIComponent(location.hash.split('?')[0])}`
const quote = (s?: string) => (s ? `“${s}”` : '')
/** "Slide 4" when the pitch has one file, else "Deck.pdf · slide 4": the file name only when it tells you something. */
const refLabel = (c: PrepContext, r: SourceRefView) => (c.sources.length > 1 ? `${sourceName(c, r.source_id)} · ${r.ref}` : `${r.ref.charAt(0).toUpperCase()}${r.ref.slice(1)}`)
const clockAgo = (ms: number) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

const STATUS: Record<Correction['status'], [string, string]> = {
  saved: ['Saved', 'not sent yet: the assistant is offline'],
  sent: ['Sent', 'waiting for the assistant to use it'],
  in_use: ['In use', 'live prompts use this'],
  replaced: ['Replaced', 'a newer decision took over'],
}
export function statusChip(c: Correction) {
  const [label, hint] = STATUS[c.status]
  const chip = pill(label, c.status === 'in_use' ? 'ok' : c.status === 'replaced' ? 'off' : 'warn')
  chip.title = hint
  return chip
}

/** Waiting for the assistant: the screen refreshes itself while this is true. */
export const waiting = (p: PrepView) => p.pending || p.corrections.some(c => c.status === 'saved' || c.status === 'sent')

/** A read-back before saving (PRD p.8): what will be used, from where. Confirm saves. */
function readBack(question: string, detail: string | null, onConfirm: () => Promise<void>, onCancel: () => void) {
  const msg = note('', 'warn')
  const confirm = smallButton('Confirm', undefined, 'go')
  confirm.addEventListener('click', async () => {
    confirm.disabled = true
    msg.className = 'ui-note neutral'
    msg.textContent = 'Saving…'
    try {
      await onConfirm()
    } catch (err) {
      confirm.disabled = false
      msg.className = 'ui-note warn'
      msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t save that.'
    }
  })
  return h('div', { class: 'ph-readback dl-readback ph-editing' }, h('strong', null, question), detail && h('p', { class: 'dl-sub' }, detail), buttonRow(confirm, smallButton('Cancel', onCancel)), msg)
}

// ── P4: What the AI knows ─────────────────────────────────────────────────────
export function outlineTab(body: HTMLElement, c: PrepContext) {
  ensureDeckStyles()
  const p = c.prep
  const presenter = (id?: string) => c.talk.presenters.find(x => x.presenter_id === id)?.name
  const pointVersion = (id: string) => Math.max(0, ...p.corrections.filter(x => x.point_id === id).map(x => x.version))
  const pointDecision = (id: string) => p.corrections.filter(x => x.point_id === id).at(-1)
  const removed = p.corrections.filter(x => x.point_id && x.resolution === 'exclude' && x.status !== 'replaced')
  const pendingEdits = p.corrections.filter(x => x.point_id && (x.status === 'saved' || x.status === 'sent')).length

  // A point is one row: its words and (once changed) a status pill. Tap it to see where it came from and
  // to Fix it or stop using it.
  const pointRow = (pt: Point) => {
    const box = h('li', { class: 'ph-point', 'data-point': pt.summary })
    const d = pointDecision(pt.point_id)
    let expanded = false
    const draw = (mode: 'view' | 'fix' | 'drop' | 'fixing', value = '') => {
      if (mode !== 'view') expanded = true
      const save = async (resolution: 'custom_value' | 'exclude', v?: string) => {
        try {
          await c.api.call('POST', `/talks/${encodeURIComponent(c.talk.talk_id)}/corrections`, { point_id: pt.point_id, resolution, ...(v ? { value: v } : {}), version: pointVersion(pt.point_id) })
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) {
            c.refresh()
            throw new ApiError(409, 'Changed a moment ago. The latest is shown now.')
          }
          throw err
        }
        c.refresh()
      }
      let editor: Node | null = null
      if (mode === 'fix') {
        const input = h('input', { value: pt.summary, maxLength: 200, 'aria-label': 'Corrected wording' })
        editor = h(
          'div',
          { class: 'ph-editing dl-edit' },
          h('label', null, 'What should it say?', input),
          buttonRow(smallButton('Check', () => input.value.trim() && input.value.trim() !== pt.summary && draw('fixing', input.value.trim()), 'go'), smallButton('Cancel', () => draw('view'))),
        )
      } else if (mode === 'fixing') {
        editor = readBack(`Use ${quote(value)} instead?`, 'For this pitch only. Your files don’t change.', () => save('custom_value', value), () => draw('view'))
      } else if (mode === 'drop') {
        editor = readBack(`Stop using ${quote(pt.summary)}?`, 'The glasses won’t cue it. Your files keep it.', () => save('exclude'), () => draw('view'))
      }
      const head = h(
        'button',
        { type: 'button', class: 'dl-point-head', 'aria-expanded': String(expanded), onclick: () => toggle() },
        pointText(pt.summary),
        d && d.status !== 'replaced' ? statusChip(d) : null,
        h('span', { class: 'dl-chev', 'aria-hidden': 'true' }, icon('ChevronRight', 16)),
      )
      render(
        box,
        head,
        expanded &&
          h(
            'div',
            { class: 'dl-point-body' },
            pt.details.length > 0 && h('div', { class: 'ph-chips' }, pt.details.map(x => h('span', { class: 'ph-chip' }, x))),
            pt.sources.map(r => h('a', { class: 'dl-src', href: sourceLink(c, r) }, refLabel(c, r))),
            editor ?? buttonRow(smallButton('Edit', () => draw('fix'), 'ghost'), smallButton('Remove', () => draw('drop'))),
          ),
      )
    }
    // Open: the details grow in and the chevron turns. Close: they shrink away first (motion.ts).
    const toggle = () => {
      if (expanded) {
        expanded = false
        box.querySelector('.dl-point-head')?.setAttribute('aria-expanded', 'false')
        void collapse(box.querySelector<HTMLElement>('.dl-point-body')).then(() => !expanded && draw('view'))
        return
      }
      expanded = true
      const card = box.closest('details')
      if (card && !card.open) card.open = true // a point opened from outside (a link, the canvas) opens its section
      draw('view')
      expand(box.querySelector<HTMLElement>('.dl-point-body'))
      turn(box.querySelector('.dl-chev'))
    }
    draw('view')
    return box
  }

  if (!p.prep) {
    render(
      body,
      p.pending
        ? heroEmpty({ title: 'Reading your deck', line: 'Points appear in a few seconds.' })
        : p.assistant === 'off'
          ? heroEmpty({ title: 'No assistant', line: 'None is connected to this laptop.' })
          : c.sources.length
            ? heroEmpty({ title: 'Waiting for the assistant', line: 'Points appear once it’s back.' })
            : heroEmpty({ title: 'No deck yet', line: 'It learns your points from it.', action: quietLink('Go to Deck', `${talkPath(c)}/material`) }),
    )
    return
  }
  const sections = p.prep.sections
  const prep = p.prep
  const total = sections.reduce((n, x) => n + x.points.length, 0)
  const seconds = sections.reduce((n, x) => n + (x.est_duration_s ?? 0), 0)
  const checked = readChecked(c.talk.talk_id)
  const progress = h('span', { class: 'dl-progress' })
  const drawProgress = () => {
    const n = sections.filter(x => checked.has(x.section_id)).length
    progress.textContent = n ? `${n} of ${sections.length} checked` : ''
  }
  drawProgress()

  // 1. What needs you, first: facts that disagree, parts it couldn't read, changes still sending.
  const open = p.conflicts.filter(x => !x.decision)
  const attention: Node[] = [
    ...open.map(x =>
      h(
        'a',
        { class: 'dl-att-row', href: `${talkPath(c)}/conflicts?from=outline` },
        h('span', { class: 'dl-att-text' }, h('strong', null, x.subject), h('span', null, x.options.map(o => o.value).join(' · '))),
        h('span', { class: 'dl-att-go' }, 'Fix'),
      ),
    ),
    ...prep.unreadable.map(r =>
      h(
        'a',
        { class: 'dl-att-row', href: sourceLink(c, r) },
        h('span', { class: 'dl-att-text' }, h('strong', null, `${refLabel(c, r)} can’t be read`), c.sources.length > 1 ? null : h('span', null, 'Pictures only: type what it says')),
        h('span', { class: 'dl-att-go' }, 'Type it'),
      ),
    ),
  ]
  const attTitle = [
    open.length && `${open.length} fact${open.length === 1 ? '' : 's'} disagree${open.length === 1 ? 's' : ''}`,
    prep.unreadable.length && `${prep.unreadable.length} can’t be read`,
  ]
    .filter(Boolean)
    .join(' · ')
  const attentionCard = attention.length
    ? h('section', { class: 'dl-att' }, h('h2', { class: 'dl-att-title' }, attTitle), attention)
    : h('p', { class: 'dl-att-ok' }, h('span', { class: 'dl-ok-dot', 'aria-hidden': 'true' }), 'Everything checks out')

  // 2. One line and a bar: how long each section runs, coloured by who presents it.
  const people = [...new Set(sections.map(x => x.presenter_id ?? ''))]
  const tone = (id?: string) => (id ? PRESENTER_TONES[people.filter(Boolean).indexOf(id) % PRESENTER_TONES.length] : 'var(--faint, #5d655f)')
  const bar =
    seconds > 0
      ? h(
          'div',
          { class: 'dl-timebar', role: 'img', 'aria-label': `About ${clock(seconds)} in all` },
          sections.filter(x => x.est_duration_s).map(x => h('span', { style: `flex: ${x.est_duration_s} 1 0; background: ${tone(x.presenter_id)}`, title: x.title })),
        )
      : null
  const named = people.filter(Boolean)
  const legend =
    named.length > 1
      ? h('div', { class: 'dl-legend' }, named.map(id => h('span', null, h('i', { style: `background: ${tone(id)}` }), presenter(id) ?? 'Someone')))
      : null
  const summary = h(
    'div',
    { class: 'dl-summary' },
    h(
      'div',
      { class: 'dl-summary-line' },
      h('p', { class: 'dl-sub' }, [`${sections.length} section${sections.length === 1 ? '' : 's'}`, `${total} point${total === 1 ? '' : 's'}`, seconds ? `~${clock(seconds)}` : null].filter(Boolean).join(' · '), pendingEdits > 0 && h('span', { class: 'dl-warn' }, ` · ${pendingEdits} change${pendingEdits === 1 ? '' : 's'} sending…`)),
      progress,
    ),
    bar,
    legend,
  )

  // 3. One closed card per section: its slide, its title, "3 points · Abhi · ~9 s", and a check to tick it off.
  const card = (sec: (typeof sections)[number]) => {
    const done = h('button', { type: 'button', class: 'dl-check', 'aria-label': `Looks right: ${sec.title}`, 'aria-pressed': String(checked.has(sec.section_id)) })
    const el = h(
      'details',
      // A section with an edit still on its way opens by itself, so its Saved / Sent shows.
      { class: `dl-card${checked.has(sec.section_id) ? ' checked' : ''}`, open: sec.points.some(pt => ['saved', 'sent'].includes(pointDecision(pt.point_id)?.status ?? '')) || undefined },
      h(
        'summary',
        null,
        sectionThumb(c, sec),
        h(
          'span',
          { class: 'dl-card-text' },
          h('span', { class: 'dl-card-title' }, sentenceCase(sec.title)),
          h('span', { class: 'dl-card-sub' }, [`${sec.points.length} point${sec.points.length === 1 ? '' : 's'}`, presenter(sec.presenter_id), sec.est_duration_s ? `~${sec.est_duration_s} s` : null].filter(Boolean).join(' · ')),
        ),
        done,
        h('span', { class: 'dl-chev', 'aria-hidden': 'true' }, icon('ChevronRight', 16)),
      ),
      sec.points.length ? h('ul', { class: 'dl-points' }, sec.points.map(pointRow)) : h('p', { class: 'dl-sub dl-card-empty' }, 'No points.'),
    )
    done.addEventListener('click', e => {
      e.preventDefault() // ticking doesn't open the card
      e.stopPropagation()
      if (checked.has(sec.section_id)) checked.delete(sec.section_id)
      else checked.add(sec.section_id)
      writeChecked(c.talk.talk_id, checked)
      done.setAttribute('aria-pressed', String(checked.has(sec.section_id)))
      el.classList.toggle('checked', checked.has(sec.section_id))
      drawProgress()
    })
    return el
  }

  render(
    body,
    h(
      'div',
      { class: 'dl-tab' },
      attentionCard,
      summary,
      h('div', { class: 'dl-cards' }, sections.map(card)),
      removed.length > 0 && h('p', { class: 'dl-sub' }, `${removed.length} point${removed.length === 1 ? '' : 's'} not used.`),
      quietLink('Add a fact', `${talkPath(c)}/paste`),
    ),
  )
}

/** Presenter colours on the time bar: the green, then quieter greens and a grey. */
const PRESENTER_TONES = ['var(--hud, #4dff88)', '#2f9e5f', '#b9f6cf', '#7d8a82']

/** "3:40" from seconds. */
function clock(total: number) {
  const m = Math.floor(total / 60)
  const s = Math.round(total % 60)
  return m ? `${m}:${String(s).padStart(2, '0')}` : `${s} s`
}

/** "TWO ROUTINE CHANGES." → "Two routine changes." (titles written in capitals read as shouting). */
export function sentenceCase(title: string) {
  const letters = title.replace(/[^A-Za-z]/g, '')
  if (!letters || letters !== letters.toUpperCase()) return title
  const lower = title.toLowerCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

/** Which sections this phone has ticked as looking right, per pitch (localStorage `phone.checked.<talk>`). */
function readChecked(talkId: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(`phone.checked.${talkId}`) ?? '[]') as string[])
  } catch {
    return new Set()
  }
}
function writeChecked(talkId: string, ids: Set<string>) {
  try {
    localStorage.setItem(`phone.checked.${talkId}`, JSON.stringify([...ids]))
  } catch {
    // Storage blocked: the ticks just don't survive a reload.
  }
}

/** The section's slide as a small picture (the first slide or page its points come from), else a numbered tile. */
const thumbQueue: Array<() => Promise<void>> = []
let thumbsLoading = 0
function sectionThumb(c: PrepContext, sec: NonNullable<PrepView['prep']>['sections'][number]) {
  const ref = sec.points.flatMap(p => p.sources).find(r => /^(?:slide|page) \d+$/.test(r.ref))
  const n = ref ? Number(/\d+$/.exec(ref.ref)![0]) : null
  const tile = h('span', { class: 'dl-card-thumb tile', 'aria-hidden': 'true' }, n ? String(n) : '')
  if (!ref || !n) return tile
  const next = () => {
    const job = thumbQueue.shift()
    if (!job) return
    thumbsLoading++
    void job().finally(() => (thumbsLoading--, next()))
  }
  thumbQueue.push(async () => {
    try {
      const src = await c.api.pageImage(c.talk.talk_id, ref.source_id, n - 1)
      tile.replaceWith(h('img', { class: 'dl-card-thumb', src, alt: '', decoding: 'async' }))
    } catch {
      // No picture for that page: the numbered tile stays.
    }
  })
  if (thumbsLoading < 3) next()
  return tile
}

/** Numbers, amounts and dates in a point, marked: they're what a wrong-number cue checks. */
export function markNumbers(text: string): Array<string | HTMLElement> {
  const re = /(\$?\d[\d,.]*\d?\s?(?:%|percent|million|billion|thousand|[kKmMbB]\b)?|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s\d{4}\b)/g
  const out: Array<string | HTMLElement> = []
  let last = 0
  for (const m of text.matchAll(re)) {
    const hit = m[0].replace(/[.,\s]+$/, '')
    if (!/\d/.test(hit)) continue
    if (m.index! > last) out.push(text.slice(last, m.index))
    out.push(h('span', { class: 'dl-num' }, hit))
    last = m.index! + hit.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

/** "Lost place · Even when speakers know…": the short name (what a cue shows) on top, the sentence under it. */
function pointText(summary: string) {
  const i = summary.indexOf(' · ')
  return i > 0 && i < 40
    ? h('span', { class: 'dl-point-text' }, h('strong', null, summary.slice(0, i)), h('span', { class: 'dl-point-line' }, markNumbers(summary.slice(i + 3))))
    : h('span', { class: 'dl-point-text' }, h('span', { class: 'dl-point-line solo' }, markNumbers(summary)))
}

// ── P5: Fix conflicting facts ────────────────────────────────────────────────
/** "30 (Sample script · para 6)", "31 (your value)" or "not used". */
export function describeDecision(d: Correction, conflict: Conflict | undefined, nameOf: (id: string) => string): string {
  if (d.resolution === 'exclude') return 'not used'
  if (d.resolution === 'custom_value') return `${d.value} (your value)`
  const o = conflict?.options[d.option_index ?? -1]
  return o ? `${o.value} (${nameOf(o.source.source_id)} · ${o.source.ref})` : `option ${(d.option_index ?? 0) + 1}`
}

export function conflictsTab(body: HTMLElement, c: PrepContext, notices: Map<string, string>) {
  ensureDeckStyles()
  const p = c.prep
  if (!p.conflicts.length) {
    render(body, p.pending ? heroEmpty({ title: 'Checking your facts', line: 'This takes a few seconds.' }) : heroEmpty({ title: 'All facts agree', line: 'Every number matches across your files.' }))
    return
  }
  const nameOf = (id: string) => sourceName(c, id)
  const card = (k: Conflict) => {
    const box = h('li', { class: 'dl-fact' })
    const subject = k.subject.toLowerCase()
    // P13: say the value ("thirty", "make it thirty one", "don't use it"). It's heard by the speech
    // service, read back here, and saved only on Confirm, like a tapped choice.
    const voiceMsg = h('p', { class: 'dl-sub', role: 'status' })
    const heard = async (blob: Blob) => {
      voiceMsg.textContent = 'Listening…'
      try {
        const r = await c.api.call<{ heard: string; proposal: null | { resolution: 'use_option' | 'custom_value' | 'exclude'; option_index?: number; value?: string } }>(
          'POST',
          `/talks/${encodeURIComponent(c.talk.talk_id)}/conflicts/${encodeURIComponent(k.conflict_id)}/voice`,
          { audio_base64: await toBase64(blob), mime: blob.type },
        )
        const said = r.heard ? `You said “${r.heard.replace(/[.!?]+$/, '')}”.` : 'Nothing was heard.'
        const p = r.proposal
        if (!p) return void (voiceMsg.textContent = `${said} Try again, or tap a value.`)
        const o = p.resolution === 'use_option' ? k.options[p.option_index ?? -1] : undefined
        draw({
          confirm: {
            body: p.resolution === 'use_option' ? { resolution: 'use_option', option_index: p.option_index } : p.resolution === 'custom_value' ? { resolution: 'custom_value', value: p.value } : { resolution: 'exclude' },
            question: `${said} ${p.resolution === 'exclude' ? `Don’t use “${subject}”?` : `Use ${o ? o.value : p.value}?`}`,
            detail: o ? `From ${refLabel(c, o.source)}.` : p.resolution === 'custom_value' ? 'Your value wins over every file.' : 'Neither value is used.',
          },
        })
      } catch (err) {
        voiceMsg.textContent = err instanceof ApiError ? err.message : 'Couldn’t send the recording.'
      }
    }
    const sayIt = async () => {
      if (!canRecord()) {
        // No recording here: pick a recording instead (a phone's voice-memo app works).
        const pick = h('input', { type: 'file', accept: 'audio/*', capture: 'user', class: 'ph-hidden' })
        pick.addEventListener('change', () => pick.files?.[0] && void heard(pick.files[0]))
        box.appendChild(pick)
        return pick.click()
      }
      try {
        const rec = await recordClip()
        voiceMsg.textContent = ''
        render(voiceMsg, h('span', { class: 'dl-btnrow' }, 'Say the value… ', smallButton('Done', () => rec.stop(), 'go')))
        void heard(await rec.done)
      } catch {
        voiceMsg.textContent = 'No microphone here. Tap a value instead.'
      }
    }
    const draw = (mode: 'view' | 'choose' | 'other' | { confirm: { body: Record<string, unknown>; question: string; detail: string } }) => {
      // The values side by side: tap Use on one. Typing or saying another, or dropping the fact, are quieter.
      const choose = () =>
        h(
          'div',
          { class: 'dl-opts' },
          k.options.map((o, i) =>
            h(
              'div',
              { class: 'ph-option' },
              h('div', { class: 'dl-opt-text' }, h('span', { class: 'ph-value' }, o.value), h('a', { class: 'dl-src', href: sourceLink(c, o.source), title: o.source.excerpt ? quote(o.source.excerpt) : undefined }, refLabel(c, o.source))),
              smallButton('Use', () => draw({ confirm: { body: { resolution: 'use_option', option_index: i }, question: `Use ${o.value} for “${subject}”?`, detail: `From ${refLabel(c, o.source)}. The other value isn’t used.` } }), 'go', { aria: `Use ${o.value}` }),
            ),
          ),
          h(
            'div',
            { class: 'dl-more' },
            smallButton('Type a value', () => draw('other')),
            smallButton('Say it', () => void sayIt()),
            smallButton('Don’t use', () => draw({ confirm: { body: { resolution: 'exclude' }, question: `Don’t use “${subject}” at all?`, detail: 'Neither value is used.' } })),
            k.decision && smallButton('Cancel', () => draw('view')),
          ),
        )
      let main: Node
      if (mode === 'view' && k.decision) {
        const d = k.decision
        const o = d.resolution === 'use_option' ? k.options[d.option_index ?? -1] : undefined
        const value = d.resolution === 'exclude' ? 'Not used' : d.resolution === 'custom_value' ? d.value : o ? o.value : describeDecision(d, k, nameOf)
        const from = d.resolution === 'custom_value' ? 'Your value' : o ? refLabel(c, o.source) : null
        main = h(
          'div',
          { class: 'dl-decided' },
          h(
            'div',
            { class: 'dl-opt-text' },
            h('span', { class: 'ph-value' }, value),
            h('span', { class: 'dl-sub' }, [from, d.via === 'telegram' ? 'in Telegram' : 'on the phone', clockAgo(d.at)].filter(Boolean).join(' · ')),
            h('span', null, statusChip(d)),
          ),
          smallButton('Change', () => draw('choose')),
        )
      } else if (mode === 'view' || mode === 'choose') main = choose()
      else if (mode === 'other') {
        const input = h('input', { placeholder: 'e.g. 31', maxLength: 200, 'aria-label': 'Value to use' })
        main = h(
          'div',
          { class: 'ph-editing dl-edit' },
          h('label', null, `What’s right for “${subject}”?`, input),
          buttonRow(
            smallButton('Check', () => input.value.trim() && draw({ confirm: { body: { resolution: 'custom_value', value: input.value.trim() }, question: `Use ${input.value.trim()} for “${subject}”?`, detail: 'Your value wins over every file.' } }), 'go'),
            smallButton('Cancel', () => draw(k.decision ? 'view' : 'choose')),
          ),
        )
      } else {
        const { body: b, question, detail } = mode.confirm
        main = readBack(
          question,
          detail,
          async () => {
            try {
              await c.api.call('POST', `/talks/${encodeURIComponent(c.talk.talk_id)}/corrections`, { conflict_id: k.conflict_id, ...b, version: k.version })
              notices.delete(k.conflict_id)
            } catch (err) {
              if (err instanceof ApiError && err.status === 409) {
                // PRD p.8: a stale selection prompts a refresh and keeps the latest decision.
                const latest = err.body?.latest as Correction | null
                notices.set(k.conflict_id, `Changed ${latest?.via === 'telegram' ? 'in Telegram' : 'elsewhere'} just now. Here’s the latest.`)
              } else throw err
            }
            c.refresh()
          },
          () => draw(k.decision ? 'view' : 'choose'),
        )
      }
      const notice = notices.get(k.conflict_id)
      if (typeof mode === 'object') voiceMsg.textContent = ''
      render(box, h('div', { class: 'dl-fact-head' }, h('h2', null, k.subject)), notice && note(notice, 'warn'), main, voiceMsg)
    }
    draw('view')
    return box
  }
  const notionMsg = h('p', { class: 'dl-sub', role: 'status', style: 'text-align: center' })
  const open = p.conflicts.filter(k => !k.decision).length
  render(
    body,
    h(
      'div',
      { class: 'dl-tab' },
      h('p', { class: 'dl-sub' }, open ? `${open} to settle` : 'All settled'),
      h('ul', { class: 'dl-facts' }, p.conflicts.map(card)),
      h('div', { class: 'dl-notion' }, notionButton(c.api, `/talks/${encodeURIComponent(c.talk.talk_id)}/notion/facts`, 'Save decided facts to Notion', notionMsg)),
      notionMsg,
    ),
  )
}
