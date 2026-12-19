// Script (#/talk/:id/script): every line the lens will show as the steady next line, one per point, in
// order. "One at a time" is the main view: the lens drawn as the glasses draw the line (the line font over
// up to two rows, cut where the lens cuts it), Previous / Next and swipes, the line read aloud by the
// phone's own voice (speechSynthesis: no network), and Play all through the script. "All lines" lists them
// by slide. Any line can be rewritten: the edit is a point correction (as on What it learned), so the
// speaker's words win over the written line, and "Back to written line" undoes it. A light check marks lines
// that sound written (script-lint.ts, the speech service's lint).
// The rules are in script-model.ts; this only draws them.
import { normalizeSettings, type SubtextSettings } from '../contract/settings'
import { ApiError, type Correction } from './api'
import { h, render } from './dom'
import { icon } from './icons'
import { labelFor, lensClasses } from './lens-settings'
import { lensPreview } from './look'
import { slideIn } from './motion'
import { statusChip, type PrepContext } from './prep-screens'
import { buttonRow, ensureDeckStyles, heroEmpty, quietLink, smallButton } from './deck-ui'
import { lintAdvice, lintLine } from './script-lint'
import { lensRows } from './script-lens'
import { checkEdit, clampIndex, correctionsPath, counterText, LINE_MAX, lineCorrection, progressText, revertCorrection, scriptLines, speakable, type ScriptItem } from './script-model'
import { note, textButton } from './ui'

export type ScriptContext = PrepContext

type View = 'one' | 'all'
/** Where the speaker was in each pitch's script (kept across the redraw a save makes). */
const places = new Map<string, { index: number; view: View; flash?: { text: string; until: number } }>()
/** How long a "Saved" message stays: through the redraws while the glasses pick the change up. */
const FLASH_MS = 6000
/** The last drawn screen's listeners: a redraw (a save, the refresh while the service works) drops them. */
let detach: (() => void) | null = null

/** A short pause between lines in Play all. */
const PLAY_GAP_MS = 700

const synth = (): SpeechSynthesis | null => {
  try {
    return typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined' ? speechSynthesis : null
  } catch {
    return null
  }
}

