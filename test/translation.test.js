/**
 * Unit tests for the tidying of an engine's answer (`translation.js`).
 *
 * A rejected answer is the chain's signal to ask the next engine, so the rules
 * are tested without the plugin runtime.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanTranslation } from '../translation.js'

test('a label and the quotes around a line are peeled off', () => {
  assert.equal(cleanTranslation('你好'), '你好')
  assert.equal(cleanTranslation('  你好  '), '你好')
  assert.equal(cleanTranslation('译文：你好'), '你好')
  assert.equal(cleanTranslation('翻译: 你好'), '你好')
  assert.equal(cleanTranslation('Translation: hello'), 'hello')
  assert.equal(cleanTranslation('“你好”'), '你好')
  assert.equal(cleanTranslation('「你好」'), '你好')
  assert.equal(cleanTranslation('「译文：你好」'), '你好')
})

test('an answer that is not one line is not a subtitle', () => {
  assert.equal(cleanTranslation('你好\n（这是解释）'), '')
  assert.equal(cleanTranslation('你好\r\n你好'), '')
  assert.equal(cleanTranslation(''), '')
  assert.equal(cleanTranslation('   '), '')
  assert.equal(cleanTranslation(undefined), '')
})

test('a Japanese line that comes back unchanged was not translated', () => {
  assert.equal(cleanTranslation('こんにちは世界', 'こんにちは世界'), '')
  assert.equal(cleanTranslation('  こんにちは世界 ', 'こんにちは世界'), '')
  // A line that only quotes a word of the source is still an answer.
  assert.equal(cleanTranslation('「こんにちは」的意思', 'こんにちは'), '「こんにちは」的意思')
  // English is not judged: a loanword can legitimately stay as it is.
  assert.equal(cleanTranslation('OK', 'OK'), 'OK')
})
