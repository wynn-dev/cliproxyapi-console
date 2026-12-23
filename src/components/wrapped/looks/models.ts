import type { ShareSummary } from '@/lib/types'

const WORDS: Record<string, string> = { gpt: 'GPT', oss: 'OSS', glm: 'GLM', deepseek: 'DeepSeek', mini: 'mini' }

/** Release dates, and effort or variant endings: the same model to the person using it. */
const DATE = /-(\d{8}|\d{4}-\d{2}-\d{2})(?=-|$)/
const VARIANT = /((?<!codex)-(minimal|low|medium|high|xhigh|max|thinking|extended|reasoning|tiered|preview|latest|s))+$/

/** "claude-opus-5-5" → "Claude Opus 5.5", "gemini-4-neon-high" → "Gemini 4 Neon". */
export function modelName(id: string) {
  return id
    .replace(/^.*\//, '')
    .replace(DATE, '')
    .replace(VARIANT, '')
    .replace(/(?<=-\d{1,2})-(?=\d{1,2}(-|$))/g, '.')
    .split('-')
    .map((w) => WORDS[w] ?? (/^[a-z]?\d+b$/.test(w) ? w.toUpperCase() : /^o\d$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ')
    .replace(/^GPT /, 'GPT-')
    .replace('Flash Lite', 'Flash-Lite')
}

/** Whether `value` says anything: with a price for none of the models it is 0, which would read as free. */
export const hasValue = (s: Pick<ShareSummary, 'value' | 'unpricedTokens'>) => s.value > 0 || !s.unpricedTokens

/** The models by name, most tokens first: an effort or a dated release counts with its model. */
export function modelTotals(s: Pick<ShareSummary, 'topModels'>) {
  const byName = new Map<string, number>()
  for (const m of s.topModels) if (m.tokens > 0) byName.set(modelName(m.model), (byName.get(modelName(m.model)) ?? 0) + m.tokens)
  return [...byName].map(([name, tokens]) => ({ name, tokens })).sort((a, b) => b.tokens - a.tokens)
}
