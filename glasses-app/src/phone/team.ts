// Section 3 P6: the Team tab. Who presents and who wears the glasses, who owns
// which outline section, the time limit with section budgets, teammates'
// Telegram invites (QR, copy, share) and the teammate list. Section 4 (Q0):
// the speaker's own Telegram for prep conflicts.
// Saving sends one PUT /talks/:id; notes-service relays it to the assistant as talk_upsert.
import { ApiError, type Presenter } from './api'
import { h, render } from './dom'
import { icon } from './icons'
import type { PrepContext } from './prep-screens'
import { copyText } from './review'
import { list, note, pill, row, textButton } from './ui'
import { buttonRow, ensureDeckStyles, sectionLabel, smallButton } from './deck-ui'

interface Teammate { user: number; name: string; recipient_presenter_id: string; status: 'active' | 'removed' | 'blocked'; paired_at: string }

/** Unique across talks (the service refuses a presenter ID another talk uses). */
const newPresenterId = () => `p-${Math.random().toString(36).slice(2, 10)}`
const fmt = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}` : `${s} s`)

export async function teamTab(body: HTMLElement, c: PrepContext) {
  ensureDeckStyles()
  render(body, h('div', { class: 'dl-tab' }, planCard(c), await teammatesCard(c), await speakerTelegram(c)))
}

// ── who presents, sections, time limit ──────────────────────────────────────
function planCard(c: PrepContext): HTMLElement {
  const talk = c.talk
  const box = h('section', { class: 'dl-tab' })
  const people: Array<Presenter & { isNew?: boolean }> = talk.presenters.map(p => ({ ...p }))
  let wearer = talk.wearer_presenter_id ?? people.find(p => p.wears_glasses)?.presenter_id ?? people[0]?.presenter_id ?? ''
  const sections = c.prep.prep?.sections ?? []
  const owner = new Map<string, string>()
  for (const p of people) for (const t of p.sections ?? []) owner.set(t, p.presenter_id)
  const budget = new Map((talk.section_budgets ?? []).map(b => [b.title, b.seconds]))
  let limitOn = talk.time_limit_s !== null
  let limitS = talk.time_limit_s ?? 180
  const msg = note('')
  let dirty = false
  const touch = () => {
    dirty = true
    box.classList.add('ph-editing') // the tab's auto-refresh waits while this is on screen
  }

  const draw = () => {
    // A presenter: their name, a "Glasses" toggle (one wearer), and Remove for one just added.
    const rows = people.map((p, i) =>
      h(
        'div',
        { class: 'dl-person' },
        h('input', {
          value: p.name,
          maxLength: 40,
          placeholder: 'Name',
          'aria-label': 'Presenter name',
          oninput: (e: Event) => ((p.name = (e.target as HTMLInputElement).value), touch()),
          onchange: () => draw(), // the section pickers show the new name
        }),
        h(
          'label',
          { class: 'dl-wear', title: 'Wears the glasses' },
          h('input', { type: 'radio', name: 'wearer', checked: p.presenter_id === wearer, 'aria-label': `${p.name || 'This presenter'} wears the glasses`, onchange: () => ((wearer = p.presenter_id), touch(), draw()) }),
          icon('Glasses', 16),
          'Glasses',
        ),
        p.isNew && smallButton(null, () => (people.splice(i, 1), touch(), draw()), 'ghost', { icon: 'X', aria: 'Remove' }),
      ),
    )
    const sectionRows = sections.map(s =>
      h(
        'div',
        { class: 'dl-secrow' },
        h('span', null, s.title),
        h(
          'select',
          {
            'aria-label': `Who presents ${s.title}`,
            onchange: (e: Event) => {
              const v = (e.target as HTMLSelectElement).value
              if (v) owner.set(s.title, v)
              else owner.delete(s.title)
              touch()
            },
          },
          h('option', { value: '', selected: !owner.get(s.title) }, 'Auto'),
          people.map(p => h('option', { value: p.presenter_id, selected: owner.get(s.title) === p.presenter_id }, p.name || 'Unnamed')),
        ),
        limitOn &&
          h('input', {
            type: 'number',
            min: 5,
            max: 3600,
            step: 5,
            class: 'dl-num',
            inputmode: 'numeric',
            value: budget.has(s.title) ? String(budget.get(s.title)) : '',
            placeholder: s.est_duration_s ? `~${s.est_duration_s}` : 'auto',
            'aria-label': `Seconds for ${s.title}`,
            oninput: (e: Event) => {
              const v = Number((e.target as HTMLInputElement).value)
              if (v > 0) budget.set(s.title, Math.round(v))
              else budget.delete(s.title)
              touch()
              sum.textContent = sumText()
            },
          }),
      ),
    )
    const sumText = () => {
      const set = sections.reduce((a, s) => a + (budget.get(s.title) ?? 0), 0)
      return set ? `${fmt(set)} of ${fmt(limitS)} set` : 'Blank: share the time out'
    }
    const sum = h('span', { class: 'dl-sub' }, sumText())
    render(
      box,
      sectionLabel('Presenters'),
      h('div', { class: 'dl-group' }, rows, buttonRow(textButton('Add a presenter', () => (people.push({ presenter_id: newPresenterId(), name: '', wears_glasses: false, isNew: true }), touch(), draw()), { icon: 'Plus' }))),
      h(
        'div',
        { class: 'dl-switch-row' },
        h('span', null, 'Time limit'),
        limitOn && h('input', { type: 'number', min: 0.5, max: 240, step: 0.5, class: 'dl-num', inputmode: 'decimal', value: String(limitS / 60), 'aria-label': 'Minutes', oninput: (e: Event) => ((limitS = Math.round(Number((e.target as HTMLInputElement).value) * 60)), touch()) }),
        limitOn && h('span', { class: 'dl-unit' }, 'min'),
        h('label', { class: 'dl-switch' }, h('input', { type: 'checkbox', role: 'switch', checked: limitOn, 'aria-label': 'Time limit', onchange: (e: Event) => ((limitOn = (e.target as HTMLInputElement).checked), touch(), draw()) }), h('i')),
      ),
      sections.length > 0 && sectionLabel('Sections', limitOn && sum),
      sections.length > 0 && h('div', { class: 'dl-group' }, sectionRows),
      buttonRow(smallButton('Save team and timing', () => void save(), 'ghost', { icon: 'Check' })),
      msg,
    )
  }

  // Done saves unsaved team and timing changes first.
  c.beforeDone?.push(async () => (dirty && !(await save()) ? msg.textContent || 'Couldn’t save the team.' : null))
  const save = async (): Promise<boolean> => {
    const named = people.filter(p => p.name.trim())
    msg.className = 'ui-note warn'
    if (!named.length) return (msg.textContent = 'Add at least one presenter.'), false
    if (!named.some(p => p.presenter_id === wearer)) wearer = named[0].presenter_id
    if (limitOn && !(limitS >= 30 && limitS <= 4 * 3600)) return (msg.textContent = 'Time limit: half a minute to 4 hours.'), false
    const budgets = limitOn ? sections.filter(s => budget.has(s.title)).map(s => ({ title: s.title, seconds: budget.get(s.title)! })) : []
    const body = {
      title: talk.title,
      presenters: named.map(p => ({ presenter_id: p.presenter_id, name: p.name.trim(), wears_glasses: p.presenter_id === wearer, sections: sections.filter(s => owner.get(s.title) === p.presenter_id).map(s => s.title) })),
      wearer_presenter_id: wearer,
      time_limit_s: limitOn ? limitS : null,
      section_budgets: budgets,
    }
    msg.className = 'ui-note neutral'
    msg.textContent = 'Saving…'
    try {
      await c.api.call('PUT', `/talks/${encodeURIComponent(talk.talk_id)}`, body)
      dirty = false
      box.classList.remove('ph-editing')
      msg.className = 'ui-note ok'
      msg.textContent = 'Saved. Section times update in a moment.'
      setTimeout(() => !dirty && c.refresh(), 1500)
      return true
    } catch (err) {
      msg.className = 'ui-note warn'
      msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t save.'
      return false
    }
  }

  draw()
  return box
}

// ── teammates on Telegram (T2 invites, T10 list) ────────────────────────────
async function teammatesCard(c: PrepContext): Promise<HTMLElement> {
  const box = h('section', { class: 'dl-tab' })
  const path = `/talks/${encodeURIComponent(c.talk.talk_id)}`
  const nameOf = (id: string) => c.talk.presenters.find(p => p.presenter_id === id)?.name ?? id
  const msg = note('')
  let invite: { url: string; qr_svg?: string; expires_at: string } | null = null
  let poll: ReturnType<typeof setTimeout> | undefined
  let adding = false

  const draw = async () => {
    clearTimeout(poll)
    let mates: Teammate[] = []
    try {
      mates = await c.api.call<Teammate[]>('GET', `${path}/teammates`)
    } catch (err) {
      msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t load teammates.'
    }
    const recipient = h(
      'select',
      { 'aria-label': 'Whose glasses their notes go to' },
      c.talk.presenters.filter(p => p.wears_glasses || p.presenter_id === c.talk.wearer_presenter_id).concat(c.talk.presenters.filter(p => !(p.wears_glasses || p.presenter_id === c.talk.wearer_presenter_id))).map(p => h('option', { value: p.presenter_id }, `Notes go to ${p.name}`)),
    )
    const name = h('input', { placeholder: 'Their name on the lens (optional)', maxLength: 40, 'aria-label': 'Their name on the lens' })
    const makeInvite = async () => {
      try {
        invite = await c.api.call('POST', `${path}/invites`, { recipient: recipient.value, ...(name.value.trim() ? { name: name.value.trim() } : {}) })
        msg.textContent = ''
        await draw()
      } catch (err) {
        msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t make an invite.'
      }
    }
    const remove = (m: Teammate) => async () => {
      try {
        await c.api.call('DELETE', `${path}/teammates/${m.user}`)
        msg.textContent = `${m.name} removed. The bot told them.`
        await draw()
      } catch (err) {
        msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t remove.'
      }
    }
    render(
      box,
      sectionLabel('Teammate notes · Telegram'),
      mates.length > 0 &&
        list(
          ...mates.map(m =>
            row({
              title: m.name,
              sub: `Notes to ${nameOf(m.recipient_presenter_id)}`,
              trailing: h(
                'span',
                { class: 'dl-mate-trail' },
                m.status === 'active' ? null : pill(m.status === 'blocked' ? 'Blocked' : 'Removed', m.status === 'blocked' ? 'warn' : 'off'),
                m.status === 'active' && textButton('Remove', remove(m), { danger: true }),
              ),
            }),
          ),
        ),
      invite
        ? h(
            'div',
            { class: 'dl-invite' },
            invite.qr_svg && h('img', { class: 'ph-qr', alt: 'Invite QR code', src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(invite.qr_svg)}` }),
            h('a', { href: invite.url, target: '_blank', rel: 'noopener' }, invite.url),
            h('p', { class: 'dl-sub' }, 'One use · 15 minutes · they press Join'),
            buttonRow(
              smallButton('Copy link', async () => (msg.textContent = (await copyText(invite!.url)) ? 'Link copied.' : 'Couldn’t copy: press and hold the link.'), 'ghost', { icon: 'Copy' }),
              typeof navigator.share === 'function' && smallButton('Share', () => void navigator.share({ title: 'Join my talk on Telegram', url: invite!.url }).catch(() => {}), 'ghost', { icon: 'Share2' }),
              smallButton('Done', () => ((invite = null), (adding = false), void draw())),
            ),
          )
        : adding || !mates.length
          ? h('div', { class: 'dl-invite-form' }, recipient, name, buttonRow(smallButton('Invite a teammate', () => void makeInvite(), 'ghost', { icon: 'Users' })))
          : buttonRow(textButton('Invite a teammate', () => ((adding = true), void draw()), { icon: 'Plus' })),
      msg,
    )
    // While an invite is showing, look for the teammate joining.
    if (invite) {
      const before = mates.filter(m => m.status === 'active').length
      const check = async () => {
        if (!box.isConnected || !invite) return
        const now = await c.api.call<Teammate[]>('GET', `${path}/teammates`).catch(() => null)
        if (now && now.filter(m => m.status === 'active').length > before) {
          const joined = now.filter(m => m.status === 'active').at(-1)!
          invite = null
          adding = false
          msg.textContent = `${joined.name} joined.`
          return void draw()
        }
        poll = setTimeout(check, 2500)
      }
      poll = setTimeout(check, 2500)
    }
  }
  await draw()
  return box
}

