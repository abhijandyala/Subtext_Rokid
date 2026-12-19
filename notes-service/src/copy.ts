// Everything the bot says, in one place (bot wording is Abhi's call).
// Plain text: no Markdown, so names and notes never need escaping.

export const COMMANDS = [
  { command: 'start', description: 'Pair with a talk (open the invite link)' },
  { command: 'status', description: 'Which talk your notes go to' },
  { command: 'withdraw', description: 'Take back a note (reply to it)' },
  { command: 'help', description: 'How notes reach the presenter' },
  { command: 'next', description: 'Tell the presenter you’re taking over' },
  { command: 'conflicts', description: 'Speakers: facts to settle before the talk' },
  { command: 'stop', description: 'Speakers: stop getting conflict cards' },
] as const

/** T15: the command menu in groups (privacy mode: the bot sees only these). */
export const GROUP_COMMANDS = [
  { command: 'note', description: 'A note for the presenter’s glasses' },
  { command: 'withdraw', description: 'Take back a note (reply to it)' },
  { command: 'help', description: 'How notes work in this group' },
] as const

/** Shown on the bot's profile before anyone presses Start (setMyDescription, up to 512 chars). */
export const DESCRIPTION =
  'Send a short note to a presenter wearing Even G2 glasses while they speak. ' +
  'It appears on their lens, with your name, at their next pause.\n\n' +
  'You need an invite link from the presenter first.'

/** Profile "about" text and share preview (setMyShortDescription, up to 120 chars). */
export const SHORT_DESCRIPTION = 'Live teammate notes on a presenter’s G2 glasses, shown at the next pause.'

