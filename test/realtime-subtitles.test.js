/**
 * Regression tests for the host half of the plugin.
 *
 * `index.js` only imports Node builtins, so it can be mounted against a real HTTP
 * server with a stub `ctx` and a fake engine process: no Python, no audio device
 * and no Harness runtime are required. The fake engine speaks the same
 * line-delimited JSON protocol as `engine/engine.py`.
 *
 * Run with `npm test` (or `node --test test/realtime-subtitles.test.js`).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { apply, assertStreamFinished, describePipFailure, ensureMacHelpers, hasCtranslateWheels, isExternallyManaged, normalizeEndpointUrl, pythonCandidates, resolveExecutable, venvPythonPath } from '../index.js'

const SKIP = process.platform === 'win32' ? 'the fake engine relies on a shebang' : false
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate, label, timeout = 8000) {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await predicate()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await sleep(25)
  }
}

function restoreEnv(key, value) {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

/**
 * A stand-in for `engine/engine.py`. It answers the `-c` dependency probe with
 * `ok`, then emits a ready/level/speech/draft/final sequence and records every
 * command the host writes to its stdin.
 */
const FAKE_ENGINE = `#!${process.execPath}
const fs = require('node:fs')
const argv = process.argv.slice(2)
if (argv.includes('-c')) {
  process.stdout.write('ok\\n')
  process.exit(0)
}
const mode = process.env.FAKE_ENGINE_MODE || 'happy'
const logFile = process.env.FAKE_ENGINE_LOG
const argvFile = process.env.FAKE_ENGINE_ARGV
if (argvFile) {
  try {
    fs.writeFileSync(argvFile, JSON.stringify(argv))
  } catch {
    // the host may already have removed the temporary directory
  }
}
const emit = (event) => process.stdout.write(JSON.stringify(event) + '\\n')
let buffer = ''
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString('utf8')
  for (let index = buffer.indexOf('\\n'); index >= 0; index = buffer.indexOf('\\n')) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    if (logFile) {
      try {
        fs.appendFileSync(logFile, line + '\\n')
      } catch {
        // the host may already have removed the temporary directory
      }
    }
    let command
    try {
      command = JSON.parse(line)
    } catch {
      continue
    }
    if (command.cmd === 'quit') process.exit(0)
  }
})
process.stdin.resume()
emit({ type: 'ready', device: 'fake-device', vad: 'webrtc', python: 'fake-python', asrDevice: 'cpu', asr: 'faster-whisper' })
emit({ type: 'level', level: 0.42 })
emit({ type: 'speech', speaking: true })
if (mode === 'crash') {
  setTimeout(() => process.exit(1), 120)
} else if (mode === 'recording') {
  const record = argv[argv.indexOf('--record') + 1]
  setTimeout(() => emit({ type: 'recorder', state: 'started', path: record, labels: record.replace(/\\.wav$/, '.txt'), rate: 48000 }), 20)
  setTimeout(() => emit({ type: 'recorder', state: 'stopped', path: record, labels: record.replace(/\\.wav$/, '.txt'), rate: 48000, seconds: 1.5 }), 60)
} else if (mode === 'recorder-error') {
  const record = argv[argv.indexOf('--record') + 1]
  setTimeout(() => emit({ type: 'recorder', state: 'started', path: record, labels: record.replace(/\\.wav$/, '.txt'), rate: 48000 }), 20)
  setTimeout(() => emit({ type: 'recorder', state: 'error', labelsOnly: true, message: '无法创建标签文件：No space left on device' }), 40)
  setTimeout(() => emit({ type: 'recorder', state: 'error', message: '录音写入失败：No space left on device' }), 80)
} else if (mode === 'two-lines') {
  // Two finals that differ, so the second one is not served from the cache.
  setTimeout(() => emit({ type: 'transcript', segmentId: 1, text: '田中さんは来ない', final: true, language: 'ja', durationMs: 900, asrMs: 9 }), 20)
  setTimeout(() => emit({ type: 'transcript', segmentId: 2, text: '彼は忙しいそうだ', final: true, language: 'ja', durationMs: 800, asrMs: 9 }), 40)
} else {
  setTimeout(() => emit({ type: 'transcript', segmentId: 1, text: 'こんにちは', final: false, language: 'ja', asrMs: 5 }), 20)
  setTimeout(() => emit({ type: 'transcript', segmentId: 1, text: 'こんにちは世界', final: true, language: 'ja', durationMs: 900, asrMs: 9 }), 40)
  setTimeout(() => emit({ type: 'transcript', segmentId: 2, text: 'こんにちは世界', final: true, language: 'ja', durationMs: 800, asrMs: 9 }), 60)
}
`

