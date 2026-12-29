/**
 * Public API list prices, to show what the traffic served by subscription accounts would have cost
 * on the providers' APIs. Shared by the server and the SPA, so it imports nothing. Edit freely.
 *
 * Prices are USD per million tokens, from the official pricing pages on PRICES_AS_OF:
 * platform.claude.com/docs/en/about-claude/pricing, developers.openai.com/api/docs/pricing (and,
 * for the Codex models not listed there, their pages under developers.openai.com/api/docs/models),
 * and ai.google.dev/gemini-api/docs/pricing (with Vertex AI for Gemini 2.5 Pro and Flash).
 * Models and service tiers not listed here get no price rather than a guess.
 */
export const PRICES_AS_OF = '2026-10-12'

export type PriceProvider = 'anthropic' | 'openai' | 'google'

/**
 * Per provider defaults, as multipliers of the input price. CPA reports cache writes without their
 * lifetime, so writes use the 5-minute price (Claude Code's default).
 */
export const PROVIDER_DEFAULTS: Record<PriceProvider, { cacheRead: number; cacheWrite: number; tiers: Record<string, number> }> = {
  // Anthropic's Priority Tier has no list price, so a priority request gets none.
  anthropic: { cacheRead: 0.1, cacheWrite: 1.25, tiers: { batch: 0.5 } },
  // OpenAI bills cache writes as plain input, except the models below that list a write price.
  // Tier prices differ per model, so they are listed with each model.
  openai: { cacheRead: 0.1, cacheWrite: 1, tiers: {} },
  // Google bills cache writes as plain input (implicit caching is automatic; explicit storage/hr is
  // outside token counts). Gemini 3.x and 2.5 cache reads are 0.1× input; Gemini 4 overrides to 0.05×.
  google: { cacheRead: 0.1, cacheWrite: 1, tiers: { batch: 0.5, flex: 0.5, priority: 1.8 } },
}

/** Tier names that mean the standard price. Any other tier needs a multiplier below, or gets no price. */
const STANDARD_TIERS = new Set(['', 'default', 'auto', 'standard'])

export interface ModelPrice {
  /** Model names after normalizeModel. */
  models: string[]
  label: string
  provider: PriceProvider
  input: number
  output: number
  /** Price per million reasoning tokens when different from other output. */
  reasoning?: number
  /** Overrides PROVIDER_DEFAULTS, as multipliers of input. */
  cacheRead?: number
  cacheWrite?: number
  /** Overrides PROVIDER_DEFAULTS: service tier → multiplier of the standard price. "priority" is OpenAI's old name for Fast. */
  tiers?: Record<string, number>
  /** A request with more input tokens than `above` (cache included) is billed at these multipliers in full. */
  longContext?: { above: number; input: number; output: number }
  note?: string
  /**
   * An announced price change: the fields that differ for requests made at or after `from` (epoch ms).
   * Midnight in the time zone the pricing page names, or UTC when it names none. Usage is summed in
   * 15-minute slots before it is priced, so `from` must be a multiple of 15 minutes.
   */
  next?: { from: number } & Partial<Pick<ModelPrice, 'input' | 'output' | 'tiers'>>
}

const OPENAI_LONG = { above: 272_000, input: 2, output: 1.5 }
const GOOGLE_LONG = { above: 200_000, input: 2, output: 1.5 }
const FLEX = { flex: 0.5, batch: 0.5 }
const FAST = { ...FLEX, fast: 2, priority: 2 }
const ULTRAFAST = { ...FAST, ultrafast: 6 }

// GPT-6.2 Astra and Sol: developers.openai.com/api/docs/pricing, read 2026-12-29.
// CPA doesn't report cache lifetime, so use 30m writes. Both support Batch but not Flex.
const GPT_62_RATES = {
  cacheRead: 0.05,
  cacheWrite: 1.25,
  tiers: { batch: 0.5, fast: 2, priority: 2, ultrafast: 3 },
  longContext: OPENAI_LONG,
  note: 'Promotional Ultrafast price through 2027-02-28 (6× starting 2027-03-01)',
  // The page says Pacific time.
  next: { from: Date.parse('2027-03-01T00:00:00-08:00'), tiers: { batch: 0.5, fast: 2, priority: 2, ultrafast: 6 } },
}

