/**
 * Host half of the live subtitle plugin.
 *
 * It owns the system-audio capture/recognition process, translates draft and final
 * lines through the Harness translator (with the pinned or session model as a
 * fallback), and exposes a small same-origin HTTP/SSE surface for the Web panel.
 * The Python engine runs faster-whisper locally: tiny windows produce live drafts,
 * while a pause produces a final line from the more accurate base model.
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, appendFileSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import { createInterface } from 'node:readline'
import { applyGlossary, buildTranslationSystemPrompt, glossaryPromptJson, matchGlossaryTerms, missingGlossaryTargets, parseGlossary } from './glossary.js'
import { cleanTranslation } from './translation.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ENGINE = path.join(HERE, 'engine', 'engine.py')
const ENGINE_DIR = path.join(HERE, 'engine')
const MAC_HELPER_DIR = path.join(ENGINE_DIR, '.build')
// The two Swift helpers that give macOS a system-audio tap and a native
// click-through subtitle window.
const MAC_HELPERS = [
  { key: 'tap', name: 'mac-tap' },
  { key: 'overlay', name: 'mac-overlay' },
]
const ROUTE = '/api/realtime-subtitles'
const TARGET_LANGUAGE = 'zh-CN'
// The spoken language is always chosen by hand (panel selector or plugin
// config). Auto-detection is deliberately not offered: Whisper would have to
// guess on every ~360 ms draft window, which costs latency and flips between
// Japanese and English on short clips.
const SOURCE_LANGUAGES = ['ja', 'en']
// Where a subtitle line can come from. `bing` and `google` are the Harness
// translator's anonymous routes; `llm` is the model the panel pinned, or the
// session's default when none is pinned, and the only engine whose prompt
// carries the term table.
const TRANSLATION_ENGINES = ['bing', 'google', 'llm']
// A preset is an ordered chain: engines are tried in turn until one returns
// text. `auto` splits the work: drafts go to the fast route so the preview keeps
// up with speech, finals go to the model first, because the final is the line
// that stays on screen and a literal machine translation reads badly. A preset
// without a `draftChain` uses its chain for both.
const TRANSLATION_PRESETS = {
  auto: { chain: ['llm', 'bing', 'google'], draftChain: ['bing'] },
  bing: { chain: ['bing'] },
  google: { chain: ['google'] },
  llm: { chain: ['llm'] },
  'llm-bing': { chain: ['llm', 'bing'] },
  'bing-llm': { chain: ['bing', 'llm'] },
}
const DEFAULT_TRANSLATION_ENGINE = 'auto'
const MAX_SEGMENTS = 80
// The line being translated plus the three before it, which is what the model
// reads as context.
const RECENT_FINALS = 4
const MAX_GLOSSARY_BYTES = 64 * 1024
// The instruction the model translates by can be rewritten in the panel. It is
// a few lines of prose, not a document, so a small cap is enough.
const MAX_INSTRUCTION_BYTES = 16 * 1024
// A provider or model id travels through the settings file and the panel, so it
// must be a short plain string: no control characters that could break a line.
const MAX_LLM_ID_LENGTH = 200
const MAX_ENDPOINT_URL_LENGTH = 300
const MAX_ENDPOINT_KEY_LENGTH = 500
const hasControlCharacter = (value) => /[\u0000-\u001f\u007f]/.test(value)
const isLlmId = (value) =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_LLM_ID_LENGTH && !hasControlCharacter(value)

/**
 * The base URL of an OpenAI-compatible endpoint, or null when it cannot be used.
 *
 * People paste the full request URL as often as the base URL, so a trailing
 * `/chat/completions` is accepted and trimmed. Credentials, a query and a
 * fragment are refused: none of them belongs in a base URL, and all of them
 * would end up in a log line.
 */
export function normalizeEndpointUrl(value) {
  if (typeof value !== 'string') return null
  const text = value.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
  if (!text || text.length > MAX_ENDPOINT_URL_LENGTH || hasControlCharacter(text)) return null
  let url
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (!url.hostname || url.username || url.password || url.search || url.hash) return null
  return text
}

/**
 * A stored custom endpoint, or null when it cannot be used.
 *
 * A missing key is fine (a local server needs none). A key that could break a
 * header is dropped rather than failing the whole endpoint, so the address and
 * the model still work.
 */
function parseEndpoint(raw) {
  if (!raw || typeof raw !== 'object') return null
  const baseUrl = normalizeEndpointUrl(raw.baseUrl)
  const model = isLlmId(raw.model) ? raw.model : null
  if (!baseUrl || !model) return null
  const key = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : ''
  return { baseUrl, model, apiKey: key.length <= MAX_ENDPOINT_KEY_LENGTH && !hasControlCharacter(key) ? key : '' }
}
const PYTHON_MISSING =
  '未找到可用的 Python（需要 Python 3.10+）。请安装 Python，或在插件配置中设置 pythonPath，或设置环境变量 DSH_REALTIME_PYTHON。'
const PYTHON_PROBE =
  'import soundcard, numpy, faster_whisper, ctranslate2; assert ctranslate2.__version__.startswith("4.5"); print("ok")'
const PIP_PACKAGES = ['soundcard', 'faster-whisper==1.2.1', 'ctranslate2==4.5.0']
// WebRTC VAD only sharpens the segmentation; the engine falls back to energy
// detection, so a missing wheel must never fail the whole setup.
const OPTIONAL_PACKAGES = ['webrtcvad-wheels']
// PyPI answers very slowly from mainland China and a missing proxy makes pip
// stall, so a failed install is retried through a mirror.
const PIP_MIRROR = 'https://pypi.tuna.tsinghua.edu.cn/simple'
const NETWORK_FAILURE = /timed out|timeout|connection|network|temporary failure|ssl|proxy|resolve|read error/i
// The model is the only engine that can be told how to write, so its prompt
// carries the house style: the lines are read in project meetings and at
// software talks, where a product name left in English and a number kept as it
// was said matter more than a literary rendering.
const TRANSLATION_SYSTEM_PROMPT = [
  '你是专业的技术会议译者，把日语或英语的项目会议和软件技术分享翻译成简体中文，译文会直接显示在屏幕上。听众是参加项目会议的工程师，他们靠这行字跟上讨论。',
  '',
  '翻译要求：',
  '- 准确优先：技术内容不能想当然，条件、因果、否定和限定词都要译出来；拿不准的地方按字面译，不要补充原文没有的信息。',
  '- 按中文母语者说话的习惯来写，不逐词直译，不照搬原文语序。',
  '- 原文是语音识别的结果，可能有同音错字、重复和半句话：去掉无意义的语气词和重复，把碎句补成通顺的完整句；技术词识别错了时，按上下文还原成最可能的原词。',
  '- 区分陈述、提问、提议、请求和决定，保留说话人的确定程度：「我觉得」「可能」「大概」不能译成断言。',
  '- 产品名、API、库名、框架名、命令、代码标识符、文件名、路径和网址保留原文，不翻译；通用技术概念用通行中文（如 数据库、接口、部署、并发）。',
  '- AI 领域的术语优先保留英文原词，尤其是 agent 一类的词（agent、sub-agent、multi-agent、agentic、tool call、token、embedding）：这类词硬译成中文常常失真，圈子里也直接说英文；拿不准的术语宁可保留原词，也不要硬凑一个中文译法。',
  '- 术语对照表里的词必须按表译出。',
  '- 人名保留原文，职务（部長、課長、PM、リーダー）译成中文；「さん」这类泛称按中文习惯省略。',
  '- 数字、版本号、日期、单位、金额和百分比原样保留，不换算、不省略。',
  '- 译文简短，一行尽量不超过 30 个字；宁可多几个字，也不要丢掉技术细节。',
  '- 只输出译文，不加引号、书名号、解释或说话人标记；用中文全角标点。',
].join('\n')

export const name = 'realtime-subtitles'
export const inject = ['webServer']

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** An error whose HTTP status code is honoured by the route dispatcher. */
class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

/**
 * Reject a stream that did not end with a normal `stop`.
 *
 * `dsh-llm` reports the finish reason under `chunk.reason` (`{ kind, failure }`),
 * never as a top-level `chunk.kind`. Without this guard a truncated (`max-tokens`)
 * or failed (`error`) stream is accepted as a finished translation and cached.
 */
export function assertStreamFinished(chunk) {
  if (chunk?.type !== 'finish') return
  const reason = chunk.reason ?? {}
  if (reason.kind === 'stop') return
  throw new Error(reason.failure?.message || `翻译模型结束：${reason.kind ?? 'unknown'}`)
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, number))
}

/** Resolve a bare command name against PATH; anything with a separator is checked directly. */
export function resolveExecutable(candidate) {
  if (!candidate) return null
  if (candidate.includes('/') || candidate.includes('\\')) {
    try {
      return existsSync(candidate) ? candidate : null
    } catch {
      return null
    }
  }
  const names = process.platform === 'win32' ? [`${candidate}.exe`, `${candidate}.cmd`, candidate] : [candidate]
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue
    for (const name of names) {
      const full = path.join(dir, name)
      try {
        if (existsSync(full)) return full
      } catch {
        // ignore
      }
    }
  }
  return null
}

