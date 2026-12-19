// The Settings screen (docs/rokid/phone-app-plan.md section 4a), on the phone design system (DESIGN.md):
// the lens preview is the hero, pinned on top; under it a black sheet with the three presets as one
// segmented control, the pitch-day lock as one toggle row, and the five groups as rows that fold open.
// A green dot marks a row changed from its preset. Every change saves itself (PUT /talks/:id/settings,
// debounced); Lock for pitch day makes the rows read-only. The rules live in settings-model.ts; this
// only draws them. The same screen, in 'defaults' mode, is the phone-level Settings (#/settings): the
// defaults for new pitches (GET/PUT /settings/default), without the pitch-only lock and "Save as my default".
import { CUE_TYPES, PRESETS, normalizeSettings, type PresetName, type SubtextSettings } from '../contract/settings'
import { ApiError, type PhoneApi, type SettingsDoc } from './api'
import { h, render } from './dom'
import { icon } from './icons'
import { lensClasses, linesFor, sampleTimer, sampleView, timerCorner } from './lens-settings'
import { lensCorner, lensPreview } from './look'
import { fadeAway, fadeIn, MOTION, motionOn, toastIn, toastOut } from './motion'
import type { PrepContext } from './prep-screens'
import { scriptLink } from './script-entry'
import {
  activePreset,
  applyPreset,
  basePreset,
  changes,
  getAt,
  GROUPS,
  groupChanges,
  isChanged,
  optionsFor,
  parseFillers,
  presetLabel,
  resetAll,
  resetGroup,
  ROWS,
  setLocked,
  withPace,
  withValue,
  type Group,
  type Row,
  type Value,
} from './settings-model'
import { emptyState, note, textButton } from './ui'

const SAVE_DELAY_MS = 500
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

/** The one short line a row keeps under its label (the model's longer help is cut). Rows not listed
 *  show their label alone; the cue types keep their own one-line help, since NEXT or CHECK alone says little. */
const SHORT_HELP: Record<string, string> = {
  'lens.brightness': 'For a bright room.',
  'lens.debug': 'Connection details, for testing.',
  'lens.timer': 'A small clock in the corner. In Q&A it shows the time since questions began.',
  'cues.next_line': 'Always: it moves on as you make each point. At a pause: only when you go quiet.',
  'cues.wait_ms': 'Silence before a cue shows.',
  'cues.min_gap_s': 'After the last cue hid.',
  'cues.answer_ai': 'Written from your deck, script and notes. Off uses exact matches only.',
  'cues.ask_team': 'On Telegram, and their reply shows on the lens.',
  'timing.over_time': 'Every 30 s past the limit, until questions start.',
  'controls.tap': 'Hide and Show stay on the phone.',
  'controls.block_wake': 'So the assistant can’t wake mid-pitch.',
  'review.pace_min_wpm': 'Words a minute.',
  'review.pace_max_wpm': 'Words a minute.',
  'review.fillers': 'Besides um, uh, like and you know.',
}
const helpFor = (row: Row) => (row.key.startsWith('cues.types.') ? row.help : SHORT_HELP[row.key] ?? null)

// The last settings save, across tabs: Start waits for it so it never sends or shows old settings.
let saveChain: Promise<unknown> = Promise.resolve()
let flushPending: (() => void) | null = null
/** Resolves once every settings change made on the Settings tab has been saved (or failed). */
export function settingsSaved(): Promise<void> {
  flushPending?.()
  return saveChain.then(
    () => {},
    () => {},
  )
}

/** Where the screen reads and saves: one pitch's settings, or the defaults for new pitches. */
interface SettingsTarget {
  /** 'defaults': the phone-level Settings: no pitch-day lock, no "Save as my default". */
  mode: 'pitch' | 'defaults'
  load(): Promise<SettingsDoc>
  put(s: SubtextSettings): Promise<unknown>
  /** Pitch mode: "Save as my default". */
  putDefault?(s: SubtextSettings): Promise<unknown>
  refresh(): void
  /** Pitch mode: the Done bar waits for the last change to be saved. */
  beforeDone?: Array<() => Promise<string | null>>
  /** Pitch mode: the pitch's time limit (Timing says to set one when there's none). */
  timeLimit?: number | null
  /** Pitch mode: "See your script" under the next line row (the Script screen, back to here). */
  script?: () => HTMLElement
}