export const MODEL_PRICES: ModelPrice[] = [
  // Read from the pricing page on 2026-11-10; the rest of the list was not checked again then.
  { models: ['claude-fable-5.2', 'claude-mythos-5.2'], label: 'Claude Fable and Mythos 5.2', provider: 'anthropic', input: 8, output: 40, cacheRead: 0.025 },
  { models: ['claude-fable-5.1', 'claude-mythos-5.1'], label: 'Claude Fable and Mythos 5.1', provider: 'anthropic', input: 10, output: 50, cacheRead: 0.025 },
  { models: ['claude-fable-5', 'claude-5-fable', 'claude-mythos-5'], label: 'Claude Fable and Mythos 5', provider: 'anthropic', input: 10, output: 50 },
  { models: ['claude-opus-5.6', 'claude-opus-5.5'], label: 'Claude Opus 5.5 and 5.6', provider: 'anthropic', input: 4, output: 20, cacheRead: 0.05 },
  { models: ['claude-opus-5', 'claude-opus-4.8', 'claude-opus-4.7', 'claude-opus-4.6', 'claude-opus-4.5'], label: 'Claude Opus 4.5–5', provider: 'anthropic', input: 5, output: 25 },
  { models: ['claude-opus-4.1', 'claude-opus-4'], label: 'Claude Opus 4 and 4.1', provider: 'anthropic', input: 15, output: 75 },
  { models: ['claude-sonnet-5.6', 'claude-sonnet-5.5'], label: 'Claude Sonnet 5.5 and 5.6', provider: 'anthropic', input: 2, output: 10, cacheRead: 0.05 },
  { models: ['claude-sonnet-5'], label: 'Claude Sonnet 5', provider: 'anthropic', input: 2, output: 10 },
  { models: ['claude-sonnet-4.6', 'claude-sonnet-4.5', 'claude-sonnet-4'], label: 'Claude Sonnet 4–4.6', provider: 'anthropic', input: 3, output: 15 },
  { models: ['claude-haiku-5.5'], label: 'Claude Haiku 5.5', provider: 'anthropic', input: 0.1, output: 0.5, longContext: { above: 100_000, input: 5, output: 5 } },
  { models: ['claude-haiku-4.5'], label: 'Claude Haiku 4.5', provider: 'anthropic', input: 1, output: 5 },
  { models: ['claude-3.5-haiku'], label: 'Claude Haiku 3.5', provider: 'anthropic', input: 0.8, output: 4 },

  // GPT-6.3 Astra: developers.openai.com/api/docs/pricing, read 2026-12-12.
  // Use 30m cache writes. Supports Batch but not Flex or Ultrafast.
  { models: ['gpt-6.3-astra'], label: 'GPT-6.3 Astra', provider: 'openai', input: 8, output: 40, cacheRead: 0.05, cacheWrite: 1.25, tiers: { batch: 0.5, fast: 2, priority: 2 }, longContext: OPENAI_LONG },
  { models: ['gpt-6.2-astra'], label: 'GPT-6.2 Astra', provider: 'openai', input: 8, output: 40, ...GPT_62_RATES },
  { models: ['gpt-6.2-sol'], label: 'GPT-6.2 Sol', provider: 'openai', input: 2, output: 10, ...GPT_62_RATES },
  { models: ['gpt-6-astra'], label: 'GPT-6 Astra', provider: 'openai', input: 10, output: 50, cacheWrite: 1.25, tiers: ULTRAFAST, longContext: OPENAI_LONG },
  { models: ['gpt-6.1-sol'], label: 'GPT-6.1 Sol', provider: 'openai', input: 2, output: 10, cacheRead: 0.05, cacheWrite: 1.25, tiers: ULTRAFAST, longContext: OPENAI_LONG },
  { models: ['gpt-6-sol'], label: 'GPT-6 Sol', provider: 'openai', input: 2, output: 10, cacheWrite: 1.25, tiers: FAST, longContext: OPENAI_LONG },
  { models: ['gpt-6-luna'], label: 'GPT-6 Luna', provider: 'openai', input: 0.1, output: 0.5, cacheWrite: 1.25, tiers: FAST, longContext: OPENAI_LONG },
  {
    models: ['gpt-5.6-sol'],
    label: 'GPT-5.6 Sol',
    provider: 'openai',
    input: 4,
    output: 20,
    cacheWrite: 1.25,
    tiers: FAST,
    longContext: OPENAI_LONG,
    note: 'Promotional price, at least until 2026-11-21',
  },
  { models: ['gpt-5.6-terra'], label: 'GPT-5.6 Terra', provider: 'openai', input: 2, output: 12, cacheWrite: 1.25, tiers: FAST, longContext: OPENAI_LONG },
  { models: ['gpt-5.6-luna'], label: 'GPT-5.6 Luna', provider: 'openai', input: 0.2, output: 1.2, cacheWrite: 1.25, tiers: FAST, longContext: OPENAI_LONG },
  { models: ['gpt-5.5'], label: 'GPT-5.5', provider: 'openai', input: 5, output: 30, tiers: { ...FLEX, fast: 2.5, priority: 2.5 }, longContext: OPENAI_LONG },
  // Pro models list no cached price, so cache reads count as input.
  { models: ['gpt-5.5-pro', 'gpt-5.4-pro'], label: 'GPT-5.4 and 5.5 Pro', provider: 'openai', input: 30, output: 180, cacheRead: 1, tiers: FLEX, longContext: OPENAI_LONG },
  { models: ['gpt-5.4'], label: 'GPT-5.4', provider: 'openai', input: 2.5, output: 15, tiers: FAST, longContext: OPENAI_LONG },
  { models: ['gpt-5.4-mini'], label: 'GPT-5.4 mini', provider: 'openai', input: 0.75, output: 4.5, tiers: FAST },
  { models: ['gpt-5.4-nano'], label: 'GPT-5.4 nano', provider: 'openai', input: 0.2, output: 1.25, tiers: FLEX },
  { models: ['gpt-5.2'], label: 'GPT-5.2', provider: 'openai', input: 1.75, output: 14, tiers: FAST },
  { models: ['gpt-5.2-pro'], label: 'GPT-5.2 Pro', provider: 'openai', input: 21, output: 168, cacheRead: 1, tiers: { batch: 0.5 } },
  { models: ['gpt-5.1', 'gpt-5'], label: 'GPT-5 and 5.1', provider: 'openai', input: 1.25, output: 10, tiers: FAST },
  { models: ['gpt-5-mini'], label: 'GPT-5 mini', provider: 'openai', input: 0.25, output: 2, tiers: { ...FLEX, fast: 1.8, priority: 1.8 } },
  { models: ['gpt-5-nano'], label: 'GPT-5 nano', provider: 'openai', input: 0.05, output: 0.4, tiers: FLEX },
  { models: ['gpt-5-pro'], label: 'GPT-5 Pro', provider: 'openai', input: 15, output: 120, cacheRead: 1, tiers: { batch: 0.5 } },
  { models: ['gpt-5.3-codex'], label: 'GPT-5.3 Codex', provider: 'openai', input: 1.75, output: 14, tiers: { fast: 2, priority: 2 } },
  { models: ['gpt-5.2-codex'], label: 'GPT-5.2 Codex', provider: 'openai', input: 1.75, output: 14 },
  { models: ['gpt-5.1-codex', 'gpt-5.1-codex-max', 'gpt-5-codex'], label: 'GPT-5 and 5.1 Codex', provider: 'openai', input: 1.25, output: 10 },
  { models: ['gpt-5.1-codex-mini'], label: 'GPT-5.1 Codex mini', provider: 'openai', input: 0.25, output: 2 },
  { models: ['codex-mini-latest'], label: 'Codex mini', provider: 'openai', input: 1.5, output: 6, cacheRead: 0.25 },

  // Nano Banana 3: ai.google.dev/gemini-api/docs/pricing, read 2026-12-12.
  {
    models: ['gemini-nano-banana-3'],
    label: 'Gemini Nano Banana 3',
    provider: 'google',
    input: 1.5,
    output: 30,
    reasoning: 7.5,
    cacheRead: 1,
    tiers: { batch: 0.5 },
    note: 'Non-thinking output counted as images; CPA does not separate text from images.',
  },
  // Read from ai.google.dev/gemini-api/docs/pricing (and cloud.google.com/vertex-ai/generative-ai/pricing
  // for Gemini 2.5 Pro and Flash) on 2026-12-10; the rest of the list was not checked again then.
  { models: ['gemini-4-carbon', 'gemini-4-argon'], label: 'Gemini 4 Carbon and Argon', provider: 'google', input: 4, output: 20, cacheRead: 0.05 },
  // Antigravity returns -s and -c for Neon. Google lists one Neon rate (checked 2026-12-29).
  { models: ['gemini-4-neon', 'gemini-4-neon-s', 'gemini-4-neon-c'], label: 'Gemini 4 Neon', provider: 'google', input: 3, output: 15, cacheRead: 0.05 },
  { models: ['gemini-4-hydrogen'], label: 'Gemini 4 Hydrogen', provider: 'google', input: 1.5, output: 7.5, cacheRead: 0.05 },
  {
    models: ['gemini-3.8-flash', 'gemini-3.8-flash-tiered', 'gemini-3.6-flash'],
    label: 'Gemini 3.6 and 3.8 Flash',
    provider: 'google',
    input: 0.75,
    output: 3.75,
    note: 'Promotional price through 2026-12-31 ($1.50 / $7.50 starting 2027-01-01)',
    // Read again on 2026-12-29. The page gives no time zone, so UTC.
    next: { from: Date.parse('2027-01-01T00:00:00Z'), input: 1.5, output: 7.5 },
  },
  { models: ['gemini-3.5-flash-lite'], label: 'Gemini 3.5 Flash-Lite', provider: 'google', input: 0.3, output: 2.5 },
  {
    models: ['gemini-3.1-pro', 'gemini-3.1-pro-preview', 'gemini-3.1-pro-preview-customtools', 'gemini-3-pro', 'gemini-3-pro-preview'],
    label: 'Gemini 3 and 3.1 Pro',
    provider: 'google',
    input: 2,
    output: 12,
    longContext: GOOGLE_LONG,
  },
  { models: ['gemini-3-flash', 'gemini-3-flash-preview'], label: 'Gemini 3 Flash', provider: 'google', input: 0.5, output: 3 },
  { models: ['gemini-3.1-flash-lite', 'gemini-3.1-flash-lite-preview'], label: 'Gemini 3.1 Flash-Lite', provider: 'google', input: 0.25, output: 1.5 },
  { models: ['gemini-2.5-pro', 'gemini-2.5-pro-preview', 'gemini-2.5-pro-exp'], label: 'Gemini 2.5 Pro', provider: 'google', input: 1.25, output: 10, longContext: GOOGLE_LONG },
  { models: ['gemini-2.5-flash', 'gemini-2.5-flash-preview'], label: 'Gemini 2.5 Flash', provider: 'google', input: 0.3, output: 2.5 },
  { models: ['gemini-2.5-flash-lite', 'gemini-2.5-flash-lite-preview'], label: 'Gemini 2.5 Flash-Lite', provider: 'google', input: 0.1, output: 0.4 },
]