/**
 * Turn a failed `pip install` into something the user can act on.
 *
 * pip's own output is long, English and ends with generic hints, so a raw tail
 * hides the real cause. An externally managed interpreter (PEP 668 — the default
 * for Homebrew and Debian Python) needs different advice than an ordinary failure.
 */
export function describePipFailure(output, python = '') {
  const text = String(output || '').trim()
  if (/externally[- ]managed|PEP 668|--break-system-packages/i.test(text)) {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const venv = path.join(home, 'realtime-subtitles', 'venv')
    const venvPython =
      process.platform === 'win32' ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python')
    return [
      `无法安装语音识别组件：${python || '当前 Python'} 受 PEP 668 保护，禁止直接 pip install。`,
      '插件会自动创建独立虚拟环境；若自动创建失败，请手动执行：',
      `  ${python || 'python3'} -m venv "${venv}"`,
      `  "${venvPython}" -m pip install soundcard faster-whisper==1.2.1 ctranslate2==4.5.0`,
      `然后把 ${venvPython} 填入插件配置的 pythonPath（或设置环境变量 DSH_REALTIME_PYTHON）。`,
    ].join('\n')
  }
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const errorLine = lines.filter((line) => /^ERROR:/i.test(line)).pop()
  const detail = (errorLine || lines[lines.length - 1] || '未知错误').slice(0, 400)
  return `无法安装语音识别组件：${detail}`
}

/**
 * The directory that holds the plugin's own data: the glossary, the Whisper
 * models and the private Python environment.
 */
export function pluginDataDir(home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')) {
  return path.join(home, 'realtime-subtitles')
}

/** The interpreter inside the plugin's private virtual environment. */
export function venvPythonPath(venv = path.join(pluginDataDir(), 'venv')) {
  return process.platform === 'win32' ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python')
}

/**
 * The directory the Swift helpers are compiled into.
 *
 * The plugin directory is the first choice because a development install keeps
 * the build next to the sources.  A release install may live in a read-only
 * store, so the plugin's own data directory is the fallback.
 */
export function macHelperDir() {
  const candidates = [MAC_HELPER_DIR, path.join(pluginDataDir(), 'build')]
  for (const dir of candidates) {
    try {
      mkdirSync(dir, { recursive: true })
      const probe = path.join(dir, '.write-probe')
      writeFileSync(probe, '')
      unlinkSync(probe)
      return dir
    } catch {
      // try the next candidate
    }
  }
  return ''
}

/**
 * Build (or reuse) the Swift helpers that macOS needs.
 *
 * `soundcard` exposes loopback devices on Windows and Linux only; on macOS the
 * system output can only be reached through a CoreAudio process tap.  The Tk
 * overlay also cannot be click-through on macOS.  Both helpers are plain Swift
 * files shipped with the plugin, so they are compiled on demand and reused
 * afterwards.
 *
 * Returns a map of helper key to absolute binary path; a helper that cannot be
 * built is simply missing from the result.
 */
