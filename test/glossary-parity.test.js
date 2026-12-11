/**
 * The term table has one set of rules, but two implementations: the JavaScript
 * one in `glossary.js` (the Web panel) and the Python one in `engine/glossary.py`
 * (the desktop overlay).  Both read the same fixture, so a rule that drifts
 * apart fails a test instead of showing two different subtitles.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { applyGlossary, parseGlossary } from '../glossary.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const fixture = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'glossary-cases.json'), 'utf8'))

function findPython() {
  for (const name of ['python3', 'python']) {
    const probe = spawnSync(name, ['--version'], { encoding: 'utf8' })
    if (!probe.error && probe.status === 0) return name
  }
  return null
}

test('the term table is forced onto a translation', () => {
  for (const item of fixture.apply) {
    const { terms } = parseGlossary(item.table)
    assert.equal(applyGlossary(item.text, terms), item.expected, item.name)
  }
})

test('a broken line is reported with its line number', () => {
  for (const item of fixture.parse) {
    const parsed = parseGlossary(item.raw)
    assert.deepEqual(parsed.terms, item.terms, item.name)
    assert.deepEqual(
      parsed.errors.map((error) => ({ line: error.line, code: error.code })),
      item.errors,
      item.name,
    )
  }
})

test('the Python engine rules pass the same fixture', (t) => {
  const python = findPython()
  if (!python) {
    t.skip('no python interpreter available')
    return
  }
  const result = spawnSync(python, ['-m', 'unittest', 'discover', '-s', 'test', '-p', 'test_glossary.py'], {
    cwd: root,
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, `${result.stdout || ''}${result.stderr || ''}`)
})