async function createHarness({ config = {}, services = {}, mode = 'happy', prepare } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'realtime-subtitles-test-'))
  const enginePath = path.join(dir, 'fake-engine')
  fs.writeFileSync(enginePath, FAKE_ENGINE)
  fs.chmodSync(enginePath, 0o755)
  const engineLog = path.join(dir, 'engine-commands.log')
  const engineArgvFile = path.join(dir, 'engine-argv.json')
  const pluginLog = path.join(dir, 'DSHRealtimeSubtitles', 'plugin.log')

  const previous = {
    DSH_HOME: process.env.DSH_HOME,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    FAKE_ENGINE_MODE: process.env.FAKE_ENGINE_MODE,
    FAKE_ENGINE_LOG: process.env.FAKE_ENGINE_LOG,
    FAKE_ENGINE_ARGV: process.env.FAKE_ENGINE_ARGV,
  }
  // The pinned translation model lives under DSH_HOME, so a test never reads
  // or writes the real one under ~/.dsh.
  process.env.DSH_HOME = dir
  process.env.LOCALAPPDATA = dir
  process.env.FAKE_ENGINE_MODE = mode
  process.env.FAKE_ENGINE_LOG = engineLog
  process.env.FAKE_ENGINE_ARGV = engineArgvFile

  const disposers = []
  let route = null
  const ctx = {
    get: (name) => services[name],
    effect: (fn) => {
      disposers.push(fn)
      return () => {}
    },
    webServer: {
      register: (spec) => {
        route = spec
        return () => {}
      },
    },
  }
  // The term table lives in the temporary directory too, so a test never reads
  // or writes the real one under ~/.dsh.
  if (prepare) prepare(dir)
  apply(ctx, { pythonPath: enginePath, glossaryPath: path.join(dir, 'glossary.txt'), ...config })

  const server = http.createServer((request, response) => route.handler(request, response))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}${route.path}`

  const request = async (method, sub, body) => {
    const response = await fetch(base + sub, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null }
  }
  const state = async () => (await request('GET', '/state')).body
  const engineCommands = () =>
    fs.existsSync(engineLog)
      ? fs
          .readFileSync(engineLog, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : []
  const pluginLogText = () => (fs.existsSync(pluginLog) ? fs.readFileSync(pluginLog, 'utf8') : '')
  const engineArgv = () => (fs.existsSync(engineArgvFile) ? JSON.parse(fs.readFileSync(engineArgvFile, 'utf8')) : [])
  const dispose = async () => {
    // Stop the engine first: the plugin's own disposer only asks it to quit and
    // kills it 800 ms later, which would race with removing the fake's log file.
    try {
      const current = await request('GET', '/state')
      if (current.body?.running) await request('POST', '/stop')
    } catch {
      // the server may already be gone
    }
    for (const fn of disposers) {
      try {
        fn()
      } catch {
        // ignore
      }
    }
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    for (const [key, value] of Object.entries(previous)) restoreEnv(key, value)
    fs.rmSync(dir, { recursive: true, force: true })
  }

  return { request, state, engineCommands, engineArgv, pluginLogText, dir, dispose }
}

const stubTranslator = (translate) => ({ resolve: (spec) => spec, translate })

test('assertStreamFinished accepts only a normal stop', () => {
  assert.doesNotThrow(() => assertStreamFinished({ type: 'text-delta', text: 'x' }))
  assert.doesNotThrow(() => assertStreamFinished(undefined))
  assert.doesNotThrow(() => assertStreamFinished({ type: 'finish', reason: { kind: 'stop' } }))
  assert.throws(
    () => assertStreamFinished({ type: 'finish', reason: { kind: 'error', failure: { message: 'upstream exploded' } } }),
    /upstream exploded/,
  )
  assert.throws(() => assertStreamFinished({ type: 'finish', reason: { kind: 'max-tokens' } }), /max-tokens/)
  assert.throws(() => assertStreamFinished({ type: 'finish' }), /unknown/)
  // A finish chunk carrying a legacy top-level `kind` must not be trusted.
  assert.throws(() => assertStreamFinished({ type: 'finish', kind: 'error' }), /unknown/)
})

test('resolveExecutable finds bare command names on PATH', { skip: SKIP }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'realtime-subtitles-path-'))
  const previousPath = process.env.PATH
  try {
    const binary = path.join(dir, 'python3')
    fs.writeFileSync(binary, '#!/bin/sh\nexit 0\n')
    fs.chmodSync(binary, 0o755)
    process.env.PATH = dir
    assert.equal(resolveExecutable('python3'), binary)
    assert.equal(resolveExecutable('python'), null)
    assert.equal(resolveExecutable(binary), binary)
    assert.equal(resolveExecutable(path.join(dir, 'missing')), null)
    assert.equal(resolveExecutable(''), null)
  } finally {
    restoreEnv('PATH', previousPath)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('describePipFailure explains PEP 668 and keeps the pip error line', () => {
  const pep668 = [
    'ERROR: Exception:',
    'error: externally-managed-environment',
    '× This environment is externally managed',
    '╰─> To install Python packages system-wide, try brew install xyz',
    "    If you disable this error, we STRONGLY recommend that you additionally pass the '--user' flag.",
  ].join('\n')
  const message = describePipFailure(pep668, '/opt/homebrew/bin/python3')
  assert.match(message, /PEP 668/)
  assert.match(message, /-m venv/)
  assert.match(message, /faster-whisper==1\.2\.1/)
  assert.match(message, /DSH_REALTIME_PYTHON/)

  const ordinary = describePipFailure(
    'WARNING: retrying\nERROR: Could not find a version that satisfies the requirement soundcard',
    'python3',
  )
  assert.equal(
    ordinary,
    '无法安装语音识别组件：ERROR: Could not find a version that satisfies the requirement soundcard',
  )

  assert.equal(describePipFailure('', 'python3'), '无法安装语音识别组件：未知错误')
})

test('isExternallyManaged recognises the PEP 668 refusal', () => {
  assert.equal(isExternallyManaged('error: externally-managed-environment'), true)
  assert.equal(isExternallyManaged('This environment is externally managed'), true)
  assert.equal(isExternallyManaged('PEP 668: externally managed'), true)
  assert.equal(isExternallyManaged('ERROR: Could not find a version that satisfies the requirement soundcard'), false)
  assert.equal(isExternallyManaged(''), false)
})

test('hasCtranslateWheels knows which CPython versions have a ctranslate2 4.5.0 wheel', () => {
  assert.equal(hasCtranslateWheels('3.8'), true)
  assert.equal(hasCtranslateWheels('3.11'), true)
  assert.equal(hasCtranslateWheels('3.12'), true)
  // ctranslate2 4.5.0 has no wheel for these: they would build from source.
  assert.equal(hasCtranslateWheels('3.13'), false)
  assert.equal(hasCtranslateWheels('3.15'), false)
  assert.equal(hasCtranslateWheels('2.7'), false)
  assert.equal(hasCtranslateWheels(''), false)
})

test('pythonCandidates puts the private virtual environment ahead of the system Python', () => {
  const home = path.join(os.tmpdir(), 'dsh-home-candidates')
  const venv = path.join(home, 'realtime-subtitles', 'venv')
  const candidates = pythonCandidates({
    pythonPath: '/custom/python',
    env: { DSH_REALTIME_PYTHON: '/env/python' },
    home,
    platform: 'linux',
  })
  assert.equal(candidates[0], '/custom/python')
  assert.equal(candidates[1], '/env/python')
  assert.equal(candidates[2], venvPythonPath(venv))
  // The protected system interpreter must never outrank the plugin's own
  // environment, otherwise every start would hit PEP 668 again.
  assert.ok(candidates.indexOf(venvPythonPath(venv)) < candidates.indexOf('/opt/homebrew/bin/python3'))
  assert.ok(candidates.includes('/usr/bin/python3'))

  const withoutOverrides = pythonCandidates({ env: {}, home, platform: 'linux' })
  assert.equal(withoutOverrides[0], venvPythonPath(venv))
})

test('a final transcript is translated and pushed to the overlay', { skip: SKIP }, async (t) => {
  const requested = []
  const specs = []
  const harness = await createHarness({
    services: {
      translator: stubTranslator(async (spec) => {
        requested.push(spec.text)
        specs.push(spec)
        return '你好世界'
      }),
    },
  })
  t.after(() => harness.dispose())

  const started = await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  assert.equal(started.status, 200)

  const state = await waitFor(async () => {
    const current = await harness.state()
    return current.segments.length === 2 && current.segments.every((segment) => segment.status === 'done')
      ? current
      : null
  }, 'both segments to be translated')

  assert.equal(state.running, true)
  assert.equal(state.phase, 'listening')
  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['你好世界', '你好世界'],
  )
  // The second final repeats the first one's text, but the chain reaches a
  // model, so the line before it is part of the key and it is translated again.
  assert.deepEqual(requested, ['こんにちは', 'こんにちは世界', 'こんにちは世界'])
  // The chosen language is always sent to the translator; nothing is detected.
  assert.ok(specs.length > 0)
  for (const spec of specs) {
    assert.equal(spec.sourceLanguage, 'ja')
    assert.equal(spec.targetLanguage, 'zh-CN')
  }

  const finals = harness.engineCommands().filter((command) => command.cmd === 'subtitle' && !command.partial)
  assert.equal(finals.length, 2)
  assert.equal(finals[0].translation, '你好世界')
  assert.equal(finals[0].source, 'こんにちは世界')

  const stopped = await harness.request('POST', '/stop')
  assert.equal(stopped.status, 200)
  assert.equal(stopped.body.running, false)
  assert.equal(stopped.body.phase, 'idle')
})

test('a failed LLM stream is never shown or cached', { skip: SKIP }, async (t) => {
  const streamCalls = []
  const harness = await createHarness({
    services: {
      llm: {
        stream: (options) => {
          streamCalls.push(options)
          return (async function* () {
            yield { type: 'text-delta', text: '半句译文' }
            yield { type: 'finish', reason: { kind: 'error', failure: { message: 'upstream exploded' } } }
          })()
        },
      },
      agentDefaultModel: { currentSelection: () => ({ provider: 'fake', model: 'fake-model' }) },
    },
  })
  t.after(() => harness.dispose())

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await waitFor(async () => {
    const current = await harness.state()
    return current.segments.length === 2 && current.segments.every((segment) => segment.status !== 'translating')
      ? current
      : null
  }, 'both segments to settle')

  for (const segment of state.segments) {
    assert.equal(segment.status, 'source')
    assert.equal(segment.translation, 'こんにちは世界')
  }
  // Two finals, and the failed translation must not have been cached. The draft
  // stays on the fast route under `auto`, so it never asks the model.
  assert.equal(streamCalls.length, 2)
  assert.match(harness.pluginLogText(), /llm translation failed: upstream exploded/)
  assert.match(harness.pluginLogText(), /translator service unavailable/)
  const shown = harness.engineCommands().filter((command) => command.cmd === 'subtitle')
  assert.equal(
    shown.some((command) => command.translation === '半句译文'),
    false,
  )

  // The request follows the dsh-llm GenerateOptions contract.
  assert.equal(typeof streamCalls[0].system, 'string')
  assert.equal(
    streamCalls[0].messages.some((message) => message.role === 'system'),
    false,
  )
  assert.equal(streamCalls[0].signal instanceof AbortSignal, true)
})

test('a broken glossary is rejected and the previous table keeps working', { skip: SKIP }, async (t) => {
  const harness = await createHarness()
  t.after(() => harness.dispose())

  const saved = await harness.request('POST', '/glossary', { text: '猫=猫咪\n' })
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.body.terms, [{ source: '猫', target: '猫咪' }])

  const broken = await harness.request('POST', '/glossary', { text: '猫=猫咪\nbroken line\n' })
  assert.equal(broken.status, 400)
  assert.equal(broken.body.errors[0].line, 2)
  assert.equal(broken.body.errors[0].code, 'missing-separator')

  // The broken table never reached the disk: the working one is still there.
  const current = await harness.request('GET', '/glossary')
  assert.equal(current.status, 200)
  assert.equal(current.body.text, '猫=猫咪\n')
  assert.equal(current.body.errors.length, 0)
})

test('the glossary is rewritten onto the translation the panel shows', { skip: SKIP }, async (t) => {
  const harness = await createHarness({
    services: {
      translator: stubTranslator(async () => 'Hollow Knight 的世界'),
    },
  })
  t.after(() => harness.dispose())

  const saved = await harness.request('POST', '/glossary', { text: 'Hollow Knight=空洞骑士\n' })
  assert.equal(saved.status, 200)

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await waitFor(async () => {
    const current = await harness.state()
    return current.segments.length === 2 && current.segments.every((segment) => segment.status === 'done')
      ? current
      : null
  }, 'both segments to be translated')

  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['空洞骑士 的世界', '空洞骑士 的世界'],
  )
  // The overlay is painted by the Python engine, so it gets the untouched
  // translation and applies the same term table itself.
  const finals = harness.engineCommands().filter((command) => command.cmd === 'subtitle' && !command.partial)
  assert.equal(finals[0].translation, 'Hollow Knight 的世界')
  const tables = harness.engineCommands().filter((command) => command.cmd === 'glossary')
  assert.equal(tables[tables.length - 1].text, 'Hollow Knight=空洞骑士\n')
})

test('only the terms of the line are injected into the translation prompt', { skip: SKIP }, async (t) => {
  const streamCalls = []
  const harness = await createHarness({
    services: {
      llm: {
        stream: (options) => {
          streamCalls.push(options)
          return (async function* () {
            yield { type: 'text-delta', text: '你好世界' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          })()
        },
      },
      agentDefaultModel: { currentSelection: () => ({ provider: 'fake', model: 'fake-model' }) },
    },
  })
  t.after(() => harness.dispose())

  await harness.request('POST', '/glossary', { text: 'こんにちは=你好\n猫=猫咪\n' })
  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  await waitFor(async () => {
    const current = await harness.state()
    return current.segments.length === 2 && current.segments.every((segment) => segment.status === 'done')
      ? current
      : null
  }, 'both segments to be translated')

  assert.ok(streamCalls.length > 0)
  assert.match(streamCalls[0].system, /术语对照表：\{"こんにちは":"你好"\}/)
  // A term the line does not contain is left out, so it cannot be used by mistake.
  assert.doesNotMatch(streamCalls[0].system, /猫咪/)
})

test('an engine crash clears the speaking state and reports the exit code', { skip: SKIP }, async (t) => {
  const harness = await createHarness({ mode: 'crash' })
  t.after(() => harness.dispose())

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await waitFor(async () => {
    const current = await harness.state()
    return current.phase === 'error' ? current : null
  }, 'the crash to be reported')

  assert.match(state.error, /音频引擎已退出（代码 1）/)
  assert.equal(state.running, false)
  assert.equal(state.speaking, false)
  assert.equal(state.level, 0)
})

test('recordAudio records the session and follows the recorder state', { skip: SKIP }, async (t) => {
  const harness = await createHarness({
    config: { recordAudio: true },
    mode: 'recording',
    services: { translator: stubTranslator(async () => '你好') },
  })
  t.after(() => harness.dispose())

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const started = await waitFor(async () => {
    const current = await harness.state()
    return current.recording ? current : null
  }, 'the recording to start')

  // The engine is handed one path under the plugin's data directory, and it
  // refuses to overwrite an existing file.
  const argv = harness.engineArgv()
  const file = argv[argv.indexOf('--record') + 1]
  assert.equal(path.dirname(file), path.join(harness.dir, 'realtime-subtitles', 'recordings'))
  assert.match(path.basename(file), /^\d{8}-\d{6}\.wav$/)
  assert.equal(started.recording.path, file)
  assert.equal(started.recording.labels, file.replace(/\.wav$/, '.txt'))
  assert.equal(started.recording.rate, 48000)

  await waitFor(async () => (await harness.state()).recording === null, 'the recording to be saved')
  assert.match(harness.pluginLogText(), /recording saved/)
  assert.equal((await harness.state()).running, true)
})

test('nothing is recorded unless the config asks for it', { skip: SKIP }, async (t) => {
  const harness = await createHarness({ services: { translator: stubTranslator(async () => '你好') } })
  t.after(() => harness.dispose())

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await waitFor(async () => {
    const current = await harness.state()
    return current.running ? current : null
  }, 'the engine to be ready')

  assert.equal(harness.engineArgv().includes('--record'), false)
  assert.equal(state.recording, null)
  assert.equal(state.recordingError, null)
})

test('a recorder error is reported without stopping the subtitles', { skip: SKIP }, async (t) => {
  const harness = await createHarness({
    config: { recordAudio: true },
    mode: 'recorder-error',
    services: { translator: stubTranslator(async () => '你好') },
  })
  t.after(() => harness.dispose())

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  // Only the label file failed: the audio is still being recorded.
  const labelsOnly = await waitFor(async () => {
    const current = await harness.state()
    return current.recording && current.recordingError ? current : null
  }, 'the label error')
  assert.match(labelsOnly.recordingError, /无法创建标签文件/)

  const stopped = await waitFor(async () => {
    const current = await harness.state()
    return current.recording === null && current.recordingError ? current : null
  }, 'the recorder error')
  assert.match(stopped.recordingError, /录音写入失败/)
  assert.equal(stopped.running, true)
  assert.equal(stopped.phase, 'listening')
  assert.equal(stopped.error, null)
})

test('POST /start validates the language and keeps the current overlay choice', { skip: SKIP }, async (t) => {
  const harness = await createHarness({ services: { translator: stubTranslator(async () => '你好') } })
  t.after(() => harness.dispose())

  const missing = await harness.request('POST', '/start', {})
  assert.equal(missing.status, 400)
  assert.equal(missing.body.error, '不支持的源语言')

  const unsupported = await harness.request('POST', '/start', { sourceLanguage: 'fr' })
  assert.equal(unsupported.status, 400)

  // Language detection was removed: `auto` is no longer a source language.
  const removed = await harness.request('POST', '/start', { sourceLanguage: 'auto' })
  assert.equal(removed.status, 400)

  const hidden = await harness.request('POST', '/overlay', { visible: false })
  assert.equal(hidden.status, 200)
  assert.equal(hidden.body.overlayVisible, false)

  const started = await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  assert.equal(started.status, 200)
  assert.equal(started.body.overlayVisible, false)

  const overlay = await waitFor(
    async () => harness.engineCommands().find((command) => command.cmd === 'overlay'),
    'the overlay command',
  )
  assert.equal(overlay.visible, false)
})

test('a stale auto config falls back to English and says so', { skip: SKIP }, async (t) => {
  const harness = await createHarness({ config: { sourceLanguage: 'auto' } })
  t.after(() => harness.dispose())

  const state = await harness.state()
  assert.equal(state.sourceLanguage, 'en')
  assert.match(harness.pluginLogText(), /unsupported sourceLanguage "auto"; using en/)
})

test('switching the language needs a stop first', { skip: SKIP }, async (t) => {
  const harness = await createHarness({ services: { translator: stubTranslator(async () => '你好') } })
  t.after(() => harness.dispose())

  const started = await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  assert.equal(started.status, 200)
  await waitFor(async () => (await harness.state()).running, 'the engine to run')

  // Same language: still idempotent.
  const same = await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  assert.equal(same.status, 200)
  assert.equal(same.body.sourceLanguage, 'ja')

  // A different language would leave recognition and translation disagreeing.
  const switched = await harness.request('POST', '/start', { sourceLanguage: 'en' })
  assert.equal(switched.status, 409)
  assert.equal(switched.body.error, '识别进行中，请先停止再切换源语言')
  assert.equal((await harness.state()).sourceLanguage, 'ja')

  const stopped = await harness.request('POST', '/stop')
  assert.equal(stopped.status, 200)
  const restarted = await harness.request('POST', '/start', { sourceLanguage: 'en' })
  assert.equal(restarted.status, 200)
  assert.equal(restarted.body.sourceLanguage, 'en')
  await waitFor(async () => (await harness.state()).running, 'the engine to restart')
})

const stubLlm = (streamCalls, text) => ({
  llm: {
    stream: (options) => {
      streamCalls.push(options)
      return (async function* () {
        yield { type: 'text-delta', text }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  },
  agentDefaultModel: { currentSelection: () => ({ provider: 'fake', model: 'fake-model' }) },
})

const translatedState = async (harness, label) =>
  waitFor(async () => {
    const current = await harness.state()
    return current.segments.length === 2 && current.segments.every((segment) => segment.status === 'done') ? current : null
  }, label)

test('auto previews drafts on the fast route and sends finals to the model', { skip: SKIP }, async (t) => {
  const providers = []
  const streamCalls = []
  const harness = await createHarness({
    services: {
      translator: stubTranslator(async (spec) => {
        providers.push(spec.text)
        return '必应译文'
      }),
      ...stubLlm(streamCalls, '模型译文'),
    },
  })
  t.after(() => harness.dispose())

  const initial = await harness.state()
  assert.deepEqual(initial.translationChain, ['llm', 'bing', 'google'])
  assert.deepEqual(initial.draftTranslationChain, ['bing'])

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await translatedState(harness, 'both segments to be translated')
  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['模型译文', '模型译文'],
  )
  // Only the draft went to Bing; each final was translated by the model, which
  // reads a different line before it the second time.
  assert.deepEqual(providers, ['こんにちは'])
  assert.equal(streamCalls.length, 2)
  // The model is told how to write, not just what to translate.
  assert.match(streamCalls[0].system, /准确优先/)
})

test('the model sees the lines before the one it translates', { skip: SKIP }, async (t) => {
  const streamCalls = []
  const harness = await createHarness({ mode: 'two-lines', services: stubLlm(streamCalls, '模型译文') })
  t.after(() => harness.dispose())

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  await translatedState(harness, 'both segments to be translated')

  const promptOf = (call) => call.messages[0].content[0].text
  assert.equal(streamCalls.length, 2)
  // The first line has nothing before it; the second one reads the first.
  assert.equal(promptOf(streamCalls[0]), 'Japanese subtitle:\n田中さんは来ない')
  assert.match(
    promptOf(streamCalls[1]),
    /前文（只作参考，不要翻译）：\n田中さんは来ない( → 模型译文)?\n\nJapanese subtitle:\n彼は忙しいそうだ/,
  )
})

test('a configured engine pins the translation to one provider', { skip: SKIP }, async (t) => {
  const providers = []
  const streamCalls = []
  const harness = await createHarness({
    config: { translationEngine: 'bing' },
    services: {
      translator: stubTranslator(async (spec) => {
        providers.push(spec.provider)
        return '你好世界'
      }),
      ...stubLlm(streamCalls, '模型译文'),
    },
  })
  t.after(() => harness.dispose())

  const initial = await harness.state()
  assert.equal(initial.translationEngine, 'bing')
  assert.deepEqual(initial.translationChain, ['bing'])

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await translatedState(harness, 'both segments to be translated')
  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['你好世界', '你好世界'],
  )
  assert.deepEqual(providers, ['bing', 'bing'])
  // A pinned engine has nothing behind it, so the model is never asked.
  assert.equal(streamCalls.length, 0)
})

test('a custom chain falls through to the next engine and skips the others', { skip: SKIP }, async (t) => {
  const providers = []
  const streamCalls = []
  const harness = await createHarness({
    config: { translationEngine: ['google', 'llm'] },
    services: {
      translator: stubTranslator(async (spec) => {
        providers.push(spec.provider)
        throw new Error('google is down')
      }),
      ...stubLlm(streamCalls, '模型译文'),
    },
  })
  t.after(() => harness.dispose())

  const initial = await harness.state()
  assert.equal(initial.translationEngine, 'custom')
  assert.deepEqual(initial.translationChain, ['google', 'llm'])

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await translatedState(harness, 'both segments to be translated')
  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['模型译文', '模型译文'],
  )
  // Only the first engine of the chain is ever asked: once for the draft and
  // once for each final, which differ by the line before them.
  assert.deepEqual(providers, ['google', 'google', 'google'])
  assert.equal(streamCalls.length, 3)
  assert.match(harness.pluginLogText(), /translator google failed: google is down/)
})

test('POST /translation-engine switches the chain and rejects anything else', { skip: SKIP }, async (t) => {
  const harness = await createHarness({ services: { translator: stubTranslator(async () => '你好') } })
  t.after(() => harness.dispose())

  const initial = await harness.state()
  assert.equal(initial.translationEngine, 'auto')
  assert.deepEqual(initial.translationChain, ['llm', 'bing', 'google'])
  assert.deepEqual(initial.draftTranslationChain, ['bing'])

  const unknown = await harness.request('POST', '/translation-engine', { engine: 'deepl' })
  assert.equal(unknown.status, 400)
  assert.equal(unknown.body.error, '不支持的翻译引擎')
  // A custom chain stays a config-only choice.
  const custom = await harness.request('POST', '/translation-engine', { engine: ['bing'] })
  assert.equal(custom.status, 400)
  assert.equal((await harness.state()).translationEngine, 'auto')

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  await waitFor(async () => (await harness.state()).running, 'the engine to run')

  // Switching while listening is allowed: the next line uses the new chain.
  const switched = await harness.request('POST', '/translation-engine', { engine: 'llm-bing' })
  assert.equal(switched.status, 200)
  assert.equal(switched.body.translationEngine, 'llm-bing')
  assert.deepEqual(switched.body.translationChain, ['llm', 'bing'])
  assert.deepEqual(switched.body.draftTranslationChain, ['llm', 'bing'])
  assert.equal((await harness.state()).translationEngine, 'llm-bing')
})

test('a stale translation engine config falls back to auto and says so', { skip: SKIP }, async (t) => {
  const harness = await createHarness({ config: { translationEngine: 'deepl' } })
  t.after(() => harness.dispose())

  const state = await harness.state()
  assert.equal(state.translationEngine, 'auto')
  assert.deepEqual(state.translationChain, ['llm', 'bing', 'google'])
  assert.deepEqual(state.draftTranslationChain, ['bing'])
  assert.match(harness.pluginLogText(), /unsupported translationEngine "deepl"; using auto/)
})

test('a line translated by one engine is not served to another', { skip: SKIP }, async (t) => {
  const harness = await createHarness({
    services: {
      translator: stubTranslator(async (spec) => (spec.provider === 'bing' ? '必应译文' : '谷歌译文')),
    },
  })
  t.after(() => harness.dispose())

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const first = await translatedState(harness, 'the bing run to finish')
  assert.deepEqual(
    first.segments.map((segment) => segment.translation),
    ['必应译文', '必应译文'],
  )

  await harness.request('POST', '/stop')
  await harness.request('POST', '/translation-engine', { engine: 'google' })
  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const second = await translatedState(harness, 'the google run to finish')
  assert.deepEqual(
    second.segments.map((segment) => segment.translation),
    ['谷歌译文', '谷歌译文'],
  )
})

const stubModelService = (streamCalls, text = '模型译文') => {
  const base = stubLlm(streamCalls, text)
  return {
    ...base,
    llm: {
      ...base.llm,
      listProviders: () => [{ id: 'fake', name: 'Fake' }],
      listModels: async () => [
        { provider: 'fake', id: 'fake-model', name: 'Fake model' },
        { provider: 'fake', id: 'pinned-model', name: 'Pinned model' },
      ],
    },
  }
}

const settingsPathOf = (harness) => path.join(harness.dir, 'realtime-subtitles', 'llm.json')

const writeSettings = (dir, content) => {
  fs.mkdirSync(path.join(dir, 'realtime-subtitles'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'realtime-subtitles', 'llm.json'), content)
}

test('GET /llm-options lists what can translate and says why a provider has none', { skip: SKIP }, async (t) => {
  const harness = await createHarness({
    services: {
      llm: {
        listProviders: () => [{ id: 'fake', name: 'Fake' }, { id: 'other', name: 'Other' }],
        listModels: async (provider) => {
          if (provider === 'other') throw new Error('missing credential')
          return [
            { provider: 'fake', id: 'fast', name: 'Fast', inputModalities: ['text'] },
            // A model that cannot read text cannot translate a subtitle.
            { provider: 'fake', id: 'painter', name: 'Painter', inputModalities: ['image'] },
            { provider: 'fake', id: 'unknown', name: 'Unknown' },
          ]
        },
      },
      agentDefaultModel: { currentSelection: () => ({ provider: 'fake', model: 'fast' }) },
    },
  })
  t.after(() => harness.dispose())

  const options = (await harness.request('GET', '/llm-options')).body
  assert.equal(options.available, true)
  assert.deepEqual(options.default, { provider: 'fake', model: 'fast' })
  assert.equal(options.pinned, null)
  assert.deepEqual(options.providers, [
    { id: 'fake', name: 'Fake', models: [{ id: 'fast', name: 'Fast' }, { id: 'unknown', name: 'Unknown' }] },
    { id: 'other', name: 'Other', models: [], error: 'missing credential' },
  ])
})

test('GET /llm-options reports a missing model service instead of failing', { skip: SKIP }, async (t) => {
  const harness = await createHarness()
  t.after(() => harness.dispose())

  const options = (await harness.request('GET', '/llm-options')).body
  assert.deepEqual(options, { available: false, providers: [], pinned: null, default: null })
})

test('POST /llm-config pins the model, uses it for the next line and stores it', { skip: SKIP }, async (t) => {
  const streamCalls = []
  const harness = await createHarness({ services: stubModelService(streamCalls) })
  t.after(() => harness.dispose())

  const initial = await harness.state()
  assert.equal(initial.llmProvider, '')
  assert.equal(initial.llmModel, '')
  assert.equal(fs.existsSync(settingsPathOf(harness)), false)

  const pinned = await harness.request('POST', '/llm-config', { provider: 'fake', model: 'pinned-model' })
  assert.equal(pinned.status, 200)
  assert.equal(pinned.body.llmProvider, 'fake')
  assert.equal(pinned.body.llmModel, 'pinned-model')
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsPathOf(harness), 'utf8')), { provider: 'fake', model: 'pinned-model' })
  assert.match(harness.pluginLogText(), /translation model set to fake\/pinned-model/)

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  await translatedState(harness, 'both segments to be translated')
  assert.equal(streamCalls.length, 2)
  assert.equal(streamCalls[0].provider, 'fake')
  assert.equal(streamCalls[0].model, 'pinned-model')

  const followed = await harness.request('POST', '/llm-config', { follow: true })
  assert.equal(followed.status, 200)
  assert.equal(followed.body.llmProvider, '')
  assert.equal(followed.body.llmModel, '')
  assert.equal(fs.existsSync(settingsPathOf(harness)), false)
})

test('a stored model is read at startup and warned about when it is gone', { skip: SKIP }, async (t) => {
  const harness = await createHarness({
    prepare: (dir) => writeSettings(dir, '{"provider":"fake","model":"saved-model"}\n'),
    services: stubModelService([]),
  })
  t.after(() => harness.dispose())

  const initial = await harness.state()
  assert.equal(initial.llmProvider, 'fake')
  assert.equal(initial.llmModel, 'saved-model')
  const options = (await harness.request('GET', '/llm-options')).body
  assert.deepEqual(options.pinned, { provider: 'fake', model: 'saved-model' })
  // The catalog no longer offers it, so every line would fall through in silence.
  await waitFor(() => /pinned translation model fake\/saved-model is not offered/.test(harness.pluginLogText()), 'the warning')
})

test('a broken settings file is ignored and reported', { skip: SKIP }, async (t) => {
  for (const [content, expected] of [
    ['{"provider":"fake"', /not valid JSON/],
    ['{"provider":"fake"}', /expected/],
  ]) {
    const harness = await createHarness({ prepare: (dir) => writeSettings(dir, content), services: stubModelService([]) })
    const initial = await harness.state()
    assert.equal(initial.llmProvider, '')
    assert.equal(initial.llmModel, '')
    assert.match(harness.pluginLogText(), expected)
    await harness.dispose()
  }
})

test('POST /llm-config refuses what the catalog does not offer', { skip: SKIP }, async (t) => {
  const harness = await createHarness({ services: stubModelService([]) })
  t.after(() => harness.dispose())

  for (const [body, error] of [
    [{ provider: 'nope', model: 'pinned-model' }, '不支持的模型提供方'],
    [{ provider: 'fake', model: 'nope' }, '不支持的模型'],
    [{ provider: 'fake' }, '请选择模型'],
    [{ model: 'pinned-model' }, '请选择模型'],
    // A newline would break the settings file and the log line.
    [{ provider: 'fake', model: 'pinned\nmodel' }, '请选择模型'],
    [{}, '请选择模型'],
  ]) {
    const response = await harness.request('POST', '/llm-config', body)
    assert.equal(response.status, 400)
    assert.equal(response.body.error, error)
  }
  const state = await harness.state()
  assert.equal(state.llmProvider, '')
  assert.equal(state.llmModel, '')
  assert.equal(fs.existsSync(settingsPathOf(harness)), false)

  const bare = await createHarness()
  const unavailable = await bare.request('POST', '/llm-config', { provider: 'fake', model: 'pinned-model' })
  assert.equal(unavailable.status, 503)
  assert.equal(unavailable.body.error, '模型服务不可用')
  await bare.dispose()
})

test('the macOS helpers are built and reachable', async (t) => {
  if (process.platform !== 'darwin') {
    assert.deepEqual(await ensureMacHelpers(), {})
    return
  }
  const helpers = await ensureMacHelpers(() => {})
  if (!helpers.tap || !helpers.overlay) {
    t.skip('the Swift helpers could not be built on this machine')
    return
  }
  for (const binary of [helpers.tap, helpers.overlay]) {
    assert.ok(path.isAbsolute(binary))
    assert.ok(fs.existsSync(binary), `${binary} should exist`)
    assert.ok(fs.statSync(binary).mode & 0o111, `${binary} should be executable`)
  }
  assert.match(path.basename(helpers.tap), /^mac-tap/)
  assert.match(path.basename(helpers.overlay), /^mac-overlay/)
})

// ------------------------------------------------------------ custom endpoint

/**
 * A stand-in for an OpenAI-compatible server. `reply` gets each request (its
 * method, URL, headers and parsed body) and the 1-based call number, and
 * returns what to send: `{ body }`, `{ status, text }`, or a promise for
 * either. A reply that never settles leaves the request hanging, like an
 * endpoint that has stopped answering.
 */
async function stubEndpoint(reply) {
  const requests = []
  const server = http.createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => {
      raw += chunk
    })
    request.on('end', async () => {
      const entry = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: raw ? JSON.parse(raw) : null,
        // The client gave up on a request whose answer was never sent.
        closed: false,
      }
      requests.push(entry)
      response.on('close', () => {
        entry.closed = true
      })
      try {
        const answer = await reply(entry, requests.length)
        response.writeHead(answer.status ?? 200, { 'Content-Type': 'application/json' })
        response.end(answer.text ?? JSON.stringify(answer.body ?? {}))
      } catch {
        response.destroy()
      }
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(resolve)
      }),
  }
}

const chatAnswer = (content, finishReason = 'stop') => ({
  body: { choices: [{ message: { role: 'assistant', content }, finish_reason: finishReason }] },
})

const storedSettings = (harness) => JSON.parse(fs.readFileSync(settingsPathOf(harness), 'utf8'))

test('normalizeEndpointUrl keeps a base address and refuses the rest', () => {
  const long = (extra) => `https://a.example.com/${'x'.repeat(extra)}`
  for (const [input, expected] of [
    ['https://api.example.com/v1', 'https://api.example.com/v1'],
    ['  https://api.example.com/v1/  ', 'https://api.example.com/v1'],
    // People paste the full request URL as often as the base URL.
    ['https://api.example.com/v1/chat/completions', 'https://api.example.com/v1'],
    ['https://api.example.com/v1/chat/completions/', 'https://api.example.com/v1'],
    ['http://127.0.0.1:11434/v1', 'http://127.0.0.1:11434/v1'],
    [long(278), long(278)],
    [long(279), null],
    // None of these belongs in a base URL, and all of them would end up in a log line.
    ['https://user:secret@api.example.com/v1', null],
    ['https://api.example.com/v1?key=sk-test-123', null],
    ['https://api.example.com/v1#section', null],
    ['https://api.example.com/v1\nX-Header: 1', null],
    ['ftp://api.example.com/v1', null],
    ['file:///etc/passwd', null],
    ['api.example.com/v1', null],
    ['', null],
    ['   ', null],
    [undefined, null],
    [42, null],
  ]) {
    assert.equal(normalizeEndpointUrl(input), expected, String(input))
  }
})