/** One pitch's Settings tab (#/talk/:id/settings). */
export function settingsTab(body: HTMLElement, c: PrepContext) {
  const talkId = c.talk.talk_id
  return settingsScreen(body, {
    mode: 'pitch',
    load: () => c.api.talkSettings(talkId),
    put: s => c.api.putTalkSettings(talkId, s),
    putDefault: s => c.api.putDefaultSettings({ ...s, locked: false }),
    refresh: () => c.refresh(),
    beforeDone: c.beforeDone,
    timeLimit: c.talk.time_limit_s,
    script: () => scriptLink(talkId, location.hash),
  })
}

/** The phone-level Settings (#/settings): the defaults every new pitch starts on. Never locked. */
export function defaultSettingsTab(body: HTMLElement, api: PhoneApi, refresh: () => void) {
  return settingsScreen(body, {
    mode: 'defaults',
    load: () => api.getDefaultSettings(),
    put: s => api.putDefaultSettings({ ...s, locked: false }),
    refresh,
  })
}

async function settingsScreen(body: HTMLElement, c: SettingsTarget) {
  ensureStyles()
  const defaults = c.mode === 'defaults'
  let s: SubtextSettings
  try {
    const doc = await c.load()
    s = normalizeSettings(doc.settings)
    // Defaults are never locked (a pitch is locked on its own Settings tab).
    if (defaults) s = { ...s, locked: false }
  } catch (err) {
    // Unreachable (status 0) gets the short line; an answer from the laptop shows its own words.
    const api = err instanceof ApiError && err.status !== 0
    render(
      body,
      h(
        'div',
        { class: 'ph-sx-error' },
        emptyState({
          title: api ? 'Couldn’t load settings' : 'Laptop offline',
          line: api ? (err as ApiError).message : 'Check the laptop is on and on this Wi-Fi.',
          action: h('button', { type: 'button', class: 'ph-sx-ghost', onclick: () => c.refresh() }, 'Try again'),
        }),
      ),
    )
    return
  }

  const open = new Set<Group>()
  const preview = h('div', { class: 'ph-sx-preview' })
  const content = h('section', { class: 'ph-sx-sheet', 'aria-label': 'Settings' })
  // Says something only while saving or when a save failed; saved is the normal state, so no word.
  const saveState = h('span', { class: 'ph-pill ph-sx-save', role: 'status' })
  const toast = h('div', { class: 'ph-toast ph-sx-toast', role: 'status', hidden: true })
  let confirmUnlock = false

  // ── saving ─────────────────────────────────────────────────────────────────
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: Promise<string | null> | null = null
  // Saves go one at a time, in order, so an older object can't land after a newer one.
  const save = (): Promise<string | null> => {
    const snapshot = s
    const p = saveChain
      .catch(() => {})
      .then(() => c.put(snapshot))
      .then(
        () => ((saveState.className = 'ph-pill ph-sx-save'), (saveState.textContent = ''), null),
        err => {
          saveState.className = 'ph-pill ph-sx-save warn'
          saveState.textContent = 'Not saved'
          return err instanceof ApiError ? `${defaults ? 'Defaults' : 'Settings'} not saved: ${err.message}` : `${defaults ? 'Defaults' : 'Settings'} not saved. Try again.`
        },
      )
    saveChain = p
    pending = p
    return p
  }
  // Leaving the tab (e.g. straight to Start) saves a change still waiting for its debounce.
  const flush = () => {
    if (!timer) return
    clearTimeout(timer)
    timer = null
    void save()
  }
  flushPending = flush
  window.addEventListener('hashchange', flush, { once: true })
  const queueSave = () => {
    saveState.className = 'ph-pill ph-sx-save'
    saveState.textContent = 'Saving…'
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => ((timer = null), void save()), SAVE_DELAY_MS)
  }
  // Done waits for the last change to be saved.
  c.beforeDone?.push(async () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
      return save()
    }
    return pending ? pending : null
  })

  /** `sample`: play the sample cue again. `wait`: play the silence before it too (a preset, or the wait itself). */
  const change = (next: SubtextSettings, sample = true, wait = false) => {
    if (next === s) return
    const waited = wait || next.cues.wait_ms !== s.cues.wait_ms
    s = next
    queueSave()
    draw(sample, sample && waited)
  }

  // ── drawing ────────────────────────────────────────────────────────────────
  let previewRun = 0
  function drawPreview(type: boolean, wait = false) {
    // No caption while there's a cue: the preset is highlighted below and the lock is its own switch. Only
    // the save state (when there is one) sits on the preview's corner.
    const run = ++previewRun
    const view = sampleView(s)
    const show = (typed: boolean) => {
      const box = lensPreview(linesFor(view, s), { size: 'compact', type: typed, caption: view.cue === null ? 'No cue type is on' : undefined })
      box.className += ` ${lensClasses(s)}`
      // The debug line, where the glasses draw it (session and last key).
      if (s.lens.debug) box.querySelector('.lens-glass')?.append(h('div', { class: 'ph-sx-debug' }, 's-4f2a · key Enter'))
      corner(box)
      render(preview, box, saveState)
    }
    if (!wait || view.cue === null || !motionOn()) return show(type)
    // The wait, played: an empty lens while the silence counts, then the cue.
    const box = lensPreview({ label: null, cue: null, mate: null, status: '' }, { size: 'compact' })
    box.className += ` ${lensClasses(s)}`
    box.querySelector('.lens-glass')?.append(h('div', { class: 'ph-sx-pause', style: `--wait: ${s.cues.wait_ms}ms` }, h('span', null, `You pause · ${s.cues.wait_ms / 1000} s`), h('i')))
    corner(box)
    render(preview, box, saveState)
    setTimeout(() => run === previewRun && show(true), s.cues.wait_ms)
  }

  /** The timer in the sample's corner (lens.timer), where the glasses draw it. */
  function corner(box: HTMLElement) {
    const t = sampleTimer(s)
    if (t) box.querySelector('.lens-glass')?.append(lensCorner(t, timerCorner(s)))
  }

  /** Short choices draw as a segmented control (full width, under the label); long ones as a menu. */
  const segmented = (row: Row) => {
    const opts = optionsFor(row, getAt(s, row.key))
    return opts.length <= 4 && opts.every(o => o.label.length <= 14)
  }

  function control(row: Row): HTMLElement {
    const v = getAt(s, row.key)
    const locked = s.locked
    if (row.kind === 'switch') {
      const box = h('input', { type: 'checkbox', role: 'switch', 'aria-label': row.label, class: 'ph-switch' })
      box.checked = v === true
      box.disabled = locked
      box.addEventListener('change', () => change(withValue(s, row.key, box.checked)))
      return box
    }
    if (row.kind === 'number') {
      const which = row.key.endsWith('min_wpm') ? 'min' : 'max'
      const input = h('input', { type: 'number', inputmode: 'numeric', min: '60', max: '250', class: 'ph-sx-num', 'aria-label': row.label, value: String(v) })
      input.disabled = locked
      input.addEventListener('change', () => change(withPace(s, which, Number(input.value)), false))
      return input
    }
    if (row.kind === 'words') {
      const input = h('input', { type: 'text', class: 'ph-sx-text', placeholder: 'e.g. basically, kind of', 'aria-label': row.label, value: (v as string[]).join(', '), autocomplete: 'off' })
      input.disabled = locked
      input.addEventListener('change', () => change(withValue(s, row.key, parseFillers(input.value)), false))
      return input
    }
    const opts = optionsFor(row, v)
    if (segmented(row)) {
      return h(
        'div',
        { class: 'ph-sx-seg', role: 'radiogroup', 'aria-label': row.label, style: `grid-template-columns: repeat(${opts.length}, minmax(0, 1fr))` },
        opts.map(o => {
          const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(o.value === v), class: o.value === v ? 'on' : '' }, o.label)
          b.disabled = locked
          b.addEventListener('click', () => change(withValue(s, row.key, o.value as Value)))
          return b
        }),
      )
    }
    const sel = h('select', { class: 'ph-sx-select', 'aria-label': row.label }, opts.map(o => h('option', { value: String(o.value) }, o.label)))
    sel.value = String(v)
    sel.disabled = locked
    sel.addEventListener('change', () => {
      const o = opts.find(x => String(x.value) === sel.value)
      if (o) change(withValue(s, row.key, o.value as Value))
    })
    return sel
  }

  function itemEl(row: Row) {
    const help = helpFor(row)
    const stacked = row.kind === 'words' || row.kind === 'choice'
    return h(
      'div',
      { class: `ph-sx-item${stacked ? ' stacked' : ''}` },
      h(
        'div',
        { class: 'ph-sx-item-text' },
        h('span', { class: 'ph-sx-item-label' }, isChanged(s, row.key) && h('span', { class: 'ph-set-dot', title: 'Changed from the preset' }), row.label),
        help && h('span', { class: 'ph-sx-item-sub' }, help),
      ),
      control(row),
    )
  }

  /** One muted line for a folded group: its changes, or what it's set to. */
  function summary(g: Group): string {
    const n = groupChanges(s, g)
    if (n) return plural(n, 'change')
    const opt = (key: string) => {
      const row = ROWS.find(r => r.key === key)
      const v = getAt(s, key)
      return (row && optionsFor(row, v).find(o => o.value === v)?.label) ?? String(v)
    }
    if (g === 'lens') return `${opt('lens.text_size')} · ${opt('lens.position')} · ${s.lens.auto_hide_s ? `cue hides after ${s.lens.auto_hide_s} s` : 'cue stays'}`
    if (g === 'cues') {
      const on = Object.values(s.cues.types).filter(Boolean).length
      return `${opt('cues.wait_ms')} wait · ${on} of ${Object.keys(s.cues.types).length} cues`
    }
    if (g === 'qa') return `${s.cues.answer_ai ? 'AI answers from your materials' : 'Exact matches only'} · ${s.cues.ask_team ? 'the rest go to your team' : 'kept to you'}`
    if (g === 'timing') return `Time cues: ${opt('timing.time_cues').toLowerCase()}${warnings().length ? ` · warns at ${warnings().join(', ')}` : ''}`
    if (g === 'controls') return `Tap ${opt('controls.tap').toLowerCase()}`
    return `${s.review.pace_min_wpm}–${s.review.pace_max_wpm} words a minute`
  }

  /** The fixed time warnings that are on. */
  const warnings = () => [s.timing.warn_60 && '1:00', s.timing.warn_30 && '0:30', s.timing.warn_0 && '0:00'].filter((w): w is string => !!w)

  /** What these settings do, at a glance, so the presets read apart: three timings as meters, the ten cue
   *  types (the ones that are off struck through), and the time cues. It follows every change, not only presets. */
  function glanceEl() {
    const meter = (label: string, value: string, frac: number) =>
      h('div', { class: 'ph-sx-meter' }, h('span', { class: 'ph-sx-meter-val' }, value), h('span', { class: 'ph-sx-meter-label' }, label), h('i', { style: `--f: ${Math.min(1, Math.max(0.04, frac)).toFixed(3)}` }))
    const hide = s.lens.auto_hide_s
    const gap = s.cues.min_gap_s
    const time = s.timing.time_cues === 'off' || !s.cues.types.time ? 'No time cues' : s.timing.time_cues === 'end' ? 'Time cues near the end only' : 'Time cues when behind or near the end'
    const on = CUE_TYPES.filter(t => s.cues.types[t]).length
    return h(
      'div',
      { class: 'ph-sx-glance', role: 'group', 'aria-label': 'What these settings do' },
      h(
        'div',
        { class: 'ph-sx-meters' },
        meter('silence first', `${s.cues.wait_ms / 1000} s`, s.cues.wait_ms / 3000),
        meter('on the lens', hide ? `${hide} s` : 'Stays', hide ? hide / 15 : 1),
        meter('between cues', gap ? `${gap} s` : 'No gap', gap / 20),
      ),
      h(
        'div',
        { class: 'ph-sx-tags', 'aria-label': `${on} of ${CUE_TYPES.length} cue types on` },
        CUE_TYPES.map(t => h('span', { class: `ph-sx-tag${s.cues.types[t] ? ' on' : ''}` }, t === 'notes' ? 'NOTES' : (ROWS.find(r => r.key === `cues.types.${t}`)?.label ?? t))),
      ),
      h('p', { class: 'ph-sx-time' }, `${time}${warnings().length ? ` · warns at ${warnings().join(', ')}` : ' · no fixed warnings'}`),
    )
  }

  function groupEl(g: Group, label: string) {
    const n = groupChanges(s, g)
    const rows = ROWS.filter(r => r.group === g && !r.featured)
    const firstType = rows.findIndex(r => r.key.startsWith('cues.types.'))
    const d = h(
      'details',
      { class: 'ph-sx-group' },
      h(
        'summary',
        null,
        h('span', { class: 'ph-sx-sum-text' }, h('span', { class: 'ph-sx-sum-title' }, label), h('span', { class: `ph-sx-sum-sub${n ? ' changed' : ''}` }, summary(g))),
        h('span', { class: 'ph-sx-chev', 'aria-hidden': 'true' }, icon('ChevronRight', 18)),
      ),
      h(
        'div',
        { class: 'ph-sx-body' },
        g === 'timing' && (defaults ? note('Used when a pitch has a time limit.') : !c.timeLimit && note('These need a time limit. Set one under Team.')),
        rows.map((r, i) => [i === firstType && h('p', { class: 'ph-sx-subhead' }, 'Cue types'), itemEl(r)]),
        n > 0 && !s.locked && textButton(`Reset ${label.toLowerCase()} to preset`, () => change(resetGroup(s, g))),
      ),
    )
    d.open = open.has(g)
    d.addEventListener('toggle', () => (d.open ? open.add(g) : open.delete(g)))
    return d
  }

  function lockEl() {
    const box = h('input', { type: 'checkbox', role: 'switch', class: 'ph-switch', 'aria-label': 'Lock for pitch day' })
    box.checked = s.locked
    box.addEventListener('change', () => {
      if (box.checked) return void change(setLocked(s, true), false)
      // Unlocking asks once: pitch-day changes are the risky ones.
      box.checked = true
      confirmUnlock = true
      draw(false)
    })
    return [
      h(
        'label',
        { class: `ph-sx-lock${s.locked ? ' on' : ''}` },
        h('span', { class: 'ph-sx-sum-text' }, h('span', { class: 'ph-sx-sum-title' }, 'Lock for pitch day')),
        box,
      ),
      confirmUnlock &&
        h(
          'div',
          { class: 'ph-sx-confirm', role: 'group', 'aria-label': 'Unlock the settings?' },
          h('span', { class: 'ph-sx-confirm-text' }, h('strong', null, 'Unlock?'), ' Changes apply at the next Start.'),
          h(
            'span',
            { class: 'ph-sx-confirm-btns' },
            h('button', { type: 'button', class: 'ph-sx-keep', onclick: () => ((confirmUnlock = false), draw(false)) }, 'Keep locked'),
            h('button', { type: 'button', class: 'ph-sx-unlock', onclick: () => ((confirmUnlock = false), change(setLocked(s, false), false)) }, 'Unlock'),
          ),
        ),
    ]
  }

  /** A short line for 8 s, in place of the Save as my default / Reset all row that made it (so it never
   *  lands on top of those buttons): Reset all (with Undo), and Save as my default (or why not). */
  function showToast(text: string, undo?: () => void, danger = false) {
    // The row is the toast's next sibling in .ph-sx-foot; CSS hides it while the toast isn't [hidden].
    const row = () => toast.nextElementSibling
    toast.classList.toggle('danger', danger)
    // It slides up and back down (motion.ts); `hidden` is set once it's gone, then the row fades back in.
    const hide = () =>
      !toast.hidden &&
      toastOut(toast, () => {
        if (toast.firstChild !== shown) return
        toast.hidden = true
        fadeIn(row(), MOTION.base)
      })
    render(toast, h('span', null, text), undo && h('button', { onclick: () => (hide(), undo()) }, 'Undo'))
    const shown = toast.firstChild
    // Hidden: the row fades out, then the toast comes up where it was. On its way out: straight back in.
    // Already up: just the new words.
    const anims = toast.getAnimations?.() ?? []
    if (toast.hidden || anims.length) {
      const wasHidden = toast.hidden
      anims.forEach(a => a.cancel())
      row()?.getAnimations?.().forEach(a => a.cancel())
      toast.hidden = false
      if (wasHidden) fadeAway(row())
      toastIn(toast, wasHidden && motionOn() ? MOTION.fast : 0)
    }
    setTimeout(() => toast.firstChild === shown && hide(), 8000)
  }

  function draw(sample: boolean, wait = false) {
    drawPreview(sample, wait)
    const active = activePreset(s)
    const n = Object.keys(PRESETS).length
    const resetBtn = textButton(
      'Reset all',
      () => {
        const before = s
        change(resetAll(s))
        showToast(`Reset to ${presetLabel(s)}.`, () => change(before))
      },
    )
    resetBtn.disabled = s.locked
    render(
      content,
      h(
        'div',
        { class: 'ph-sx-presets', role: 'radiogroup', 'aria-label': 'Preset', style: `grid-template-columns: repeat(${n}, minmax(0, 1fr))` },
        (Object.keys(PRESETS) as PresetName[]).map(name => {
          const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(active === name), class: `ph-preset${active === name ? ' on' : ''}` }, PRESETS[name].label)
          b.disabled = s.locked
          b.addEventListener('click', () => change(applyPreset(s, name), true, true))
          return b
        }),
      ),
      h('p', { class: 'ph-sx-blurb' }, active === 'custom' ? `Custom · ${plural(changes(s).length, 'change')} from ${PRESETS[basePreset(s)].label}` : PRESETS[active].blurb),
      glanceEl(),
      h('div', { class: 'ph-sx-feature' }, ROWS.filter(r => r.featured).map(r => itemEl(r)), c.script?.()),
      h('div', { class: 'ph-sx-list' }, !defaults && lockEl(), GROUPS.map(g => groupEl(g.id, g.label))),
      h(
        'div',
        { class: 'ph-sx-foot' },
        toast,
        h(
          'div',
          { class: 'ph-sx-foot-btns' },
          c.putDefault &&
            textButton('Save as my default', async () => {
              try {
                await c.putDefault!(s)
                showToast('Saved as your default for new pitches.')
              } catch (err) {
                showToast(err instanceof ApiError ? err.message : 'Couldn’t save your default.', undefined, true)
              }
            }),
          resetBtn,
        ),
      ),
    )
  }

  render(body, h('div', { class: 'ph-sx' }, preview, content))
  draw(true)
}

