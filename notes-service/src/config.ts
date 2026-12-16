// T0: settings come from the environment (.env for the dev bot, .env.demo for
// the demo bot). The token never leaves this process: not in logs, not in the
// glasses app, not in git.
import { notionPageId } from './notion.ts'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

export interface Config {
  token: string
  /** Bot API root; tests point it at a fake server (T11). */
  apiRoot: string
  dbPath: string
  port: number
  /** Listen address. 127.0.0.1 by default; a phone on the LAN needs 0.0.0.0 (T12). */
  host?: string
  /** Long-poll timeout in seconds (Telegram holds the request open this long). */
  pollTimeoutS: number
  /** Operator override for the relay (tests, dev harness): opens any talk. Normal apps use per-talk tokens (T9). */
  appToken?: string
  /** The speaker's phone token for the HTTP API (T10). Default: generated once and kept in the database. */
  ownerToken?: string
  /** Browser origins allowed to call the API (CORS). Default: the Vite dev server. */
  corsOrigins?: string[]
  /** Create the demo talk if it doesn't exist (until section 3 creates talks). Default true. */
  seedDemo?: boolean
  /** Notes relay resend interval (tests shorten it). */
  resendMs?: number
  /** A note not shown within this many minutes expires (T8). Default 5. */
  expireMinutes?: number
  /** How often to look for expired notes. Default 5 s. */
  sweepMs?: number
  /** At most one status-card edit per card per this many ms. Default 1000. */
  cardEveryMs?: number
  /** Glasses Start/End wait for the glasses this long (tests shorten them). Default 10 s / 20 s. */
  glassesStartMs?: number
  glassesEndMs?: number
  /** How long a "glasses idle" status waits for the pitch to resume before ending it (tests). Default 3 s. */
  glassesIdleGraceMs?: number
  /**
   * Section 3: Adhvik's prep endpoint (WebSocket). Prep is relayed there and
   * results come back. Unset = no relay. From the environment it defaults to
   * the speech service's `ws://localhost:8787/prep` (the fake gateway's stand-in is on 8786);
   * NOTES_PREP_URL=off disables it.
   */
  prepUrl?: string
  /** Rokid Step 3: the speech service's SUBTEXT_TOKEN (NOTES_PREP_TOKEN), sent as a Bearer header on the
   *  prep socket and on spoken corrections. Unset = no header, as before. Never logged. */
  prepToken?: string
  /** P12: Save to Notion (NOTION_TOKEN + NOTION_PARENT_PAGE_ID; NOTION_API_ROOT for tests). Off when unset. */
  notion?: { token: string; parentPageId: string; apiRoot?: string }
}

/** A Telegram bot token: `<bot id>:<35-ish chars>`. */
export const TOKEN_PATTERN = /\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/

export function loadEnvFile(path: string) {
  if (existsSync(path)) process.loadEnvFile(path)
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const token = (env.TELEGRAM_BOT_TOKEN ?? '').trim()
  if (!token) {
    throw new Error(
      'TELEGRAM_BOT_TOKEN is not set. Create a bot with @BotFather (/newbot), then put the token in ' +
        'notes-service/.env (see .env.example). Never commit it.',
    )
  }
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new Error('TELEGRAM_BOT_TOKEN does not look like a bot token (expected <digits>:<letters>)')
  return {
    token,
    apiRoot: env.TELEGRAM_API_ROOT?.trim() || 'https://api.telegram.org',
    // One database per bot by default: the poll offset and pairings belong to that bot.
    dbPath: resolve(env.NOTES_DB?.trim() || `data/bot-${botIdOf(token)}.db`),
    port: Number(env.NOTES_PORT ?? 8790),
    pollTimeoutS: Number(env.NOTES_POLL_TIMEOUT_S ?? 30),
    appToken: env.NOTES_APP_TOKEN?.trim() || undefined,
    host: env.NOTES_HOST?.trim() || undefined,
    ownerToken: env.NOTES_OWNER_TOKEN?.trim() || undefined,
    corsOrigins: env.NOTES_CORS_ORIGINS ? env.NOTES_CORS_ORIGINS.split(',').map(o => o.trim()).filter(Boolean) : undefined,
    expireMinutes: env.NOTES_EXPIRE_MIN ? Number(env.NOTES_EXPIRE_MIN) : undefined,
    // NOTES_SEED_DEMO=0: no demo talk, as someone opening the app for the first time sees it.
    seedDemo: env.NOTES_SEED_DEMO?.trim() === '0' ? false : undefined,
    prepUrl: env.NOTES_PREP_URL?.trim() === 'off' ? undefined : env.NOTES_PREP_URL?.trim() || 'ws://localhost:8787/prep',
    prepToken: env.NOTES_PREP_TOKEN?.trim() || undefined,
    notion: env.NOTION_TOKEN?.trim() && env.NOTION_PARENT_PAGE_ID?.trim() ? { token: env.NOTION_TOKEN.trim(), parentPageId: notionPageId(env.NOTION_PARENT_PAGE_ID), apiRoot: env.NOTION_API_ROOT?.trim() || undefined } : undefined,
  }
}

/** The bot's numeric ID is the part of the token before the colon (public, safe to log). */
export const botIdOf = (token: string) => Number(token.split(':')[0])

/** Replace the token wherever it appears (grammY and fetch errors can carry the request URL). */
export function redactor(token: string) {
  return (text: string) => (token ? text.split(token).join('<token>') : text).replace(new RegExp(TOKEN_PATTERN, 'g'), '<token>')
}