export const copy = {
  welcome:
    'Hi! I pass your notes to a presenter’s glasses while they speak.\n\nTo start, open the invite link the presenter sent you. ' +
    'The presenter sees your name and your notes; nobody else in the talk does.',
  invite: {
    unknown: 'That invite link isn’t valid. Ask the presenter for a new one.',
    expired: 'That invite link has expired (links last 15 minutes). Ask the presenter for a new one.',
    used: 'That invite link has already been used. Each link works once, so ask the presenter for a new one.',
    revoked: 'That invite link was cancelled. Ask the presenter for a new one.',
  },
  joinButton: 'Join',
  notMeButton: 'Not me',
  /** The confirmation card after /start <token>. */
  inviteCard: (o: { title: string; recipient: string; wearsGlasses: boolean; name: string; replaces: string | null }) =>
    `${o.title}\n` +
    `Your notes go to ${o.recipient}${o.wearsGlasses ? ' (wearing G2 glasses)' : ''}.\n\n` +
    `They appear on the lens at the presenter’s next pause, as “${o.name} · your note”.` +
    (o.replaces ? `\n\nYou’re currently paired with “${o.replaces}”. Joining moves you to this talk.` : '') +
    `\n\nThe presenter sees your name and your notes, and their phone keeps them with the talk. Notes are tips: they never change the talk’s facts.` +
    `\n\nPress Join if this is you.`,
  joined: (o: { title: string; recipient: string; name: string; movedFrom: string | null }) =>
    `You’re in. Your notes go to ${o.recipient} during “${o.title}”.` +
    (o.movedFrom ? ` (You’ve left “${o.movedFrom}”.)` : '') +
    `\n\nDuring the talk, send a short message, for example “Mention the pilot”. ` +
    `It shows on their glasses as “${o.name} · Mention the pilot” at their next pause.`,
  alreadyJoined: 'You’ve already joined with this link.',
  declined: 'OK, you’re not paired, and this link is now cancelled. If that was a mistake, ask the presenter for a new link.',
  status: (o: { title: string; recipient: string; name: string }) => `You’re paired with “${o.title}”. Your notes go to ${o.recipient}, shown as “${o.name}”.`,
  /** Only the sender's own notes, never anyone else's (T9). */
  statusNotes: (counts: Record<string, number>) => {
    const order: Array<[string, string]> = [['waiting', 'waiting'], ['shown', 'shown'], ['spoken', 'said'], ['withdrawn', 'withdrawn'], ['expired', 'expired']]
    const parts = order.filter(([k]) => counts[k]).map(([k, word]) => `${counts[k]} ${word}`)
    return parts.length ? `Your notes in this talk: ${parts.join(', ')}.` : 'You haven’t sent a note in this talk yet.'
  },
  withdrawnOk: 'Withdrawn.',
  notYours: 'Only the person who sent a note can withdraw it.',
  tooLate: (state: string, recipient: string) =>
    state === 'spoken'
      ? `Too late to withdraw: ${recipient} already said it.`
      : state === 'withdrawn'
        ? 'Already withdrawn.'
        : state === 'expired'
          ? 'It already expired, so it won’t be shown.'
          : 'That note wasn’t delivered, so there’s nothing to withdraw.',
  editTooLate: (state: string, recipient: string) =>
    state === 'spoken'
      ? `${recipient} already said this note, so the change won’t be shown. Send a new message instead.`
      : state === 'withdrawn'
        ? 'This note was withdrawn, so the change won’t be shown. Send a new message instead.'
        : 'This note is no longer delivered, so the change won’t be shown.',
  ended: (title: string) => `“${title}” has ended, so notes aren’t delivered any more.`,
  rateLimited: 'That’s a lot of notes at once. Wait a moment, then send the one that matters most.',
  unknownCommand: 'I don’t know that command. Send your note as plain text, or see /help.',
  notStarted: (title: string) => `“${title}” hasn’t started yet. Send your note once the presenter starts.`,
  unpaired: (title: string) => `The presenter removed you from “${title}”, so your notes won’t reach them any more. Thanks for helping!`,
  notPaired: 'You’re not paired with a talk yet. Open the invite link the presenter sent you.',
  groupHelp:
    'Notes for the presenter’s glasses, from this group:\n' +
    '1. Pair with me first, in a private chat: open the invite link the presenter sent you and press Join.\n' +
    '2. During the talk, send /note and your note here, for example “/note Mention the pilot”. It shows on their glasses with your name at their next pause.\n\n' +
    'I only see /note messages here, never the rest of the chat. Everyone in this group can read your notes. Edit your /note message to correct it, or reply /withdraw to it.',
  groupNotPaired: 'Pair with me in a private chat first: open the invite link the presenter sent you. Then /note works here.',
  groupNoteEmpty: 'Put your note after /note, for example “/note Mention the pilot”.',
  handoffSent: (r: string) => `Told ${r}’s glasses you’re taking over.`,
  handoffNotSent: (r: string) => `${r}’s glasses aren’t connected right now, so they didn’t get it. Tell them out loud.`,
  handoffAgain: (r: string) => `${r} was just told. Send /next again in a few seconds if it changed.`,
  statusNotPaired: 'You’re not paired with a talk. Open an invite link from the presenter to pair.',
  withdrawNothing: 'You have no open notes to withdraw.',
  textOnly: 'Text only for now: send your note as a message.',
  /** Live: a question the talk's materials can't answer, asked of the team. The question only, never facts. */
  questionForTeam: (presenter: string, question: string) => `Question for ${presenter}: “${question}”\nReply here and your answer shows on the lens.`,
  help:
    'How it works\n' +
    '1. Open the invite link from the presenter and press Join.\n' +
    '2. During the talk, send a short message, for example “Mention the pilot”.\n' +
    '3. It shows on their glasses with your name at their next pause. I’ll tell you when it’s shown.\n\n' +
    'Taking over the talk? Send /next and their glasses say so.\n\n' +
    'Edit your message to correct the note. To take it back, press Withdraw or reply /withdraw to it. ' +
    'Deleting the message in Telegram does not remove it: Telegram doesn’t tell bots about deletions.',
} as const