test('a custom endpoint translates without the Harness model service', { skip: SKIP }, async (t) => {
  const endpoint = await stubEndpoint(() => chatAnswer('端点译文'))
  const harness = await createHarness({ services: { translator: stubTranslator(async () => '必应译文') } })
  t.after(async () => {
    await harness.dispose()
    await endpoint.close()
  })

  const saved = await harness.request('POST', '/llm-endpoint', {
    baseUrl: `${endpoint.baseUrl}/chat/completions`,
    model: 'deepseek-chat',
    apiKey: 'sk-test-123',
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.llmSource, 'custom')
  assert.deepEqual(saved.body.llmEndpoint, { baseUrl: endpoint.baseUrl, model: 'deepseek-chat', hasKey: true })
  assert.deepEqual(saved.body.translationChain, ['llm', 'bing', 'google'])

  // The key is on disk with owner-only permissions, and nowhere else.
  assert.deepEqual(storedSettings(harness), {
    source: 'custom',
    endpoint: { baseUrl: endpoint.baseUrl, model: 'deepseek-chat', apiKey: 'sk-test-123' },
  })
  assert.equal(fs.statSync(settingsPathOf(harness)).mode & 0o777, 0o600)
  assert.doesNotMatch(JSON.stringify(await harness.state()), /sk-test-123/)
  assert.doesNotMatch(harness.pluginLogText(), /sk-test-123/)

  await harness.request('POST', '/glossary', { text: 'こんにちは=端点译文\n猫=猫咪\n' })
  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await translatedState(harness, 'both segments to be translated')
  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['端点译文', '端点译文'],
  )

  // The second final repeats the first, but it follows another line, so the
  // model is asked again.
  assert.equal(endpoint.requests.length, 2)
  const [call] = endpoint.requests
  assert.equal(call.method, 'POST')
  assert.equal(call.url, '/v1/chat/completions')
  assert.equal(call.headers.authorization, 'Bearer sk-test-123')
  assert.equal(call.body.model, 'deepseek-chat')
  assert.equal(call.body.stream, false)
  assert.equal(call.body.temperature, 0)
  assert.equal(call.body.max_tokens, 512)
  assert.deepEqual(
    call.body.messages.map((message) => message.role),
    ['system', 'user'],
  )
  assert.match(call.body.messages[0].content, /准确优先/)
  assert.match(call.body.messages[0].content, /术语对照表：\{"こんにちは":"端点译文"\}/)
  assert.doesNotMatch(call.body.messages[0].content, /猫咪/)
  assert.equal(call.body.messages[1].content, 'Japanese subtitle:\nこんにちは世界')
  // The second request reads the first line as context.
  assert.equal(
    endpoint.requests[1].body.messages[1].content,
    '前文（只作参考，不要翻译）：\nこんにちは世界 → 端点译文\n\nJapanese subtitle:\nこんにちは世界',
  )
  assert.match(
    harness.pluginLogText(),
    new RegExp(`translation endpoint set to ${endpoint.baseUrl} model=deepseek-chat \\(key stored\\)`),
  )
})

