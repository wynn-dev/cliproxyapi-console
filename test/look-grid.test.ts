import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORMATS, JOINT, layoutDays, largestBlock, levels, modelTitle, shareOut } from '../src/lib/poster.ts'

test('no day is cut off, and each edge is met exactly or left clear by the margin', () => {
  for (const f of Object.values(FORMATS))
    for (const [days, offset] of [[28, 0], [30, 6], [31, 1], [75, 5], [365, 4], [366, 6]])
      for (const gap of [0, Math.round(f.label * 1.5)]) {
        const { squares, pitch } = layoutDays({ days, offset, format: f, text: { w: 420, h: 300 }, gap })
        assert.equal(squares.length, days)
        const [left, right] = [Math.min(...squares.map((q) => q.x)), Math.max(...squares.map((q) => q.x + q.w))]
        const [top, bottom] = [Math.min(...squares.map((q) => q.y)), Math.max(...squares.map((q) => q.y + q.h))]
        const where = `${f.id}, ${days} days from ${offset}, gap ${gap}`
        assert.ok(left === 0 || left >= f.m - 1, `${where}: left ${left}`)
        assert.ok(top >= 0 && right <= f.w && bottom <= f.h, where)
        for (const q of squares) assert.ok(Math.abs(q.w - q.h) <= 0.5 && Math.abs(q.w - (pitch - JOINT)) <= 0.5, where)
      }
})

test('levels are quarters of the days with tokens', () => {
  assert.deepEqual(levels([0, 1, 2, 3, 4]), [0, 1, 2, 3, 4])
  assert.deepEqual(levels([0, 0]), [0, 0])
})

test('squares shared out always add up', () => {
  assert.deepEqual(shareOut([54, 28, 7, 6, 5], 144), [78, 40, 10, 9, 7])
  assert.equal(shareOut([1, 1, 1], 144).reduce((a, b) => a + b), 144)
})

test('a label goes in the largest whole block of an area', () => {
  assert.deepEqual(largestBlock(0, 40, 16), { col: 0, row: 0, cols: 16, rows: 2 })
})

test('model ids read as names', () => {
  assert.equal(modelTitle('claude-opus-5-5'), 'Claude Opus 5.5')
  assert.equal(modelTitle('gpt-6.3-astra'), 'GPT-6.3 Astra')
  assert.equal(modelTitle('gemini-4-neon-high'), 'Gemini 4 Neon High')
})
