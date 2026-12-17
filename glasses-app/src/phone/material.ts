// Section 3 P2: material. A PDF or pasted text becomes text units on the phone
// (src/phone/extract.ts), goes to our service as a source (or a new revision
// of one), and every unit is shown as it was read: its text, "image only ·
// can't read", or "empty".
import { ApiError, type PhoneApi, type SourceDetail, type SourceSummary, type SourceUnit } from './api'
import { h, render } from './dom'
import { toBase64 } from './voice'
import { doneBar, openEdits } from './done'
import { icon } from './icons'
import { actions, emptyState, field, fieldMessage, info, list, note, oneLiner, overflowMenu, page, pill, primaryButton, row, screenTitle, sheet, textButton, topBar } from './ui'
import { glassesHero } from './hero'
import { buttonRow, ensureDeckStyles, heroEmpty, quietLink, smallButton, thumb } from './deck-ui'
import { ExtractError, nameFromFile, pasteToUnits, unitStatus, type Unit } from './extract'
import { docxToUnits, formatOf, pptxToUnits, type DocxLib, type ZipLib } from './office'

export interface MaterialContext {
  api: PhoneApi
  talkId: string
  go(hash: string): void
  /** Where to go once a file or sample is saved (default: that source, to see what was read).
   *  The New pitch screen sends it to "What it learned" instead (Rokid Step 5). */
  next?: (sourceId: string, read: string) => string
}

const talkPath = (c: MaterialContext) => `#/talk/${encodeURIComponent(c.talkId)}`
/** After saving a file: the source's screen, or where the caller asked to go. */
const afterSave = (c: MaterialContext, sourceId: string, read: string) =>
  c.go(c.next ? c.next(sourceId, read) : `${talkPath(c)}/source/${encodeURIComponent(sourceId)}?read=${encodeURIComponent(read)}`)
/** What the Deck tab takes, folded behind its (i). */
const FORMATS = 'A PDF, PowerPoint (.pptx) or Word (.docx), or pasted text. Pages that are only pictures can’t be read: type their text in.'

/** One line saying what was read, e.g. "7 slides: 5 with text, 1 image only, 1 empty". */
export function summary(units: Unit[]): string {
  const kinds = new Set(units.map(u => u.kind))
  const noun = kinds.size === 1 && kinds.has('slide') ? 'slide' : kinds.size === 1 && kinds.has('page') ? 'page' : 'part'
  const count = (s: ReturnType<typeof unitStatus>) => units.filter(u => unitStatus(u) === s).length
  const parts = [`${count('text')} with text`, count('image_only') && `${count('image_only')} image only`, count('empty') && `${count('empty')} empty`].filter(Boolean)
  const notes = units.filter(u => u.kind === 'speaker_notes').length
  return `${units.length} ${noun}${units.length === 1 ? '' : 's'}: ${parts.join(', ')}${notes ? ` (${notes} speaker note${notes === 1 ? '' : 's'})` : ''}`
}

/** The Deck tab: the files, each a row (cover, name, what was read), and three quiet ways to add another.
 *  With nothing added yet, one job: upload the deck (or paste, or try the sample). */
