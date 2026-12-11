/**
 * Glossary: the user's term table for the subtitle translation.
 *
 * The table does two jobs, and both of them belong to the Host because the Host
 * is the only place that ever sees the translated text (the Python engine only
 * renders what the Host sends it):
 *
 *   1. `applyGlossary` rewrites the finished translation, so a wrong machine
 *      wording can still be forced onto the user's own terms.
 *   2. `buildTranslationSystemPrompt` injects the same table into the model
 *      prompt, so the model picks the right wording in the first place.
 *      `matchGlossaryTerms` narrows that to the terms of the line at hand and
 *      `missingGlossaryTargets` checks the answer against them.
 *
 * Format: one `source=target` pair per line. A line whose first non-space
 * character is `#` is a comment, blank lines are ignored.
 */

/** Refuse absurd tables instead of building a giant regular expression. */
export const MAX_GLOSSARY_TERMS = 500

/** Characters that count as a word character for the ASCII boundary rule. */
const ASCII_WORD = '[A-Za-z0-9_]'

/** Compiled matchers are cached per term list, so a translation never re-compiles. */
const compiledCache = new WeakMap()

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * True for terms written in ASCII, i.e. the ones that have meaningful word
 * boundaries. Chinese and Japanese terms have no such boundary, so they are
 * matched as plain substrings.
 */
function isAsciiTerm(term) {
  return /^[\x20-\x7e]+$/.test(term)
}

/**
 * True when `term` occurs in `text`.
 *
 * ASCII terms are matched on word boundaries, exactly as `applyGlossary`
 * replaces them; every other term is a plain substring. A source line is
 * matched case-insensitively, because speech recognition does not preserve
 * case, while a translation is checked exactly as the table would be applied
 * to it.
 */
function containsTerm(text, term, ignoreCase = false) {
  const needle = String(term ?? '')
  if (!needle) return false
  if (!isAsciiTerm(needle)) return text.includes(needle)
  return new RegExp(`(?<!${ASCII_WORD})${escapeRegExp(needle)}(?!${ASCII_WORD})`, ignoreCase ? 'i' : '').test(text)
}

/**
 * Parse a glossary file.
 *
 * A malformed line never silently disappears: it is reported with its line
 * number so the panel can point at it. A repeated source wins with the last
 * line, which keeps editing the table top-to-bottom predictable.
 *
 * @param {string} raw
 * @returns {{terms: Array<{source: string, target: string}>, errors: Array<{line: number, code: string, message: string}>}}
 */
export function parseGlossary(raw) {
  const errors = []
  const resolved = new Map()
  const lines = String(raw ?? '').split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const separator = trimmed.indexOf('=')
    if (separator < 0) {
      errors.push({ line: index + 1, code: 'missing-separator', message: '缺少 “=”，应写成 原词=译名' })
      continue
    }
    const source = trimmed.slice(0, separator).trim()
    const target = trimmed.slice(separator + 1).trim()
    if (!source) {
      errors.push({ line: index + 1, code: 'missing-source', message: '缺少原词' })
      continue
    }
    if (!target) {
      errors.push({ line: index + 1, code: 'missing-target', message: '缺少译名' })
      continue
    }
    if (!resolved.has(source) && resolved.size >= MAX_GLOSSARY_TERMS) {
      errors.push({ line: index + 1, code: 'too-many', message: `术语太多（上限 ${MAX_GLOSSARY_TERMS} 条）` })
      continue
    }
    resolved.set(source, target)
  }
  const terms = []
  for (const [source, target] of resolved) terms.push({ source, target })
  return { terms, errors }
}

/**
 * Build the matcher used by `applyGlossary`.
 *
 * Longer terms come first, so `Hollow Knight` wins over `Hollow`. The whole
 * table is applied in a single pass: a replacement is never re-scanned, so two
 * terms cannot chain into each other.
 *
 * @param {Array<{source: string, target: string}>} terms
 * @returns {{pattern: RegExp, replacements: string[]}|null}
 */