test('a failing custom endpoint falls through to the next engine and never shows the key', { skip: SKIP }, async (t) => {
  for (const [label, reply, expected] of [
    [
      'a rejected key',
      () => ({ status: 401, text: JSON.stringify({ error: { message: 'invalid api key sk-test-123' } }) }),
      /HTTP 401 .*invalid api key \*\*\*/,
    ],
    ['a cut-off answer', () => chatAnswer('半句', 'length'), /模型结束原因：length/],
    ['an empty answer', () => chatAnswer('   '), /响应中没有译文/],
    ['an unreachable address', null, /fetch failed/],
  ]) {
    const endpoint = reply ? await stubEndpoint(reply) : null
    const harness = await createHarness({ services: { translator: stubTranslator(async () => '必应译文') } })
    const saved = await harness.request('POST', '/llm-endpoint', {
      baseUrl: endpoint ? endpoint.baseUrl : 'http://127.0.0.1:9/v1',
      model: 'm',
      apiKey: 'sk-test-123',
    })
    assert.equal(saved.status, 200, label)

    await harness.request('POST', '/start', { sourceLanguage: 'ja' })
    const state = await translatedState(harness, `${label}: both segments to be translated`)
    assert.deepEqual(
      state.segments.map((segment) => segment.translation),
      ['必应译文', '必应译文'],
      label,
    )
    const log = harness.pluginLogText()
    assert.match(log, new RegExp(`custom endpoint failed: ${expected.source}`), label)
    // A server that echoes the key back in its complaint must not leak it.
    assert.doesNotMatch(log, /sk-test-123/, label)
    assert.doesNotMatch(JSON.stringify(state), /sk-test-123/, label)
    await harness.dispose()
    if (endpoint) await endpoint.close()
  }
})