export async function materialTab(body: HTMLElement, c: MaterialContext, flash: string | null) {
  ensureDeckStyles()
  const sources = await c.api.sources(c.talkId)
  // Back from a file's screen (Done, or a removal): say what happened, in the success colour. Upload
  // progress ("Reading 3 of 8…") and problems show here too.
  const status = note(flash ?? '', flash ? 'ok' : 'neutral')
  status.classList.add('dl-status')
  if (!sources.length) status.style.textAlign = 'center'
  const pick = filePicker(c, null, status)
  const paste = () => c.go(`${talkPath(c)}/paste`)
  const addNote = () => c.go(`${talkPath(c)}/paste/note`)
  const formats = h('details', { class: 'dl-formats' }, h('summary', null, 'What can I add?'), h('p', null, FORMATS))
  if (!sources.length) {
    render(
      body,
      heroEmpty(
        { title: 'Add your deck', line: 'PDF, PowerPoint or Word.', action: primaryButton('Upload your deck', () => pick.open(), { icon: 'Upload' }) },
        pick.input,
        status,
        h('div', { class: 'dl-quiet-row' }, textButton('Paste text', paste, { icon: 'ClipboardPaste' }), textButton('Add a note', addNote, { icon: 'PenLine' })),
        h('div', { class: 'dl-quiet-row' }, quietLink('No deck handy? Use the sample pitch', `${talkPath(c)}/add/sample-pitch`)),
        formats,
      ),
    )
    return
  }
  render(
    body,
    h(
      'div',
      { class: 'dl-tab' },
      status,
      list(...sources.map(s => sourceRow(c, s))),
      h(
        'div',
        { class: 'dl-add' },
        h('button', { type: 'button', onclick: () => pick.open() }, icon('Upload', 20), 'Upload'),
        h('button', { type: 'button', onclick: paste }, icon('ClipboardPaste', 20), 'Paste text'),
        h('button', { type: 'button', onclick: addNote }, icon('PenLine', 20), 'Add a note'),
      ),
      pick.input,
      formats,
    ),
  )
}

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/** A Word document laid out as its pages (docx-preview, on the phone), scaled to the screen's width. */
function wordPages(c: MaterialContext, s: SourceDetail) {
  const box = h('div', { class: 'ph-doc loading', role: 'img', 'aria-label': `${s.name} as uploaded` })
  void (async () => {
    try {
      const [f, { renderAsync }] = await Promise.all([c.api.sourceFile(c.talkId, s.source_id), import('docx-preview')])
      const bytes = Uint8Array.from(atob(f.data), ch => ch.charCodeAt(0))
      const inner = h('div', { class: 'ph-doc-inner' })
      box.replaceChildren(inner)
      await renderAsync(bytes, inner, undefined, { className: 'docx', inWrapper: true, breakPages: true, renderHeaders: true, renderFooters: true, useBase64URL: true, experimental: false })
      // A document that sets no page size gets Word's own default: Letter, 1-inch margins.
      for (const page of inner.querySelectorAll<HTMLElement>('section.docx'))
        if (!page.style.width) Object.assign(page.style, { width: '816px', padding: '96px', minHeight: '1056px', boxSizing: 'border-box' })
      const fit = () => {
        const page = inner.querySelector<HTMLElement>('section.docx')
        if (!page || !box.isConnected) return
        const natural = Math.max(...[...inner.querySelectorAll<HTMLElement>('section.docx')].map(p => p.offsetWidth))
        const scale = Math.min(1, box.clientWidth / natural)
        inner.style.width = `${natural}px`
        inner.style.transform = `scale(${scale})`
        box.style.height = `${inner.scrollHeight * scale}px`
      }
      box.classList.remove('loading')
      fit()
      addEventListener('resize', fit)
    } catch (err) {
      console.warn('[material] Word layout failed:', err)
      box.remove()
    }
  })()
  return box
}
/** For a Word file shown as pages, its paragraphs (what the assistant reads) fold under them. */
function wrapForWord(s: SourceDetail, list: HTMLElement) {
  return s.format === 'docx' && s.file ? h('details', { class: 'ph-ai-text dl-fold' }, h('summary', null, `Text · ${s.units.length} part${s.units.length === 1 ? '' : 's'}`), list) : list
}

/** A page's picture, fetched a few at a time so a long deck doesn't flood the laptop. */
const pictureQueue: Array<() => Promise<void>> = []
let picturesLoading = 0
function pagePicture(c: MaterialContext, s: SourceDetail, idx: number, u: SourceUnit) {
  const img = h('img', { class: `ph-page ${u.kind === 'slide' ? 'slide' : 'page'} loading`, alt: `${u.ref} as uploaded`, decoding: 'async' })
  const next = () => {
    const job = pictureQueue.shift()
    if (!job) return
    picturesLoading++
    void job().finally(() => (picturesLoading--, next()))
  }
  pictureQueue.push(async () => {
    try {
      img.src = await c.api.pageImage(c.talkId, s.source_id, idx)
      img.classList.remove('loading')
    } catch {
      img.remove() // no picture: the text below still shows what was read
    }
  })
  if (picturesLoading < 3) next()
  return img
}