export function compileGlossary(terms) {
  const list = Array.isArray(terms) ? terms : []
  if (Array.isArray(terms) && compiledCache.has(terms)) return compiledCache.get(terms)
  const entries = []
  for (const term of list) {
    const source = String(term?.source ?? '')
    const target = String(term?.target ?? '')
    if (!source || !target) continue
    entries.push({ pattern: source, replacement: target, identity: false })
    if (target.includes(source)) {
      // The target contains its own source (猫 -> 猫咪): protect an already
      // correct wording, otherwise it would grow into 猫咪咪.
      entries.push({ pattern: target, replacement: target, identity: true })
    }
  }
  if (!entries.length) {
    const empty = null
    if (Array.isArray(terms)) compiledCache.set(terms, empty)
    return empty
  }
  entries.sort((a, b) => {
    if (b.pattern.length !== a.pattern.length) return b.pattern.length - a.pattern.length
    // A protection entry wins a tie: it keeps an existing target untouched.
    if (a.identity !== b.identity) return a.identity ? -1 : 1
    return 0
  })
  const pattern = new RegExp(
    entries
      .map((entry) => {
        // Every alternative gets its own capture group, so the replacement
        // callback knows which term was hit.
        const body = `(${escapeRegExp(entry.pattern)})`
        if (entry.identity) return body
        return isAsciiTerm(entry.pattern) ? `(?<!${ASCII_WORD})${body}(?!${ASCII_WORD})` : body
      })
      .join('|'),
    'g',
  )
  const compiled = { pattern, replacements: entries.map((entry) => entry.replacement) }
  if (Array.isArray(terms)) compiledCache.set(terms, compiled)
  return compiled
}

/**
 * Force the term table onto a finished translation.
 *
 * ASCII terms only match on word boundaries, so `AI` does not touch `AIGC`.
 * Terms written in Chinese or Japanese are matched as plain substrings.
 *
 * @param {string} text
 * @param {Array<{source: string, target: string}>|{pattern: RegExp, replacements: string[]}} terms
 * @returns {string}
 */
export function applyGlossary(text, terms) {
  if (!text) return text
  const compiled = Array.isArray(terms) || !terms ? compileGlossary(terms) : terms
  if (!compiled) return text
  return String(text).replace(compiled.pattern, (...args) => {
    const groups = args.slice(1, args.length - 2)
    for (let index = 0; index < groups.length; index += 1) {
      if (groups[index] !== undefined) return compiled.replacements[index]
    }
    return args[0]
  })
}

/**
 * The term table as JSON, ready to be handed to the model.
 *
 * @param {Array<{source: string, target: string}>} terms
 * @returns {string}
 */
export function glossaryPromptJson(terms) {
  const table = {}
  for (const term of Array.isArray(terms) ? terms : []) {
    const source = String(term?.source ?? '')
    const target = String(term?.target ?? '')
    if (!source || !target) continue
    table[source] = target
  }
  return JSON.stringify(table)
}

/**
 * The system prompt for the model fallback, with the term table appended.
 *
 * @param {string} basePrompt
 * @param {Array<{source: string, target: string}>} terms
 * @returns {string}
 */
export function buildTranslationSystemPrompt(basePrompt, terms) {
  const list = Array.isArray(terms) ? terms : []
  if (!list.length) return basePrompt
  return `${basePrompt}\n术语对照表：${glossaryPromptJson(list)}`
}

/**
 * The terms that occur in one line of source text.
 *
 * Only these go into the prompt for that line. A table of hundreds of entries
 * drowns the instruction, and a model that has to pick from a long list picks
 * wrong more often than one handed the two or three terms in front of it.
 *
 * @param {string} text
 * @param {Array<{source: string, target: string}>} terms
 * @returns {Array<{source: string, target: string}>}
 */
export function matchGlossaryTerms(text, terms) {
  const line = String(text ?? '')
  if (!line) return []
  const list = Array.isArray(terms) ? terms : []
  return list.filter((term) => containsTerm(line, term?.source, true))
}

/**
 * The given terms whose translation a finished line does not use.
 *
 * A term the model left in its source language does not count: the table is
 * forced onto the line afterwards, so it reads correctly on screen. What does
 * count is a different wording, which nothing would correct.
 *
 * @param {string} translation
 * @param {Array<{source: string, target: string}>} terms
 * @returns {Array<{source: string, target: string}>}
 */
export function missingGlossaryTargets(translation, terms) {
  const line = String(translation ?? '')
  const list = Array.isArray(terms) ? terms : []
  return list.filter((term) => {
    const source = String(term?.source ?? '')
    const target = String(term?.target ?? '')
    if (!source || !target) return false
    return !containsTerm(line, target) && !containsTerm(line, source)
  })
}