/**
 * The model's price-list name. Only variants known to cost the same as their model are folded in:
 * provider prefixes ("gemini-api://", "models/"), date stamps, stable revision numbers ("-001"),
 * reasoning effort ("-high", "(high)"), "-thinking" and "-1m". Versions are written with dots
 * ("claude-opus-4-5" → "claude-opus-4.5"). Anything else (-pro, -mini, -fast, ...) stays part of
 * the name, so it only gets a price if it is listed itself.
 */
export function normalizeModel(model: string) {
  let m = model
    .trim()
    .toLowerCase()
    .replace(/^(?:gemini-api:\/\/|models\/)/, '')
    .replace(/\s*\([a-z]+\)$/, '')
  m = m
    .replace(/-\d{8}(?=$|-)/, '')
    .replace(/-\d{4}-\d{2}-\d{2}(?=$|-)/, '')
    .replace(/-\d{2}-\d{4}(?=$|-)/, '')
    .replace(/-\d{2}-\d{2}(?=$|-)/, '')
    .replace(/-00\d$/, '')
  // "-max" is also part of gpt-5.1-codex-max, a model of its own.
  const variant = /(?<!codex)-(minimal|none|low|medium|high|xhigh|max|thinking|1m)$/
  while (variant.test(m)) m = m.replace(variant, '')
  return m.replace(/(\d)-(\d+)(?=$|-)/g, '$1.$2')
}