export async function scriptTab(body: HTMLElement, c: ScriptContext) {
  detach?.()
  detach = null
  ensureStyles()
  ensureDeckStyles()
  const p = c.prep
  const talkId = c.talk.talk_id
  const path = `#/talk/${encodeURIComponent(talkId)}`
  if (!p.prep) {
    render(
      body,
      p.pending
        ? heroEmpty({ title: 'Reading your deck', line: 'Your lines appear in a few seconds.' })
        : p.assistant === 'off'
          ? heroEmpty({ title: 'No assistant', line: 'None is connected to this laptop.' })
          : c.sources.length
            ? heroEmpty({ title: 'Waiting for the assistant', line: 'Your lines appear once it’s back.' })
            : heroEmpty({ title: 'No deck yet', line: 'Your script is written from it.', action: quietLink('Go to Deck', `${path}/material`) }),
    )
    return
  }
  const script = scriptLines(p)
  const items = script.items
  if (!items.length) {
    render(body, heroEmpty({ title: 'No lines yet', line: script.removed ? 'Every point is switched off.' : 'It found no points to say.' }))
    return
  }

  // The pitch's lens settings: text size, label, where the lines sit. Defaults if they can't be read.
  let s: SubtextSettings = normalizeSettings(undefined)
  try {
    s = normalizeSettings((await c.api.talkSettings(talkId)).settings)
  } catch {
    // Offline or an old service: the default lens still shows the line.
  }

  const place = places.get(talkId) ?? { index: 0, view: 'one' as View }
  places.set(talkId, place)
  place.index = clampIndex(place.index, items.length)
  const flash = place.flash && Date.now() < place.flash.until ? place.flash.text : null
  if (!flash) delete place.flash

  const voice = synth()
  /** Which line is being read aloud, and whether Play all is running. A new run cancels the last. */
  let run = 0
  let playingAll = false
  let speakingIndex: number | null = null
  let editing: string | null = null
  let gap: ReturnType<typeof setTimeout> | null = null

  const stopSpeaking = () => {
    run++
    playingAll = false
    speakingIndex = null
    if (gap) clearTimeout(gap)
    gap = null
    voice?.cancel()
    body.querySelector('.sc-one, .sc-all')?.classList.remove('sc-playing')
  }
  // Leaving the screen stops the voice.
  const onLeave = () => {
    stopSpeaking()
    removeEventListener('hashchange', onLeave)
    removeEventListener('keydown', onKey)
    if (detach === onLeave) detach = null
  }
  addEventListener('hashchange', onLeave)
  detach = onLeave

  /** Read one line aloud; `then` runs when it finishes (not when it was stopped). */
  const speak = (i: number, then?: () => void) => {
    if (!voice) return
    const token = ++run
    voice.cancel()
    speakingIndex = i
    const u = new SpeechSynthesisUtterance(speakable(items[i].text))
    u.rate = 1
    const end = () => {
      if (token !== run) return
      speakingIndex = null
      if (then && body.isConnected) then()
      else draw()
    }
    u.onend = end
    u.onerror = () => {
      if (token !== run) return
      stopSpeaking()
      draw()
    }
    voice.speak(u)
  }
  const playOne = () => {
    if (speakingIndex === place.index && !playingAll) {
      stopSpeaking()
      return draw()
    }
    stopSpeaking()
    speak(place.index)
    draw()
  }
  const playAll = () => {
    if (playingAll) {
      stopSpeaking()
      return draw()
    }
    stopSpeaking()
    playingAll = true
    // From the line showing (from the start when it's the last one).
    if (place.index >= items.length - 1) place.index = 0
    place.view = 'one'
    const first = place.index
    const step = (i: number) => {
      place.index = i
      draw(i === first ? 0 : 1)
      speak(i, () => {
        if (!playingAll) return
        if (i + 1 >= items.length) {
          stopSpeaking()
          return draw()
        }
        gap = setTimeout(() => playingAll && body.isConnected && step(i + 1), PLAY_GAP_MS)
      })
    }
    step(place.index)
  }

  const move = (dir: 1 | -1) => {
    const next = clampIndex(place.index + dir, items.length)
    if (next === place.index || editing) return
    stopSpeaking()
    place.index = next
    draw(dir)
  }
  const onKey = (e: KeyboardEvent) => {
    if (!body.isConnected) return removeEventListener('keydown', onKey)
    if (place.view !== 'one' || editing) return
    const t = e.target as HTMLElement | null
    if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return
    if (e.key === 'ArrowRight') move(1)
    else if (e.key === 'ArrowLeft') move(-1)
  }
  addEventListener('keydown', onKey)

  // ── saving an edit, or going back to the written line ──────────────────────
  const send = async (correction: object, done: string) => {
    try {
      await c.api.call('POST', correctionsPath(talkId), correction)
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        place.flash = { text: 'Changed a moment ago. The latest is shown now.', until: Date.now() + FLASH_MS }
        editing = null
        c.refresh()
        return
      }
      throw err
    }
    place.flash = { text: done, until: Date.now() + FLASH_MS }
    editing = null
    c.refresh()
  }
  const save = (item: ScriptItem, value: string) => send(lineCorrection(item.point_id, value, p.corrections), 'Saved. The lens uses your line from now on.')
  const revert = (item: ScriptItem) => send(revertCorrection(item.point_id, p.corrections), 'Back to the written line. The lens shows it once the glasses have it.')

  /** The edit box: the line, a 90-character counter, the check and the lens rows as you type. */
  const editor = (item: ScriptItem, onType?: (text: string) => void) => {
    const input = h('textarea', { class: 'sc-input', rows: 3, 'aria-label': 'Your line', enterkeyhint: 'done', spellcheck: true }) as HTMLTextAreaElement
    // Their whole edit, even past what the lens fits (an edit from What it learned can be longer).
    input.value = item.edit?.value?.replace(/\s+/g, ' ').trim() ?? item.text
    const counter = h('span', { class: 'sc-count' })
    const hint = h('p', { class: 'sc-hint' })
    const msg = note('', 'warn')
    const saveBtn = smallButton('Save', undefined, 'go')
    const update = () => {
      const typed = input.value
      counter.textContent = counterText(typed)
      const tidy = typed.replace(/\s+/g, ' ').trim()
      counter.classList.toggle('over', tidy.length > LINE_MAX)
      const hits = lintLine(tidy)
      const cut = tidy.length > 0 && tidy.length <= LINE_MAX && lensRows(tidy, s.lens.text_size).cut
      hint.textContent = hits.length ? `Sounds written · ${hits.map(x => x.reason).join(' · ')}. ${lintAdvice(hits)}` : cut ? 'Runs past two rows on the lens: the end gets cut.' : ''
      hint.className = `sc-hint${hits.length || cut ? ' warn' : ''}`
      const check = checkEdit(typed, item.text)
      saveBtn.disabled = !check.ok
      msg.textContent = ''
      onType?.(tidy)
    }
    input.addEventListener('input', update)
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        if (!saveBtn.disabled) saveBtn.click()
      } else if (e.key === 'Escape') cancel()
    })
    const cancel = () => {
      editing = null
      draw()
    }
    saveBtn.addEventListener('click', async () => {
      const check = checkEdit(input.value, item.text)
      if (!check.ok) {
        if (check.problem) msg.textContent = check.problem
        return
      }
      saveBtn.disabled = true
      msg.className = 'ui-note neutral'
      msg.textContent = 'Saving…'
      try {
        await save(item, check.value)
      } catch (err) {
        saveBtn.disabled = false
        msg.className = 'ui-note warn'
        msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t save that.'
      }
    })
    // Their own edit can go back to the line written for them (from their slides or their script).
    const back = item.edit
      ? h(
          'div',
          { class: 'sc-back' },
          textButton('Back to written line', async () => {
            msg.className = 'ui-note neutral'
            msg.textContent = 'Saving…'
            try {
              await revert(item)
            } catch (err) {
              msg.className = 'ui-note warn'
              msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t change that.'
            }
          }),
          item.before && h('p', { class: 'sc-before' }, `“${item.before}”`),
        )
      : null
    const box = h(
      'div',
      { class: 'sc-edit ph-editing' },
      h('label', { class: 'sc-edit-label' }, h('span', null, 'Say it your way'), counter),
      input,
      hint,
      buttonRow(saveBtn, smallButton('Cancel', cancel)),
      back,
      msg,
    )
    update()
    setTimeout(() => {
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    }, 0)
    return box
  }

  // ── the pieces ─────────────────────────────────────────────────────────────
  /** The lens as the glasses draw the steady line: its label, then the line font over up to two rows. */
  const lensFor = (item: ScriptItem, text = item.text) => {
    const label = s.lens.lines === 'cue' ? null : labelFor(item.label, s)
    const box = lensPreview({ label, cue: text, mate: null, status: '' }, { size: 'hero' })
    box.className += ` ${lensClasses(s)} sc-lens`
    const { rows } = lensRows(text, s.lens.text_size)
    box.querySelector('.lens-cue')?.replaceChildren(h('div', { class: 'sc-rows' }, rows.map(r => h('span', null, r))))
    return box
  }

  /** The quiet facts under a line: where it came from, a pending edit's status, the check, a cut. */
  const meta = (item: ScriptItem) => {
    // Their own script sentence isn't judged (item.lint is empty for it).
    const written = item.lint.length ? item.lint.map(x => x.reason).join(' · ') : null
    const cut = lensRows(item.text, s.lens.text_size).cut
    return h(
      'div',
      { class: 'sc-meta' },
      h('span', { class: 'sc-tag' }, item.tag ?? 'Summary for now'),
      item.edit && item.edit.status !== 'in_use' ? statusChip(item.edit as Correction) : null,
      item.undo ? statusChip(item.undo as Correction) : null,
      written && h('span', { class: 'sc-chip', title: lintAdvice(item.lint) ?? '' }, `Sounds written · ${written}`),
      cut && h('span', { class: 'sc-chip' }, 'Cut on the lens'),
    )
  }

  const tabs = () =>
    h(
      'div',
      { class: 'sc-seg', role: 'tablist', 'aria-label': 'Show' },
      (
        [
          ['one', 'One at a time'],
          ['all', 'All lines'],
        ] as Array<[View, string]>
      ).map(([v, label]) =>
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: place.view === v ? 'on' : '',
            'aria-selected': String(place.view === v),
            onclick: () => {
              if (place.view === v) return
              stopSpeaking()
              editing = null
              place.view = v
              draw()
            },
          },
          label,
        ),
      ),
    )

  const top = () =>
    h(
      'div',
      { class: 'sc-top' },
      tabs(),
      script.missing > 0 && note('Lines appear after the next update. Until then the lens shows each point’s summary.', 'neutral'),
      flash && note(flash, flash.startsWith('Changed') ? 'warn' : 'ok'),
    )

  // One line at a time: the main view.
  const one = (dir: 0 | 1 | -1) => {
    const item = items[place.index]
    const isEditing = editing === item.point_id
    const lensSlot = h('div', { class: 'sc-lens-slot' }, lensFor(item))
    const speaking = speakingIndex === place.index
    const prev = smallButton('Previous', () => move(-1))
    const next = smallButton('Next', () => move(1))
    prev.disabled = place.index === 0 || isEditing
    next.disabled = place.index === items.length - 1 || isEditing
    const play = voice
      ? h('button', { type: 'button', class: `sc-play${speaking ? ' on' : ''}`, 'aria-label': speaking ? 'Stop reading' : 'Read this line aloud', title: speaking ? 'Stop' : 'Read aloud', onclick: playOne }, icon(speaking ? 'Square' : 'Play', 22))
      : null
    // Swipe left for the next line, right for the one before.
    let x0: number | null = null
    let y0 = 0
    lensSlot.addEventListener('touchstart', e => ((x0 = e.touches[0].clientX), (y0 = e.touches[0].clientY)), { passive: true })
    lensSlot.addEventListener('touchend', e => {
      if (x0 === null) return
      const dx = e.changedTouches[0].clientX - x0
      const dy = e.changedTouches[0].clientY - y0
      x0 = null
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) move(dx < 0 ? 1 : -1)
    })
    const view = h(
      'section',
      { class: `sc-one${playingAll || speaking ? ' sc-playing' : ''}`, 'aria-label': 'One line at a time' },
      h('div', { class: 'sc-where' }, h('span', { class: 'sc-heading' }, item.heading), h('span', { class: 'sc-progress', 'aria-live': 'polite' }, progressText(place.index, items.length))),
      lensSlot,
      meta(item),
      isEditing
        ? editor(item, text => lensSlot.replaceChildren(lensFor(item, text || ' ')))
        : [
            h('div', { class: 'sc-nav' }, prev, play ?? h('span', { class: 'sc-play-gap' }), next),
            h(
              'div',
              { class: 'sc-actions' },
              voice && textButton(playingAll ? 'Stop' : 'Play all', playAll),
              smallButton('Edit', () => {
                stopSpeaking()
                editing = item.point_id
                draw()
              }),
            ),
          ],
    )
    if (dir) slideIn(lensSlot, dir)
    return view
  }

  // Every line, by slide.
  const all = () =>
    h(
      'section',
      { class: `sc-all${speakingIndex !== null ? ' sc-playing' : ''}`, 'aria-label': 'All lines' },
      script.groups.map(g =>
        h(
          'div',
          { class: 'sc-group' },
          h('h2', { class: 'sc-group-head' }, g.heading),
          h(
            'ol',
            { class: 'sc-rows-list' },
            g.items.map(item =>
              h(
                'li',
                { class: `sc-row${speakingIndex === item.index ? ' speaking' : ''}` },
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'sc-row-line',
                    'aria-label': `Line ${item.index + 1}: ${item.text}. Show it on the lens.`,
                    onclick: () => {
                      stopSpeaking()
                      place.index = item.index
                      place.view = 'one'
                      draw()
                    },
                  },
                  h('span', { class: 'sc-row-n', 'aria-hidden': 'true' }, String(item.index + 1)),
                  h('span', { class: `sc-row-text${item.source ? '' : ' summary'}` }, item.text),
                ),
                editing === item.point_id
                  ? editor(item)
                  : h(
                      'div',
                      { class: 'sc-row-foot' },
                      meta(item),
                      h(
                        'div',
                        { class: 'sc-row-btns' },
                        voice &&
                          h(
                            'button',
                            {
                              type: 'button',
                              class: `sc-play small${speakingIndex === item.index ? ' on' : ''}`,
                              'aria-label': speakingIndex === item.index ? 'Stop reading' : `Read line ${item.index + 1} aloud`,
                              onclick: () => {
                                if (speakingIndex === item.index) {
                                  stopSpeaking()
                                  return draw()
                                }
                                stopSpeaking()
                                speak(item.index)
                                draw()
                              },
                            },
                            icon(speakingIndex === item.index ? 'Square' : 'Play', 16),
                          ),
                        smallButton('Edit', () => {
                          stopSpeaking()
                          editing = item.point_id
                          draw()
                        }),
                      ),
                    ),
              ),
            ),
          ),
        ),
      ),
      script.removed > 0 && h('p', { class: 'dl-sub' }, `${script.removed} point${script.removed === 1 ? '' : 's'} switched off: the lens skips ${script.removed === 1 ? 'it' : 'them'}.`),
      script.offLens > 0 && h('p', { class: 'dl-sub' }, `${script.offLens} point${script.offLens === 1 ? ' isn’t a line' : 's aren’t lines'} on your lens: slide details like a web address, or a teammate’s part.`),
    )

  function draw(dir: 0 | 1 | -1 = 0) {
    if (!body.isConnected) return
    render(body, h('div', { class: 'sc' }, top(), place.view === 'one' ? one(dir) : all()))
  }
  draw()
}