test('POST /llm-endpoint validates what it stores and keeps the key by rule', { skip: SKIP }, async (t) => {
  const endpoint = await stubEndpoint(() => chatAnswer('你好'))
  const harness = await createHarness({ config: { sourceLanguage: 'ja' } })
  t.after(async () => {
    await harness.dispose()
    await endpoint.close()
  })

  for (const [body, error] of [
    [{ model: 'm' }, '基础地址无效，应为 http(s)://主机/路径'],
    [{ baseUrl: 'ftp://example.com/v1', model: 'm' }, '基础地址无效，应为 http(s)://主机/路径'],
    [{ baseUrl: 'https://user:secret@example.com/v1', model: 'm' }, '基础地址无效，应为 http(s)://主机/路径'],
    [{ baseUrl: 'https://example.com/v1?key=sk-test-123', model: 'm' }, '基础地址无效，应为 http(s)://主机/路径'],
    [{ baseUrl: endpoint.baseUrl }, '请填写模型名'],
    [{ baseUrl: endpoint.baseUrl, model: 'bad\nmodel' }, '请填写模型名'],
    [{ baseUrl: endpoint.baseUrl, model: 'm', apiKey: 'sk\ntest' }, 'API key 无效'],
    [{ baseUrl: endpoint.baseUrl, model: 'm', apiKey: `sk-${'x'.repeat(500)}` }, 'API key 无效'],
  ]) {
    const response = await harness.request('POST', '/llm-endpoint', body)
    assert.equal(response.status, 400, JSON.stringify(body))
    assert.equal(response.body.error, error)
  }
  assert.equal(fs.existsSync(settingsPathOf(harness)), false)
  assert.equal((await harness.state()).llmSource, 'harness')
  assert.doesNotMatch(harness.pluginLogText(), /sk-test-123/)

  const save = (body) => harness.request('POST', '/llm-endpoint', { model: 'm', ...body })
  assert.equal((await save({ baseUrl: endpoint.baseUrl, apiKey: 'sk-one' })).status, 200)
  assert.equal(storedSettings(harness).endpoint.apiKey, 'sk-one')
  // The same address keeps the key when the field is left empty.
  assert.equal((await save({ baseUrl: endpoint.baseUrl })).status, 200)
  assert.equal(storedSettings(harness).endpoint.apiKey, 'sk-one')
  // A different address does not inherit it: a key must never go to a host the user did not choose.
  const other = 'https://other.example.com/v1'
  assert.equal((await save({ baseUrl: other })).status, 200)
  assert.deepEqual(storedSettings(harness).endpoint, { baseUrl: other, model: 'm', apiKey: '' })
  assert.equal((await harness.state()).llmEndpoint.hasKey, false)
  // A new key replaces the old one, and clearing removes it.
  assert.equal((await save({ baseUrl: other, apiKey: 'sk-two' })).status, 200)
  assert.equal(storedSettings(harness).endpoint.apiKey, 'sk-two')
  assert.equal((await save({ baseUrl: other, clearKey: true })).status, 200)
  assert.equal(storedSettings(harness).endpoint.apiKey, '')
  assert.equal((await harness.state()).llmEndpoint.hasKey, false)

  // A tested endpoint that fails is not stored at all.
  const broken = await stubEndpoint(() => ({ status: 500, text: 'boom sk-test-123' }))
  const failed = await harness.request('POST', '/llm-endpoint', { baseUrl: broken.baseUrl, model: 'm', apiKey: 'sk-test-123', test: true })
  assert.equal(failed.status, 400)
  assert.match(failed.body.error, /^自定义端点测试失败：HTTP 500 boom \*\*\*/)
  assert.deepEqual(storedSettings(harness).endpoint, { baseUrl: other, model: 'm', apiKey: '' })
  assert.doesNotMatch(harness.pluginLogText(), /sk-test-123/)
  await broken.close()

  // The test sends a short line in the language being listened to.
  const tested = await harness.request('POST', '/llm-endpoint', { baseUrl: endpoint.baseUrl, model: 'm', test: true })
  assert.equal(tested.status, 200)
  assert.equal(tested.body.llmSource, 'custom')
  assert.deepEqual(storedSettings(harness).endpoint, { baseUrl: endpoint.baseUrl, model: 'm', apiKey: '' })
  assert.equal(endpoint.requests.length, 1)
  assert.equal(endpoint.requests[0].headers.authorization, undefined)
  assert.equal(endpoint.requests[0].body.messages[1].content, 'Japanese subtitle:\nこんにちは')
  assert.match(
    harness.pluginLogText(),
    new RegExp(`custom endpoint test passed \\(${endpoint.baseUrl} model=m chars=2\\)`),
  )
})