// ── section 4 (Q0): the speaker's own Telegram gets the prep conflicts ──────
async function speakerTelegram(c: PrepContext): Promise<HTMLElement> {
  const box = h('section', { class: 'dl-tab' })
  const path = `/talks/${encodeURIComponent(c.talk.talk_id)}`
  const draw = async () => {
    const msg = note('')
    let linked: { linked: boolean; name?: string }
    try {
      linked = await c.api.call('GET', `${path}/speaker`)
    } catch {
      return render(box, sectionLabel('Your Telegram'), h('p', { class: 'dl-sub' }, 'Needs a newer laptop service.'))
    }
    if (linked.linked) {
      return render(
        box,
        sectionLabel('Your Telegram'),
        list(
          row({
            title: 'Facts that disagree',
            sub: `Sent to ${linked.name}’s Telegram`,
            trailing: h('span', { class: 'dl-mate-trail' }, pill('Linked', 'ok'), textButton('Unlink', async () => {
              try {
                await c.api.call('DELETE', `${path}/speaker`)
                await draw()
              } catch (err) {
                msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t unlink.'
              }
            })),
          }),
        ),
        msg,
      )
    }
    const makeLink = async () => {
      try {
        const inv = await c.api.call<{ url: string; expires_at: string }>('POST', `${path}/speaker-invite`)
        render(
          box,
          sectionLabel('Your Telegram'),
          h(
            'div',
            { class: 'dl-invite' },
            h('a', { href: inv.url, target: '_blank', rel: 'noopener' }, inv.url),
            h('p', { class: 'dl-sub' }, 'Open it in Telegram and press Link · one use · 15 minutes'),
            buttonRow(smallButton('Copy link', async () => (msg.textContent = (await copyText(inv.url)) ? 'Copied.' : 'Couldn’t copy: press and hold the link.'), 'ghost', { icon: 'Copy' }), smallButton('Done', () => void draw())),
          ),
          msg,
        )
      } catch (err) {
        msg.textContent = err instanceof ApiError ? err.message : 'Couldn’t make a link.'
      }
    }
    render(
      box,
      sectionLabel('Your Telegram'),
      list(row({ title: 'Settle facts in Telegram', sub: c.prep.unresolved ? `${c.prep.unresolved} open` : 'Get a card for each one', trailing: smallButton('Make a link', () => void makeLink()) })),
      msg,
    )
  }
  await draw()
  return box
}