// ── styles (this screen only; tokens from #phone, see DESIGN.md) ──────────────
function ensureStyles() {
  if (typeof document === 'undefined' || document.getElementById('sc-style')) return
  const style = document.createElement('style')
  style.id = 'sc-style'
  style.textContent = CSS
  document.head.appendChild(style)
}

const CSS = `
  .sc { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); }
  .sc-top { display: grid; gap: 10px; }
  .sc-top .ui-note { margin: 0; }
  .sc-seg { display: grid; grid-template-columns: 1fr 1fr; gap: 3px; padding: 4px; border-radius: 999px; background: var(--surface-2, #151917); }
  #phone .sc-seg button { min-height: 38px; padding: 0 8px; border: 0; border-radius: 999px; background: none; box-shadow: none; color: var(--muted, #8b938d);
    font: inherit; font-size: 14px; font-weight: 550; white-space: nowrap; cursor: pointer; }
  #phone .sc-seg button.on { background: rgba(255,255,255,0.12); color: var(--text, #f2f5f3); }

  /* One at a time */
  .sc-one { display: grid; gap: 14px; }
  .sc-where { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 0 2px; }
  .sc-heading { min-width: 0; font-size: 13px; font-weight: 600; color: var(--muted, #8b938d); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sc-progress { flex: none; font-size: 13px; color: var(--muted, #8b938d); font-variant-numeric: tabular-nums; }
  .sc-lens-slot { touch-action: pan-y; user-select: none; -webkit-user-select: none; }
  #phone .sc-lens { border-radius: 22px; }
  #phone .sc-lens .lens-glass { min-height: 170px; }
  /* The steady line: the glasses' line font (Helvetica metrics, 600) at the lens's own scale, row for row. */
  .sc-lens .lens-cue { container-type: inline-size; margin-top: 10px; min-height: 0; letter-spacing: 0; }
  .sc-rows { display: grid; font-family: Helvetica, Arial, 'Inter Variable', sans-serif; font-weight: 600; line-height: 1.28;
    font-size: calc(100cqw * 22 / 456); min-height: calc(2 * 1.28em); }
  .sc-lens.lz-large .sc-rows { font-size: calc(100cqw * 25 / 456); }
  .sc-lens.lz-xl .sc-rows { font-size: calc(100cqw * 28 / 456); }
  .sc-rows > span { display: block; white-space: nowrap; }
  .sc-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; min-height: 24px; }
  .sc-tag { font-size: 12.5px; color: var(--muted, #8b938d); }
  .sc-chip { display: inline-flex; align-items: center; height: 24px; padding: 0 10px; border-radius: 999px; box-sizing: border-box; font-size: 12px; font-weight: 500;
    color: var(--warn, #f3c969); background: rgba(243,201,105,0.09); border: 1px solid rgba(243,201,105,0.22); white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
  .sc-nav { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 12px; }
  #phone .sc-nav > button.dl-btn { width: 100%; min-height: 46px; font-size: 15px; }
  .sc-play-gap { width: 60px; }
  #phone button.sc-play { display: grid; place-items: center; width: 60px; height: 60px; min-height: 60px; padding: 0; border-radius: 50%; border: 0;
    background: var(--hud, #4dff88); color: #000; box-shadow: 0 0 0 8px rgba(77,255,136,0.08); cursor: pointer; }
  #phone button.sc-play .ph-ic { vertical-align: 0; fill: currentColor; }
  #phone button.sc-play.on { background: var(--surface-2, #151917); color: var(--hud, #4dff88); border: 1px solid rgba(77,255,136,0.4); }
  #phone button.sc-play.small { width: 38px; height: 38px; min-height: 38px; box-shadow: none; background: transparent; color: var(--text, #f2f5f3); border: 1px solid rgba(255,255,255,0.14); }
  #phone button.sc-play.small.on { color: var(--hud, #4dff88); border-color: rgba(77,255,136,0.4); }
  .sc-actions { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .sc-actions > .ui-textbtn { color: var(--hud-soft, #b6ffcf); }
  .sc-playing .sc-lens { box-shadow: 0 0 0 1px rgba(77,255,136,0.4), 0 18px 40px -20px rgba(77,255,136,0.5); }

  /* Edit */
  .sc-edit { display: grid; gap: 8px; padding: 12px; border-radius: 16px; background: var(--surface-2, #151917); }
  #phone .sc-edit-label { display: flex; justify-content: space-between; align-items: baseline; font-size: 13px; font-weight: 600; color: var(--muted, #8b938d); }
  .sc-count { font-weight: 500; font-variant-numeric: tabular-nums; }
  .sc-count.over { color: var(--danger, #ff8f85); }
  #phone textarea.sc-input { width: 100%; box-sizing: border-box; min-height: 84px; padding: 10px 12px; border-radius: 12px; resize: vertical;
    background: var(--bg, #000); border: 1px solid rgba(255,255,255,0.1); color: var(--text, #f2f5f3); font: inherit; font-size: 17px; line-height: 1.4; }
  .sc-hint { margin: 0; font-size: 13px; line-height: 1.4; color: var(--muted, #8b938d); }
  .sc-hint:empty { display: none; }
  .sc-hint.warn { color: var(--warn, #f3c969); }
  .sc-edit .ui-textbtn { justify-self: start; padding: 0; }
  .sc-back { display: grid; gap: 2px; justify-items: start; }
  .sc-before { margin: 0; font-size: 13px; line-height: 1.4; color: var(--muted, #8b938d); }
  .sc-edit .ui-note { margin: 0; }
  .sc-edit .ui-note:empty { display: none; }

  /* All lines */
  .sc-all { display: grid; gap: 18px; }
  .sc-group { display: grid; gap: 4px; }
  #phone .sc-group-head { margin: 0 2px 4px; font-family: inherit; font-size: 13px; font-weight: 600; letter-spacing: 0; text-transform: none; color: var(--muted, #8b938d); }
  .sc-rows-list { list-style: none; margin: 0; padding: 0; display: grid; }
  .sc-row { display: grid; gap: 8px; padding: 12px 0; border-top: 1px solid var(--line, rgba(255,255,255,0.08)); }
  .sc-row:first-child { border-top: 0; padding-top: 4px; }
  #phone button.sc-row-line { display: flex; align-items: baseline; gap: 10px; width: 100%; padding: 0; border: 0; background: none; box-shadow: none; text-align: left;
    color: var(--text, #f2f5f3); font: inherit; cursor: pointer; min-height: 0; }
  .sc-row-n { flex: none; width: 1.6em; font-size: 12px; color: var(--faint, #5d655f); font-variant-numeric: tabular-nums; }
  .sc-row-text { font-size: 18px; line-height: 1.38; letter-spacing: -0.01em; font-weight: 500; }
  .sc-row-text.summary { color: var(--muted, #8b938d); font-weight: 400; }
  .sc-row.speaking .sc-row-text { color: var(--hud, #4dff88); }
  .sc-row-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding-left: calc(1.6em + 10px); }
  .sc-row-foot .sc-meta { flex: 1; min-width: 0; }
  .sc-row-btns { flex: none; display: flex; align-items: center; gap: 8px; }
  .sc-row > .sc-edit { margin-left: calc(1.6em + 10px); }
`
