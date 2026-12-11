/**
 * Tidying of one engine's answer into a subtitle line.
 *
 * The prompt asks for the translation and nothing else, and the anonymous
 * routes return the translation and nothing else, but a model answers in prose
 * now and then: it labels the line, wraps it in quotes, or writes an
 * explanation under it. Such an answer is not a subtitle, and showing it on
 * screen is worse than falling through to the next engine in the chain.
 */

/** Whole-line wrappers a model puts around a quoted sentence. */
const WRAPPERS = { '“': '”', '「': '」', '『': '』', '《': '》', '"': '"' }

/** Labels a model puts in front of the line instead of the line alone. */
const LABEL = /^(?:译文|翻译|字幕|translation)\s*[:：]\s*/i

/** Kana, including the prolonged sound mark: text that must have been translated. */
const KANA = /[\u3040-\u30ff]/

function stripWrappers(text) {
  let out = text
  // A label can sit inside the quotes, so both are peeled until neither is left.
  for (let pass = 0; pass < 3; pass += 1) {
    const first = out[0]
    const last = out[out.length - 1]
    if (out.length >= 2 && WRAPPERS[first] === last) {
      out = out.slice(1, -1).trim()
      continue
    }
    const unlabelled = out.replace(LABEL, '')
    if (unlabelled === out) return out
    out = unlabelled.trim()
  }
  return out
}

/**
 * One subtitle line, or '' when the answer is not one.
 *
 * An empty string is the chain's signal to ask the next engine, so a rejected
 * answer costs one more attempt rather than a wrong line on screen.
 *
 * @param {string} raw the engine's answer
 * @param {string} [source] the line that was sent, used to notice a line that came back untranslated
 * @returns {string}
 */
export function cleanTranslation(raw, source = '') {
  const text = stripWrappers(String(raw ?? '').trim()).trim()
  if (!text) return ''
  // Two lines are an explanation or a second sentence, never a subtitle.
  if (/[\r\n]/.test(text)) return ''
  // A Japanese line that comes back as it was sent was not translated at all.
  if (KANA.test(source) && text === String(source).trim()) return ''
  return text
}