const FORMAT_NAME: Record<string, string> = { pdf: 'PDF', pptx: 'PowerPoint', docx: 'Word', text: 'Text' }
const formatName = (f: string) => FORMAT_NAME[f] ?? f.toUpperCase()

/** One file in the Deck tab: its cover (or an icon), its name, one line of what was read. */
function sourceRow(c: MaterialContext, s: SourceSummary) {
  return row({
    href: `${talkPath(c)}/source/${encodeURIComponent(s.source_id)}`,
    leading: thumb(s.cover, `${s.name}: first page`, s.format === 'text' ? 'ClipboardPaste' : 'FileText'),
    title: s.name,
    sub: [
      `${formatName(s.format)} · ${s.units} part${s.units === 1 ? '' : 's'}${s.revision > 1 ? ` · v${s.revision}` : ''}`,
      s.unreadable > 0 && h('span', { class: 'dl-warn' }, ` · ${s.unreadable} can’t be read`),
    ],
  })
}

/** A hidden file input that reads a PDF and saves it (new source, or a new revision of `replace`). */
/** PDF, PowerPoint or Word (P2, P3). A replacement keeps its source's format. */
export function filePicker(c: MaterialContext, replace: SourceDetail | null, status: HTMLElement) {
  const accept = replace && replace.format !== 'pdf' ? `.${replace.format}` : '.pdf,application/pdf,.pptx,.docx'
  const input = h('input', { type: 'file', accept, class: 'ph-hidden' })
  input.addEventListener('change', async () => {
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    await saveFile(c, file, replace, status)
  })
  return { input, open: () => input.click() }
}

/** The problem with a picked file before anything is saved, or null (also used by the New pitch screen). */
export function fileProblem(file: { name: string; size: number; type: string }, replace: SourceDetail | null = null): string | null {
  if (file.size > 30 * 1024 * 1024) return 'That file is over 30 MB. Try exporting it smaller.'
  const format = formatOf(file.name) ?? (file.type === 'application/pdf' ? 'pdf' : null)
  if (!format) return 'Pick a PDF, a PowerPoint (.pptx) or a Word (.docx) file, or paste the text.'
  if (replace && format !== replace.format) return `This is a ${replace.format.toUpperCase()} source: pick a .${replace.format} file to replace it.`
  return null
}

/** Reads a picked file and saves it (a new source, or a new revision of `replace`), then moves on. */
export async function saveFile(c: MaterialContext, file: File, replace: SourceDetail | null, status: HTMLElement) {
  const problem = fileProblem(file, replace)
  if (problem) return void (status.textContent = problem)
  const format = formatOf(file.name) ?? 'pdf'
  const name = replace?.name ?? nameFromFile(file.name)
  const data = await file.arrayBuffer()
  if (format === 'pdf') await savePdf(c, data, name, replace?.source_id ?? null, status)
  else await saveOffice(c, format, data, name, replace?.source_id ?? null, status)
}

async function saveOffice(c: MaterialContext, format: 'pptx' | 'docx', data: ArrayBuffer, name: string, replaceId: string | null, status: HTMLElement) {
  status.textContent = `Opening the ${format === 'pptx' ? 'PowerPoint' : 'Word'} file…`
  const copy = data.slice(0) // before reading, in case a reader takes the bytes
  try {
    const units =
      format === 'pptx'
        ? await pptxToUnits(data, ((await import('jszip')) as unknown as { default: ZipLib }).default)
        : await docxToUnits(data, ((await import('mammoth/mammoth.browser.js')) as unknown as { default: DocxLib }).default)
    status.textContent = 'Saving…'
    const saved = await c.api.putSource(c.talkId, { ...(replaceId ? { source_id: replaceId } : {}), name, format, units })
    // So the speaker sees what they uploaded: a PowerPoint's slides as pictures; a Word file kept for the phone
    // to lay out as pages. Optional: the text is saved either way.
    try {
      if (format === 'pptx') {
        const { drawSlides } = await import('./office-draw')
        await drawSlides(copy, async (idx, image, total) => {
          status.textContent = `Drawing slide ${idx + 1} of ${total}…`
          await c.api.putPage(c.talkId, saved.source_id, idx, saved.revision, image)
        })
      } else if (copy.byteLength <= 10 * 1024 * 1024) {
        await c.api.putFile(c.talkId, saved.source_id, saved.revision, DOCX_MIME, await toBase64(new Blob([copy])))
      }
    } catch (err) {
      console.warn('[material] pictures skipped:', err)
    }
    afterSave(c, saved.source_id, summary(units))
  } catch (err) {
    status.textContent = err instanceof ExtractError || err instanceof ApiError ? err.message : 'That file couldn’t be read.'
  }
}

