// Section 3: the phone screens. P0 is the shell: setup, the talk list, a talk
// with its tabs (Material · AI knows · Conflicts · Team · Start), Live and
// Review placeholders, and the WebView probe. Later cards fill the tabs in.
// Routing is the URL hash, so Back works and nothing reloads the glasses page.
import { ApiError, PhoneApi, type PrepView, type Talk } from './api'
import { acceptableService, acceptableToken, fromSetupLink, loadConnection, saveConnection, type Connection, type KeyValue } from './connection'
import { h, render } from './dom'
import { addSample, materialTab, pasteScreen, SAMPLES, sourceScreen, type MaterialContext, type SampleKind } from './material'
import { beforeStartScreen, liveScreen, startTalk, type LiveContext, type SessionControl } from './live'
import { conflictsTab, outlineTab, waiting, type GlassesControl, type PrepContext } from './prep-screens'
import { scriptTab } from './script-screen'
import { scriptBack, scriptBackLabel, scriptHref } from './script-entry'
import { reviewScreen } from './review'
import { defaultSettingsTab, settingsTab } from './settings-tab'
import { headerPill } from './header-status'
import { glassesLiveScreen } from './glasses-live'
import type { GlassesView } from './api'
import { teamTab } from './team'
import { startTab } from './start-tab'
import { doneBar, openEdits } from './done'
import type { LensMirror } from './g2-lens'
import { setupSteps } from './setup-steps'
import { lastOpened, openedHere, openedLabel, readOpened, recordOpened, sortByOpened } from './opened'
import { newTalkScreen } from './new-talk'
import { icon } from './icons'
import { FONT_FACE } from './look'
import { glassesHero } from './hero'
import { fadeIn, installFolds, layerIn, layerOut, screenMotion } from './motion'
import { watchDrafts } from './drafts'
import { actions, emptyState, field, fieldMessage, iconButton, info, list, note, oneLiner, overflowMenu, page, pill, primaryButton, row, screenTitle, sheet, stepper, textButton, topBar } from './ui'

export type { LiveStatus } from './live'
import { automaticChecks, environment, type Check } from './probe'

export interface PhoneOptions {
  /** The host's persistent storage (bridge). */
  host: KeyValue | null
  /** The talk the glasses are set up for (URL `talk=` / VITE_TALK_ID). */
  glassesTalkId: string
  /** Start / End the glasses session and its live state (main.ts). */
  session?: SessionControl
  /** Show developer links (`?dev=1`). Off for a clean screen on camera. */
  dev?: boolean
  /** Rehearse mode (main.ts): a plain browser tab, so Start uses this device's microphone. */
  rehearse?: boolean
  /** Rehearse mode: the lens as written, drawn like the simulator, with its temple controls. */
  lensMirror?: LensMirror
  /** Put another talk on the glasses (a new one, or one from the list); false while a talk is running. */
  useTalk?: (talkId: string, wearer: string | null) => boolean
}

// Rokid Step 5: the main path is three steps, upload → what it learned → Start (a stepper). Settings (the
// Rokid glasses, run from a plain browser) is the ⚙; team (presenters, timing, Telegram teammate notes) and
// facts that disagree are in the pitch's ⋯ menu.
const TABS = [
  ['material', 'Deck'],
  ['outline', 'What it learned'],
  ['settings', 'Settings'],
  ['start', 'Start'],
] as const
const MORE = [
  ['team', 'Team, timing and teammate notes'],
  ['conflicts', 'Facts that disagree'],
  ['script', 'Your script'],
] as const
type Tab = (typeof TABS)[number][0] | (typeof MORE)[number][0]
/** The three steps; screens opened from one of them go back to it (`?from=`). */
const STEPS = ['material', 'outline', 'start'] as const
type Step = (typeof STEPS)[number]
const STEP_NAME: Record<Step, string> = { material: 'Deck', outline: 'What it learned', start: 'Start' }
const ALL_TABS: readonly Tab[] = [...TABS.map(t => t[0]), ...MORE.map(t => t[0])]