test('the model source switches between the Harness pin and the custom endpoint', { skip: SKIP }, async (t) => {
  const streamCalls = []
  const endpoint = await stubEndpoint(() => chatAnswer('端点译文'))
  const harness = await createHarness({ mode: 'two-lines', services: stubModelService(streamCalls) })
  t.after(async () => {
    await harness.dispose()
    await endpoint.close()
  })

  const early = await harness.request('POST', '/llm-config', { source: 'custom' })
  assert.equal(early.status, 400)
  assert.equal(early.body.error, '还没有保存自定义端点')

  const pinned = await harness.request('POST', '/llm-config', { provider: 'fake', model: 'pinned-model' })
  assert.equal(pinned.status, 200)
  assert.deepEqual(storedSettings(harness), { provider: 'fake', model: 'pinned-model' })

  await harness.request('POST', '/llm-endpoint', { baseUrl: endpoint.baseUrl, model: 'custom-model', apiKey: 'sk-test-123' })
  // Saving an endpoint keeps the pin for when the source goes back.
  assert.deepEqual(storedSettings(harness), {
    source: 'custom',
    provider: 'fake',
    model: 'pinned-model',
    endpoint: { baseUrl: endpoint.baseUrl, model: 'custom-model', apiKey: 'sk-test-123' },
  })
  let state = await harness.state()
  assert.equal(state.llmSource, 'custom')
  assert.equal(state.llmProvider, 'fake')
  assert.equal(state.llmModel, 'pinned-model')

  const toHarness = await harness.request('POST', '/llm-config', { source: 'harness' })
  assert.equal(toHarness.status, 200)
  assert.equal(toHarness.body.llmSource, 'harness')
  // The endpoint stays stored while a Harness model is in use, so switching back needs no key.
  assert.equal(toHarness.body.llmEndpoint.hasKey, true)

  const toCustom = await harness.request('POST', '/llm-config', { source: 'custom' })
  assert.equal(toCustom.status, 200)
  assert.equal(toCustom.body.llmSource, 'custom')

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  state = await translatedState(harness, 'both segments to be translated')
  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['端点译文', '端点译文'],
  )
  assert.equal(endpoint.requests.length, 2)
  assert.equal(streamCalls.length, 0)
  // The second line reads the first one, exactly as it does through a Harness model.
  assert.match(
    endpoint.requests[1].body.messages[1].content,
    /前文（只作参考，不要翻译）：\n田中さんは来ない( → 端点译文)?\n\nJapanese subtitle:\n彼は忙しいそうだ/,
  )
})