async function savePdf(c: MaterialContext, data: ArrayBuffer, name: string, replaceId: string | null, status: HTMLElement) {
  status.textContent = 'Opening the PDF…'
  try {
    const { readPdf, drawPages } = await import('./pdf-browser')
    const copy = data.slice(0) // reading hands the bytes to pdf.js's worker; drawing needs its own copy
    const units = await readPdf(data, (n, total) => (status.textContent = `Reading ${n} of ${total}…`))
    if (!units.length) return void (status.textContent = 'That PDF has no pages.')
    status.textContent = 'Saving…'
    const saved = await c.api.putSource(c.talkId, { ...(replaceId ? { source_id: replaceId } : {}), name, format: 'pdf', units })
    // Pictures of the pages, so the speaker can see it's the deck they meant. Optional: the text is saved.
    try {
      await drawPages(copy, async (idx, image, total) => {
        status.textContent = `Drawing page ${idx + 1} of ${total}…`
        await c.api.putPage(c.talkId, saved.source_id, idx, saved.revision, image)
      })
    } catch (err) {
      console.warn('[material] page pictures skipped:', err)
    }
    afterSave(c, saved.source_id, summary(units))
  } catch (err) {
    status.textContent = err instanceof ExtractError || err instanceof ApiError ? err.message : 'That PDF couldn’t be read.'
  }
}

/** Paste text: a new source, a speaker note, or (with `replaceId`) a new revision. */
export async function pasteScreen(main: HTMLElement, c: MaterialContext, mode: 'text' | 'note' | { replace: string }) {
  ensureDeckStyles()
  const replacing = typeof mode === 'object' ? await c.api.source(c.talkId, mode.replace) : null
  const name = h('input', { value: replacing?.name ?? (mode === 'note' ? 'Speaker note' : 'Pasted text'), maxLength: 120 })
  const text = h('textarea', {
    rows: mode === 'note' ? 4 : 7,
    placeholder: mode === 'note' ? 'e.g. We now have 31 paying customers.' : 'Paste your script. A blank line between paragraphs.',
  })
  if (replacing) text.value = replacing.units.map(u => (u.kind === 'speaker_notes' ? `Notes: ${u.text}` : u.text)).join('\n\n')
  const count = h('p', { class: 'dl-sub', role: 'status' })
  const update = () => {
    const units = pasteToUnits(text.value)
    const notes = units.filter(u => u.kind === 'speaker_notes').length
    count.textContent = units.length ? `${units.length} paragraph${units.length === 1 ? '' : 's'}${notes ? ` · ${notes} note${notes === 1 ? '' : 's'}` : ''}` : ''
  }
  text.addEventListener('input', update)
  update()
  const nameMsg = fieldMessage()
  const textMsg = fieldMessage()
  const status = note('')
  const save = async () => {
    const units = pasteToUnits(text.value)
    nameMsg.textContent = ''
    textMsg.textContent = ''
    if (!units.length) return void (textMsg.textContent = 'Paste some text first.')
    if (!name.value.trim()) return void (nameMsg.textContent = 'Give it a name.')
    status.className = 'ui-note neutral'
    status.textContent = 'Saving…'
    try {
      const saved = await c.api.putSource(c.talkId, { ...(replacing ? { source_id: replacing.source_id } : {}), name: name.value.trim(), format: 'text', units: units as SourceUnit[] })
      c.go(`${talkPath(c)}/source/${encodeURIComponent(saved.source_id)}?read=${encodeURIComponent(summary(units))}`)
    } catch (err) {
      status.className = 'ui-note danger'
      status.textContent = err instanceof ApiError ? err.message : 'Couldn’t save that.'
    }
  }
  render(
    main,
    page(
      topBar({ back: replacing ? `${talkPath(c)}/source/${encodeURIComponent(replacing.source_id)}` : `${talkPath(c)}/material` }),
      glassesHero({ size: 'large' }),
      sheet(
        screenTitle(replacing ? 'New version' : mode === 'note' ? 'Add a note' : 'Paste text'),
        mode === 'note' && oneLiner('A fact in your own words.'),
        field('Name', name, nameMsg),
        field(mode === 'note' ? 'Note' : 'Text', text, textMsg),
        mode !== 'note' && h('div', { class: 'dl-hint' }, count, info('Start a paragraph with “Notes:” for your own reminders.', 'Notes')),
        status,
        actions(primaryButton(replacing ? 'Save as a new version' : 'Save', () => void save())),
      ),
    ),
  )
}

