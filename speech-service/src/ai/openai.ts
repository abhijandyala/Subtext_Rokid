// OpenAI Responses API with strict structured outputs (zod).
import OpenAI from 'openai'
import { zodTextFormat } from 'openai/helpers/zod'
import type { z } from 'zod'
import type { StructuredRequest, StructuredResult } from './provider'

export const openaiModel = (purpose: 'prep' | 'live') =>
  (purpose === 'prep' ? process.env.OPENAI_MODEL_PREP : process.env.OPENAI_MODEL_LIVE) ?? process.env.OPENAI_MODEL ?? (purpose === 'prep' ? 'gpt-5.5' : 'gpt-5.4-mini')

/** Reasoning effort is only accepted by reasoning models; OPENAI_REASONING=off skips it. */
const takesReasoning = (model: string) => process.env.OPENAI_REASONING !== 'off' && /^(gpt-5|gpt-6|o\d)/.test(model) && !/chat-latest/.test(model)

let client: OpenAI | null = null
const getClient = () => (client ??= new OpenAI({ maxRetries: 1 }))
/** The shared client (Dec 19: the live web answer uses it directly, for the web_search tool). */
export const openaiClient = () => getClient()

export async function callOpenAI<S extends z.ZodType>(req: StructuredRequest<S>): Promise<StructuredResult<z.infer<S>>> {
  const model = openaiModel(req.purpose)
  const started = Date.now()
  const done = (output: z.infer<S> | null, error?: string): StructuredResult<z.infer<S>> => ({ output, error, ms: Date.now() - started, provider: 'openai', model })
  try {
    const res = await getClient().responses.parse(
      {
        model,
        instructions: req.system,
        input: req.user,
        text: { format: zodTextFormat(req.schema, req.name) },
        max_output_tokens: req.maxTokens ?? 16000,
        // Transcripts and decks are not kept on OpenAI's side (PRD p.23: minimize exposure).
        store: false,
        ...(takesReasoning(model) ? { reasoning: { effort: req.effort } } : {}),
      },
      { timeout: req.timeoutMs },
    )
    for (const item of res.output) {
      if (item.type !== 'message') continue
      for (const part of item.content) if (part.type === 'refusal') return done(null, 'refusal')
    }
    if (res.status === 'incomplete') return done(null, `incomplete: ${res.incomplete_details?.reason ?? 'unknown'}`)
    return done((res.output_parsed ?? null) as z.infer<S> | null)
  } catch (err) {
    if (err instanceof OpenAI.APIConnectionTimeoutError) return done(null, 'timeout')
    if (err instanceof OpenAI.AuthenticationError) return done(null, 'auth: check OPENAI_API_KEY')
    // 429 is either a real rate limit or an empty account: say which, so the log is readable.
    if (err instanceof OpenAI.RateLimitError) return done(null, err.code === 'insufficient_quota' ? 'out of credits (insufficient_quota)' : `rate_limited (${err.code ?? 'requests or tokens per minute'})`)
    if (err instanceof OpenAI.NotFoundError) return done(null, `model ${model} not available to this key`)
    if (err instanceof OpenAI.BadRequestError) return done(null, `bad_request: ${err.message}`)
    if (err instanceof OpenAI.APIError) return done(null, `api_${err.status}`)
    return done(null, String(err))
  }
}
