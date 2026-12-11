/**
 * Unit tests for the term table (`glossary.js`).
 *
 * The table has two jobs: force the user's wording onto a finished translation
 * and tell the model about it up front. Both are pure string operations, so
 * they are tested without the plugin runtime.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_GLOSSARY_TERMS,
  applyGlossary,
  buildTranslationSystemPrompt,
  compileGlossary,
  glossaryPromptJson,
  matchGlossaryTerms,
  missingGlossaryTargets,
  parseGlossary,
} from '../glossary.js'

test('parseGlossary reads pairs, skips comments and reports the offending line', () => {
  const { terms, errors } = parseGlossary(
    ['# a comment', '', 'Hollow Knight=空洞骑士', '猫=猫咪', '   '].join('\n'),
  )
  assert.deepEqual(errors, [])
  assert.deepEqual(terms, [
    { source: 'Hollow Knight', target: '空洞骑士' },
    { source: '猫', target: '猫咪' },
  ])
})

test('parseGlossary points at the line that is broken', () => {
  const { terms, errors } = parseGlossary(['ok=好', 'no separator', '=缺原词', '缺译名='].join('\n'))
  assert.deepEqual(terms, [{ source: 'ok', target: '好' }])
  assert.equal(errors.length, 3)
  assert.deepEqual(
    errors.map((error) => [error.line, error.code]),
    [
      [2, 'missing-separator'],
      [3, 'missing-source'],
      [4, 'missing-target'],
    ],
  )
})

test('parseGlossary keeps the last line when a source repeats', () => {
  const { terms, errors } = parseGlossary('猫=猫咪\n猫=小猫')
  assert.deepEqual(errors, [])
  assert.deepEqual(terms, [{ source: '猫', target: '小猫' }])
})

test('parseGlossary refuses a table that is too large', () => {
  const lines = []
  for (let index = 0; index < MAX_GLOSSARY_TERMS + 5; index += 1) lines.push(`term${index}=译${index}`)
  const { terms, errors } = parseGlossary(lines.join('\n'))
  assert.equal(terms.length, MAX_GLOSSARY_TERMS)
  assert.equal(errors.length, 5)
  assert.equal(errors[0].code, 'too-many')
})

test('a longer term wins over the shorter one it contains', () => {
  const { terms } = parseGlossary('Hollow=霍洛\nHollow Knight=空洞骑士')
  assert.equal(applyGlossary('Hollow Knight 的世界', terms), '空洞骑士 的世界')
})

test('an ASCII term only matches on word boundaries', () => {
  const { terms } = parseGlossary('AI=人工智能')
  assert.equal(applyGlossary('AI is everywhere', terms), '人工智能 is everywhere')
  // `AIGC` is a different word and must stay untouched.
  assert.equal(applyGlossary('AIGC rules', terms), 'AIGC rules')
  assert.equal(applyGlossary('(AI)', terms), '(人工智能)')
})

test('a Chinese term matches as a plain substring', () => {
  const { terms } = parseGlossary('鬼=妖怪')
  assert.equal(applyGlossary('我是鬼怪', terms), '我是妖怪怪')
})

test('a target that contains its source is protected from a second pass', () => {
  const { terms } = parseGlossary('猫=猫咪')
  const once = applyGlossary('一只猫', terms)
  assert.equal(once, '一只猫咪')
  // Applying the table again must not grow the word any further.
  assert.equal(applyGlossary(once, terms), once)
})

test('two terms never chain into each other', () => {
  const { terms } = parseGlossary('A=B\nB=C')
  assert.equal(applyGlossary('A', terms), 'B')
  assert.equal(applyGlossary('B', terms), 'C')
})

test('an empty table leaves the text alone', () => {
  assert.equal(applyGlossary('没有术语', []), '没有术语')
  assert.equal(compileGlossary([]), null)
  assert.equal(applyGlossary('没有术语', null), '没有术语')
})

test('the prompt carries the table as JSON without escaping non-ASCII', () => {
  const { terms } = parseGlossary('猫=猫咪\nHollow Knight=空洞骑士')
  assert.equal(glossaryPromptJson(terms), '{"猫":"猫咪","Hollow Knight":"空洞骑士"}')
  const prompt = buildTranslationSystemPrompt('BASE', terms)
  assert.match(prompt, /^BASE\n/)
  assert.match(prompt, /术语对照表：\{"猫":"猫咪","Hollow Knight":"空洞骑士"\}/)
})

test('an empty table leaves the system prompt untouched', () => {
  assert.equal(buildTranslationSystemPrompt('BASE', []), 'BASE')
  assert.equal(buildTranslationSystemPrompt('BASE', undefined), 'BASE')
})

test('a compiled matcher can be applied directly', () => {
  const { terms } = parseGlossary('猫=猫咪')
  const compiled = compileGlossary(terms)
  assert.equal(applyGlossary('一只猫', compiled), '一只猫咪')
})

test('only the terms that occur in the line are matched', () => {
  const { terms } = parseGlossary('AI=人工智能\nHollow Knight=空洞骑士\n猫=猫咪')
  assert.deepEqual(matchGlossaryTerms('AI is everywhere', terms), [{ source: 'AI', target: '人工智能' }])
  // `AIGC` is a different word; a source line is matched whatever its case.
  assert.deepEqual(matchGlossaryTerms('AIGC rules', terms), [])
  assert.deepEqual(matchGlossaryTerms('hollow knight is hard, 猫 too', terms), [
    { source: 'Hollow Knight', target: '空洞骑士' },
    { source: '猫', target: '猫咪' },
  ])
  assert.deepEqual(matchGlossaryTerms('', terms), [])
  assert.deepEqual(matchGlossaryTerms('没有术语', null), [])
})

test('a term is missing only when neither its target nor its source is in the line', () => {
  const { terms } = parseGlossary('Hollow Knight=空洞骑士')
  assert.deepEqual(missingGlossaryTargets('空洞骑士的世界', terms), [])
  // Left in the source language: the table is forced onto the line afterwards.
  assert.deepEqual(missingGlossaryTargets('Hollow Knight 的世界', terms), [])
  assert.deepEqual(missingGlossaryTargets('空壳骑士', terms), [{ source: 'Hollow Knight', target: '空洞骑士' }])
  assert.deepEqual(missingGlossaryTargets('你好', terms), terms)
  // Only the term that is missing is reported.
  const { terms: more } = parseGlossary('Hollow Knight=空洞骑士\n猫=猫咪')
  assert.deepEqual(missingGlossaryTargets('空洞骑士和猫咪', more), [])
  assert.deepEqual(missingGlossaryTargets('空洞骑士和一只猫', more), [])
})