/** P3: a page that is only a picture can be filled in by typing (or pasting) its words. Saving makes a
 *  new version of the source with that page readable; the file itself isn't touched. */
function typeIn(c: MaterialContext, s: SourceDetail, u: SourceUnit, status: HTMLElement) {
  const box = h('div', { class: 'dl-type' })
  const closed = () => (box.classList.remove('ph-editing'), render(box, buttonRow(smallButton('Type its text', open, 'ghost', { icon: 'PenLine' }))))
  function open() {
    box.classList.add('ph-editing')
    const text = h('textarea', { rows: 4, placeholder: 'What the page says', 'aria-label': `Text of ${u.ref}` })
    render(
      box,
      h('div', { class: 'dl-edit' }, text),
      buttonRow(
        smallButton('Save as a new version', async () => {
          const value = text.value.trim()
          if (!value) return
          try {
            const units = s.units.map(x => (x.ref === u.ref ? { ...x, text: value.slice(0, 20_000), readable: true } : x))
            await c.api.putSource(c.talkId, { source_id: s.source_id, name: s.name, format: s.format as 'pdf' | 'text' | 'pptx' | 'docx', units })
            c.go(`${talkPath(c)}/source/${encodeURIComponent(s.source_id)}?read=${encodeURIComponent(`${u.ref} typed in · version ${s.revision + 1}`)}&at=${encodeURIComponent(u.ref)}`)
          } catch (err) {
            status.textContent = err instanceof ApiError ? err.message : 'Couldn’t save it.'
          }
        }, 'go'),
        smallButton('Cancel', closed),
      ),
    )
    text.focus()
  }
  closed()
  return box
}

