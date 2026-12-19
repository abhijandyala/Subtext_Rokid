// Demo frames for the cue page: every cue type and status Subtext can show,
// in the order a pitch meets them. Swipes step through them in demo mode
// (Step 2), until real cues arrive from the speech service (Step 4).
//
// Views are copied, not imported (an AIUI agent can't reach outside its
// folder), from the Even G2 app:
//   - glasses-app/src/lens/fixtures.ts  LENS_FIXTURES (named "LENS_FIXTURES <id>")
//   - glasses-app/src/lens/glance.ts    GLANCE_FRAMES (named "GLANCE_FRAMES <id>")
// Cue types the fixtures don't have are written in the same style from the
// formats in speech-service/src/live/session.ts, and say so in `source`.
// See docs/rokid/step2-lens-spec.md (Part 1 cue types, decision 6).
import { EMPTY_VIEW, STATUS } from './view.ts'
import type { LensView } from './view.ts'

/** Session phase the frame stands for. Taps and swipes act only while
 *  `live`; before Start (`idle`) and after End (`ended`) they don't
 *  (glasses-app/src/session/exit.ts, spec decision 2). */
export type DemoPhase = 'idle' | 'live' | 'ended'

export interface DemoFrame {
  id: string
  /** Why this frame is in the demo, in one line. */
  why: string
  /** Where the view comes from: a G2 fixture, or "new: …" when written here. */
  source: string
  phase: DemoPhase
  view: LensView
}

const live = (over: Partial<LensView>): LensView => ({ ...EMPTY_VIEW, status: STATUS.listening, ...over })
const state = (status: string): LensView => ({ ...EMPTY_VIEW, status })

