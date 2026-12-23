import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FRAMES, JOINT, layoutCount, layoutWeeks, levels, modelColors, modelTitle, unitFor } from '../src/components/wrapped/looks/grid-geometry.ts'

test('every day is a whole square inside its room, for a month and for a year', () => {
  for (const f of Object.values(FRAMES))
    for (const [days, offset] of [[28, 0], [30, 6], [31, 1], [75, 5], [365, 4], [366, 6]]) {
      const { w, h } = f.area
      const { squares, pitch, ...block } = layoutWeeks({ days, offset, w, h, gap: 40 })
      const where = `${f.size}, ${days} days from ${offset}`
      assert.equal(squares.length, days, where)
      assert.ok(block.w <= w + 0.5 && block.h <= h + 0.5, where)
      for (const q of squares) {
        assert.ok(q.x >= 0 && q.y >= 40 && q.x + q.w <= w + 0.5 && q.y + q.h <= h + 0.5, where)
        assert.ok(Math.abs(q.w - (pitch - JOINT)) <= 0.5 && Math.abs(q.h - (pitch - JOINT)) <= 0.5, where)
      }
    }
})

test("a story's type and squares stay clear of Instagram's controls", () => {
  const { area, h } = FRAMES.story
  assert.ok(area.y >= 250 && area.y + area.h <= h - 340)
})

test('counted squares fit their room and leave no lone one at the end', () => {
  for (let n = 1; n <= 60; n++)
    for (const [w, h, along] of [[700, 595, 'h'], [968, 700, 'w']] as const) {
      const g = layoutCount(n, w, h, along)
      assert.ok(g.cols * g.rows >= n && g.w <= w + 0.01 && g.h <= h + 0.01, `${n} in ${w} by ${h}`)
    }
  const { cols, rows } = layoutCount(31, 730, 560, 'h')
  assert.ok(31 - (rows - 1) * cols > 1)
})

test('one square stands for a round amount, 60 squares at most', () => {
  assert.equal(unitFor(44225, 0.01), 1000)
  assert.equal(unitFor(26054, 0.01), 500)
  assert.equal(unitFor(1, 1), 1)
  for (const total of [0.01, 3.2, 987.6, 1284903]) assert.ok(total / unitFor(total, 0.01) <= 60)
})

test('levels are quarters of the days with tokens', () => {
  assert.deepEqual(levels([0, 1, 2, 3, 4]), [0, 1, 2, 3, 4])
  assert.deepEqual(levels([0, 0]), [0, 0])
})

test('models read as names, each in a colour of its own', () => {
  assert.equal(modelTitle('claude-opus-5-5'), 'Claude Opus 5.5')
  assert.equal(modelTitle('gpt-6.3-astra'), 'GPT-6.3 Astra')
  assert.equal(modelTitle('gemini-4-neon-high'), 'Gemini 4 Neon High')
  assert.equal(new Set(modelColors(['claude-opus-5-5', 'claude-opus-5-6', 'gpt-6.3-astra', 'gemini-4-neon', 'glm-5'])).size, 5)
})