/** One source: every part as it was read (a slide's picture, its text folded under it); rename, replace, remove. */
export async function sourceScreen(main: HTMLElement, c: MaterialContext, sourceId: string, flash: string | null, at: string | null = null) {
  ensureDeckStyles()
  const back = `${talkPath(c)}/material`
  let s: SourceDetail
  try {
    s = await c.api.source(c.talkId, sourceId)
  } catch (err) {
    if (err instanceof ApiError && err.status === 404)
      return render(main, page(topBar({ back, backLabel: 'Deck' }), glassesHero({ size: 'large' }), sheet(emptyState({ icon: 'FileText', title: 'File removed', line: 'It’s no longer in this pitch.', action: { label: 'Back to Deck', href: back } }))))
    throw err
  }
  // `flash` is set right after saving (the summary itself is in the line under the name).
  const status = note(flash ? 'Saved.' : '', 'ok')
  const pick = filePicker(c, s, status)
  const name = h('input', { value: s.name, maxLength: 120, 'aria-label': 'Name', class: 'dl-title-input', enterkeyhint: 'done' })
  // Renames as you leave the name (or press Enter); Done saves it too.
  const rename = async () => {
    const typed = name.value.trim()
    if (!typed || typed === s.name) return
    try {
      await c.api.renameSource(c.talkId, s.source_id, typed)
      s = { ...s, name: typed }
      status.className = 'ui-note ok'
      status.textContent = 'Renamed.'
    } catch (err) {
      status.className = 'ui-note danger'
      status.textContent = err instanceof ApiError ? err.message : 'Couldn’t rename it.'
    }
  }
  name.addEventListener('change', () => void rename())
  name.addEventListener('keydown', e => e.key === 'Enter' && name.blur())
  let removeArmed = false
  const removeMsg = note('', 'warn')
  const remove = textButton('Remove file', async () => {
    if (!removeArmed) {
      removeArmed = true
      remove.textContent = 'Tap again to remove'
      removeMsg.textContent = 'The assistant stops using it.'
      return
    }
    try {
      await c.api.removeSource(c.talkId, s.source_id)
      c.go(`${back}?flash=${encodeURIComponent(`Removed “${s.name}”.`)}`)
    } catch (err) {
      removeMsg.textContent = err instanceof ApiError ? err.message : 'Couldn’t remove it.'
    }
  }, { danger: true })
  const done = doneBar(async () => {
    const typed = name.value.trim()
    if (typed && typed !== s.name) await c.api.renameSource(c.talkId, s.source_id, typed)
    if (openEdits(main)) return 'Save or close the page text you’re typing first.'
    c.go(`${back}?flash=${encodeURIComponent(`Saved “${typed && typed !== s.name ? typed : s.name}”.`)}`)
    return null
  })
  const file = s.format === 'pdf' || s.format === 'pptx' || s.format === 'docx'
  const units = s.units as Unit[]
  const unreadable = units.filter(u => unitStatus(u) === 'image_only').length
  const meta = `${formatName(s.format)} · ${s.units.length} part${s.units.length === 1 ? '' : 's'}${s.revision > 1 ? ` · v${s.revision}` : ''}`
  render(
    main,
    page(
      topBar({
        back,
        backLabel: 'Deck',
        actions: [
          overflowMenu([
            file
              ? { label: `Replace with a new ${s.format === 'pdf' ? 'PDF' : s.format === 'pptx' ? 'PowerPoint' : 'Word file'}`, icon: 'Upload', onclick: () => pick.open() }
              : { label: 'Edit as a new version', icon: 'PenLine', href: `${talkPath(c)}/paste/replace/${encodeURIComponent(s.source_id)}` },
            { label: 'Rename', icon: 'PenLine', onclick: () => (name.focus(), name.select()) },
          ]),
        ],
      }),
      sheet(
        name,
        oneLiner(meta, unreadable > 0 && h('span', { class: 'dl-warn' }, ` · ${unreadable} can’t be read`)),
        status,
        pick.input,
        s.format === 'docx' && s.file ? wordPages(c, s) : null,
        wrapForWord(
          s,
          h(
            'ol',
            { class: 'dl-units ph-units' },
            s.units.map(u => {
              const st = unitStatus(u as Unit)
              // A slide or page as it looks (drawn on the phone at upload); the text the assistant uses folds under it.
              // Pictures are by slide/page number ("notes 3", a PowerPoint's speaker notes, has none).
              const n = /^(?:slide|page) (\d+)$/.exec(u.ref)
              const pic = n && s.pages?.includes(Number(n[1]) - 1) ? pagePicture(c, s, Number(n[1]) - 1, u) : null
              return h(
                'li',
                { class: `ph-unit ${st}${pic ? ' has-pic' : ''}`, 'data-ref': u.ref },
                h(
                  'div',
                  { class: 'dl-unit-head' },
                  h('span', null, u.ref),
                  st === 'image_only' ? pill('Can’t read', 'warn') : st === 'empty' ? pill('Empty', 'off') : u.kind === 'speaker_notes' ? pill('Your notes', 'neutral') : null,
                ),
                pic,
                st === 'text'
                  ? pic
                    ? h('details', { class: 'ph-ai-text' }, h('summary', null, 'Text'), h('p', { class: 'ph-unit-text' }, u.text))
                    : h('p', { class: 'ph-unit-text' }, u.text)
                  : st === 'image_only'
                    ? typeIn(c, s, u, status)
                    : null,
              )
            }),
          ),
        ),
        // Done: keeps a name typed but not yet saved, then back to the Deck, which says it's saved.
        done,
        // Removing is rare and can't be undone: last, quiet, two taps.
        h('div', { class: 'ui-actions' }, remove, removeMsg),
      ),
    ),
  )
  // `?at=slide 5` opens the source at that part (links from the outline, P4, and the review, P8),
  // and marks it, so the link visibly lands even when everything fits on one screen.
  const target = at ? main.querySelector(`[data-ref="${CSS.escape(at)}"]`) : null
  if (target) {
    const fold = target.closest('details')
    if (fold) fold.open = true
    target.classList.add('ph-here')
    target.scrollIntoView({ block: 'start' })
  }
}