test('a stored custom endpoint is read at startup and used', { skip: SKIP }, async (t) => {
  const endpoint = await stubEndpoint(() => chatAnswer('端点译文'))
  const harness = await createHarness({
    prepare: (dir) =>
      writeSettings(
        dir,
        `${JSON.stringify({ source: 'custom', endpoint: { baseUrl: endpoint.baseUrl, model: 'saved-model', apiKey: 'sk-test-123' } })}\n`,
      ),
    services: { translator: stubTranslator(async () => '必应译文') },
  })
  t.after(async () => {
    await harness.dispose()
    await endpoint.close()
  })

  const initial = await harness.state()
  assert.equal(initial.llmSource, 'custom')
  assert.deepEqual(initial.llmEndpoint, { baseUrl: endpoint.baseUrl, model: 'saved-model', hasKey: true })
  assert.doesNotMatch(JSON.stringify(initial), /sk-test-123/)

  // There is no model service at all: the endpoint is the only thing that can answer.
  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await translatedState(harness, 'both segments to be translated')
  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['端点译文', '端点译文'],
  )
  assert.equal(endpoint.requests.length, 2)
  assert.equal(endpoint.requests[0].headers.authorization, 'Bearer sk-test-123')
  assert.doesNotMatch(harness.pluginLogText(), /sk-test-123/)

  // An endpoint without a model cannot translate, so it is ignored rather than used.
  const broken = await createHarness({
    prepare: (dir) => writeSettings(dir, '{"source":"custom","endpoint":{"baseUrl":"https://api.example.com/v1"}}\n'),
  })
  const fallback = await broken.state()
  assert.equal(fallback.llmSource, 'harness')
  assert.equal(fallback.llmEndpoint, null)
  assert.match(broken.pluginLogText(), /ignored custom endpoint in .*llm\.json: it needs a valid baseUrl and model/)
  await broken.dispose()
})

test('a pending custom endpoint request is cancelled when the run stops', { skip: SKIP }, async (t) => {
  const endpoint = await stubEndpoint(() => new Promise(() => {}))
  const harness = await createHarness({ mode: 'two-lines' })
  t.after(async () => {
    await harness.dispose()
    await endpoint.close()
  })

  const saved = await harness.request('POST', '/llm-endpoint', { baseUrl: endpoint.baseUrl, model: 'stuck' })
  assert.equal(saved.status, 200)
  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  // Both lines reach the endpoint about 20 ms apart, so this waits for the
  // first of them rather than for an exact count.
  await waitFor(() => endpoint.requests.length >= 1, 'the endpoint to be called')
  assert.equal(endpoint.requests[0].closed, false)

  const stopped = await harness.request('POST', '/stop')
  assert.equal(stopped.status, 200)
  assert.equal(stopped.body.running, false)
  await waitFor(() => endpoint.requests[0].closed, 'the endpoint request to be cancelled')
  // The answer that never came is not treated as a failure.
  assert.doesNotMatch(harness.pluginLogText(), /custom endpoint failed/)
})

