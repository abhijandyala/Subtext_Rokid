// Which AI service handles extraction and live matching (AI Assistants & Work track).
// AI_PROVIDER=openai|anthropic|off picks explicitly; otherwise the first configured key wins.
// The model only proposes claims and matches; code checks every excerpt, value and ID.
import type { z } from 'zod'

export type ProviderName = 'openai' | 'anthropic' | 'off'
export type Effort = 'low' | 'medium' | 'high'

export interface StructuredRequest<S extends z.ZodType> {
  schema: S
  /** Schema name the model sees ("outline", "coverage"). */
  name: string
  system: string
  user: string
  effort: Effort
  /** prep = once per upload, quality matters; live = after every sentence, speed matters. */
  purpose: 'prep' | 'live'
  timeoutMs: number
  maxTokens?: number
}

export interface StructuredResult<T> {
  output: T | null
  ms: number
  provider: ProviderName
  model: string
  error?: string
}

export type StructuredCaller = <S extends z.ZodType>(req: StructuredRequest<S>) => Promise<StructuredResult<z.infer<S>>>

export function aiProvider(): ProviderName {
  const pick = process.env.AI_PROVIDER?.toLowerCase()
  if (pick === 'openai' || pick === 'anthropic' || pick === 'off') return pick
  if (process.env.CLAUDE === 'off') return process.env.OPENAI_API_KEY ? 'openai' : 'off'
  if (process.env.OPENAI_API_KEY) return 'openai'
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return 'anthropic'
  return 'off'
}

export const aiEnabled = () => testCaller !== null || aiProvider() !== 'off'

let testCaller: StructuredCaller | null = null

/** Tests swap in a fake so no request ever leaves the machine. */
/** A test's fake caller is in place (Dec 19: the live web answer, a real network call, stays off). */
export const usingTestCaller = () => testCaller !== null

export function setStructuredCallerForTests(caller: StructuredCaller | null) {
  testCaller = caller
}

export async function callStructured<S extends z.ZodType>(req: StructuredRequest<S>): Promise<StructuredResult<z.infer<S>>> {
  if (testCaller) return testCaller(req)
  const provider = aiProvider()
  if (provider === 'openai') return (await import('./openai')).callOpenAI(req)
  if (provider === 'anthropic') return (await import('./claude')).callClaude(req)
  return { output: null, ms: 0, provider: 'off', model: 'none', error: 'no AI provider configured' }
}

/** Load the provider SDK ahead of the first live call so loading never lands mid-talk. */
export function warmProvider(): void {
  const provider = aiProvider()
  if (provider === 'openai') void import('./openai')
  else if (provider === 'anthropic') void import('./claude')
}

export function describeProvider(): string {
  const p = aiProvider()
  if (p === 'openai') return `openai (${process.env.OPENAI_MODEL_PREP ?? process.env.OPENAI_MODEL ?? 'gpt-5.5'} prep, ${process.env.OPENAI_MODEL_LIVE ?? process.env.OPENAI_MODEL ?? 'gpt-5.4-mini'} live)`
  if (p === 'anthropic') return `anthropic (${process.env.CLAUDE_MODEL ?? 'claude-opus-5-5'})`
  return 'off'
}