/** The sample deck or script (public/fixtures), through the same path as a picked file. */
// 'sample-pitch' is the demo-day deck a student sees first (tools/fixtures/make-demo-day.ts); the others are
// the older test samples, with a deliberate conflict and unreadable slides (make-fixtures.ts).
export type SampleKind = 'sample-pitch' | 'sample-deck' | 'sample-script' | 'sample-pptx' | 'sample-docx'
export const SAMPLES: SampleKind[] = ['sample-pitch', 'sample-deck', 'sample-script', 'sample-pptx', 'sample-docx']
export const SAMPLE_PITCH_NAME = 'Sample pitch deck · Campus Crate'
const SAMPLE_TITLE: Record<SampleKind, string> = { 'sample-pitch': 'Sample pitch', 'sample-deck': 'Sample deck', 'sample-script': 'Sample script', 'sample-pptx': 'Sample PowerPoint', 'sample-docx': 'Sample Word file' }

export async function addSample(main: HTMLElement, c: MaterialContext, which: SampleKind, replaceId: string | null) {
  ensureDeckStyles()
  const status = note('Loading the sample…')
  const retry = h('div', { class: 'ui-actions' })
  render(main, page(topBar({ back: `${talkPath(c)}/material`, backLabel: 'Deck' }), glassesHero({ size: 'large' }), sheet(screenTitle(SAMPLE_TITLE[which]), status, retry)))
  await saveSample(c, which, replaceId, status)
  // Still here: it didn't save (saving moves on). Say so in red, with one way forward.
  if (status.isConnected && location.hash.includes('/add/')) {
    status.className = 'ui-note danger'
    render(retry, primaryButton('Try again', () => void addSample(main, c, which, replaceId)))
  }
}

/** Fetches a sample (public/fixtures) and saves it like a picked file. Shows problems in `status`. */
export async function saveSample(c: MaterialContext, which: SampleKind, replaceId: string | null, status: HTMLElement) {
  const base = import.meta.env.BASE_URL ?? '/'
  try {
    if (which === 'sample-pitch') {
      const res = await fetch(`${base}fixtures/demo-day-pitch.pdf`)
      if (!res.ok) throw new Error()
      await savePdf(c, await res.arrayBuffer(), SAMPLE_PITCH_NAME, replaceId, status)
    } else if (which === 'sample-pptx' || which === 'sample-docx') {
      // P3: the same deck as PowerPoint (with speaker notes), and the script as Word.
      const res = await fetch(`${base}fixtures/${which === 'sample-pptx' ? 'pitch-deck.pptx' : 'script.docx'}`)
      if (!res.ok) throw new Error()
      await saveOffice(c, which === 'sample-pptx' ? 'pptx' : 'docx', await res.arrayBuffer(), which === 'sample-pptx' ? 'Sample pitch deck (PowerPoint)' : 'Sample script (Word)', replaceId, status)
    } else if (which === 'sample-deck') {
      const res = await fetch(`${base}fixtures/pitch-deck.pdf`)
      if (!res.ok) throw new Error()
      await savePdf(c, await res.arrayBuffer(), 'Sample pitch deck', replaceId, status)
    } else {
      const res = await fetch(`${base}fixtures/script.txt`)
      if (!res.ok) throw new Error()
      const units = pasteToUnits(await res.text())
      const saved = await c.api.putSource(c.talkId, { ...(replaceId ? { source_id: replaceId } : {}), name: 'Sample script', format: 'text', units: units as SourceUnit[] })
      afterSave(c, saved.source_id, summary(units))
    }
  } catch (err) {
    status.textContent = err instanceof ApiError || err instanceof ExtractError ? err.message : 'Couldn’t load the sample.'
  }
}
