import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, test } from 'node:test'
import YAML from 'yaml'
import { SEARCH_ALIAS, withSearchAlias } from '../src/lib/agy-search.ts'

// agy's built-in web search calls gemini-3.1-flash-lite-preview; Antigravity serves it on
// gemini-3.5-flash-lite. New configs carry the alias, and Connect adds it to older ones.

// paths are fixed when the server modules load, so set them before importing.
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cpa-search-alias-test-'))
process.env.CPA_CONSOLE_DATA = data
const { writeInitialConfig } = await import('../server/cpa-config.ts')
after(() => fs.rmSync(data, { recursive: true, force: true }))

const expected = { name: 'gemini-3.5-flash-lite', alias: 'gemini-3.1-flash-lite-preview', fork: true }

describe('writeInitialConfig', () => {
  test('maps the web search model for Antigravity, and nothing else', () => {
    writeInitialConfig({ managementKey: 'test-key', host: '127.0.0.1', port: 8317 })
    const doc = YAML.parse(fs.readFileSync(path.join(data, 'config.yaml'), 'utf8'))
    assert.deepEqual(doc.oauth['model-alias'], { antigravity: [expected] })
    assert.equal(doc.oauth['auth-dir'], path.join(data, 'auths'))
    assert.deepEqual(SEARCH_ALIAS, expected)
  })
})

describe('withSearchAlias', () => {
  const own = { name: 'gemini-pro-agent', alias: 'gemini-3.1-pro-preview', fork: true, 'force-mapping': true }

  test('adds the alias to a config without any', () => {
    assert.deepEqual(withSearchAlias({ oauth: { 'auth-dir': '/x' } }), [expected])
    assert.deepEqual(withSearchAlias({}), [expected])
  })

  test('keeps existing Antigravity aliases, in order, and only touches that list', () => {
    const config = { oauth: { 'model-alias': { antigravity: [own], claude: [{ name: 'claude-sonnet-4-5', alias: 'cs' }] } } }
    assert.deepEqual(withSearchAlias(config), [own, expected])
    // The config itself is left as it was.
    assert.deepEqual(config.oauth['model-alias'].antigravity, [own])
  })

  test('reads the alias list from configs before version 8', () => {
    assert.deepEqual(withSearchAlias({ 'oauth-model-alias': { antigravity: [own] } }), [own, expected])
  })

  test('is a no-op once something answers to gemini-3.1-flash-lite-preview, in any case', () => {
    assert.equal(withSearchAlias({ oauth: { 'model-alias': { antigravity: [own, expected] } } }), undefined)
    assert.equal(withSearchAlias({ oauth: { 'model-alias': { antigravity: [{ name: 'other', alias: ' Gemini-3.1-Flash-Lite-Preview ' }] } } }), undefined)
    assert.equal(withSearchAlias({ 'oauth-model-alias': { antigravity: [expected] } }), undefined)
  })

  test('another provider mapping the same alias does not count', () => {
    assert.deepEqual(withSearchAlias({ oauth: { 'model-alias': { aistudio: [expected] } } }), [expected])
  })
})