// ── styles (this screen only; tokens from #phone, see DESIGN.md) ──────────────
function ensureStyles() {
  if (typeof document === 'undefined' || document.getElementById('ph-settings-style')) return
  const style = document.createElement('style')
  style.id = 'ph-settings-style'
  style.textContent = CSS
  document.head.appendChild(style)
}

const CSS = `
  .ph-sx { flex: 1; display: flex; flex-direction: column; min-width: 0; }
  /* The hero: the live lens preview, pinned while the rows scroll under it. */
  .ph-sx-preview { position: sticky; top: 0; z-index: 2; padding: 4px 0 0; background: var(--bg, #000); }
  .ph-sx-preview + .ph-sx-sheet { margin-top: 14px; }
  #phone .ph-sx-preview .lens { border-radius: 22px; }
  #phone .ph-sx-preview .lens-caption { padding: 10px 16px; }
  .ph-sx-preview { isolation: isolate; }
  .ph-sx-save { position: absolute; top: 12px; right: 12px; z-index: 1; }
  .ph-sx-save:empty { display: none; }
  .ph-sx-locked { color: var(--text, #f2f5f3); font-weight: 500; }

  /* The sheet: black surface, rounded top. Inside a design-system sheet already, it goes flat. */
  .ph-sx-sheet { display: grid; gap: 14px; grid-template-columns: minmax(0, 1fr); background: var(--sheet, #0c0f0e); border-radius: 28px 28px 0 0;
    border-top: 1px solid rgba(255,255,255,0.07); padding: 18px 18px 28px; }
  /* In the pitch screen's padded body, the sheet runs edge to edge. */
  .hm-body .ph-sx-sheet { flex: 1; align-content: start; margin-left: -16px; margin-right: -16px; margin-bottom: -24px; }
  .ui-screen:has(.ph-sx-sheet) > .ph-donebar { margin-top: -28px; background: linear-gradient(to bottom, rgba(12,15,14,0), var(--sheet, #0c0f0e) 40%); }
  .hm-body .ph-sx-sheet { padding-bottom: 48px; }
  .ui-sheet .ph-sx-sheet { background: none; border: 0; border-radius: 0; padding: 0; margin: 0; }

  /* Presets: one segmented control. */
  .ph-sx-presets { display: grid; gap: 3px; padding: 4px; border-radius: 999px; background: var(--surface-2, #151917); }
  #phone .ph-sx-presets button.ph-preset { display: flex; align-items: center; justify-content: center; min-height: 42px; padding: 0 6px; border: 0; border-radius: 999px; background: none; box-shadow: none; color: var(--muted, #8b938d);
    font-size: 15px; font-weight: 550; white-space: nowrap; }
  #phone .ph-sx-presets button.ph-preset.on { background: var(--hud, #4dff88); color: #000; }
  .ph-sx-blurb { margin: -4px 4px 0; font-size: 14px; line-height: 1.4; color: var(--muted, #8b938d); text-align: center; }

  /* At a glance: three timings, the cue types, the time cues. */
  .ph-sx-glance { display: grid; gap: 12px; padding: 14px 14px 12px; border-radius: 18px; background: var(--surface-2, #151917); }
  .ph-sx-meters { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
  .ph-sx-meter { display: grid; gap: 2px; min-width: 0; }
  .ph-sx-meter-val { font-size: 19px; font-weight: 600; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ph-sx-meter-label { font-size: 11.5px; line-height: 1.25; color: var(--muted, #8b938d); }
  .ph-sx-meter i { display: block; height: 3px; margin-top: 6px; border-radius: 2px; background: rgba(255,255,255,0.08); position: relative; overflow: hidden; }
  .ph-sx-meter i::after { content: ''; position: absolute; inset: 0 auto 0 0; width: calc(var(--f) * 100%); border-radius: 2px; background: var(--hud, #4dff88); }
  .ph-sx-tags { display: flex; flex-wrap: wrap; gap: 5px; }
  .ph-sx-tag { padding: 3px 8px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.07); font-size: 10.5px; font-weight: 600; letter-spacing: 0.05em; white-space: nowrap;
    color: var(--faint, #5d655f); text-decoration: line-through; text-decoration-color: rgba(255,255,255,0.25); }
  .ph-sx-tag.on { color: var(--hud, #4dff88); border-color: rgba(77,255,136,0.32); text-decoration: none; }
  .ph-sx-time { margin: 0; font-size: 12.5px; line-height: 1.35; color: var(--muted, #8b938d); }
  /* The preview while the wait plays, and the debug line. */
  .ph-sx-pause { display: grid; gap: 8px; font-family: var(--mono, ui-monospace, monospace); font-size: 12px; letter-spacing: 0.04em; color: var(--hud, #4dff88); opacity: .7; }
  .ph-sx-pause i { display: block; height: 2px; border-radius: 1px; background: rgba(77,255,136,0.18); position: relative; overflow: hidden; }
  .ph-sx-pause i::after { content: ''; position: absolute; inset: 0; background: var(--hud, #4dff88); transform-origin: left; animation: ph-sx-wait var(--wait) linear both; }
  @keyframes ph-sx-wait { from { transform: scaleX(0); } to { transform: scaleX(1); } }
  .ph-sx-debug { position: absolute; top: 10px; left: 16px; font-family: var(--mono, ui-monospace, monospace); font-size: 10px; letter-spacing: 0.04em; color: var(--hud, #4dff88); opacity: .5; }

  /* The featured row (next line on the lens): on the main screen, under the glance card. */
  .ph-sx-feature { margin-top: 4px; }
  .ph-sx-feature .ph-sx-item { border-top: 0; padding: 4px 0 10px; }
  .ph-sx-feature .ph-sx-item-label { font-size: 16px; font-weight: 600; }

  /* Rows: the lock, then the groups. Hairlines between. */
  .ph-sx-list { display: grid; }
  .ph-sx-list > * + * { box-shadow: inset 0 1px 0 var(--line, rgba(255,255,255,0.08)); }
  #phone .ph-sx-lock, .ph-sx-group > summary { display: flex; align-items: center; gap: 14px; min-height: 62px; padding: 10px 2px; box-sizing: border-box; cursor: pointer; }
  #phone .ph-sx-lock { color: var(--text, #f2f5f3); font-size: 15px; }
  .ph-sx-sum-text { flex: 1; min-width: 0; display: grid; gap: 2px; }
  .ph-sx-sum-title { font-size: 16px; font-weight: 550; letter-spacing: -0.01em; }
  .ph-sx-sum-sub { font-size: 13px; color: var(--muted, #8b938d); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ph-sx-sum-sub.changed { color: var(--hud, #4dff88); }
  .ph-sx-group > summary { list-style: none; }
  .ph-sx-group > summary::-webkit-details-marker { display: none; }
  .ph-sx-chev { flex: none; display: grid; color: var(--faint, #5d655f); transition: transform .2s; }
  .ph-sx-group[open] .ph-sx-chev { transform: rotate(90deg); }
  .ph-sx-body { display: grid; gap: 0; padding: 0 0 12px; }
  .ph-sx-body > .ui-note { margin: 0 0 6px; font-size: 13px; }
  .ph-sx-body > .ui-textbtn { margin-top: 6px; }
  .ph-sx-subhead { margin: 14px 0 0; font-size: 12px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--faint, #5d655f); }

  /* One setting: label (+ one muted line), its control on the right or full width under it. */
  .ph-sx-item { display: flex; align-items: center; gap: 10px 14px; padding: 12px 0; border-top: 1px solid rgba(255,255,255,0.05); }
  .ph-sx-item.stacked { display: grid; grid-template-columns: minmax(0, 1fr); }
  .ph-sx-item-text { flex: 1; min-width: 0; display: grid; gap: 1px; }
  .ph-sx-item-label { display: inline-flex; align-items: center; gap: 7px; font-size: 15px; font-weight: 500; }
  .ph-sx-item-sub { font-size: 12.5px; line-height: 1.35; color: var(--muted, #8b938d); }
  .ph-sx .ph-set-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--hud, #4dff88); box-shadow: 0 0 8px rgba(77,255,136,0.7); }
  .ph-sx-seg { display: grid; gap: 2px; padding: 3px; border-radius: 12px; background: var(--surface-2, #151917); }
  #phone .ph-sx-seg button { min-height: 36px; padding: 0 4px; border: 0; border-radius: 9px; background: none; box-shadow: none; color: var(--muted, #8b938d);
    font-size: 13px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #phone .ph-sx-seg button.on { background: rgba(255,255,255,0.12); color: var(--text, #f2f5f3); }
  #phone .ph-sx select.ph-sx-select, #phone .ph-sx input.ph-sx-text { width: 100%; box-sizing: border-box; min-height: 44px; padding: 0 12px; border-radius: 12px;
    background: var(--surface-2, #151917); border: 1px solid rgba(255,255,255,0.06); color: var(--text, #f2f5f3); font: inherit; font-size: 15px; }
  #phone .ph-sx input.ph-sx-num { flex: none; width: 5em; min-height: 40px; padding: 0 10px; border-radius: 12px; text-align: center;
    background: var(--surface-2, #151917); border: 1px solid rgba(255,255,255,0.06); color: var(--text, #f2f5f3); font: inherit; font-size: 15px; }
  #phone .ph-sx input:focus, #phone .ph-sx select:focus { outline: none; border-color: rgba(77,255,136,0.55); }
  #phone .ph-sx input.ph-switch { flex: none; }
  #phone .ph-sx input:disabled, #phone .ph-sx select:disabled, #phone .ph-sx button:disabled { opacity: .45; cursor: default; }
  #phone .ph-sx .ph-sx-lock input.ph-switch:disabled { opacity: 1; }

  /* Unlock? inline, under the lock row. */
  .ph-sx-confirm { display: grid; gap: 8px; padding: 12px 12px 10px 14px; margin: 0 0 10px; border-radius: 14px; background: rgba(243,201,105,0.08); animation: m-drop var(--m-base, 220ms) var(--m-ease, ease-out); }
  .ph-sx-list > .ph-sx-confirm { box-shadow: none; }
  .ph-sx-confirm-text { font-size: 14px; color: var(--muted, #8b938d); }
  .ph-sx-confirm-btns { display: flex; justify-content: flex-end; gap: 6px; }
  .ph-sx-confirm-text strong { color: var(--text, #f2f5f3); font-weight: 600; }
  #phone .ph-sx-confirm button { min-height: 36px; padding: 0 14px; border-radius: 999px; font-size: 14px; font-weight: 600; box-shadow: none; }
  #phone .ph-sx-confirm button.ph-sx-keep { border: 0; background: none; color: var(--muted, #8b938d); }
  #phone .ph-sx-confirm button.ph-sx-unlock { border: 0; background: var(--text, #f2f5f3); color: #000; }

  /* Footer: two quiet actions. The screen's one primary is Done, under it. */
  /* The toast they make takes their place (one grid cell, toast first): the row hides while it's up. Tall
     enough for the toast either way, so nothing below moves when it comes and goes. */
  .ph-sx-foot { display: grid; align-items: center; justify-items: center; min-height: 48px; }
  .ph-sx-foot > * { grid-area: 1 / 1; }
  .ph-sx-foot-btns { display: flex; justify-content: center; flex-wrap: wrap; gap: 4px 8px; }
  .ph-sx-toast:not([hidden]) + .ph-sx-foot-btns { visibility: hidden; opacity: 0; }
  #phone .ph-toast.ph-sx-toast { position: relative; left: auto; bottom: auto; transform: none; z-index: 1; box-shadow: none;
    box-sizing: border-box; width: max-content; max-width: 100%; white-space: normal; }
  .ph-toast.ph-sx-toast:not(:has(button)) { padding: 10px 18px; }
  .ph-toast.ph-sx-toast.danger { color: var(--danger, #ff8f85); }

  /* Couldn't load */
  .ph-sx-error { padding: 40px 0 10px; }
  #phone button.ph-sx-ghost { min-height: 48px; padding: 0 22px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.16); background: none; box-shadow: none;
    color: var(--text, #f2f5f3); font-size: 15px; font-weight: 600; display: inline-flex; align-items: center; gap: 8px; }
`