export const DEMO_FRAMES: DemoFrame[] = [
  // ---- the main cue types, in the order a pitch meets them ----
  {
    id: 'next',
    why: 'NEXT: the point to move on to, from the deck.',
    source: 'GLANCE_FRAMES timing (status set to Listening, so TIME gets its own frame)',
    phase: 'live',
    view: live({ label: 'NEXT · SLIDE 6', cue: 'The ask · two introductions', focus: 'cue' }),
  },
  {
    id: 'next-line',
    why: 'Show my next line: Always. One steady line that moves on as each point is made.',
    source: 'new: steady next line, Dec 19 (settings cues.next_line always)',
    phase: 'live',
    view: live({ label: 'NEXT · SLIDE 2', cue: 'How it works · glasses listen, one cue at a pause', focus: 'cue', steady: true }),
  },
  {
    id: 'next-line-script',
    why: 'The same with a script uploaded: your own next sentence, whole, over two rows.',
    source: 'new: steady next line from a script, Dec 19',
    phase: 'live',
    view: live({ label: 'SCRIPT · PARA 2', cue: 'Most speakers rehearse with slides, then a judge asks about pricing on slide two.', focus: 'cue', steady: true, script: true }),
  },
  {
    id: 'answer',
    why: 'ANSWER to a judge, with a limit word in front of the number ("up to").',
    source: 'GLANCE_FRAMES qualifier',
    phase: 'live',
    view: live({ label: 'ANSWER · SLIDE 5', cue: 'Up to 30 paying customers', focus: 'cue' }),
  },
  {
    id: 'answer-no-figure',
    why: 'ANSWER with no figure in the materials: must not read as a number (drawn dimmer).',
    source: 'GLANCE_FRAMES no-figure',
    phase: 'live',
    view: live({ label: 'ANSWER', cue: 'Margin · no figure in materials', focus: 'cue' }),
  },
  {
    id: 'check',
    why: 'CHECK: what you just said disagrees with the deck (highlight card, no red).',
    source: "new: format of session.ts line 749, label('CHECK', src) and '<Deck> says · <value>'",
    phase: 'live',
    view: live({ label: 'CHECK · SLIDE 4', cue: 'Deck says · 48 hours', focus: 'cue' }),
  },
  {
    id: 'back-to',
    why: 'BACK TO: return to a point you left after a question.',
    source: "new: format of session.ts line 827, label('BACK TO', src) and joinTitle(section, point)",
    phase: 'live',
    view: live({ label: 'BACK TO · SLIDE 4', cue: 'Traction · first customer', focus: 'cue' }),
  },
  {
    id: 'time',
    why: 'TIME on the status line next to the main cue: the fact stays the brightest thing.',
    source: 'GLANCE_FRAMES timing',
    phase: 'live',
    view: { ...EMPTY_VIEW, label: 'NEXT · SLIDE 6', cue: 'The ask · two introductions', status: '20 s left · move to ask', focus: 'cue' },
  },
  {
    id: 'teammate',
    why: 'A teammate note under the cue: the PRD example (one fact plus an attributed note).',
    source: 'GLANCE_FRAMES prd-example',
    phase: 'live',
    view: live({ label: 'DECK · SLIDE 4', cue: 'First customer · 48 hours', mate: { sender: 'Adhvik', text: 'Mention the pilot' }, focus: 'cue' }),
  },
  {
    id: 'teammate-focus',
    why: 'Cue and note with the focus on the note: they swap brightness, and a tap hides the note first.',
    source: 'LENS_FIXTURES focus-on-mate',
    phase: 'live',
    view: { ...EMPTY_VIEW, label: 'DECK · SLIDE 4', cue: 'Recurring revenue · $30/month', mate: { sender: 'Adhvik', text: 'Mention the pilot' }, focus: 'mate' },
  },
  {
    id: 'note-only',
    why: 'A pause with no AI cue: only the teammate line (PRD p.16).',
    source: 'GLANCE_FRAMES note-only',
    phase: 'live',
    view: live({ mate: { sender: 'Sam', text: "Slow down, you're rushing" }, focus: 'mate' }),
  },
  {
    id: 'listening',
    why: 'Listening while you talk: no cue, the lens almost empty.',
    source: 'new: STATUS.listening (glasses-app/src/session/derive.ts) with nothing else showing',
    phase: 'live',
    view: state(STATUS.listening),
  },

  // ---- the other states ----
  { id: 'ready', why: 'Before Start, connected.', source: 'new: STATUS.ready (derive.ts)', phase: 'idle', view: state(STATUS.ready) },
  { id: 'connecting', why: 'Before Start, still connecting.', source: 'new: STATUS.connecting (derive.ts)', phase: 'idle', view: state(STATUS.connecting) },
  { id: 'service-offline', why: 'Before Start, the speech service is unreachable.', source: 'new: STATUS.offline (derive.ts)', phase: 'idle', view: state(STATUS.offline) },
  {
    id: 'mic-disconnected',
    why: 'During a pitch the mic is lost: outranks everything else on the status line (drawn bold).',
    source: 'LENS_FIXTURES mic-disconnected',
    phase: 'live',
    view: state(STATUS.micLost),
  },
  { id: 'reconnecting', why: 'During a pitch the socket dropped; audio is buffered.', source: 'new: STATUS.reconnecting (derive.ts)', phase: 'live', view: state(STATUS.reconnecting) },
  { id: 'cues-offline', why: 'During a pitch the cue service is down.', source: 'new: STATUS.cuesDown (derive.ts)', phase: 'live', view: state(STATUS.cuesDown) },
  { id: 'cues-limited', why: 'During a pitch the cue service is degraded.', source: 'new: STATUS.cuesDegraded (derive.ts)', phase: 'live', view: state(STATUS.cuesDegraded) },

  // ---- hard cases ----
  {
    id: 'worst-case',
    why: 'PRD p.11 worst case: longest label, a currency amount, a long teammate note and a timing line.',
    source: 'LENS_FIXTURES worst-case',
    phase: 'live',
    view: {
      ...EMPTY_VIEW,
      label: 'SPEAKER NOTES · SLIDE 12',
      cue: 'Recurring revenue · $30/month',
      mate: { sender: 'Adhvik', text: 'Mention the Riverside Clinic pilot before you get to pricing' },
      status: '20 s left · move to ask',
      focus: 'cue',
    },
  },
  {
    id: 'too-long',
    why: 'Over-long inputs after fitting: the shortened line must still carry the number.',
    source: 'LENS_FIXTURES too-long',
    phase: 'live',
    view: {
      ...EMPTY_VIEW,
      label: 'SCRIPT · PARAGRAPH 6 · REVISED BY THE SPEAKER ON TUESDAY',
      cue: 'Paying customers this month · 13, up from 4 in the previous quarter after the pilot',
      mate: { sender: 'Alexandria-Catherine', text: 'Please remember to thank the organisers and the two judges from the morning panel' },
      status: '20 s left · move to the ask and the two introductions',
      focus: 'cue',
    },
  },
  {
    id: 'negation',
    why: 'A negation must survive a glance ("did not").',
    source: 'GLANCE_FRAMES negation',
    phase: 'live',
    view: live({ label: 'DECK · SLIDE 7', cue: 'Pilot did not renew · 2 clinics', mate: { sender: 'Priya', text: 'Skip pricing, go to the ask' }, focus: 'cue' }),
  },

  // ---- the rarer cue types (spec decision 6) ----
  {
    id: 'skipped',
    why: 'SKIPPED: a planned point you passed without covering.',
    source: "new: format of session.ts line 836, label('SKIPPED', src) and joinTitle",
    phase: 'live',
    view: live({ label: 'SKIPPED · SLIDE 7', cue: 'Pricing · per clinic', focus: 'cue' }),
  },
  {
    id: 'your-answer',
    why: 'YOUR ANSWER: a question you said you would come back to.',
    source: "new: format of session.ts line 851, label('YOUR ANSWER', src) and answerText",
    phase: 'live',
    view: live({ label: 'YOUR ANSWER · SLIDE 5', cue: 'Up to 30 paying customers', focus: 'cue' }),
  },
  {
    id: 'handoff',
    why: "HANDOFF on the status line: you're the next speaker.",
    source: "new: format of session.ts line 884, label 'HANDOFF' and \"You're next · <section>\"",
    phase: 'live',
    view: { ...EMPTY_VIEW, status: "You're next · pricing" },
  },
  {
    id: 'time-up',
    why: 'TIME when the time is gone: "Time up" is drawn bold.',
    source: "new: format of session.ts line 876, 'Time up · <section>'",
    phase: 'live',
    view: { ...EMPTY_VIEW, label: 'NEXT · SLIDE 6', cue: 'The ask · two introductions', status: 'Time up · ask', focus: 'cue' },
  },
  {
    id: 'simulated',
    why: 'Cues from the simulated service: the status line says SIM.',
    source: 'LENS_FIXTURES simulated-cue',
    phase: 'live',
    view: { ...EMPTY_VIEW, label: 'DECK · SLIDE 4', cue: 'First customer · 48 hours', status: STATUS.listening, focus: 'cue', sim: true },
  },

  // ---- the end: the only frame where a double tap closes Subtext (spec decision 2) ----
  { id: 'ended', why: 'After End: review the pitch on the phone. A double tap here closes Subtext.', source: 'new: STATUS.ended (derive.ts)', phase: 'ended', view: state(STATUS.ended) },
]