export async function ensureMacHelpers(log = () => {}) {
  if (process.platform !== 'darwin') return {}
  const result = {}
  const buildDir = macHelperDir()
  if (!buildDir) {
    log('mac helper directory is not writable')
    return {}
  }
  const moduleCache = path.join(buildDir, 'modulecache')
  for (const helper of MAC_HELPERS) {
    const source = path.join(ENGINE_DIR, `${helper.name}.swift`)
    const binary = path.join(buildDir, helper.name)
    if (!existsSync(source)) continue
    try {
      const stale = !existsSync(binary) || statSync(source).mtimeMs > statSync(binary).mtimeMs
      if (stale) {
        mkdirSync(moduleCache, { recursive: true })
        await new Promise((resolve, reject) => {
          const compiler = spawn(
            'xcrun',
            ['swiftc', '-O', '-module-cache-path', moduleCache, '-o', binary, source],
            { stdio: ['ignore', 'ignore', 'pipe'] },
          )
          let stderr = ''
          compiler.stderr?.on('data', (chunk) => {
            stderr += chunk.toString()
          })
          compiler.on('error', reject)
          compiler.on('close', (code) => {
            if (code === 0) {
              resolve()
              return
            }
            const tail = stderr
              .trim()
              .split('\n')
              .filter((line) => line.trim() && !line.includes('warning:'))
              .slice(-3)
              .join(' / ')
            reject(new Error(tail || `swiftc exited with ${code}`))
          })
        })
        log(`built mac helper ${helper.name}`)
      }
      result[helper.key] = binary
    } catch (error) {
      log(`${helper.name} build failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return result
}

/**
 * PEP 668 turns `pip install` on a system interpreter into a hard error.
 *
 * Homebrew and Debian both mark their Python as "externally managed", so the
 * only place the recognition stack can live is a virtual environment.
 */
export function isExternallyManaged(output) {
  return /externally[- ]managed|PEP 668|--break-system-packages/i.test(String(output || ''))
}

/**
 * Does this CPython version have a ctranslate2 4.5.0 wheel?
 *
 * The pinned release ships wheels for CPython 3.8 – 3.12 only, so a 3.13+
 * interpreter would have to build CTranslate2 from source and fail.
 */
export function hasCtranslateWheels(version) {
  const match = /(\d+)\.(\d+)/.exec(String(version || ''))
  if (!match) return false
  if (Number(match[1]) !== 3) return false
  const minor = Number(match[2])
  return minor >= 8 && minor <= 12
}

/**
 * The interpreters to try, most specific first.
 *
 * An explicit `pythonPath` and `DSH_REALTIME_PYTHON` always win. The private
 * virtual environment comes next, so a machine that already has one never
 * falls back to the protected system Python.
 */
export function pythonCandidates({
  pythonPath = '',
  env = process.env,
  home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh'),
  platform = process.platform,
} = {}) {
  const candidates = []
  if (pythonPath) candidates.push(pythonPath)
  if (env.DSH_REALTIME_PYTHON) candidates.push(env.DSH_REALTIME_PYTHON)
  candidates.push(venvPythonPath(path.join(home, 'realtime-subtitles', 'venv')))
  if (platform === 'win32') {
    candidates.push(
      path.join(env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python311', 'python.exe'),
      path.join(env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python312', 'python.exe'),
      'D:\\Environment\\anaconda\\python.exe',
      'C:\\ProgramData\\anaconda3\\python.exe',
      'C:\\Python311\\python.exe',
      'C:\\Python312\\python.exe',
    )
  } else {
    candidates.push('/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3')
  }
  // On Windows `python` is the real interpreter and `python3` is often the
  // Microsoft Store stub; on POSIX it is the other way round.
  candidates.push(...(platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']))
  return candidates
}

/** The last interesting line of a failed command. */
function tailOf(output, limit = 400) {
  const lines = String(output || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  return (lines[lines.length - 1] || '未知错误').slice(0, limit)
}

function cleanTranscript(raw, language) {
  let text = typeof raw === 'string' ? raw : raw?.text ?? ''
  text = String(text)
    .replace(/<\|[^|]*\|>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (language === 'ja') {
    // SenseVoice emits token-separated Japanese. Join kana/kanji runs while
    // keeping spaces around Latin words and numbers.
    text = text
      .replace(/(?<=[\u3040-\u30ff\u3400-\u9fff])\s+(?=[\u3040-\u30ff\u3400-\u9fff])/g, '')
      .replace(/\s+([、。，．！？）」』】])/g, '$1')
      .replace(/([「『【（])\s+/g, '$1')
  }
  return text.trim()
}

/** Map any configured value onto a supported source language (default: English). */
function normalizeSourceLanguage(value) {
  return SOURCE_LANGUAGES.includes(value) ? value : 'en'
}

/**
 * Map a configured engine onto a chain of engines, or `null` when it names
 * nothing supported. A preset id (`auto`, `llm-bing`, …) selects a ready-made
 * chain; an array of engine ids is a custom chain, reported as `custom`.
 */
function resolveTranslationChain(value) {
  if (typeof value === 'string' && Object.hasOwn(TRANSLATION_PRESETS, value)) {
    const preset = TRANSLATION_PRESETS[value]
    return { id: value, chain: preset.chain.slice(), draftChain: (preset.draftChain ?? preset.chain).slice() }
  }
  if (Array.isArray(value) && value.length > 0 && value.every((engine) => TRANSLATION_ENGINES.includes(engine))) {
    return { id: 'custom', chain: value.slice(), draftChain: value.slice() }
  }
  return null
}

function timestamp() {
  return Date.now()
}

export function apply(ctx, config = {}) {
  const logDir = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'DSHRealtimeSubtitles')
  let logFile = null
  try {
    mkdirSync(logDir, { recursive: true })
    logFile = path.join(logDir, 'plugin.log')
  } catch {
    logFile = null
  }

  const log = (message) => {
    const line = `[${new Date().toISOString()}] ${message}`
    try {
      console.log(`[realtime-subtitles] ${message}`)
    } catch {
      // ignore
    }
    if (logFile) {
      try {
        appendFileSync(logFile, `${line}\n`)
      } catch {
        // ignore
      }
    }
  }

  const clients = new Set()
  let stateTimer = null
  let child = null
  let childGeneration = 0
  let lifetime = new AbortController()
  let starting = false
  let stopping = false
  let pythonPath = ''
  let depsChecked = false
  let finalTranslationSlots = 0
  let partialTranslationSlots = 0
  const translationCache = new Map()
  const partialJobs = new Map()
  // The last few finalized lines: the model reads them to keep names, forms of
  // address and the thread of a conversation consistent from line to line.
  const recentFinals = []
  let missingTranslatorLogged = false

  // The term table lives next to the other plugin data so it survives a
  // reinstall; `glossaryPath` in the plugin config overrides the location.
  const dataDir = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'realtime-subtitles')
  const glossaryPath = config.glossaryPath || path.join(dataDir, 'glossary.txt')
  let glossary = { text: '', terms: [], errors: [] }

  // Recording is off unless the plugin config says `recordAudio: true`: a
  // meeting is only ever recorded when the user asked for it.
  const recordAudio = config.recordAudio === true
  const recordingsDir = path.join(dataDir, 'recordings')

  /** A recording path that sorts by time; the engine refuses to overwrite one. */
  function recordingPath() {
    const now = new Date()
    const pad = (value) => String(value).padStart(2, '0')
    const stamp =
      `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
      `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
    return path.join(recordingsDir, `${stamp}.wav`)
  }

  // The translation model can be pinned apart from the session default, and it
  // can also be a custom OpenAI-compatible endpoint that has nothing to do with
  // the Harness. The panel's choice lives next to the term table, so it survives
  // a restart without restarting the plugin and without touching the profile.
  const llmSettingsPath = path.join(dataDir, 'llm.json')

  // The instruction the model translates by can be rewritten by the user. It
  // lives next to the term table, and a copy of the built-in text is never
  // stored: the built-in one changes with the plugin, and a stored copy would
  // silently keep the old wording.
  const instructionPath = path.join(dataDir, 'instruction.txt')

  /** The stored instruction, or '' when the built-in one is in use. */
  function readInstruction() {
    let text = ''
    try {
      text = readFileSync(instructionPath, 'utf8')
    } catch {
      return ''
    }
    const trimmed = text.trim()
    if (!trimmed) return ''
    if (Buffer.byteLength(trimmed, 'utf8') > MAX_INSTRUCTION_BYTES) {
      log(`ignored translation instruction in ${instructionPath}: larger than ${MAX_INSTRUCTION_BYTES} bytes`)
      return ''
    }
    return trimmed === TRANSLATION_SYSTEM_PROMPT.trim() ? '' : trimmed
  }

  /** Store the instruction and return the one now in use. */
  function writeInstruction(value) {
    const trimmed = String(value ?? '').trim()
    if (!trimmed || trimmed === TRANSLATION_SYSTEM_PROMPT.trim()) {
      if (existsSync(instructionPath)) unlinkSync(instructionPath)
      return ''
    }
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(instructionPath, `${trimmed}\n`, 'utf8')
    return trimmed
  }

  let instruction = readInstruction()
  const translationInstruction = () => instruction || TRANSLATION_SYSTEM_PROMPT
  const instructionPayload = () => ({ text: translationInstruction(), custom: Boolean(instruction) })

  /** The stored choices, or null when the file is absent or unreadable. */
  function readLlmSettings() {
    let text = ''
    try {
      text = readFileSync(llmSettingsPath, 'utf8')
    } catch {
      return null
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      log(`ignored llm settings in ${llmSettingsPath}: not valid JSON`)
      return null
    }
    if (!parsed || typeof parsed !== 'object') {
      log(`ignored llm settings in ${llmSettingsPath}: expected a JSON object`)
      return null
    }
    const pin = isLlmId(parsed.provider) && isLlmId(parsed.model) ? { provider: parsed.provider, model: parsed.model } : null
    const endpoint = parseEndpoint(parsed.endpoint)
    // A custom endpoint is only in use when it is complete; a Harness pin that
    // was stored beside it stays available for switching back.
    const source = parsed.source === 'custom' && endpoint ? 'custom' : 'harness'
    if (parsed.source === 'custom' && !endpoint) {
      log(`ignored custom endpoint in ${llmSettingsPath}: it needs a valid baseUrl and model`)
    } else if (!pin && !endpoint) {
      log(`ignored llm settings in ${llmSettingsPath}: expected {"provider":"…","model":"…"} or {"source":"custom","endpoint":{"baseUrl":"…","model":"…"}}`)
    }
    return { source, pin, endpoint }
  }

  /**
   * Store the choices, or remove the file when there is nothing to remember.
   *
   * The file can hold a key, so it is created for the owner's eyes only. It is
   * written beside the old one and renamed over it: a half-written file would
   * be read as "no choice" on the next start.
   */
  function writeLlmSettings({ source, pin, endpoint }) {
    const stored = {}
    if (source === 'custom') stored.source = 'custom'
    if (pin) Object.assign(stored, { provider: pin.provider, model: pin.model })
    if (endpoint) stored.endpoint = { baseUrl: endpoint.baseUrl, model: endpoint.model, apiKey: endpoint.apiKey }
    if (Object.keys(stored).length === 0) {
      if (existsSync(llmSettingsPath)) unlinkSync(llmSettingsPath)
      return
    }
    mkdirSync(dataDir, { recursive: true })
    const temporary = `${llmSettingsPath}.tmp`
    writeFileSync(temporary, `${JSON.stringify(stored, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(temporary, llmSettingsPath)
  }

  const initialLlm = readLlmSettings()
  // The key lives here and nowhere else: never in `state`, an SSE frame, a log
  // line or an HTTP response.
  let endpoint = initialLlm?.endpoint ?? null
  /** The redacted shape of an endpoint, which is all the panel ever sees. */
  const publicEndpoint = (value) => (value ? { baseUrl: value.baseUrl, model: value.model, hasKey: Boolean(value.apiKey) } : null)

  // A stale config (for example the removed `auto`) must not fail the plugin,
  // but it must not pass silently either.
  if (config.sourceLanguage !== undefined && !SOURCE_LANGUAGES.includes(config.sourceLanguage)) {
    log(`unsupported sourceLanguage ${JSON.stringify(config.sourceLanguage)}; using en`)
  }
  const configuredEngine = resolveTranslationChain(config.translationEngine)
  if (config.translationEngine !== undefined && !configuredEngine) {
    log(`unsupported translationEngine ${JSON.stringify(config.translationEngine)}; using ${DEFAULT_TRANSLATION_ENGINE}`)
  }
  const initialEngine = configuredEngine ?? resolveTranslationChain(DEFAULT_TRANSLATION_ENGINE)

  const state = {
    running: false,
    phase: 'idle',
    message: '',
    error: null,
    sourceLanguage: normalizeSourceLanguage(config.sourceLanguage),
    targetLanguage: TARGET_LANGUAGE,
    translationEngine: initialEngine.id,
    translationChain: initialEngine.chain,
    draftTranslationChain: initialEngine.draftChain,
    // `custom` sends every line to the user's own endpoint; `harness` uses the
    // pinned model or, with empty strings, follows the session default.
    llmSource: initialLlm?.source ?? 'harness',
    llmProvider: initialLlm?.pin?.provider ?? '',
    llmModel: initialLlm?.pin?.model ?? '',
    llmEndpoint: publicEndpoint(endpoint),
    overlayVisible: config.overlay !== false,
    fontSize: clampNumber(config.fontSize, 18, 52, 30),
    position: config.position === 'top' ? 'top' : 'bottom',
    opacity: 0.9,
    model: 'Whisper tiny drafts + base finals',
    asrDevice: 'cpu',
    preparation: null,
    level: 0,
    speaking: false,
    pending: null,
    segments: [],
    lastFinalSegment: -1,
    device: '',
    vad: '',
    // Filled in from the engine's `recorder` events while a session is recorded.
    recording: null,
    recordingError: null,
    startedAt: null,
    python: '',
    updatedAt: timestamp(),
  }

  function snapshot() {
    return {
      ...state,
      translationChain: state.translationChain.slice(),
      draftTranslationChain: state.draftTranslationChain.slice(),
      segments: state.segments.slice(),
      llmEndpoint: publicEndpoint(endpoint),
      preparation: state.preparation ? { ...state.preparation } : null,
      pending: state.pending ? { ...state.pending } : null,
      recording: state.recording ? { ...state.recording } : null,
    }
  }

  function broadcast(type, payload) {
    const frame = `data: ${JSON.stringify({ type, ...payload })}\n\n`
    for (const response of clients) {
      try {
        response.write(frame)
      } catch {
        clients.delete(response)
      }
    }
  }

  function scheduleState() {
    state.updatedAt = timestamp()
    if (stateTimer) return
    stateTimer = setTimeout(() => {
      stateTimer = null
      broadcast('state', { state: snapshot() })
    }, 70)
  }

  function setPhase(phase, message = '') {
    state.phase = phase
    state.message = message
    if (phase !== 'error') state.error = null
    scheduleState()
  }

  function setError(error, message = '') {
    const text = error instanceof Error ? error.message : String(error ?? '')
    state.phase = 'error'
    state.error = text || message || '未知错误'
    state.message = message
    // The engine is gone: never leave the meter frozen at the last level.
    state.speaking = false
    state.level = 0
    log(`error: ${state.error}`)
    scheduleState()
  }

  // ------------------------------------------------------------------ glossary
  /**
   * Read the term table from disk.
   *
   * A missing file is an empty table, not an error: the plugin must start on a
   * fresh machine. A malformed line is kept as an error so the panel can show
   * it, but the valid lines still work.
   */
  function loadGlossary() {
    let text = ''
    try {
      text = readFileSync(glossaryPath, 'utf8')
    } catch {
      text = ''
    }
    const parsed = parseGlossary(text)
    glossary = { text, terms: parsed.terms, errors: parsed.errors }
    if (parsed.terms.length) log(`glossary loaded: ${parsed.terms.length} terms`)
    if (parsed.errors.length) log(`glossary ignored ${parsed.errors.length} invalid lines`)
    return glossary
  }

  function glossaryPayload() {
    return { text: glossary.text, terms: glossary.terms, errors: glossary.errors }
  }

  loadGlossary()

  // ------------------------------------------------------------------ HTTP/SSE
  function json(response, status, value) {
    const body = JSON.stringify(value)
    response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    response.end(body)
  }

  function readJson(request) {
    return new Promise((resolve, reject) => {
      let size = 0
      const chunks = []
      request.on('data', (chunk) => {
        size += chunk.length
        if (size > 1024 * 1024) {
          reject(new HttpError(413, '请求体过大'))
          request.destroy()
          return
        }
        chunks.push(chunk)
      })
      request.on('end', () => {
        if (chunks.length === 0) return resolve({})
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch {
          reject(new HttpError(400, '请求格式无效'))
        }
      })
      request.on('error', reject)
    })
  }

  async function handle(request, response) {
    const url = new URL(request.url || '/', 'http://127.0.0.1')
    const sub = url.pathname.slice(ROUTE.length) || '/'
    if (request.method === 'GET' && sub === '/state') {
      return json(response, 200, snapshot())
    }
    if (request.method === 'GET' && sub === '/events') {
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      response.write('retry: 1500\n\n')
      response.write(`data: ${JSON.stringify({ type: 'state', state: snapshot() })}\n\n`)
      clients.add(response)
      request.on('close', () => clients.delete(response))
      return
    }
    if (request.method === 'POST' && sub === '/start') {
      const body = await readJson(request)
      const language = body.sourceLanguage ?? body.language
      if (!SOURCE_LANGUAGES.includes(language)) throw new HttpError(400, '不支持的源语言')
      // The engine is launched with one language, so switching means a restart:
      // accepting it mid-run would translate with the new language while still
      // recognising with the old one.
      if ((state.running || starting) && language !== state.sourceLanguage) {
        throw new HttpError(409, '识别进行中，请先停止再切换源语言')
      }
      state.sourceLanguage = language
      // Keep the panel's current choice unless the caller states one explicitly.
      if (typeof body.overlayVisible === 'boolean') state.overlayVisible = body.overlayVisible
      if (body.fontSize !== undefined) state.fontSize = clampNumber(body.fontSize, 18, 52, 30)
      if (body.position === 'top' || body.position === 'bottom') state.position = body.position
      if (state.running || starting) return json(response, 200, snapshot())
      start().catch((error) => {
        log(`background start failed: ${error instanceof Error ? error.message : String(error)}`)
        setError(error, '启动失败')
      })
      return json(response, 200, snapshot())
    }
    if (request.method === 'POST' && sub === '/translation-engine') {
      const body = await readJson(request)
      const engine = resolveTranslationChain(body.engine)
      // The panel only offers presets; a custom chain stays a config-only choice.
      if (typeof body.engine !== 'string' || !engine) throw new HttpError(400, '不支持的翻译引擎')
      // Switching mid-run is fine: every line reads the current chain.
      state.translationEngine = engine.id
      state.translationChain = engine.chain
      state.draftTranslationChain = engine.draftChain
      scheduleState()
      const drafts = engine.draftChain.join(' > ')
      const split = drafts === engine.chain.join(' > ') ? '' : `; drafts ${drafts}`
      log(`translation engine set to ${engine.id} (${engine.chain.join(' > ')}${split})`)
      return json(response, 200, snapshot())
    }
    if (request.method === 'GET' && sub === '/llm-options') {
      return json(response, 200, await listLlmOptions())
    }
    if (request.method === 'POST' && sub === '/llm-config') {
      const body = await readJson(request)
      const current = currentLlmSettings()
      // The panel offers the two sources, "follow the session default" and the
      // catalog models.
      if (body.source === 'custom') {
        if (!current.endpoint) throw new HttpError(400, '还没有保存自定义端点')
        applyLlmSettings({ ...current, source: 'custom' })
        log(`translation model uses the custom endpoint ${current.endpoint.baseUrl} (${current.endpoint.model})`)
        return json(response, 200, snapshot())
      }
      let pin = current.pin
      if (body.follow === true) {
        pin = null
      } else if (body.source !== 'harness') {
        const llm = ctx.get('llm')
        if (!llm || typeof llm.listProviders !== 'function') throw new HttpError(503, '模型服务不可用')
        if (!isLlmId(body.provider) || !isLlmId(body.model)) throw new HttpError(400, '请选择模型')
        let providers = []
        try {
          providers = llm.listProviders() ?? []
        } catch {
          providers = []
        }
        if (!providers.some((provider) => provider.id === body.provider)) throw new HttpError(400, '不支持的模型提供方')
        // A model outside the catalog fails at call time, so it is refused here.
        const models = await llm.listModels(body.provider)
        if (!(models ?? []).some((model) => model.id === body.model)) throw new HttpError(400, '不支持的模型')
        pin = { provider: body.provider, model: body.model }
      }
      // The custom endpoint stays stored while a Harness model is in use, so
      // switching back does not mean typing the key again.
      applyLlmSettings({ source: 'harness', pin, endpoint: current.endpoint })
      // Switching mid-run is fine: every line reads the current selection.
      log(pin ? `translation model set to ${pin.provider}/${pin.model}` : 'translation model follows the session default')
      return json(response, 200, snapshot())
    }
    if (request.method === 'POST' && sub === '/llm-endpoint') {
      const body = await readJson(request)
      const baseUrl = normalizeEndpointUrl(body.baseUrl)
      if (!baseUrl) throw new HttpError(400, '基础地址无效，应为 http(s)://主机/路径')
      const model = typeof body.model === 'string' ? body.model.trim() : ''
      if (!isLlmId(model)) throw new HttpError(400, '请填写模型名')
      const current = currentLlmSettings()
      // A blank key keeps the stored one, but only for the address it was typed
      // for: a key must never be sent to a host the user did not choose.
      let apiKey = current.endpoint?.baseUrl === baseUrl ? current.endpoint.apiKey : ''
      if (body.clearKey === true) {
        apiKey = ''
      } else if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
        apiKey = body.apiKey.trim()
        if (apiKey.length > MAX_ENDPOINT_KEY_LENGTH || hasControlCharacter(apiKey)) throw new HttpError(400, 'API key 无效')
      }
      const candidate = { baseUrl, model, apiKey }
      if (body.test === true) {
        // A line in the language being listened to: a host that answers this
        // can answer the real ones.
        const sample = state.sourceLanguage === 'en' ? 'Hello' : 'こんにちは'
        try {
          const translated = await requestEndpoint(translationPrompt(sample, state.sourceLanguage, []), candidate, lifetime.signal, 10_000)
          log(`custom endpoint test passed (${baseUrl} model=${model} chars=${translated.length})`)
        } catch (error) {
          throw new HttpError(400, `自定义端点测试失败：${safeMessage(error, candidate.apiKey)}`)
        }
      }
      applyLlmSettings({ source: 'custom', pin: current.pin, endpoint: candidate })
      log(`translation endpoint set to ${baseUrl} model=${model} (key ${apiKey ? 'stored' : 'none'})`)
      return json(response, 200, snapshot())
    }
    if (request.method === 'GET' && sub === '/instruction') {
      return json(response, 200, instructionPayload())
    }
    if (request.method === 'POST' && sub === '/instruction') {
      const body = await readJson(request)
      if (typeof body.text !== 'string') throw new HttpError(400, '请求格式无效')
      if (Buffer.byteLength(body.text, 'utf8') > MAX_INSTRUCTION_BYTES) throw new HttpError(413, '指令过长')
      try {
        instruction = writeInstruction(body.text)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log(`instruction save failed: ${message}`)
        throw new HttpError(500, `保存指令失败：${message}`)
      }
      // A line translated under the old instruction must not be served again.
      translationCache.clear()
      log(instruction ? `translation instruction saved: ${instruction.length} chars` : 'translation instruction reset to the default')
      return json(response, 200, instructionPayload())
    }
    if (request.method === 'POST' && sub === '/stop') {
      await stop('user')
      return json(response, 200, snapshot())
    }
    if (request.method === 'POST' && sub === '/overlay') {
      const body = await readJson(request)
      if (typeof body.visible === 'boolean') state.overlayVisible = body.visible
      if (body.fontSize !== undefined) state.fontSize = clampNumber(body.fontSize, 18, 52, 30)
      if (body.position === 'top' || body.position === 'bottom') state.position = body.position
      if (body.opacity !== undefined) state.opacity = clampNumber(body.opacity, 0.3, 1, 0.9)
      const last = state.segments.length > 0 ? state.segments[state.segments.length - 1] : null
      sendEngine({
        cmd: 'overlay',
        visible: state.overlayVisible,
        fontSize: state.fontSize,
        position: state.position,
        opacity: state.opacity,
        text: state.overlayVisible && last ? last.translation || last.source : '',
        source: state.overlayVisible && last ? last.source : '',
      })
      if (!state.overlayVisible) sendEngine({ cmd: 'hide' })
      scheduleState()
      return json(response, 200, snapshot())
    }
    if (request.method === 'POST' && sub === '/clear') {
      state.segments = []
      state.pending = null
      scheduleState()
      return json(response, 200, snapshot())
    }
    if (request.method === 'GET' && sub === '/devices') {
      return json(response, 200, { devices: [] })
    }
    if (request.method === 'GET' && sub === '/glossary') {
      return json(response, 200, glossaryPayload())
    }
    if (request.method === 'POST' && sub === '/glossary') {
      const body = await readJson(request)
      if (typeof body.text !== 'string') {
        return json(response, 400, { error: '请求格式无效', errors: [] })
      }
      if (Buffer.byteLength(body.text, 'utf8') > MAX_GLOSSARY_BYTES) {
        return json(response, 413, { error: '术语表过大', errors: [] })
      }
      const parsed = parseGlossary(body.text)
      // A broken table is never written to disk: the previous one keeps working.
      if (parsed.errors.length) {
        return json(response, 400, { error: '术语表格式有误', errors: parsed.errors })
      }
      try {
        mkdirSync(path.dirname(glossaryPath), { recursive: true })
        writeFileSync(glossaryPath, body.text, 'utf8')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log(`glossary save failed: ${message}`)
        return json(response, 500, { error: `保存术语表失败：${message}`, errors: [] })
      }
      glossary = { text: body.text, terms: parsed.terms, errors: [] }
      // A line translated under the old table must not be served again: the
      // model was handed other terms, and the check against them used those.
      translationCache.clear()
      log(`glossary saved: ${parsed.terms.length} terms`)
      // A running engine paints the overlay, so it gets the new table at once.
      sendEngine({ cmd: 'glossary', text: glossary.text })
      return json(response, 200, glossaryPayload())
    }
    return json(response, 404, { error: 'not-found' })
  }

  const disposeRoute = ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE,
    handler: (request, response) => {
      handle(request, response).catch((error) => {
        try {
          const status = error instanceof HttpError ? error.status : 500
          json(response, status, { error: error instanceof Error ? error.message : String(error) })
        } catch {
          // response already settled
        }
      })
    },
  })

  // ------------------------------------------------------------------ Python
  function findPython() {
    if (pythonPath) return pythonPath
    for (const candidate of pythonCandidates({ pythonPath: config.pythonPath })) {
      const resolved = resolveExecutable(candidate)
      if (resolved) return (pythonPath = resolved)
    }
    return null
  }

  function run(command, args, options = {}) {
    return new Promise((resolve, reject) => {
      const started = Date.now()
      const ps = spawn(command, args, {
        windowsHide: true,
        cwd: HERE,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
        ...options,
      })
      let stdout = ''
      let stderr = ''
      ps.stdout?.on('data', (chunk) => {
        if (stdout.length < 64 * 1024) stdout += chunk.toString('utf8')
      })
      ps.stderr?.on('data', (chunk) => {
        if (stderr.length < 64 * 1024) stderr += chunk.toString('utf8')
      })
      // The kill timer must not outlive the child: an armed timer keeps the host
      // event loop busy for the whole timeout (up to ten minutes after a pip run).
      let timer = null
      const clearTimer = () => {
        if (!timer) return
        clearTimeout(timer)
        timer = null
      }
      ps.on('error', (error) => {
        clearTimer()
        reject(error)
      })
      ps.on('close', (code) => {
        clearTimer()
        resolve({ code, stdout, stderr, elapsed: Date.now() - started })
      })
      if (options.timeout) {
        timer = setTimeout(() => {
          timer = null
          try {
            ps.kill()
          } catch {
            // ignore
          }
        }, options.timeout)
      }
    })
  }

  /** Run the dependency probe against one interpreter. */
  async function probeDependencies(python) {
    const check = await run(python, ['-c', PYTHON_PROBE], { timeout: 30_000 })
    return check.code === 0
  }

  /** Is this interpreter a virtual environment? (`--user` is invalid inside one.) */
  async function isVirtualenv(python) {
    const probe = await run(
      python,
      ['-c', 'import sys; print("1" if sys.prefix != sys.base_prefix else "0")'],
      { timeout: 15_000 },
    )
    return !(probe.code === 0 && probe.stdout.trim() === '0')
  }

  /**
   * Does this interpreter refuse every install because of PEP 668?
   *
   * The marker file next to the standard library answers it without touching
   * the network; the pip dry-run covers the distributions that do not ship
   * the marker.
   */
  async function isProtected(python) {
    const marker = await run(
      python,
      [
        '-c',
        'import os,sysconfig; print("1" if os.path.exists(os.path.join(sysconfig.get_path("stdlib"), "EXTERNALLY-MANAGED")) else "0")',
      ],
      { timeout: 15_000 },
    )
    if (marker.code === 0 && marker.stdout.trim() === '1') return true
    const pip = await run(
      python,
      ['-m', 'pip', 'install', '--dry-run', '--no-index', '--disable-pip-version-check', 'pip'],
      { timeout: 30_000 },
    )
    return isExternallyManaged(pip.stderr || pip.stdout)
  }

  /** Install one group of packages, retrying through a mirror after a network failure. */
  async function pipInstall(python, packages, userFlag) {
    const base = ['-m', 'pip', 'install', '--disable-pip-version-check']
    const install = await run(python, [...base, ...userFlag, ...packages], { timeout: 600_000 })
    if (install.code === 0) return { ok: true, output: '' }
    const output = install.stderr || install.stdout
    if (!NETWORK_FAILURE.test(output)) return { ok: false, output }
    log('pip install failed on the default index, retrying through the mirror')
    const mirrored = await run(python, [...base, '-i', PIP_MIRROR, ...userFlag, ...packages], {
      timeout: 600_000,
    })
    return {
      ok: mirrored.code === 0,
      output: mirrored.code === 0 ? '' : mirrored.stderr || mirrored.stdout,
    }
  }

  /** Install the recognition stack into one interpreter. */
  async function installDependencies(python) {
    const userFlag = (await isVirtualenv(python)) ? [] : ['--user']
    const install = await pipInstall(python, PIP_PACKAGES, userFlag)
    if (!install.ok) return install
    // Optional extras improve the segmentation but must never fail the setup.
    await pipInstall(python, OPTIONAL_PACKAGES, userFlag)
    return { ok: true, output: '' }
  }

  /** Interpreters that can host the pinned wheels, best first. */
  async function pickVenvBase(python) {
    const candidates = [python]
    for (const minor of ['12', '11', '10', '9', '8']) {
      const resolved = resolveExecutable(`python3.${minor}`)
      if (resolved && !candidates.includes(resolved)) candidates.push(resolved)
    }
    for (const candidate of candidates) {
      const probe = await run(candidate, ['-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], {
        timeout: 15_000,
      })
      if (probe.code !== 0) continue
      const version = probe.stdout.trim()
      if (!hasCtranslateWheels(version)) continue
      return { path: candidate, version }
    }
    return null
  }

  /**
   * Build the plugin's own virtual environment.
   *
   * A protected system interpreter cannot hold the recognition stack, and a
   * 3.13+ interpreter cannot install the pinned wheels at all, so the
   * environment is created with a CPython that has wheels for them.
   */
  async function provisionVirtualenv(python) {
    const venv = path.join(pluginDataDir(), 'venv')
    const target = venvPythonPath(venv)
    if (existsSync(target)) return target
    const base = await pickVenvBase(python)
    if (!base) {
      throw new Error(
        '找不到可以安装识别组件的 Python：ctranslate2 4.5.0 只提供 CPython 3.8–3.12 的 wheel。' +
          '请安装 Python 3.11 或 3.12，并在插件配置中设置 pythonPath。',
      )
    }
    setPhase('preparing', `正在创建独立虚拟环境（Python ${base.version}）…`)
    const created = await run(base.path, ['-m', 'venv', venv], { timeout: 180_000 })
    if (created.code !== 0 || !existsSync(target)) {
      throw new Error(`创建虚拟环境失败：${tailOf(created.stderr || created.stdout)}`)
    }
    log(`virtual environment created with ${base.path} (Python ${base.version})`)
    return target
  }

  async function ensurePythonDependencies() {
    if (depsChecked) return
    let python = findPython()
    if (!python) throw new Error(PYTHON_MISSING)
    setPhase('preparing', '正在检查 Python 音频与识别组件…')
    if (await probeDependencies(python)) {
      depsChecked = true
      return
    }
    log(`python dependency check failed for ${python}`)
    if (!(await isProtected(python))) {
      setPhase('preparing', '正在安装 Python 音频与识别组件（首次约 1–2 分钟）…')
      const install = await installDependencies(python)
      if (install.ok) {
        if (await probeDependencies(python)) {
          depsChecked = true
          return
        }
        throw new Error('语音识别组件安装后仍无法导入 faster-whisper / ctranslate2 4.5')
      }
      if (!isExternallyManaged(install.output)) {
        throw new Error(describePipFailure(install.output, python))
      }
    }
    // PEP 668: this interpreter refuses every install. Use the plugin's own
    // virtual environment instead of leaving the user with a dead end.
    setPhase('preparing', '系统 Python 受保护，正在创建独立虚拟环境…')
    const venvPython = await provisionVirtualenv(python)
    pythonPath = venvPython
    python = venvPython
    if (await probeDependencies(python)) {
      depsChecked = true
      return
    }
    setPhase('preparing', '正在安装 Python 音频与识别组件（首次约 1–2 分钟）…')
    const install = await installDependencies(python)
    if (!install.ok) {
      throw new Error(describePipFailure(install.output, python))
    }
    if (!(await probeDependencies(python))) {
      throw new Error('语音识别组件安装后仍无法导入 faster-whisper / ctranslate2 4.5')
    }
    depsChecked = true
  }

  function asrModelDirectory(size) {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    return path.join(home, 'realtime-subtitles', 'faster-whisper', size)
  }

  function sendEngine(payload) {
    if (!child || !child.stdin?.writable) return false
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`)
      return true
    } catch {
      return false
    }
  }

  function attachEngine(instance, generation) {
    const stdout = createInterface({ input: instance.stdout })
    stdout.on('line', (line) => {
      if (generation !== childGeneration) return
      let event
      try {
        event = JSON.parse(line)
      } catch {
        return
      }
      handleEngineEvent(event).catch((error) => setError(error))
    })
    instance.stderr?.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim()
      if (text) log(`engine: ${text.slice(0, 2000)}`)
    })
    instance.on('error', (error) => {
      if (generation === childGeneration) setError(error, '音频引擎启动失败')
    })
    instance.on('exit', (code) => {
      if (generation !== childGeneration) return
      child = null
      // A recording the engine did not finish stays on disk as `<name>.wav.part`.
      state.recording = null
      if (state.running && !stopping) {
        setError(new Error(`音频引擎已退出（代码 ${code}）`))
        state.running = false
      }
      scheduleState()
    })
  }

  async function handleEngineEvent(event) {
    switch (event.type) {
      case 'ready':
        state.device = event.device || ''
        state.vad = event.vad || ''
        state.python = event.python || ''
        state.asrDevice = event.asrDevice || ''
        if (event.asr === 'faster-whisper') state.model = 'Whisper tiny drafts + base finals'
        state.running = true
        state.startedAt = state.startedAt || timestamp()
        setPhase('listening', '')
        sendEngine({
          cmd: 'overlay',
          visible: state.overlayVisible,
          fontSize: state.fontSize,
          position: state.position,
          opacity: state.opacity,
        })
        // The engine paints the overlay, so it needs the term table too.
        sendEngine({ cmd: 'glossary', text: glossary.text })
        break
      case 'audio-device':
        state.device = event.name || state.device
        scheduleState()
        break
      case 'level':
        state.level = clampNumber(event.level, 0, 1, 0)
        broadcast('level', { level: state.level })
        break
      case 'speech':
        state.speaking = Boolean(event.speaking)
        scheduleState()
        break
      case 'asr-prepare': {
        state.phase = 'preparing'
        state.message = event.message || '正在准备本地 Whisper 模型…'
        state.preparation = {
          phase: event.phase || 'checking',
          resource: event.resource,
          completedBytes: event.completedBytes,
          totalBytes: event.totalBytes,
          message: event.message,
        }
        scheduleState()
        break
      }
      case 'transcript': {
        const text = cleanTranscript(event.text, event.language || state.sourceLanguage)
        if (event.final) {
          log(`asr-local seg=${event.segmentId} final audio=${event.durationMs ?? 0}ms asr=${event.asrMs ?? 0}ms chars=${text.length}`)
          await acceptFinal(event, text)
        } else {
          if (text) log(`asr-local seg=${event.segmentId} draft asr=${event.asrMs ?? 0}ms chars=${text.length}`)
          acceptPartial(event, text)
        }
        break
      }
      case 'asr-error':
        state.running = false
        setError(new Error(event.message || '本地语音识别失败'), '语音识别不可用')
        try {
          child?.kill()
        } catch {
          // ignore
        }
        break
      case 'overlay-error':
        state.overlayVisible = false
        state.error = event.message ? `桌面悬浮字幕不可用：${event.message}` : '桌面悬浮字幕不可用'
        scheduleState()
        break
      case 'recorder':
        // A recorder error never stops the session: the subtitles keep flowing.
        if (event.state === 'started') {
          state.recording = { path: event.path || '', labels: event.labels || '', rate: event.rate || 0 }
          state.recordingError = null
          log(`recording to ${state.recording.path} (${state.recording.rate} Hz)`)
        } else if (event.state === 'stopped') {
          state.recording = null
          log(`recording saved: ${event.path || ''} (${event.seconds ?? 0}s)`)
        } else {
          // Only the label file failed: the audio is still being recorded.
          if (!event.labelsOnly) state.recording = null
          state.recordingError = event.message || '录音失败'
          log(`recording error: ${state.recordingError}`)
        }
        scheduleState()
        break
      case 'error':
        state.running = false
        setError(new Error(event.message || '音频采集失败'))
        try {
          child?.kill()
        } catch {
          // ignore
        }
        break
      default:
        break
    }
  }

  function acceptPartial(chunk, transcript) {
    if (!transcript) return
    if (chunk.segmentId < state.lastFinalSegment) return
    const previous = state.pending && state.pending.segmentId === chunk.segmentId ? state.pending : null
    state.pending = {
      segmentId: chunk.segmentId,
      source: transcript,
      translation: previous?.translation || '',
      at: timestamp(),
    }
    scheduleState()
    requestPartialTranslation(chunk.segmentId, transcript)
  }

  async function acceptFinal(chunk, transcript) {
    const previous = state.pending && state.pending.segmentId === chunk.segmentId ? state.pending : null
    state.pending = null
    partialJobs.delete(chunk.segmentId)
    if (!transcript) {
      if (previous) state.pending = previous
      scheduleState()
      return
    }
    state.lastFinalSegment = Math.max(state.lastFinalSegment ?? -1, chunk.segmentId)
    const segment = {
      id: `${chunk.segmentId}-${Date.now()}`,
      segmentId: chunk.segmentId,
      source: transcript,
      translation: '',
      status: 'translating',
      at: timestamp(),
      durationMs: chunk.durationMs ?? 0,
    }
    state.segments.push(segment)
    if (state.segments.length > MAX_SEGMENTS) state.segments.splice(0, state.segments.length - MAX_SEGMENTS)
    // Kept by reference: a later line sees this one's translation once it lands.
    recentFinals.push(segment)
    if (recentFinals.length > RECENT_FINALS) recentFinals.splice(0, recentFinals.length - RECENT_FINALS)
    scheduleState()
    translateSegment(segment).catch((error) => {
      segment.status = 'error'
      segment.translation = segment.source
      segment.error = error instanceof Error ? error.message : String(error)
      scheduleState()
    })
  }

  // ------------------------------------------------------------------ draft translation
  function requestPartialTranslation(segmentId, text) {
    if (segmentId <= state.lastFinalSegment) return
    let job = partialJobs.get(segmentId)
    if (!job) {
      job = {
        id: segmentId,
        latestText: '',
        lastText: '',
        lastTranslation: '',
        inFlight: false,
      }
      partialJobs.set(segmentId, job)
    }
    job.latestText = text
    pumpPartialTranslation(job)
  }

  function pumpPartialTranslation(job) {
    if (job.inFlight || partialTranslationSlots >= 1) return
    if (job.id <= state.lastFinalSegment) {
      partialJobs.delete(job.id)
      return
    }
    if (!job.latestText || job.latestText === job.lastText) return
    job.inFlight = true
    partialTranslationSlots += 1
    const text = job.latestText
    job.lastText = text
    const startedAt = Date.now()
    translateText(text, state.sourceLanguage, { timeout: 3500, draft: true })
      .then((translated) => {
        if (lifetime.signal.aborted || job.id <= state.lastFinalSegment) return
        if (!translated) return
        // The panel shows the corrected wording; the engine applies the same
        // table itself, so it receives the untouched translation.
        const shown = applyGlossary(translated, glossary.terms)
        job.lastTranslation = shown
        const currentTranslation = state.pending?.segmentId === job.id ? state.pending.translation || '' : ''
        // Keep the draft growing instead of flickering between shorter and longer
        // guesses from the tiny model.  The final base-model translation replaces it.
        if (shown.length < currentTranslation.length) return
        if (state.pending?.segmentId === job.id) {
          state.pending = { ...state.pending, translation: shown, at: timestamp() }
          scheduleState()
        }
        sendEngine({ cmd: 'subtitle', translation: translated, source: text, partial: true })
        log(`draft seg=${job.id} input=${text.length} took=${Date.now() - startedAt}ms`)
      })
      .catch((error) => {
        if (!lifetime.signal.aborted) {
          log(`draft translation failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      })
      .finally(() => {
        job.inFlight = false
        partialTranslationSlots -= 1
        if (job.id > state.lastFinalSegment && job.latestText !== text) {
          pumpPartialTranslation(job)
          return
        }
        // A draft for another segment may have been waiting for the only slot.
        for (const candidate of partialJobs.values()) {
          if (candidate.id > state.lastFinalSegment && !candidate.inFlight && candidate.latestText !== candidate.lastText) {
            pumpPartialTranslation(candidate)
            break
          }
        }
      })
  }

  // ------------------------------------------------------------------ translation
  async function translateSegment(segment) {
    while (finalTranslationSlots >= 2) await sleep(40)
    finalTranslationSlots += 1
    try {
      const startedAt = Date.now()
      const translated = await translateText(segment.source, state.sourceLanguage, {
        timeout: 12000,
        context: recentFinals.filter((item) => item !== segment),
      })
      if (lifetime.signal.aborted) return
      // The Web panel shows the corrected wording, the overlay gets the raw
      // translation and applies the same term table in the engine.
      const text = translated ? applyGlossary(translated, glossary.terms) : segment.source
      segment.translation = text
      segment.status = translated ? 'done' : 'source'
      scheduleState()
      sendEngine({
        cmd: 'subtitle',
        translation: translated,
        source: segment.source,
      })
      log(`translated seg=${segment.segmentId} took=${Date.now() - startedAt}ms chars=${text.length}`)
    } finally {
      finalTranslationSlots -= 1
    }
  }

  async function translateText(text, sourceLanguage, options = {}) {
    if (lifetime.signal.aborted) return ''
    // The chain is read per call, so the panel can switch engines mid-run.
    // `auto` gives drafts and finals different chains; other presets share one.
    const chain = options.draft ? state.draftTranslationChain : state.translationChain
    const timeout = options.timeout ?? 12_000
    const context = options.context ?? []
    const usesLlm = chain.includes('llm')
    // A custom endpoint is not a Harness model, so it is named by its own
    // address and model; nothing about the key goes into the cache key.
    const custom = usesLlm && state.llmSource === 'custom' ? endpoint : null
    const selection = usesLlm && !custom ? currentModelSelection() : null
    // The key carries the chain and the model, so a line another engine
    // produced is never served after a switch.
    const model = custom ? `custom/${custom.model}@${custom.baseUrl}` : selection?.provider && selection?.model ? `${selection.provider}/${selection.model}` : ''
    // A model reads the lines before this one, so the same line behind other
    // lines can come out differently: for a model the context is part of the
    // answer, and therefore of the key. The engines that translate one line at
    // a time never see it.
    const contextKey = usesLlm && context.length > 0 ? context.map((item) => `${item.source}\u0001${item.translation ?? ''}`).join('\u0002') : ''
    const key = `${chain.join('>')}\u0000${model}\u0000${sourceLanguage}\u0000${text}\u0000${contextKey}`
    // The cache keeps the untouched translation; the term table is applied by
    // whoever shows the line, so the table can change without a flush, while
    // the prompt it was injected into does need one.
    const cached = translationCache.get(key)
    if (cached !== undefined) return cached

    for (const [index, engine] of chain.entries()) {
      const startedAt = Date.now()
      try {
        const value = cleanTranslation(
          await runTranslationEngine(engine, {
            text,
            sourceLanguage,
            timeout,
            selection,
            context,
            // An engine with another one behind it must leave time for that one.
            signal: index < chain.length - 1 ? AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeout)]) : lifetime.signal,
          }),
          text,
        )
        if (value) {
          rememberTranslation(key, value)
          log(`translation engine=${engine} took=${Date.now() - startedAt}ms chars=${value.length}`)
          return value
        }
      } catch (error) {
        log(`translator ${engine} failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return ''
  }

  /** The session's own default model, whatever the panel pinned. */
  function sessionModelSelection() {
    try {
      return ctx.get('agentDefaultModel')?.currentSelection?.() ?? null
    } catch (error) {
      log(`model selection failed: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  /**
   * The model a translation uses: the pinned one, or the session default when
   * nothing is pinned. Read per line, so a switch applies to the next line
   * without restarting the engine.
   */
  function currentModelSelection() {
    if (state.llmProvider && state.llmModel) return { provider: state.llmProvider, model: state.llmModel }
    return sessionModelSelection()
  }

  function pinnedModelSelection() {
    return state.llmProvider && state.llmModel ? { provider: state.llmProvider, model: state.llmModel } : null
  }

  /** The choices as they are now: which source is in use, the pin, the endpoint. */
  function currentLlmSettings() {
    return {
      source: state.llmSource === 'custom' && endpoint ? 'custom' : 'harness',
      pin: pinnedModelSelection(),
      endpoint,
    }
  }

  /** Store the choices first: one that cannot be stored must not change this run. */
  function applyLlmSettings(next) {
    try {
      writeLlmSettings(next)
    } catch (error) {
      throw new HttpError(500, `保存模型设置失败：${error instanceof Error ? error.message : String(error)}`)
    }
    endpoint = next.endpoint ?? null
    state.llmSource = next.source === 'custom' && endpoint ? 'custom' : 'harness'
    state.llmProvider = next.pin?.provider ?? ''
    state.llmModel = next.pin?.model ?? ''
    state.llmEndpoint = publicEndpoint(endpoint)
    // Switching mid-run is fine: every line reads the current selection.
    scheduleState()
  }

  /**
   * Every text model the Harness offers, grouped by provider.
   *
   * A provider whose catalog cannot be read is still listed, with the reason:
   * dropping it would make a missing credential look like a missing provider.
   */
  async function listLlmOptions() {
    const llm = ctx.get('llm')
    const base = { pinned: pinnedModelSelection(), default: sessionModelSelection() }
    if (!llm || typeof llm.listProviders !== 'function') {
      return { available: false, providers: [], ...base }
    }
    let registered = []
    try {
      registered = llm.listProviders() ?? []
    } catch (error) {
      return { available: false, providers: [], error: error instanceof Error ? error.message : String(error), ...base }
    }
    const providers = []
    for (const provider of registered) {
      const entry = { id: provider.id, name: provider.name || provider.id, models: [] }
      try {
        const models = (await llm.listModels(provider.id)) ?? []
        entry.models = models
          // A model that cannot read text cannot translate a subtitle.
          .filter((model) => !model.inputModalities || model.inputModalities.includes('text'))
          .map((model) => ({
            id: model.id,
            name: model.name || model.id,
            ...(model.description ? { description: model.description } : {}),
          }))
      } catch (error) {
        entry.error = error instanceof Error ? error.message : String(error)
      }
      providers.push(entry)
    }
    return { available: true, providers, ...base }
  }

  /** One engine's attempt at a line; an empty string means "ask the next one". */
  async function runTranslationEngine(engine, { text, sourceLanguage, timeout, selection, context, signal }) {
    if (engine === 'llm') return modelTranslate({ text, sourceLanguage, timeout, selection, context, signal })
    const translator = ctx.get('translator')
    if (!translator) {
      // Say it once: a missing service would otherwise log on every line.
      if (!missingTranslatorLogged) {
        missingTranslatorLogged = true
        log('translator service unavailable; bing and google engines are skipped')
      }
      return ''
    }
    const spec = translator.resolve({
      text,
      sourceLanguage,
      targetLanguage: TARGET_LANGUAGE,
      provider: engine,
    })
    const providerTimeout = engine === 'google' ? Math.min(4_500, timeout) : timeout
    const result = await translator.translate(spec, AbortSignal.timeout(providerTimeout))
    return String(result ?? '').trim()
  }

  function rememberTranslation(key, value) {
    if (translationCache.size > 500) translationCache.clear()
    translationCache.set(key, value)
  }

  /**
   * The user message for one line. A line alone loses who is being talked
   * about and how formal the speaker is; the lines before it carry that, so
   * they go in as reference only.
   */
  function translationPrompt(text, sourceLanguage, context = []) {
    const parts = []
    if (context.length > 0) {
      parts.push('前文（只作参考，不要翻译）：')
      for (const item of context) {
        parts.push(item.translation ? `${item.source} → ${item.translation}` : item.source)
      }
      parts.push('')
    }
    parts.push(`${sourceLanguage === 'en' ? 'English' : 'Japanese'} subtitle:\n${text}`)
    return parts.join('\n')
  }

  /**
   * An error message that is safe to log and to show: the endpoint key never
   * appears in it (an error body can echo the request), and a long body is cut
   * short.
   */
  function safeMessage(error, secret = '') {
    const reason = error instanceof Error ? error.message : String(error)
    // `fetch` reports "fetch failed" and keeps the real reason on the cause.
    const cause = error instanceof Error && error.cause ? (error.cause instanceof Error ? error.cause.message : String(error.cause)) : ''
    let text = [reason, cause && cause !== reason ? cause : ''].filter(Boolean).join(': ').replace(/\s+/g, ' ').trim()
    if (secret) text = text.split(secret).join('***')
    return text.slice(0, 300)
  }

  /**
   * One line through the user's own OpenAI-compatible endpoint.
   *
   * The exchange is a single request with `stream: false`, which every server
   * that speaks the format implements. A failure throws; the caller then asks
   * the next engine in the chain, exactly as it does for bing and google.
   */
  async function requestEndpoint(
    userText,
    target,
    signal,
    timeout = 12_000,
    system = buildTranslationSystemPrompt(translationInstruction(), glossary.terms),
  ) {
    const messages = [
      { role: 'system', content: system },
      { role: 'user', content: userText },
    ]
    const headers = { 'Content-Type': 'application/json' }
    if (target.apiKey) headers.Authorization = `Bearer ${target.apiKey}`
    const send = (knobs) =>
      fetch(`${target.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: target.model, stream: false, ...knobs, messages }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      })
    try {
      let response = await send({ temperature: 0, max_tokens: 512 })
      if (response.status === 400) {
        const complaint = await response.text()
        // Reasoning models refuse both knobs by name; one retry without them
        // is enough, and anything else is a real complaint about the request.
        if (!/max_tokens|temperature/.test(complaint)) throw new Error(`HTTP 400 ${complaint.slice(0, 300)}`)
        response = await send({})
      }
      if (!response.ok) throw new Error(`HTTP ${response.status} ${(await response.text()).slice(0, 300)}`)
      const payload = await response.json()
      const choice = payload?.choices?.[0]
      const content = Array.isArray(choice?.message?.content)
        ? choice.message.content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('')
        : choice?.message?.content
      if (typeof content !== 'string' || !content.trim()) throw new Error('响应中没有译文')
      // A cut-off or filtered answer is not a subtitle: any finish reason
      // other than "stop" means the text cannot be trusted to be complete.
      if (choice.finish_reason && choice.finish_reason !== 'stop') throw new Error(`模型结束原因：${choice.finish_reason}`)
      return content.trim()
    } catch (error) {
      // Rethrown so that no caller can log the raw text of an error that may
      // quote the request.
      throw new Error(safeMessage(error, target.apiKey))
    }
  }

  /** A line through the model the panel pinned, or '' when there is none to ask. */
  async function streamTranslation(userText, system, selection, signal) {
    const llm = ctx.get('llm')
    if (!llm || !selection?.provider || !selection?.model) return ''
    let output = ''
    const stream = llm.stream({
      provider: selection.provider,
      model: selection.model,
      temperature: 0,
      maxTokens: 512,
      system,
      signal,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: userText,
            },
          ],
        },
      ],
    })
    for await (const chunk of stream) {
      if (chunk.type === 'text-delta') output += chunk.text
      if (chunk.type === 'finish') assertStreamFinished(chunk)
    }
    return output.trim()
  }

  /**
   * One line through a model: the one the panel pinned, or the custom
   * endpoint. An empty string means "ask the next engine".
   *
   * The prompt carries only the terms that occur in the line, and the answer
   * is checked against them. A model that was handed `Hollow Knight=空洞骑士`
   * and wrote something else anyway is asked once more, with the missing terms
   * named; the first answer is kept when the second one is no better.
   */
  async function modelTranslate({ text, sourceLanguage, timeout, selection, context, signal }) {
    const custom = state.llmSource === 'custom' ? endpoint : null
    if (state.llmSource === 'custom' && !custom) return ''
    const matched = matchGlossaryTerms(text, glossary.terms)
    const userText = translationPrompt(text, sourceLanguage, context)
    const ask = (system) =>
      custom ? requestEndpoint(userText, custom, signal, timeout, system) : streamTranslation(userText, system, selection, signal)
    // A cancelled run is not a failure, and an endpoint's error must not carry
    // its key into the log.
    const failure = (error) => {
      if (lifetime.signal.aborted) return
      if (custom) log(`custom endpoint failed: ${safeMessage(error, custom.apiKey)}`)
      else log(`llm translation failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    let first = ''
    try {
      first = cleanTranslation(await ask(buildTranslationSystemPrompt(translationInstruction(), matched)), text)
    } catch (error) {
      failure(error)
      return ''
    }
    if (!first) return ''
    const missing = missingGlossaryTargets(first, matched)
    if (!missing.length) return first
    try {
      const again = cleanTranslation(
        await ask(`${buildTranslationSystemPrompt(translationInstruction(), matched)}\n本行必须使用这些译名：${glossaryPromptJson(missing)}`),
        text,
      )
      if (again && missingGlossaryTargets(again, missing).length === 0) return again
      log(`glossary terms not used: ${missing.map((term) => term.source).join(', ')}`)
    } catch (error) {
      failure(error)
    }
    return first
  }

  // ------------------------------------------------------------------ lifecycle
  async function start() {
    if (starting || state.running) return
    starting = true
    stopping = false
    lifetime = new AbortController()
    state.segments = []
    state.pending = null
    recentFinals.length = 0
    state.level = 0
    state.speaking = false
    state.error = null
    state.startedAt = null
    state.lastFinalSegment = -1
    state.recording = null
    state.recordingError = null
    setPhase('preparing', '正在准备…')
    try {
      await ensurePythonDependencies()
      if (lifetime.signal.aborted) return
      const helpers = await ensureMacHelpers(log)
      if (lifetime.signal.aborted) return
      const python = findPython()
      if (!python) throw new Error(PYTHON_MISSING)
      const args = [
        '-u',
        ENGINE,
        '--lang',
        state.sourceLanguage,
        '--font-size',
        String(state.fontSize),
        '--opacity',
        String(state.opacity),
        '--position',
        state.position,
        '--asr-model-dir',
        asrModelDirectory('base'),
        '--asr-repo',
        'Systran/faster-whisper-base',
        '--asr-draft-model-dir',
        asrModelDirectory('tiny'),
        '--asr-draft-repo',
        'Systran/faster-whisper-tiny',
        '--asr-device',
        config.asrDevice === 'cuda' ? 'cuda' : 'cpu',
        '--asr-compute',
        config.asrDevice === 'cuda' ? 'float16' : 'int8',
      ]
      if (config.device) args.push('--device', config.device)
      // macOS only: the CoreAudio tap captures the system output, the native
      // helper renders the click-through subtitle window.
      if (helpers.tap) args.push('--tap-binary', helpers.tap)
      if (helpers.overlay) args.push('--overlay-binary', helpers.overlay)
      // The engine reads the term table at startup; the Host also pushes it
      // when the table is edited while the engine runs.
      args.push('--glossary', glossaryPath)
      // The engine writes the capture stream to this WAV and every final
      // subtitle to a label file next to it.
      if (recordAudio) args.push('--record', recordingPath())
      const generation = ++childGeneration
      child = spawn(python, args, {
        windowsHide: true,
        cwd: path.dirname(ENGINE),
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      attachEngine(child, generation)
      if (lifetime.signal.aborted || stopping) {
        try {
          child.stdin?.write('{"cmd":"quit"}\n')
          child.kill()
        } catch {
          // ignore
        }
        child = null
        return
      }
      setPhase('listening', '正在监听系统音频…')
    } catch (error) {
      if (lifetime.signal.aborted || stopping) {
        state.running = false
        setPhase('idle', '')
        return
      }
      log(`start failed: ${error instanceof Error ? error.stack || error.message : String(error)}`)
      state.running = false
      setError(error, '启动失败')
    } finally {
      starting = false
    }
  }

  async function stop(reason = 'user') {
    if (stopping) return
    stopping = true
    lifetime.abort(new Error('subtitles stopped'))
    const instance = child
    child = null
    childGeneration += 1
    if (instance) {
      try {
        instance.stdin?.write('{"cmd":"quit"}\n')
      } catch {
        // ignore
      }
      try {
        await Promise.race([
          new Promise((resolve) => instance.once('exit', resolve)),
          sleep(2200),
        ])
      } catch {
        // ignore
      }
      if (!instance.killed) {
        try {
          instance.kill()
        } catch {
          // ignore
        }
      }
    }
    state.running = false
    state.speaking = false
    state.level = 0
    state.pending = null
    state.startedAt = null
    setPhase('idle', reason === 'user' ? '' : '已停止')
    stopping = false
    scheduleState()
  }

  ctx.effect(() => () => {
    stopping = true
    childGeneration += 1
    // In-flight translations must not keep calling the model after shutdown.
    try {
      lifetime.abort(new Error('subtitles plugin disposed'))
    } catch {
      // ignore
    }
    try {
      if (stateTimer) clearTimeout(stateTimer)
    } catch {
      // ignore
    }
    for (const response of clients) {
      try {
        response.end()
      } catch {
        // ignore
      }
    }
    clients.clear()
    disposeRoute()
    if (child) {
      const instance = child
      child = null
      try {
        instance.stdin?.write('{"cmd":"quit"}\n')
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          instance.kill()
        } catch {
          // ignore
        }
      }, 800)
    }
  }, 'realtime-subtitles: shutdown')

  // A pinned model can disappear (provider removed, credential gone). Say so
  // once at startup instead of failing every line in silence. A custom
  // endpoint is not checked here: it is reached only when the user asks for it
  // to be tested, so starting the plugin never calls a host on its own.
  const initialPin = initialLlm?.pin
  if (initialPin) {
    listLlmOptions()
      .then((options) => {
        const provider = options.providers.find((entry) => entry.id === initialPin.provider)
        if (!provider || !provider.models.some((model) => model.id === initialPin.model)) {
          log(`pinned translation model ${initialPin.provider}/${initialPin.model} is not offered; lines fall back to the next engine`)
        }
      })
      .catch(() => {})
  }

  log(`ready (engine=${ENGINE})`)
}