const byName = new Map(MODEL_PRICES.flatMap((p) => p.models.map((m) => [m, p] as const)))

const seen = new Map<string, ModelPrice | undefined>()

/** Called for every record a usage summary reads, so names are only normalized once. */
export function priceFor(model: string) {
  if (!seen.has(model)) seen.set(model, byName.get(normalizeModel(model)))
  return seen.get(model)
}

/** Input sizes at which some model's price changes, ascending. Lets a query group requests by band. */
export const LONG_CONTEXT_STEPS = [...new Set(MODEL_PRICES.flatMap((p) => (p.longContext ? [p.longContext.above] : [])))].sort((a, b) => a - b)

export interface PricedTokens {
  /** Input not read from or written to the cache. */
  uncached: number
  cacheRead: number
  cacheWrite: number
  /** Output, reasoning included. */
  output: number
  reasoning?: number
}

/** The multiplier for a service tier, or undefined when the tier has no list price for this model. */
export function tierMultiplier(p: ModelPrice, tier: string) {
  const t = tier.trim().toLowerCase()
  return STANDARD_TIERS.has(t) ? 1 : (p.tiers ?? PROVIDER_DEFAULTS[p.provider].tiers)[t]
}

/**
 * What these tokens cost at the list price of `ts`, when the request was made, in USD, or undefined
 * when the model or its tier has no price. `band` is how many LONG_CONTEXT_STEPS the requests' input exceeded.
 */
export function apiValue(model: string, tier: string, ts: number, t: PricedTokens, band = 0) {
  const listed = priceFor(model)
  const p = listed?.next && ts >= listed.next.from ? { ...listed, ...listed.next } : listed
  const tierMul = p && tierMultiplier(p, tier)
  if (!p || tierMul === undefined) return
  const d = PROVIDER_DEFAULTS[p.provider]
  const long = p.longContext && band > LONG_CONTEXT_STEPS.indexOf(p.longContext.above)
  const inMul = long ? p.longContext!.input : 1
  const outMul = long ? p.longContext!.output : 1
  const input = t.uncached + t.cacheRead * (p.cacheRead ?? d.cacheRead) + t.cacheWrite * (p.cacheWrite ?? d.cacheWrite)
  const reasoning = t.reasoning ?? 0
  const output = (t.output - reasoning) * p.output + reasoning * (p.reasoning ?? p.output)
  return ((input * p.input * inMul + output * outMul) * tierMul) / 1e6
}
