import assert from 'node:assert/strict'
import { test } from 'node:test'
import { modelName, modelTotals } from '../src/components/wrapped/looks/models.ts'

test('names models the way people write them', () => {
  const names = {
    'claude-opus-5-5': 'Claude Opus 5.5',
    'claude-sonnet-5': 'Claude Sonnet 5',
    'claude-haiku-4-5-20251001': 'Claude Haiku 4.5',
    'anthropic/claude-opus-5-5-20261101-extended-thinking': 'Claude Opus 5.5',
    'gpt-6.3-astra': 'GPT-6.3 Astra',
    'gpt-5.4-mini': 'GPT-5.4 mini',
    'gpt-5.1-codex-max': 'GPT-5.1 Codex Max',
    'openrouter/gpt-oss-120b': 'GPT-OSS 120B',
    o3: 'o3',
    'o4-mini': 'o4 mini',
    'gemini-4-neon-high': 'Gemini 4 Neon',
    'gemini-4-neon-s': 'Gemini 4 Neon',
    'gemini-3.8-flash-tiered': 'Gemini 3.8 Flash',
    'gemini-3.5-flash-lite': 'Gemini 3.5 Flash-Lite',
    'gemini-3.1-pro-preview': 'Gemini 3.1 Pro',
  }
  for (const [id, name] of Object.entries(names)) assert.equal(modelName(id), name)
})

test('counts a model once, whatever its effort or release', () => {
  assert.deepEqual(
    modelTotals({
      topModels: [
        { model: 'claude-opus-5-5', tokens: 200 },
        { model: 'gemini-4-neon-high', tokens: 150 },
        { model: 'gemini-4-neon-s', tokens: 100 },
        { model: 'gpt-6.3-astra', tokens: 0 },
      ],
    }),
    [
      { name: 'Gemini 4 Neon', tokens: 250 },
      { name: 'Claude Opus 5.5', tokens: 200 },
    ],
  )
})