export async function mountPhone(root: HTMLElement, opts: PhoneOptions) {
  injectStyles()
  let conn: Connection | null = null
  let notice: string | null = null
  const link = fromSetupLink(location.href)
  if (link.cleaned !== null) history.replaceState(null, '', link.cleaned) // never leave the token in the address bar
  if (link.connection) {
    conn = link.connection
    await saveConnection(opts.host, conn)
    notice = 'This phone is now set up.'
  } else {
    if (link.error) notice = link.error
    conn = await loadConnection(opts.host)
  }
  let api = conn ? new PhoneApi(conn) : null

  const header = h('header', { class: 'ph-head' })
  const main = h('div', { class: 'ph-main' })
  render(root, header, main)
  // Motion (motion.ts): a real navigation brings the next screen in (top fades, sheet slides up); a redraw of
  // the same screen doesn't move. Every fold under the phone opens and closes smoothly.
  const motion = screenMotion(main)
  // Typed-but-unsaved text survives the phone reloading the page (drafts.ts).
  const drafts = watchDrafts(main)
  installFolds(root)

  /** The screen showing says the laptop's state itself, in the pill under its glasses (the error screens):
   *  then the header stays empty. Reset on every route; errorCard sets it. */
  let heroSaysStatus = false
  /** No brand row and no status sentence: one tiny pill, top centre, only when something is wrong. */
  async function drawHeader() {
    const health = api ? await api.health() : null
    const p = headerPill(!!api, health, heroSaysStatus)
    const before = header.textContent
    render(header, p && pill(p.label, p.tone))
    if (p && header.textContent !== before) fadeIn(header.firstElementChild) // only when it changes, not every route
  }

  /** Go to a screen (re-render if it's the one already showing). */
  const go = (hash: string) => (location.hash === hash ? void route() : void (location.hash = hash))
  const ctx = (talkId: string): MaterialContext => ({ api: api!, talkId, go })

  async function route() {
    const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?')
    const parts = path.split('/').map(decodeURIComponent)
    const q = new URLSearchParams(query)
    motion.route(location.hash)
    drafts.route(location.hash)
    heroSaysStatus = false
    void drawHeader()
    if (parts[0] === 'probe') return probeScreen()
    if (parts[0] === 'setup' || !api) return setupScreen()
    try {
      if (parts[0] === 'talk' && parts[1]) {
        recordOpened(parts[1])
        const c = ctx(parts[1])
        if (parts[2] === 'paste') return await pasteScreen(main, c, parts[3] === 'note' ? 'note' : parts[3] === 'replace' && parts[4] ? { replace: parts[4] } : 'text')
        if (parts[2] === 'source' && parts[3]) return await sourceScreen(main, c, parts[3], q.get('read'), q.get('at'), q.get('from'))
        if (parts[2] === 'add' && SAMPLES.includes(parts[3] as SampleKind)) return await addSample(main, c, parts[3] as SampleKind, parts[4] ?? null)
        if (parts[2] === 'before-start') return beforeStartScreen(main, live(), await api!.talk(parts[1]), STEPS.find(t => t === q.get('from')) ?? 'start')
        return await talkScreen(parts[1], ALL_TABS.find(t => t === parts[2] && (t !== 'settings' || opts.rehearse)) ?? 'material', q.get('flash'), q.get('from'), q.get('back'))
      }
      if (parts[0] === 'settings' && opts.rehearse) return await defaultsScreen()
      if (parts[0] === 'new') return newTalkScreen(main, { api: api!, go, useTalk: opts.useTalk ?? null, running: () => opts.session?.running() ?? false })
      if (parts[0] === 'live') return await liveScreen(main, live())
      if (parts[0] === 'glasses' && parts[1] && opts.rehearse) return await glassesLiveScreen(main, { api: api!, go }, parts[1])
      if (parts[0] === 'review' && parts[1]) return await reviewScreen(main, { api: api!, go, metrics: !!opts.rehearse }, parts[1], q.has('at') ? Number(q.get('at')) : null)
      return await talksScreen(q.get('flash'))
    } catch (err) {
      render(main, errorCard(err))
    }
  }

  /** A setup notice belongs to the screen the link opened, and nowhere else. */
  let noticeHash = location.hash
  function noticeCard() {
    return notice && location.hash === noticeHash ? note(notice, 'ok') : null
  }

  /** A screen that couldn't load: a short title, one line, Retry (and a way back to setup). The glasses held
   *  in front of the laptop, its screen showing no connection (or, for an expired link, the QR crossed out),
   *  the lens dimmed. No pill: the title already says what's wrong. */
  function errorCard(err: unknown) {
    const status = err instanceof ApiError ? err.status : -1
    const [title, line]: [string, string] =
      status === 0
        ? ['Laptop offline', 'Check the laptop is on and on this Wi-Fi.']
        : status === 401
          ? ['Setup link expired', 'Run npm run phone-setup on the laptop.']
          : ['Couldn’t load this', err instanceof ApiError ? err.message : 'Something went wrong.']
    heroSaysStatus = true
    render(header)
    return page(
      topBar(),
      // The laptop's screen tells the story (no Wi-Fi, or the setup QR crossed out), and the lens is dimmed:
      // nothing is reaching the glasses.
      glassesHero({ size: 'large', pose: 'held', scene: 'laptop', laptopScreen: status === 401 ? 'expired' : 'offline', display: false }),
      sheet(
        emptyState({ title, line: keepCommand(line), action: status === 401 ? { label: 'Set up again', onclick: () => go('#/setup') } : { label: 'Try again', onclick: () => void route() } }),
        status === 401 ? null : actions(textButton('Laptop connection', () => go('#/setup'))),
      ),
    )
  }

  // ── setup ────────────────────────────────────────────────────────────────
  // THE TEMPLATE SCREEN (see DESIGN.md): the glasses on top, one sheet with a title, one line, the fields,
  // one primary button. Everything else (the phone check) is behind the ⋯ menu.
  function setupScreen() {
    const service = h('input', { type: 'url', inputmode: 'url', placeholder: 'http://192.168.1.20:8790', value: conn?.service ?? '', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' })
    const token = h('input', { type: 'password', placeholder: conn ? 'Saved · leave blank to keep' : 'Phone token', autocomplete: 'off' })
    const serviceMsg = fieldMessage()
    const tokenMsg = fieldMessage()
    // A setup link that was refused shows here, once (the notice belongs to the screen the link opened).
    const linkProblem = notice && location.hash === noticeHash ? notice : null
    render(
      main,
      page(
        // Already connected (opened from the home ⋯ menu): back to your pitches. Not yet: nowhere to go back to.
        topBar({ back: api ? '#/' : undefined, backLabel: 'Pitches', actions: [overflowMenu([{ label: 'Check what this phone can do', href: '#/probe' }])] }),
        // The glasses held up in front of the laptop they're connecting to (its screen shows Subtext).
        glassesHero({ size: 'large', pose: 'held', scene: 'laptop', laptopScreen: 'connect' }),
        sheet(
          linkProblem && note(keepCommand(linkProblem), link.error ? 'danger' : 'ok'),
          screenTitle('Connect to your laptop'),
          oneLiner(...keepCommand('Scan the QR from npm run phone-setup.')),
          field('Laptop address', service, serviceMsg),
          field('Phone token', token, tokenMsg),
          actions(
            primaryButton('Connect', async () => {
              const s = service.value.trim().replace(/\/+$/, '')
              const t = token.value.trim() || conn?.token || ''
              serviceMsg.textContent = ''
              tokenMsg.textContent = ''
              if (!acceptableService(`${s}/`)) return void (serviceMsg.textContent = 'That address isn’t this laptop (or https).')
              if (!acceptableToken(t)) return void (tokenMsg.textContent = 'That token looks wrong.')
              conn = { service: s, token: t }
              api = new PhoneApi(conn)
              await saveConnection(opts.host, conn)
              location.hash = '#/'
              void route()
            }),
            conn && textButton('Forget this laptop', async () => (await saveConnection(opts.host, null), (conn = null), (api = null), void route())),
          ),
        ),
      ),
    )
  }

  // ── talks ──────────────────────────────────────────────────────────────────
  // Home: the glasses on top (their state is a dot and a short pill, not a sentence), then one sheet: the
  // pitches as rows and one button, New pitch. Past pitches, Settings, the phone check and the laptop
  // connection are behind the ⋯ menu. The first time (no pitches): the Subtext wordmark behind the glasses,
  // what it is in one line, Upload your deck, and Settings.
  async function talksScreen(flash: string | null = null) {
    ensureHomeStyles()
    const all = await api!.talks()
    // The glasses remember a talk this laptop no longer has (a fresh database): use the default one, or the newest.
    if (all.length && !all.some(t => t.talk_id === opts.glassesTalkId) && !opts.session?.running()) {
      const t = all.find(x => x.talk_id === 'talk-demo') ?? all[all.length - 1]
      opts.useTalk?.(t.talk_id, t.wearer_presenter_id)
    }
    // The one this phone opened last first (never opened here: when it was made).
    const opened = readOpened()
    const talks = sortByOpened(all, opened)
    const [preps, glassesView] = await Promise.all([Promise.all(talks.map(t => api!.prep(t.talk_id).catch(() => null))), opts.rehearse ? api!.glasses().catch(() => null) : Promise.resolve(undefined)])
    const status = glassesStatus(glassesView)
    const menu = overflowMenu([
      talks.length > 0 && { label: 'Past pitches', href: '#/live' },
      opts.rehearse && { label: 'Settings', href: '#/settings' },
      { label: 'Phone check', href: '#/probe' },
      { label: 'Laptop connection', href: '#/setup' },
      opts.dev && { label: 'Live', href: '#/live' },
    ])
    render(
      main,
      page(
        topBar({ actions: [menu] }),
        // Glasses that aren't connected show their display dimmed (the cue isn't live).
        glassesHero({ size: 'large', display: status?.lit !== false, ...(talks.length ? {} : { backdrop: 'wordmark' as const }) }),
        status && h('div', { class: 'hm-status' }, status.el, status.hint && info(status.hint, 'How to connect')),
        sheet(
          noticeCard(),
          flash && note(flash, 'ok'),
          talks.length
            ? [
                screenTitle('Your pitches'),
                list(...talks.map((t, i) => talkCard(t, preps[i], lastOpened(t, opened), openedHere(t, opened)))),
                actions(primaryButton('New pitch', () => go('#/new'))),
              ]
            : [
                screenTitle('Your AI presentation helper'),
                oneLiner('Pause, and your glasses show your next point.'),
                actions(primaryButton('Upload your deck', () => go('#/new')), opts.rehearse && textButton('Settings', () => go('#/settings'))),
              ],
        ),
      ),
    )
  }

  /** The glasses' state (GET /glasses) as one short pill under the hero; a running pitch links to Live. */
  /** The glasses' state on Home: a pill (and a hint), and whether their display is lit (lit: false dims the hero's cue). */
  function glassesStatus(v: GlassesView | null | undefined): { el: HTMLElement; hint?: string; lit: boolean } | null {
    // A rehearsal running on this device comes first: it's what Live shows.
    if (opts.session?.running()) return { el: h('a', { class: 'hm-pill-link', href: '#/live' }, pill('Pitch running', 'ok'), icon('ChevronRight', 14)), lit: true }
    if (v === undefined) return null
    const run = v?.run && (v.run.state === 'starting' || v.run.state === 'live' || v.run.state === 'ending') ? v.run : null
    if (run) return { el: h('a', { class: 'hm-pill-link', href: `#/glasses/${encodeURIComponent(run.talk_id)}` }, pill('Live on glasses', 'ok'), icon('ChevronRight', 14)), lit: true }
    if (!v) return { el: pill('Laptop offline', 'warn'), lit: false }
    if (v.link !== 'connected') return { el: pill('Cue server offline', 'warn'), lit: false }
    if (!v.connected) return { el: pill('Glasses not connected', 'off'), hint: 'Say “Hi Rokid, open Subtext” on the glasses.', lit: false }
    const battery = typeof v.device?.battery === 'number' ? ` · ${Math.round(v.device.battery)}%` : ''
    return { el: pill(`Glasses ready${battery}`, 'ok'), lit: true }
  }

  /**
   * A pitch on the home screen: one row, its name and when this phone last opened it ("Added …" if it never
   * has: then openedAt is when it was made). A tap goes to its next step.
   */
  function talkCard(t: Talk, p: PrepView | null, openedAt: number, wasOpened: boolean) {
    const path = `#/talk/${encodeURIComponent(t.talk_id)}`
    const next = setupSteps(t, p, t.talk_id === opts.glassesTalkId).find(s => s.state !== 'done' && s.state !== 'optional')
    return row({ title: t.title, sub: openedLabel(openedAt, new Date(), wasOpened ? 'Opened' : 'Added'), href: next?.href ?? `${path}/start` })
  }

  /** Delete the talk and everything kept for it: on the Team screen, two taps (like End). */
  function deleteCard(t: Talk) {
    const msg = h('p', { class: 'ui-note ui-note--live danger', role: 'status' })
    const hint = h('p', { class: 'hm-delete-hint', hidden: true }, 'Its deck, sessions and reviews go too. This can’t be undone.')
    const btn = h('button', { type: 'button', class: 'danger hm-delete-btn' }, 'Delete this pitch')
    let armed = false
    btn.addEventListener('click', async () => {
      if (!armed) {
        armed = true
        hint.hidden = false
        btn.replaceChildren(`Tap again to delete “${t.title}”`)
        setTimeout(() => ((armed = false), (hint.hidden = true), btn.replaceChildren('Delete this pitch')), 5000)
        return
      }
      await deleteTalk(t, btn, msg, () => btn.replaceChildren('Delete this pitch'))
    })
    return h('div', { class: 'hm-delete' }, btn, hint, msg)
  }

  /** DELETE the talk; home says so. A running pitch can't go. */
  async function deleteTalk(t: Talk, btn: HTMLButtonElement, msg: HTMLElement, reset: () => void) {
    if (opts.session?.running() && t.talk_id === opts.glassesTalkId) return void (msg.textContent = 'This pitch is running. End it first.')
    btn.disabled = true
    btn.textContent = 'Deleting…'
    try {
      await api!.deleteTalk(t.talk_id)
      notice = `Deleted “${t.title}”.`
      noticeHash = '#/'
      go('#/')
    } catch (err) {
      btn.disabled = false
      reset()
      msg.textContent = `Couldn’t delete it: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  /** From the pitch's ⋯ menu: a small sheet that asks once more, then deletes. */
  function confirmDelete(t: Talk) {
    ensureHomeStyles()
    const host = document.getElementById('phone') ?? document.body
    const msg = h('p', { class: 'ui-note ui-note--live danger', role: 'status' })
    const btn = h('button', { type: 'button', class: 'danger hm-confirm-btn' }, 'Delete this pitch')
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    const close = () => {
      // Slides back down (it stops taking taps at once).
      if (layer.isConnected) void layerOut(layer, backdrop, panel)
      removeEventListener('hashchange', close)
      document.removeEventListener('keydown', onKey)
    }
    btn.addEventListener('click', () => void deleteTalk(t, btn, msg, () => btn.replaceChildren('Delete this pitch')))
    const backdrop = h('div', { class: 'ui-menu-backdrop', onclick: close })
    const panel = h(
      'div',
      { class: 'ui-menu hm-confirm', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Delete this pitch' },
      h('p', { class: 'hm-confirm-title' }, `Delete “${t.title}”?`),
      h('p', { class: 'hm-confirm-line' }, 'Its deck, sessions and reviews go too. This can’t be undone.'),
      btn,
      msg,
      h('button', { type: 'button', class: 'ui-menu-item ui-menu-cancel', onclick: close }, 'Cancel'),
    )
    const layer = h('div', { class: 'ui-menu-layer' }, backdrop, panel)
    host.appendChild(layer)
    // The dim fades in and the sheet slides up from the bottom (motion.ts).
    layerIn(backdrop, panel)
    addEventListener('hashchange', close)
    document.addEventListener('keydown', onKey)
    btn.focus()
  }

  /** Switch the glasses to this talk, unless one is running. */
  function useOnGlasses(t: Talk): string | null {
    if (opts.session?.running()) return 'A pitch is running. End it first, then switch.'
    if (!opts.useTalk?.(t.talk_id, t.wearer_presenter_id)) return 'Couldn’t switch: a pitch is running.'
    notice = `The glasses now run “${t.title}”.`
    noticeHash = location.hash
    void route()
    return null
  }

  // ── a talk ─────────────────────────────────────────────────────────────────
  /** Notes on a conflict that survive the redraw after a refused (stale) decision. */
  const conflictNotices = new Map<string, string>()
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  const live = (): LiveContext => ({ api: api!, go, glassesTalkId: opts.glassesTalkId, session: opts.session ?? null, rehearse: opts.rehearse, lensMirror: opts.lensMirror })
  const glasses: GlassesControl = {
    get talkId() {
      return opts.glassesTalkId
    },
    useHere: opts.useTalk ? (t: Talk) => useOnGlasses(t) : undefined,
    pick: opts.useTalk ? (t: Talk) => !opts.session?.running() && !!opts.useTalk?.(t.talk_id, t.wearer_presenter_id) : undefined,
    running: () => opts.session?.running() ?? false,
    start: (noticeShown?: boolean) => startTalk(live(), opts.glassesTalkId, noticeShown),
  }

  async function talkScreen(talkId: string, tab: Tab, flash: string | null = null, fromParam: string | null = null, backParam: string | null = null) {
    if (refreshTimer) clearTimeout(refreshTimer)
    ensureHomeStyles()
    const [talk, prep, sources] = await Promise.all([api!.talk(talkId), api!.prep(talkId), api!.sources(talkId)])
    const path = `#/talk/${encodeURIComponent(talkId)}`
    const points = prep.prep?.sections.reduce((n, s) => n + s.points.length, 0) ?? 0
    // The pitch is a path, Deck → What it learned → Start (a stepper, not tabs). Team, facts that disagree,
    // what's recorded and delete are behind ⋯; the glasses' settings (Rokid, a plain browser) behind ⚙.
    const onPath = tab === 'material' || tab === 'outline' || tab === 'start'
    // Where ⚙ and ⋯ were opened from, so their back arrow returns there.
    const from = STEPS.find(t => t === fromParam) ?? null
    const fromHere = onPath ? `?from=${tab}` : from ? `?from=${from}` : ''
    const offBack: Step = from ?? (tab === 'conflicts' ? 'outline' : points > 0 ? 'start' : 'material')
    const stepState = (id: Tab, done: boolean) => (id === tab ? 'current' : done ? 'done' : 'todo') as 'current' | 'done' | 'todo'
    const facts = prep.unresolved
    const steps = stepper(
      [
        { label: 'Deck', href: `${path}/material`, state: stepState('material', sources.length > 0) },
        { label: 'What it learned', short: 'Learned', href: `${path}/outline`, state: stepState('outline', points > 0), badge: facts || null },
        { label: 'Start', href: `${path}/start`, state: stepState('start', false) },
      ],
      'Pitch steps',
    )
    const showFacts = facts > 0 || prep.conflicts.length > 0 || tab === 'conflicts'
    const menu = overflowMenu(
      [
        { label: 'Team and timing', href: `${path}/team${fromHere}` },
        points > 0 && tab !== 'script' && { label: 'Your script', href: scriptHref(talkId, location.hash) },
        showFacts && { label: 'Facts that disagree', href: `${path}/conflicts${fromHere}`, badge: facts || null },
        { label: 'What’s recorded', href: `${path}/before-start${fromHere}` },
        { label: 'Delete this pitch', danger: true, onclick: () => confirmDelete(talk) },
      ],
      { label: 'More for this pitch' },
    )
    if (facts) menu.classList.add('hm-has-dot')
    const offTitle = tab === 'team' ? 'Team and timing' : tab === 'conflicts' ? 'Facts that disagree' : tab === 'settings' ? 'Glasses settings' : tab === 'script' ? 'Your script' : ''
    // The script opens from What it learned, Settings or ⋯, and goes back to whichever it was (`?back=`).
    const scriptReturn = tab === 'script' ? scriptBack(talkId, backParam) : null
    const body = h('div', { class: 'ph-tabbody hm-body' })
    const screen = page(
      topBar({
        // On the steps, back is the step before (Start → What it learned → Deck → your pitches).
        // A step's back is the step before. Settings, team and facts (opened from ⚙ or ⋯) go back to the step they
        // were opened from; facts default to What it learned, the others to Start (or Deck before there are points).
        back: scriptReturn ?? (onPath ? (tab === 'start' ? `${path}/outline` : tab === 'outline' ? `${path}/material` : '#/') : `${path}/${offBack}`),
        backLabel: scriptReturn ? scriptBackLabel(scriptReturn) : onPath ? (tab === 'start' ? 'What it learned' : tab === 'outline' ? 'Deck' : 'Pitches') : STEP_NAME[offBack],
        actions: [opts.rehearse && tab !== 'settings' && iconButton('Settings', 'Glasses settings', `${path}/settings${fromHere}`), menu],
      }),
      h(
        'div',
        { class: 'hm-pitch-head' },
        onPath ? h('h1', { class: 'hm-pitch-title' }, talk.title) : [h('p', { class: 'hm-pitch-kicker' }, talk.title), h('h1', { class: 'hm-pitch-title' }, offTitle)],
        onPath && steps,
      ),
      flash && tab !== 'material' && h('div', { class: 'hm-flash' }, note(flash, 'ok')),
      body,
    )
    render(main, screen)
    const here = location.hash
    const beforeDone: Array<() => Promise<string | null>> = []
    const pc: PrepContext = { api: api!, talk, prep, sources, go, glasses, refresh: () => void (location.hash === here && route()), beforeDone }
    if (tab === 'material') await materialTab(body, ctx(talk.talk_id), flash)
    else if (tab === 'outline') outlineTab(body, pc)
    else if (tab === 'conflicts') conflictsTab(body, pc, conflictNotices)
    else if (tab === 'start') startTab(body, pc, !!opts.rehearse)
    else if (tab === 'settings') await settingsTab(body, pc)
    else if (tab === 'script') await scriptTab(body, pc)
    else {
      await teamTab(body, pc)
      body.appendChild(deleteCard(talk))
    }
    // Done (not on Start, whose button is the next step): save what's pending, then move on. From the deck
    // and from what it learned, once there are points, the next step is Start.
    const toStart = (tab === 'outline' || tab === 'material') && points > 0
    // Not on Start (its button is the next step), nor on an empty Deck (Upload is that screen's one action).
    if (tab !== 'start' && !(tab === 'material' && sources.length === 0))
      screen.appendChild(
        doneBar(
          async () => {
            for (const save of beforeDone) {
              const problem = await save()
              if (problem) return problem
            }
            if (openEdits(body)) return 'Finish or cancel the change you’re making first.'
            // Settings, team and facts return to the step they were opened from; never to the pitch list.
            go(scriptReturn ?? (!onPath ? `${path}/${offBack}` : toStart ? `${path}/start` : `#/?flash=${encodeURIComponent(`Saved “${talk.title}”.`)}`))
            return null
          },
          toStart ? 'Looks right: go to Start' : 'Done',
        ),
      )
    // While the assistant is working on something, look again shortly, unless the speaker is mid-edit.
    // The script also waits while a line is read aloud, and keeps waiting (never redraws over an edit).
    if ((tab === 'outline' || tab === 'conflicts' || tab === 'script') && waiting(prep)) {
      const look = () => {
        if (location.hash !== here) return
        if (!main.querySelector('.ph-editing, .sc-playing')) void route()
        else if (tab === 'script') refreshTimer = setTimeout(look, 1500)
        else refreshTimer = setTimeout(() => pc.refresh(), 1500)
      }
      refreshTimer = setTimeout(look, 1500)
    }
  }

  // ── settings ───────────────────────────────────────────────────────────────
  // The phone-level Settings: the defaults every new pitch starts on. The pitch's Settings tab (⚙ inside a
  // pitch) changes one pitch; this is the same screen on GET/PUT /settings/default, without the pitch lock.
  async function defaultsScreen() {
    ensureHomeStyles()
    const body = h('div', { class: 'ph-tabbody hm-body' })
    render(
      main,
      page(
        topBar({ back: '#/', backLabel: 'Pitches' }),
        h('div', { class: 'hm-pitch-head' }, h('h1', { class: 'hm-pitch-title' }, 'Settings'), oneLiner('Defaults for new pitches.')),
        body,
      ),
    )
    const here = location.hash
    await defaultSettingsTab(body, api!, () => void (location.hash === here && route()))
  }

  // ── phone check ────────────────────────────────────────────────────────────
  // What this phone's browser can do (file picker, paste, storage...), reported to the laptop. A dense screen:
  // no hero, the checks as rows, one button.
  async function probeScreen() {
    ensureHomeStyles()
    const rows = h('div', { class: 'ui-list' })
    const manual: Check[] = []
    const status = h('p', { class: 'ui-oneliner hm-probe-status', role: 'status' }, 'Checking…')
    const fileIn = h('input', { type: 'file', accept: '.pdf,application/pdf,.txt,text/plain', class: 'ph-hidden' })
    const paste = h('textarea', { rows: 2, placeholder: 'Paste any text here' })
    let auto: Check[] = []
    const mark = (r: Check['result']) => pill(r, r === 'yes' ? 'ok' : r === 'no' ? 'danger' : 'off')
    const draw = () => render(rows, [...auto, ...manual].map(c => row({ title: c.name, sub: c.detail || null, trailing: mark(c.result) })))
    const report = async () => {
      const body = { env: environment(), checks: [...auto, ...manual] }
      if (!api) return void (status.textContent = 'Not connected: the report stays on this phone.')
      try {
        await api.sendProbe(body)
        status.textContent = 'Report sent to the laptop.'
      } catch (e) {
        status.textContent = e instanceof ApiError ? e.message : 'Couldn’t send the report.'
      }
    }
    const setManual = (c: Check) => {
      const i = manual.findIndex(m => m.name === c.name)
      if (i >= 0) manual[i] = c
      else manual.push(c)
      draw()
      void report()
    }
    fileIn.addEventListener('change', () => {
      const f = fileIn.files?.[0]
      setManual({ name: 'File picker opened and returned a file', result: f ? 'yes' : 'no', detail: f ? `${f.name} · ${f.type || 'no type'} · ${f.size} bytes` : 'nothing chosen' })
    })
    fileIn.addEventListener('cancel', () => setManual({ name: 'File picker opened and returned a file', result: 'no', detail: 'picker opened, then cancelled' }))
    paste.addEventListener('paste', e => {
      const text = e.clipboardData?.getData('text/plain') ?? ''
      setManual({ name: 'Paste into a text box', result: text ? 'yes' : 'no', detail: `${text.length} characters` })
    })
    const screen = page(
      topBar({ back: api ? '#/' : '#/setup', backLabel: api ? 'Pitches' : 'Connect to your laptop' }),
      sheet(screenTitle('Phone check'), status, rows, field('Try a paste', paste), actions(primaryButton('Try picking a PDF', () => fileIn.click())), fileIn),
    )
    screen.classList.add('hm-dense')
    render(main, screen)
    auto = await automaticChecks(opts.host, conn?.service ?? null)
    draw()
    await report()
  }

  addEventListener('hashchange', () => void route())
  await route()
  return { refresh: () => route() }
}

function injectStyles() {
  if (document.getElementById('ph-style')) return
  const style = h('style', { id: 'ph-style' })
  style.textContent = `
    ${FONT_FACE}
    /* Black, one green, white text (DESIGN.md). Green belongs to the glasses and the one main action; red only
       deletes, ends or errs; amber only marks a status dot. The tokens below are the design system's. */
    html, body { background: #000 !important; }
    #phone { --bg: #000; --sheet: #0c0f0e; --surface: #0c0f0e; --surface-2: #151917; --line: rgba(255,255,255,0.08); --line-2: rgba(255,255,255,0.12);
      --text: #f2f5f3; --muted: #8b938d; --faint: #5d655f; --hud: #4dff88; --hud-soft: #b6ffcf; --lime: #4dff88;
      --warn: #f3c969; --danger: #ff8f85; --r: 22px; --mono: 'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace;
      position: relative; display: block;
      font-family: 'Inter Variable', -apple-system, BlinkMacSystemFont, system-ui, sans-serif; font-size: 15px; line-height: 1.45;
      color: var(--text); letter-spacing: -0.006em; font-feature-settings: 'cv11', 'ss01'; -webkit-font-smoothing: antialiased; }
    #app { background: #000; min-height: 100%; }
    /* A design-system screen (ui.ts page()) fills the viewport edge to edge: no page padding around it. */
    #app:has(.ui-screen) { padding: 0; }
    .ph-main:has(> .ui-screen) { display: block; }
    .ph-ic { flex: none; vertical-align: -3px; }
    /* The header is only a status pill, top centre, when something is wrong (drawHeader). */
    .ph-head { position: absolute; z-index: 4; top: calc(16px + env(safe-area-inset-top)); left: 50%; transform: translateX(-50%); display: flex; pointer-events: none; }
    .ph-head:empty { display: none; }
    /* A screen not yet on the design system keeps the pill clear of its first line. */
    #phone:has(> .ph-head:not(:empty)) .ph-main:not(:has(> .ui-screen)) { padding-top: 36px; }
    .ph-pill { font: 500 11px/1.2 var(--mono); text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); white-space: nowrap; justify-self: start; }
    .ph-pill.ok { color: var(--hud); } .ph-pill.warn { color: var(--warn); } .ph-pill.off { color: var(--faint); }
    .ph-main { display: grid; gap: 18px; grid-template-columns: minmax(0, 1fr); }
    .ph-card, .ph-grid, .ph-tabbody { grid-template-columns: minmax(0, 1fr); }
    .ph-main h1 { font-size: 28px; line-height: 1.12; font-weight: 600; margin: 2px 0 0; letter-spacing: -0.035em; }
    .ph-main h2 { font: 500 11px/1.3 var(--mono); text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); margin: 0; }
    .ph-lede { margin: -8px 0 0; color: var(--muted); font-size: 16px; line-height: 1.4; letter-spacing: -0.01em; }
    .ph-card { display: grid; gap: 12px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--r); padding: 18px; color: var(--text); }
    .ph-card > p { margin: 0; }
    .ph-link { text-decoration: none; color: inherit !important; }
    .ph-notice { background: rgba(77,255,136,0.08); border-color: rgba(77,255,136,0.22); color: var(--hud-soft); }
    .ph-error { background: rgba(255,143,133,0.07); border-color: rgba(255,143,133,0.25); }
    .ph-sim { font: 500 11px var(--mono); text-transform: uppercase; letter-spacing: 0.06em; color: var(--warn); }
    .ph-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
    .ph-row { display: flex; gap: 10px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
    .ph-muted { color: var(--muted); font-size: 13px; margin: 0; }
    .ph-preview { margin: 0; font-size: 14px; color: #c3cac4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .ph-main a.ph-back { display: inline-flex; align-items: center; gap: 4px; color: var(--muted); text-decoration: none; font-size: 15px; justify-self: start; }
    .ph-tabs { display: flex; gap: 2px; overflow-x: auto; background: var(--surface); border: 1px solid var(--line); border-radius: 999px; padding: 4px; scrollbar-width: none; }
    .ph-main .ph-tabs a { flex: 1 0 auto; display: inline-flex; align-items: center; justify-content: center; padding: 8px 6px; color: var(--muted); text-decoration: none; white-space: nowrap; font-size: 13.5px; font-weight: 500; border-radius: 999px; transition: background .2s, color .2s; }
    .ph-main .ph-tabs a.on { color: #0d0f0e; background: var(--text); }
    .ph-more-links { margin: 4px 0 0; font-size: 13px; color: var(--muted); }
    .ph-talk-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 18px; text-decoration: none; color: inherit; }
    .ph-talk-row strong { font-size: 18px; font-weight: 560; letter-spacing: -0.02em; }
    .ph-talk-row .ph-ready { color: var(--accent, #7ee787); font-size: 14px; }
    .ph-chev { color: var(--muted); font-size: 22px; line-height: 1; }
    .ph-gchip-hint { margin: -8px 0 0; color: var(--muted); font-size: 13px; }
    .ph-more-links strong { color: var(--text); font-weight: 550; }
    .ph-nowrap { white-space: nowrap; }
    .ph-badge { margin-left: 4px; display: inline-grid; place-items: center; min-width: 16px; height: 16px; border-radius: 8px; background: var(--lime); color: #0d0f0e; font: 600 11px/1 var(--mono); padding: 0 4px; }
    .ph-main a { color: var(--hud-soft); text-decoration: none; }
    .ph-main button, .ph-main input, .ph-main textarea, .ph-main select { font: inherit; font-size: 15px; color: var(--text); }
    .ph-main button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 44px; padding: 0 18px; border-radius: 999px; border: 1px solid var(--line-2); background: rgba(255,255,255,0.06); font-weight: 550; letter-spacing: -0.01em; cursor: pointer; transition: transform .15s, background .2s, opacity .2s; }
    .ph-main button:active { transform: scale(0.98); }
    .ph-main button:disabled { opacity: .5; }
    .ph-main button.primary { background: var(--hud); color: #000; border-color: transparent; font-weight: 600; box-shadow: 0 10px 28px -14px rgba(77,255,136,0.6); }
    .ph-main input, .ph-main textarea, .ph-main select { border-radius: 14px; border: 1px solid var(--line-2); background: rgba(0,0,0,0.25); padding: 12px 14px; }
    .ph-main input:focus, .ph-main textarea:focus, .ph-main select:focus { outline: none; border-color: rgba(77,255,136,0.6); box-shadow: 0 0 0 3px rgba(77,255,136,0.12); }
    .ph-main input::placeholder, .ph-main textarea::placeholder { color: var(--faint); }
    .ph-main label { display: grid; gap: 8px; font-size: 13px; color: var(--muted); }
    .ph-main textarea { width: 100%; box-sizing: border-box; }
    .ph-hidden { display: none; }
    .ph-start { justify-content: flex-start; }
    .ph-ok { margin: 0; font-size: 13px; color: var(--hud); } .ph-ok:empty { display: none; }
    .ph-warn-text { margin: 0; font-size: 13px; color: var(--warn); } .ph-warn-text:empty { display: none; }
    .ph-grid { display: grid; gap: 12px; }
    .ph-points { list-style: none; margin: 0; padding: 0; display: grid; }
    .ph-point { display: grid; gap: 6px; border-top: 1px solid var(--line); padding: 14px 0; }
    .ph-points > .ph-point:first-child { border-top: 0; padding-top: 2px; }
    .ph-points > .ph-point:last-child { padding-bottom: 0; }
    .ph-chips { display: flex; gap: 8px; flex-wrap: wrap; }
    .ph-chip { font: 500 11px var(--mono); color: var(--muted); }
    .ph-main a.ph-source { font-size: 13px; color: var(--muted); text-decoration: none; }
    .ph-readback { display: grid; gap: 10px; background: rgba(77,255,136,0.06); border: 1px solid rgba(77,255,136,0.2); border-radius: 16px; padding: 14px; }
    .ph-option { display: grid; gap: 6px; padding: 14px 0; border-top: 1px solid var(--line); }
    .ph-value { font-size: 26px; font-weight: 560; letter-spacing: -0.03em; }
    .ph-main button.ph-big { min-height: 52px; font-size: 16px; padding: 0 26px; }
    .ph-actions { gap: 16px; }
    .ph-center { text-align: center; justify-items: center; }
    .ph-flat { margin: 0; }
    .ph-clock { font-size: 64px; line-height: 1; font-weight: 500; font-variant-numeric: tabular-nums; letter-spacing: -0.04em; }
    .ph-dl { display: grid; grid-template-columns: auto 1fr; gap: 10px 16px; margin: 0; font-size: 14px; }
    .ph-dl dt { color: var(--muted); } .ph-dl dd { margin: 0; } .ph-dl dd.ok { color: var(--hud); } .ph-dl dd.warn { color: var(--warn); }
    .ph-meter { height: 3px; background: rgba(255,255,255,0.08); border-radius: 2px; overflow: hidden; }
    .ph-meter div { height: 100%; width: 0; background: var(--hud); box-shadow: 0 0 10px rgba(77,255,136,0.7); transition: width 120ms linear; }
    .ph-main button.ph-wide { width: 100%; }
    .ph-items { margin: 0; padding: 0; list-style: none; display: grid; gap: 14px; font-size: 15px; }
    .ph-items > li { display: grid; gap: 3px; }
    .ph-main a.ph-time, .ph-time { font: 500 11px var(--mono); font-variant-numeric: tabular-nums; color: var(--muted); text-decoration: none; margin-right: 6px; letter-spacing: 0.04em; }
    .ph-transcript { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; font-size: 15px; }
    .ph-line { display: grid; grid-template-columns: auto 1fr; gap: 2px 12px; align-items: baseline; padding: 2px 0; border-radius: 8px; }
    .ph-line > :nth-child(3) { grid-column: 2; }
    .ph-line.gap { color: var(--warn); }
    .ph-line.ph-here { background: rgba(77,255,136,0.07); }
    .ph-unit.ph-here { border-color: rgba(77,255,136,0.5); }
    .ph-who { font: 500 10px var(--mono); text-transform: uppercase; letter-spacing: 0.06em; color: var(--faint); }
    .ph-main button.ph-linkish { background: none; border: none; min-height: 0; color: var(--hud-soft); padding: 0; justify-self: start; text-align: left; font-weight: 500; box-shadow: none; }
    .ph-main button.danger { background: transparent; color: var(--danger); border-color: rgba(255,143,133,0.3); }
    .ph-unit-text { margin: 0; white-space: pre-wrap; font-size: 14px; color: #d2d8d3; }
    .ph-unit.image_only { background: rgba(243,201,105,0.06); border-color: rgba(243,201,105,0.2); }
    .ph-unit.empty { opacity: .65; }
    .ph-main details summary { cursor: pointer; }
    .ph-more summary { color: var(--muted); font-size: 13px; padding: 2px 0; } .ph-more p { color: #c3cac4; font-size: 13px; }
    .ph-main .ph-row input { flex: 1; min-width: 0; }
    .ph-main label.ph-inline { display: flex; align-items: center; gap: 10px; color: var(--text); font-size: 15px; }
    .ph-main .ph-row input[type=radio], .ph-main .ph-row input[type=checkbox], .ph-main label.ph-inline input { flex: none; box-shadow: none; accent-color: var(--hud); width: 18px; height: 18px; padding: 0; }
    .ph-main .ph-row input.ph-secs { flex: none; width: 5.5em; }
    .ph-sec-title { flex: 1 1 auto; min-width: 0; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ph-main .ph-row:has(> .ph-sec-title) { flex-wrap: nowrap; }
    .ph-main .ph-row:has(> .ph-sec-title) select { flex: none; max-width: 112px; padding: 9px 12px; }
    .ph-main .ph-row:has(> .ph-sec-title) input.ph-secs { width: 4.2em; padding: 9px 12px; }
    .ph-qr { width: 200px; height: 200px; background: #fff; border-radius: 14px; padding: 8px; }
    .ph-table { width: 100%; border-collapse: collapse; font-size: 14px; }
    .ph-table td { border-top: 1px solid var(--line); padding: 10px 4px; vertical-align: top; }
    .ph-table tr:first-child td { border-top: 0; }
    .ph-tabbody { display: grid; gap: 16px; }
    /* A talk on the home screen: the lens up top, then its setup. */
    .ph-talk { gap: 14px; padding: 6px 6px 18px; }
    .ph-talk > :not(.lens) { margin: 0 12px; }
    .ph-main .ph-talk > button.ph-wide { width: auto; }
    .ph-talk-head { align-items: center; gap: 12px; flex-wrap: nowrap; }
    .ph-talk-head strong { font-size: 22px; font-weight: 560; letter-spacing: -0.03em; line-height: 1.15; }
    .ph-onglasses { display: inline-flex; align-items: center; gap: 6px; font: 500 11px var(--mono); text-transform: uppercase; letter-spacing: 0.06em; color: var(--hud); }
    .ph-steps { list-style: none; margin: 0; padding: 0; display: grid; }
    .ph-step { display: grid; grid-template-columns: 22px 1fr; gap: 14px; align-items: start; padding: 11px 0; border-top: 1px solid var(--line); }
    .ph-step:first-child { border-top: 0; }
    .ph-step a, .ph-step-text { display: grid; gap: 2px; text-decoration: none; color: var(--text) !important; font-size: 15px; font-weight: 500; letter-spacing: -0.01em; }
    .ph-step .ph-muted { font-size: 13px; font-weight: 400; letter-spacing: 0; }
    .ph-step-n { width: 22px; height: 22px; margin-top: 0; border-radius: 50%; display: grid; place-items: center; font: 600 10px var(--mono); border: 1px solid var(--line-2); color: var(--muted); }
    .ph-step.done .ph-step-n { border-color: transparent; background: rgba(77,255,136,0.14); color: var(--hud); }
    .ph-step.done a > span:first-child { color: var(--muted); }
    .ph-step.waiting .ph-step-n { border-color: rgba(243,201,105,0.6); color: var(--warn); }
    .ph-step.next .ph-step-n { border-color: transparent; background: var(--text); color: #0d0f0e; }
    .ph-step.next a > span:first-child, .ph-step.next .ph-step-text > span:first-child { font-weight: 600; }
    .ph-res.yes { color: var(--hud); } .ph-res.no { color: var(--danger); } .ph-res.unknown { color: var(--muted); }
    code { background: rgba(255,255,255,0.08); border-radius: 6px; padding: 1px 5px; font-family: var(--mono); font-size: 13px; }
    /* The lens: what the glasses show, green on dark glass over a faint dot grid. */
    .lens { position: relative; overflow: hidden; border-radius: 18px; background: radial-gradient(130% 100% at 20% 0%, #10201a 0%, #070b09 62%); border: 1px solid rgba(77,255,136,0.16); box-shadow: inset 0 1px 0 rgba(255,255,255,0.04), 0 18px 40px -24px rgba(77,255,136,0.35); }
    .lens::before { content: ''; position: absolute; inset: 0; background-image: radial-gradient(rgba(77,255,136,0.13) 1px, transparent 1.3px); background-size: 13px 13px; -webkit-mask-image: linear-gradient(180deg, #000 0%, transparent 90%); mask-image: linear-gradient(180deg, #000 0%, transparent 90%); pointer-events: none; }
    .lens::after { content: ''; position: absolute; left: -20%; right: -20%; top: -60%; height: 120%; background: radial-gradient(closest-side, rgba(77,255,136,0.10), transparent); pointer-events: none; }
    .lens-glass { position: relative; z-index: 1; padding: 22px 20px 18px; font-family: var(--mono); color: var(--hud); text-shadow: 0 0 14px rgba(77,255,136,0.45); }
    .lens-label { font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; opacity: .72; }
    .lens-cue { font-size: 19px; line-height: 1.35; min-height: 1.35em; margin-top: 8px; letter-spacing: -0.01em; }
    .lens-cue.typing::after { content: '▍'; margin-left: 1px; animation: ph-blink 1s steps(1) infinite; }
    .lens-cue:empty::before { content: '·'; opacity: .4; }
    .lens-mate { margin-top: 12px; font-size: 14px; color: var(--hud-soft); } .lens-mate:empty { display: none; }
    .lens-status { margin-top: 18px; font-size: 10.5px; letter-spacing: 0.08em; text-transform: uppercase; opacity: .55; }
    .lens-caption { position: relative; z-index: 1; display: flex; align-items: center; gap: 8px; padding: 11px 20px; border-top: 1px solid rgba(77,255,136,0.12); font: 500 10.5px var(--mono); text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }
    .lens-caption[hidden] { display: none; }
    .lens-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--hud); box-shadow: 0 0 10px rgba(77,255,136,0.9); animation: ph-pulse 2.4s ease-in-out infinite; }
    /* The pitch clock in the lens corner (lens.timer): small and faint; over the limit, bright and bold. */
    .lens-timer { position: absolute; top: 10px; right: 16px; font: 500 11px var(--mono); letter-spacing: 0.04em; font-variant-numeric: tabular-nums; opacity: .6; }
    .lens-timer.over { opacity: 1; font-weight: 700; font-size: 13px; }
    .lens.compact .lens-timer { top: 8px; right: 14px; }
    .lens-timer.at-bottom { top: auto; bottom: 10px; } .lens.compact .lens-timer.at-bottom { top: auto; bottom: 8px; }
    .lens.compact .lens-glass { padding: 16px 16px 14px; } .lens.compact .lens-cue { font-size: 16px; } .lens.compact .lens-status { margin-top: 12px; }
    .ring { position: relative; flex: none; width: 44px; height: 44px; display: grid; place-items: center; }
    .ring svg { position: absolute; inset: 0; transform: rotate(-90deg); }
    .ring-track { fill: none; stroke: rgba(255,255,255,0.1); stroke-width: 3; }
    .ring-fill { fill: none; stroke: var(--hud); stroke-width: 3; stroke-linecap: round; filter: drop-shadow(0 0 4px rgba(77,255,136,0.6)); transition: stroke-dasharray .6s ease; }
    .ring span { font: 600 10.5px var(--mono); color: var(--text); }
    /* What the speaker uploaded, as it looks: a PDF's pages drawn at upload. The assistant's text folds below. */
    .ph-page { display: block; width: 100%; height: auto; border-radius: 12px; background: #fff; border: 1px solid var(--line); box-shadow: 0 10px 30px -18px rgba(0,0,0,0.8); }
    .ph-page.loading { background: var(--surface-2); }
    .ph-page.loading.slide { aspect-ratio: 16 / 9; }
    .ph-page.loading.page { aspect-ratio: 1 / 1.414; }
    /* A Word file laid out as its pages (docx-preview), scaled down to the screen; pages sit on the dark like paper. */
    .ph-doc { position: relative; overflow: hidden; border-radius: 12px; }
    .ph-doc.loading { aspect-ratio: 1 / 1.294; background: var(--surface-2); }
    .ph-doc-inner { transform-origin: top left; }
    .ph-doc .docx-wrapper { background: transparent !important; padding: 0 !important; display: flex; flex-direction: column; align-items: flex-start; gap: 24px; }
    .ph-doc .docx-wrapper > section.docx { margin: 0 !important; box-shadow: 0 10px 30px -12px rgba(0,0,0,0.8); border-radius: 6px; }
    .ph-ai-text summary { color: var(--muted); font-size: 13px; cursor: pointer; }
    .ph-ai-text .ph-unit-text { margin: 8px 0 0; }
    /* Done, at the bottom of the screen while scrolling a file, so nobody has to find Back to know it's saved. */
    .ph-donebar { position: sticky; bottom: 0; z-index: 3; margin: -4px -2px 0; padding: 18px 2px calc(14px + env(safe-area-inset-bottom)); background: linear-gradient(to bottom, rgba(13,15,14,0), var(--bg) 45%); }
    .ph-main .ph-donebar > button { width: 100%; }
    .ph-donebar > p { margin: 0 0 8px; } .ph-donebar > p:empty { display: none; }
    /* Button groups: equal widths and heights, on a grid, so nothing wraps to an odd offset. One button fills
       the row; two or more share it evenly; .stack puts them one per row. */
    .ph-btns { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 130px), 1fr)); }
    .ph-btns.stack { grid-template-columns: minmax(0, 1fr); }
    .ph-main .ph-btns > button, .ph-main .ph-btns > a { width: 100%; }
    .ph-btns.small { grid-template-columns: repeat(auto-fit, minmax(96px, max-content)); justify-content: start; }
    .ph-main button.ph-small { min-height: 38px; padding: 0 16px; font-size: 14px; }
    .ph-danger-zone { margin-top: 4px; padding-top: 14px; border-top: 1px solid var(--line); }
    /* Rehearse mode's lens: the G2 page itself (576×288), black glass, nothing styled on top of the pixels. */
    .g2 { display: grid; gap: 10px; }
    .g2-frame { background: #000; border-radius: 18px; border: 1px solid rgba(77,255,136,0.16); box-shadow: 0 0 0 1px rgba(0,0,0,0.6), 0 18px 50px rgba(77,255,136,0.08); padding: 6px; overflow: hidden; }
    .g2-canvas { display: block; width: 100%; height: auto; aspect-ratio: 2 / 1; }
    .g2-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .g2-label { font: 500 11px/1.2 var(--mono); text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }
    .g2-ctls { display: flex; gap: 8px; }
    .ph-main button.g2-ctl { padding: 7px 14px; font-size: 13px; border-radius: 999px; }
    /* The Start tab: one big round button with a slow green ring, like the lens waking up. */
    .ph-main .ph-tabs a.ph-tab-start:not(.on) { color: var(--hud); }
    .ph-go { display: grid; justify-items: center; gap: 18px; padding: 30px 0 6px; text-align: center; }
    .ph-start-mode { display: inline-flex; gap: 8px; align-items: center; margin: 0; color: var(--hud-soft); font-size: 14px; }
    .ph-main .ph-orb { width: 188px; height: 188px; padding: 0; border-radius: 50%; border: 0; display: grid; place-content: center; justify-items: center; gap: 8px; position: relative;
      background: radial-gradient(circle at 50% 32%, #ffffff, #dde5de 72%); color: #0d0f0e; font-size: 22px; font-weight: 600; letter-spacing: -0.02em; text-decoration: none; cursor: pointer;
      box-shadow: 0 0 0 12px rgba(77,255,136,0.06), 0 0 0 26px rgba(77,255,136,0.03), 0 20px 70px rgba(77,255,136,0.2); transition: transform .15s cubic-bezier(.2,.75,.2,1); }
    .ph-main .ph-orb::after { content: ''; position: absolute; inset: -12px; border-radius: 50%; border: 1px solid rgba(77,255,136,0.5); animation: ph-orb 2.6s ease-out infinite; pointer-events: none; }
    @keyframes ph-orb { from { transform: scale(1); opacity: .9; } to { transform: scale(1.2); opacity: 0; } }
    .ph-main .ph-orb:active { transform: scale(.97); }
    .ph-main .ph-orb:disabled { opacity: .75; cursor: default; }
    .ph-main .ph-orb:disabled::after { animation-duration: 1.1s; }
    .ph-main .ph-orb .ph-ic { vertical-align: 0; }
    .ph-main .ph-orb.live { background: radial-gradient(circle at 50% 32%, #1f2b23, #111613 72%); color: var(--hud); border: 1px solid rgba(77,255,136,0.35); }
    .ph-orb-dot { width: 12px; height: 12px; border-radius: 50%; background: var(--hud); box-shadow: 0 0 14px var(--hud); }
    .ph-start-meta { margin: 0; color: var(--muted); font-size: 14px; }
    .ph-start-msg { margin: 0; color: var(--muted); font-size: 14px; max-width: 32ch; }
    .ph-start-msg.warn { color: var(--warn); }
    .ph-start-msg:empty { display: none; }
    .ph-start-privacy { margin: 0; text-align: center; color: var(--faint); font-size: 13px; }
    /* Rokid: the glasses chip, the Settings tab, the glasses live screen. */
    .ph-gchip { display: inline-flex; align-items: center; gap: 8px; margin: -8px 0 0; font: 500 11px/1.3 var(--mono); text-transform: uppercase; letter-spacing: 0.06em; color: var(--warn); justify-self: start; }
    .ph-gchip.ok, .ph-main a.ph-gchip { color: var(--hud); }
    .ph-live-dot { display: inline-block; flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--hud); box-shadow: 0 0 10px rgba(77,255,136,0.8); }
    .ph-live-dot.off { background: var(--warn); box-shadow: none; }
    .ph-live-dot.wait { width: 10px; height: 10px; animation: ph-pulse 1.2s ease-in-out infinite; }
    .ph-start-mode.warn { color: var(--warn); }
    .ph-go-meta { padding-top: 4px; }
    .ph-center-text { text-align: center; margin: 0; }
    .ph-warn-card { background: rgba(243,201,105,0.07); border-color: rgba(243,201,105,0.25); }
    .ph-ok-text { color: var(--hud); } .ph-warn-strong { color: var(--warn); }
    .ph-main button.ph-icon-btn { min-height: 32px; width: 32px; padding: 0; border-radius: 50%; }
    .ph-set-preview { position: sticky; top: 0; z-index: 2; padding: 4px 0 8px; background: var(--bg); }
    .ph-set-head { font-size: 17px; font-weight: 600; letter-spacing: -0.015em; }
    .ph-presets { display: grid; gap: 8px; grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .ph-main button.ph-preset { display: grid; align-content: start; justify-items: start; text-align: left; gap: 4px; min-height: 100px; padding: 12px; border-radius: 16px; white-space: normal; }
    .ph-preset span { font-size: 12px; line-height: 1.35; font-weight: 400; color: var(--muted); }
    .ph-main button.ph-preset.on { background: var(--text); color: #0d0f0e; border-color: transparent; }
    .ph-preset.on span { color: #3b423d; }
    .ph-set-group summary { display: flex; justify-content: space-between; align-items: center; font-size: 16px; font-weight: 600; list-style: none; }
    .ph-set-group summary::-webkit-details-marker { display: none; }
    .ph-set-group summary::after { content: '›'; color: var(--muted); transition: transform .2s; }
    .ph-set-group[open] summary::after { transform: rotate(90deg); }
    .ph-set-group summary .ph-muted { margin-left: auto; margin-right: 10px; }
    .ph-set-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; padding: 12px 0 0; border-top: 1px solid var(--line); }
    .ph-card > .ph-set-row:first-child { border-top: 0; padding-top: 0; }
    .ph-set-row.wide > :last-child { flex: 1 1 100%; }
    .ph-set-text { display: grid; gap: 2px; flex: 1 1 160px; min-width: 0; }
    .ph-set-label { display: inline-flex; align-items: center; gap: 7px; font-size: 15px; font-weight: 500; }
    .ph-set-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--lime); }
    .ph-seg { display: inline-flex; flex: none; gap: 2px; padding: 3px; border-radius: 999px; border: 1px solid var(--line-2); background: rgba(0,0,0,0.25); }
    .ph-main .ph-seg button { min-height: 32px; padding: 0 11px; font-size: 13px; font-weight: 500; border: 0; background: transparent; color: var(--muted); }
    .ph-main .ph-seg button.on { background: var(--text); color: #0d0f0e; }
    .ph-main input.ph-switch { appearance: none; -webkit-appearance: none; flex: none; position: relative; width: 44px; height: 26px; padding: 0; border-radius: 13px; border: 1px solid var(--line-2); background: rgba(255,255,255,0.1); cursor: pointer; transition: background .2s; }
    .ph-main input.ph-switch::before { content: ''; position: absolute; top: 2px; left: 2px; width: 20px; height: 20px; border-radius: 50%; background: var(--muted); transition: transform .2s, background .2s; }
    .ph-main input.ph-switch:checked { background: rgba(77,255,136,0.35); border-color: rgba(77,255,136,0.5); }
    .ph-main input.ph-switch:checked::before { transform: translateX(18px); background: var(--hud); }
    .ph-set input.ph-switch:disabled, .ph-set .ph-seg button:disabled, .ph-set select:disabled, .ph-set input:disabled { opacity: .5; cursor: default; }
    .ph-toast { position: fixed; left: 50%; bottom: calc(96px + env(safe-area-inset-bottom)); transform: translateX(-50%); z-index: 5; display: flex; align-items: center; gap: 12px; padding: 6px 6px 6px 16px; border-radius: 999px; background: var(--surface-2); border: 1px solid var(--line-2); box-shadow: 0 10px 30px rgba(0,0,0,0.5); font-size: 14px; white-space: nowrap; }
    .ph-toast[hidden] { display: none; }
    .ph-toast button { display: inline-flex; align-items: center; gap: 6px; min-height: 34px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--line-2); background: rgba(255,255,255,0.08); font: inherit; font-size: 14px; font-weight: 550; color: var(--text); cursor: pointer; }
    /* The lens with the pitch's settings: text size, where the lines sit, faint-line brightness. */
    .lens.lz .lens-glass { display: flex; flex-direction: column; min-height: 150px; box-sizing: border-box; }
    .lens.compact.lz .lens-glass { min-height: 128px; }
    .lens.lz-bottom .lens-glass { justify-content: flex-end; } .lens.lz-middle .lens-glass { justify-content: center; } .lens.lz-top .lens-glass { justify-content: flex-start; }
    .lens.lz .lens-label { opacity: .6; } .lens.lz .lens-status { opacity: .4; }
    .lens.lz-bright .lens-label { opacity: 1; } .lens.lz-bright .lens-status { opacity: .6; }
    .lens.lz .lens-status:empty { display: none; }
    .lens.lz-large .lens-cue { font-size: 23px; } .lens.lz-xl .lens-cue { font-size: 27px; }
    .lens.compact.lz-large .lens-cue { font-size: 20px; } .lens.compact.lz-xl .lens-cue { font-size: 24px; }
    .lens.lz-large .lens-label { font-size: 13px; } .lens.lz-xl .lens-label { font-size: 15px; }
    .ph-main button.ph-hold { position: relative; overflow: hidden; touch-action: none; user-select: none; -webkit-user-select: none; }
    .ph-hold > :not(.ph-hold-fill) { position: relative; }
    .ph-hold-fill { position: absolute; inset: 0; background: rgba(255,143,133,0.25); transform: scaleX(0); transform-origin: left; transition: transform var(--m-fast, 160ms) var(--m-exit, ease-in); }
    .ph-hold.holding .ph-hold-fill { transform: scaleX(1); transition: transform .6s linear; }
    /* Screens come in through motion.ts (screenMotion), on real navigation only: no CSS entrance here. */
    @keyframes ph-blink { 50% { opacity: 0; } }
    @keyframes ph-pulse { 50% { opacity: .35; } }
    @media (prefers-reduced-motion: reduce) { .ph-main .ph-orb::after, .lens-dot, .lens-cue.typing::after, .ph-live-dot.wait { animation: none !important; } }
  `
  document.head.appendChild(style)
}

/** The home flow's own styles (home, the pitch shell, delete, phone check), injected once. */
function ensureHomeStyles() {
  if (document.getElementById('ph-home-style')) return
  const style = h('style', { id: 'ph-home-style' })
  style.textContent = `
    /* Home: the glasses' state as one pill under the hero (a link while a pitch runs). */
    .hm-status { display: flex; align-items: center; justify-content: center; gap: 2px; margin: -6px 0 14px; min-height: 32px; }
    #phone a.hm-pill-link { display: inline-flex; align-items: center; gap: 2px; color: var(--hud); text-decoration: none; }
    .hm-status .ui-info { position: relative; }
    .hm-status .ui-info p { position: absolute; left: 50%; top: 100%; transform: translateX(-50%); transform-origin: 0 0; width: max-content; max-width: 260px; z-index: 2; padding: 8px 12px; border-radius: 12px; background: var(--surface-2); text-align: center; }
    /* The pitch shell: back, ⚙, ⋯; the title; the stepper; then the step's own content. */
    .hm-pitch-head { display: grid; gap: 10px; padding: 2px 20px 14px; }
    #phone .hm-pitch-head h1.hm-pitch-title { margin: 0; font-size: 24px; line-height: 1.15; font-weight: 600; letter-spacing: -0.03em; overflow-wrap: anywhere; }
    .hm-pitch-head .ui-oneliner { margin: -6px 0 0; }
    .hm-pitch-kicker { margin: 0 0 -6px; font-size: 13px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .hm-pitch-head .ui-pill { justify-self: start; }
    .hm-flash { padding: 0 20px 10px; }
    .hm-body { flex: 1; display: flex; flex-direction: column; gap: 16px; padding: 0 16px 24px; }
    .hm-body > .ui-sheet { margin-left: -16px; margin-right: -16px; margin-bottom: -24px; }
    .ui-screen > .ph-donebar { margin: 0; padding-left: 16px; padding-right: 16px; }
    #phone .ui-icon.hm-has-dot { position: relative; }
    #phone .ui-icon.hm-has-dot::after { content: ''; position: absolute; top: 9px; right: 9px; width: 7px; height: 7px; border-radius: 50%; background: var(--hud); box-shadow: 0 0 8px rgba(77,255,136,0.8); }
    /* Delete: a quiet red text button; the warning only once it's armed. */
    .hm-delete { display: grid; justify-items: center; gap: 4px; padding-top: 8px; }
    #phone button.hm-delete-btn { display: inline-flex; align-items: center; gap: 6px; min-height: 40px; border: 0; background: none; box-shadow: none; color: var(--danger); font-size: 14px; font-weight: 500; }
    .hm-delete-hint { margin: 0; font-size: 13px; color: var(--muted); text-align: center; animation: m-drop var(--m-base) var(--m-ease); }
    .hm-confirm { gap: 10px; padding: 18px 18px calc(14px + env(safe-area-inset-bottom)); }
    .hm-confirm-title { margin: 4px 6px 0; font-size: 19px; font-weight: 600; letter-spacing: -0.02em; color: var(--text); }
    .hm-confirm-line { margin: -4px 6px 6px; font-size: 14px; color: var(--muted); }
    #phone button.hm-confirm-btn { display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; min-height: 52px; border-radius: 999px; border: 0; background: rgba(255,143,133,0.14); color: var(--danger); font-size: 16px; font-weight: 600; }
    /* Dense screens (phone check): the sheet starts under the top bar. */
    .hm-dense > .ui-sheet { margin-top: 8px; flex: 1; }
    .hm-probe-status { margin: -6px 0 0; }
    .hm-dense .ui-row .ui-row-sub { white-space: normal; }
  `
  document.head.appendChild(style)
}

/** A shell command in a message never breaks across lines (it wraps at its hyphen otherwise). */
function keepCommand(text: string): (string | HTMLElement)[] {
  const cmd = 'npm run phone-setup'
  const at = text.indexOf(cmd)
  return at < 0 ? [text] : [text.slice(0, at), h('span', { class: 'ph-nowrap' }, cmd), text.slice(at + cmd.length)]
}