test('a model that refuses the sampling knobs is retried without them', { skip: SKIP }, async (t) => {
  const endpoint = await stubEndpoint((entry, call) =>
    call === 1
      ? { status: 400, text: JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model." } }) }
      : chatAnswer('推理译文'),
  )
  const harness = await createHarness({ services: { translator: stubTranslator(async () => '必应译文') } })
  t.after(async () => {
    await harness.dispose()
    await endpoint.close()
  })

  await harness.request('POST', '/llm-endpoint', { baseUrl: endpoint.baseUrl, model: 'reasoner' })
  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await translatedState(harness, 'both segments to be translated')
  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['推理译文', '推理译文'],
  )
  // The first final is sent twice, with and without the knobs; the second one
  // follows another line, so it is sent once more.
  assert.equal(endpoint.requests.length, 3)
  assert.equal(endpoint.requests[0].body.max_tokens, 512)
  assert.equal(endpoint.requests[0].body.temperature, 0)
  assert.deepEqual(Object.keys(endpoint.requests[1].body).sort(), ['messages', 'model', 'stream'])
  assert.doesNotMatch(harness.pluginLogText(), /custom endpoint failed/)
})

// A model that answers with a fixed text, or with a text chosen from the prompt.
function llmAnswering(pick) {
  const streamCalls = []
  return {
    streamCalls,
    services: {
      llm: {
        stream: (options) => {
          streamCalls.push(options)
          const text = typeof pick === 'function' ? pick(options, streamCalls.length) : pick
          return (async function* () {
            yield { type: 'text-delta', text }
            yield { type: 'finish', reason: { kind: 'stop' } }
          })()
        },
      },
      agentDefaultModel: { currentSelection: () => ({ provider: 'fake', model: 'fake-model' }) },
    },
  }
}

test('a model that ignored a term is asked again with the term named', { skip: SKIP }, async (t) => {
  const { streamCalls, services } = llmAnswering((options) => (/本行必须使用这些译名/.test(options.system) ? '你好地球' : '你好'))
  const harness = await createHarness({ services })
  t.after(() => harness.dispose())

  await harness.request('POST', '/glossary', { text: '世界=地球\n' })
  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await translatedState(harness, 'both segments to be translated')

  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['你好地球', '你好地球'],
  )
  // One answer and one retry per final.
  assert.equal(streamCalls.length, 4)
  assert.doesNotMatch(streamCalls[0].system, /本行必须使用这些译名/)
  assert.match(streamCalls[1].system, /本行必须使用这些译名：\{"世界":"地球"\}/)
})

test('a retry that still ignores the term keeps the first answer', { skip: SKIP }, async (t) => {
  const { streamCalls, services } = llmAnswering('你好')
  const harness = await createHarness({ services })
  t.after(() => harness.dispose())

  await harness.request('POST', '/glossary', { text: '世界=地球\n' })
  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await translatedState(harness, 'both segments to be translated')

  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['你好', '你好'],
  )
  assert.equal(streamCalls.length, 4)
  assert.match(harness.pluginLogText(), /glossary terms not used: 世界/)
})

test('a term the model left in the source language needs no retry', { skip: SKIP }, async (t) => {
  const { streamCalls, services } = llmAnswering('你好世界')
  const harness = await createHarness({ services })
  t.after(() => harness.dispose())

  await harness.request('POST', '/glossary', { text: '世界=地球\n' })
  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await translatedState(harness, 'both segments to be translated')

  // The table is forced onto the line afterwards, so it already reads right.
  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['你好地球', '你好地球'],
  )
  assert.equal(streamCalls.length, 2)
  assert.doesNotMatch(harness.pluginLogText(), /glossary terms not used/)
})

test('an answer that is not one subtitle line falls through to the next engine', { skip: SKIP }, async (t) => {
  const streamCalls = []
  const harness = await createHarness({
    services: {
      translator: stubTranslator(async () => '必应译文'),
      ...stubLlm(streamCalls, '你好\n（这是解释）'),
    },
  })
  t.after(() => harness.dispose())

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await translatedState(harness, 'both segments to be translated')
  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['必应译文', '必应译文'],
  )
  assert.equal(streamCalls.length, 2)
})

test('a line that comes back untranslated falls through to the next engine', { skip: SKIP }, async (t) => {
  const streamCalls = []
  const harness = await createHarness({
    services: {
      translator: stubTranslator(async () => '必应译文'),
      ...stubLlm(streamCalls, 'こんにちは世界'),
    },
  })
  t.after(() => harness.dispose())

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await translatedState(harness, 'both segments to be translated')
  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['必应译文', '必应译文'],
  )
  assert.equal(streamCalls.length, 2)
})

test('a labelled and quoted answer is shown as the line alone', { skip: SKIP }, async (t) => {
  const streamCalls = []
  const harness = await createHarness({ services: stubLlm(streamCalls, '译文：“你好世界”') })
  t.after(() => harness.dispose())

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  const state = await translatedState(harness, 'both segments to be translated')
  assert.deepEqual(
    state.segments.map((segment) => segment.translation),
    ['你好世界', '你好世界'],
  )
})

test('the translation instruction can be rewritten and restored', { skip: SKIP }, async (t) => {
  const streamCalls = []
  const harness = await createHarness({ services: stubLlm(streamCalls, '模型译文') })
  t.after(() => harness.dispose())
  const instructionPath = path.join(harness.dir, 'realtime-subtitles', 'instruction.txt')

  const initial = await harness.request('GET', '/instruction')
  assert.equal(initial.status, 200)
  assert.equal(initial.body.custom, false)
  assert.match(initial.body.text, /准确优先/)

  const saved = await harness.request('POST', '/instruction', { text: '  只用东北话翻译。  ' })
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.body, { text: '只用东北话翻译。', custom: true })
  assert.equal(fs.readFileSync(instructionPath, 'utf8'), '只用东北话翻译。\n')

  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  await translatedState(harness, 'both segments to be translated')
  // The model is told what the user wrote, and nothing else: the table is empty.
  assert.equal(streamCalls[0].system, '只用东北话翻译。')
  assert.equal(streamCalls[1].system, '只用东北话翻译。')

  const reset = await harness.request('POST', '/instruction', { text: '' })
  assert.equal(reset.status, 200)
  assert.equal(reset.body.custom, false)
  assert.match(reset.body.text, /准确优先/)
  assert.equal(fs.existsSync(instructionPath), false)
})

test('a stored instruction is read at startup, and a bad one is refused', { skip: SKIP }, async (t) => {
  const streamCalls = []
  const harness = await createHarness({
    prepare: (dir) => {
      fs.mkdirSync(path.join(dir, 'realtime-subtitles'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'realtime-subtitles', 'instruction.txt'), '开机读到的指令\n')
    },
    services: stubLlm(streamCalls, '模型译文'),
  })
  t.after(() => harness.dispose())

  const initial = await harness.request('GET', '/instruction')
  assert.deepEqual(initial.body, { text: '开机读到的指令', custom: true })

  const tooLong = await harness.request('POST', '/instruction', { text: '词'.repeat(6000) })
  assert.equal(tooLong.status, 413)
  assert.match(tooLong.body.error, /指令过长/)
  const invalid = await harness.request('POST', '/instruction', { text: 42 })
  assert.equal(invalid.status, 400)
  // The refused writes changed nothing.
  assert.deepEqual((await harness.request('GET', '/instruction')).body, { text: '开机读到的指令', custom: true })
})

test('the custom endpoint is given the same instruction', { skip: SKIP }, async (t) => {
  const endpoint = await stubEndpoint(() => chatAnswer('端点译文'))
  const harness = await createHarness()
  t.after(async () => {
    await harness.dispose()
    await endpoint.close()
  })

  await harness.request('POST', '/llm-endpoint', { baseUrl: endpoint.baseUrl, model: 'deepseek-chat' })
  await harness.request('POST', '/instruction', { text: '只用东北话翻译。' })
  await harness.request('POST', '/start', { sourceLanguage: 'ja' })
  await translatedState(harness, 'both segments to be translated')
  assert.equal(endpoint.requests[0].body.messages[0].content, '只用东北话翻译。')
})
