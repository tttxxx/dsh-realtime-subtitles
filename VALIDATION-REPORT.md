# dsh-realtime-subtitles 测试与验证报告

- 仓库：<https://github.com/Oreo0614/dsh-realtime-subtitles>
- 验证环境：DeepSeek Harness v0.2.2-rc.5（DSH v0.2.2-rc.5 / asar 内 `dsh` 包），macOS arm64，Node 由 DSH 自带
- 验证方式：静态 API 对照（ASAR 内真实实现）+ 真实 Cordis `Context` 端到端运行时（真实 `dsh-host-webserver` + 真实 `dsh-experimental-speech-to-text` + 仓库内插件，翻译/LLM 用可控桩件）
- 结论：**架构与接线全部正确，happy path 跑通；存在 2 个 P0、3 个 P1、4 个 P2 缺陷。**

---

## 一、通过项 ✅

| # | 检查点 | 结果 |
|---|---|---|
| 1 | 插件清单形态（`dsh.bundle.patch` → `./cordis.patch.yml`；`dsh.client` = `{platform:'web', immediately:true, inject:[sidebar, locale]}`） | 与 DSH 官方插件模板逐字段一致 |
| 2 | `cordis.patch.yml` 语法与 `!!js dshHomePath('realtime-subtitles','sensevoice')` | 合法；与官方 `dsh-experimental-voice-input-bundle/cordis.patch.yml:9` 同款先例 |
| 3 | 被引用的服务全部真实存在且签名匹配 | `ctx.webServer`(dsh-host-webserver)、`ctx.translator`、`ctx.speechToText`、`ctx.llm`、`ctx.agentDefaultModel`、`ctx.slots`、`ctx.locale` 均核对通过 |
| 4 | 客户端插槽接线 | `sidebar.panellist`(list, `id:'realtime-subtitles'`) + `main`(keyed, `key:'realtime-subtitles'`)，两者 id 一致 → 侧栏点击能正确切主面板（对照 `dsh-client-ui-layout/src/client/index.ts:189`） |
| 5 | 多语言字典完整性 | zh/en 各 57 键；client.js 中 42 个字面量键 **0 缺失**；动态键 `prep.step.*` / `position.*` 覆盖；zh↔en 占位符一致性通过 |
| 6 | 端到端主流程 | `/start` → 引擎按预期 argv 拉起 → `ready` → draft/final `transcript` → 翻译 → 桌面 overlay 指令 → `/stop` → 引擎收到 `{"cmd":"quit"}` |
| 7 | 引擎失败路径 | `error` 事件与进程非零退出码均被正确捕获并呈现给 UI |
| 8 | 静态检查 | `node --check index.js`、`node --check client.js`、`python3 -m py_compile engine/engine.py` 全过；`git status` 干净 |

**引擎实际拉起参数（实测）**

```
-u <repo>/engine/engine.py --lang ja --font-size 30 --opacity 0.9 --position bottom
  --asr-model-dir      ~/.dsh/realtime-subtitles/faster-whisper/base
  --asr-repo           Systran/faster-whisper-base
  --asr-draft-model-dir ~/.dsh/realtime-subtitles/faster-whisper/tiny
  --asr-draft-repo      Systran/faster-whisper-tiny
  --asr-device cpu --asr-compute int8
```

---

## 二、缺陷清单

### P0-1　翻译模型异常收尾被当成成功（`index.js:865`）

**现象**：LLM 流以 `reason.kind='error'`（或 `'max-tokens'`）收尾时，插件不报错，把**残缺译文当成完整译文**接受：置 `status:'done'`、写入 `translationCache`、并推送到桌面悬浮层。

**复现**：桩件 LLM 依次产出 `text-delta`，再产出
`{type:'finish', reason:{kind:'error', failure:{code:'PROVIDER_ERROR', message:'boom from provider'}}}`
→ 日志中**没有** `llm translation failed`，译文仍为 `'LLM-OUT'`，缓存被污染（此后每次重放同一句话都会返回这个错译文）。

**根因**（`index.js:865-867`）：

```js
if (chunk.type === 'finish' && chunk.kind !== 'stop' && chunk.kind !== undefined) {
  throw new Error(chunk.failure?.message || `翻译模型结束：${chunk.kind}`)
}
```

finish chunk 上 `chunk.kind` 恒为 `undefined`（结束原因在 `chunk.reason.kind`），所以 `chunk.kind !== undefined` 恒为 false —— **整个守卫是死代码**。

**正确写法**（对照 `dsh-llm/src/types.ts` 与官方参考实现 `dsh-experimental-auto-review/src/index.ts:646-658`）：

```js
if (chunk.type === 'finish' && chunk.reason.kind !== 'stop') {
  throw new Error(chunk.reason.failure?.message || `翻译模型结束：${chunk.reason.kind}`)
}
```

---

### P0-2　README 的命令行安装方式跑不通

README「方式二」给的是：

```bash
dsh plugin add github:Oreo0614/dsh-realtime-subtitles
```

实测输出：

```
error: required option '--profile <name>' not specified
```

`dsh plugin` 子命令声明为 `requiredOption('--profile <name>', ...)`（`dsh/lib/bin-CwxESKe-.js:116`），缺 profile 会在 commander 阶段直接退出。

**修法**：

```bash
dsh plugin --profile desktop add github:Oreo0614/dsh-realtime-subtitles
```

（`--profile desktop` 需桌面安装版的 carrier 授权；其他 profile 用自己的名字。）

---

### P1-1　非 Windows 平台找不到 Python，且报错不可操作

`findPython()`（`index.js:294-321`）只探测 6 个 Windows 路径 + 字面量 `'python'`；`'python'` 分支在 `existsSync` 之前就 `return`，`'python3'` 从不尝试。本机 `which python` 为空 → `spawn python ENOENT`，UI 只显示 `message:"启动失败"` / `error:"spawn python ENOENT"`，没有给出任何指引。

**修法**：
- 候选表补 `python3`、`/usr/bin/python3`、`/opt/homebrew/bin/python3`、`/opt/homebrew/bin/python`；Windows 分支优先试 `py -3`。
- `python` 兜底失败时给出可操作文案，例如：`未找到 Python，请安装 Python 3.10+ 或设置 config.pythonPath / 环境变量 DSH_REALTIME_PYTHON`。

> README 已声明「仅支持 Windows」，所以这不阻塞发布；但错误文案应当可操作。

---

### P1-2　`speechToText` 整条链路是死代码，SenseVoice 依赖实际未被使用

- `prepareSpeech()`（`index.js:402-452`）**从未被调用** → `state.prepared` 永远为 `false`，`state.preparation` 里只有 Whisper 的 `asr-prepare` 进度，永远不会有 SenseVoice 快照。
- `stop()` 中的 `ctx.speechToText.cancelPreparation(PROVIDER_ID)`（`index.js:983-989`）没有作用对象。
- `case 'chunk'` → `enqueueChunk()` → `drainTranscription()` → `transcribe()`（`index.js:558-651`）永不触发：设置了 `--asr-model-dir` 时引擎走 ASR worker，不发 chunk 事件（`engine/engine.py:801-806`），真实输出是 `transcript` 事件（`engine/engine.py:307-315`）。
- 连带后果：`cordis.patch.yml` 挂载的 `dsh-experimental-speech-to-text-sensevoice`（含 `dataRoot`/`threads:4`/HF 镜像源）**完全没被用上**，SenseVoice 模型也不会下载；与 README「插件兼容的本地语音识别运行时」的说法不符。要么删掉这条 patch，要么把 `prepareSpeech()` 真正接上。

---

### P1-3　LLM 翻译不可取消

`ctx.llm.stream({...})` 未传 `signal`。`/stop` 之后仍在飞行中的翻译请求会继续写缓存、继续推送到桌面悬浮层。译文字段之外，建议补 `signal: AbortSignal.timeout(...)`（或与引擎生命周期绑定的 AbortController）。

---

### P2-1　引擎出错后 UI 状态残留

实测引擎报错后：`phase:'error'`，但 `state.speaking` 仍为 `true`、`state.level` 仍为 `0.11` —— 电平表冻住、状态灯显示"正在说话"。`setError` 只改了 `phase`/`error`，没有复位 `speaking`/`level`（`stop()` 复位了）。

### P2-2　`/start` 的输入校验错误返回 500

`POST /start {}` → `500 {"error":"不支持的源语言"}`。客户端输入错误应返回 400。

### P2-3　`/start` 不带 `overlayVisible` 时强制打开悬浮层

`state.overlayVisible = body.overlayVisible !== false`（`index.js:228-242`）——用户上次关闭的悬浮层会被重新打开。只影响直接调 API 的场景（内置客户端总会带上该字段），但语义上应改为「缺省沿用当前值」。

### P2-4　`screenshots.json` 未列入 `files`

`screenshots.json` 已入 git，但不在 `package.json` 的 `files` 数组中 → npm 发布产物缺该文件。插件市场从 GitHub 仓库读取，故不阻塞市场展示。

---

### P3 级（建议项）

1. `pythonPath`（config）与 `DSH_REALTIME_PYTHON`（环境变量）都未写进 README —— 这是唯一能绕开 P1-1 的开关，必须文档化。
2. `index.js:58` `export function apply(ctx, config = {})` **未导出 `Config` schema**，配置对象无校验直接使用。
3. 系统提示词以 `{role:'system'}` 塞进 `messages`（`index.js:840-861`）。DeepSeek adapter 能吃，但偏离 `GenerateOptions` 契约；官方写法是顶层 `system:` 字段（`dsh-experimental-auto-review/src/index.ts:582-692`）。
4. 字典里有 8 个从未被引用的键：`device.python`、`error.generic`、`live.sourceOnly`、`prep.ready`、`status.error`、`status.idle`、`status.listening`、`target.en`（其中 `status.error`/`status.idle`/`status.listening` 说明 UI 原本打算区分状态，现在没做）。
5. `apply()` 导出但插件自身 `config` 只用到 `sourceLanguage / overlay / fontSize / position / pythonPath / device / asrDevice`，其中 `device`/`asrDevice` 未在 README 说明。

---

## 三、复现方式

- 端到端 harness：`/tmp/rt/harness.mjs`、`/tmp/rt/harness2.mjs`（真实 Cordis Context + 真实 `dsh-host-webserver` + 真实 `dsh-experimental-speech-to-text` + 仓库插件），桩件翻译/LLM 可注入错误收尾。
- 伪引擎：`/tmp/rt/fakepython`（`FAKE_MODE=happy|noaudio|crash`）。
- locale 覆盖检查：`/tmp/rt/localecheck2.mjs`。
- DSH 侧 API 核对脚本：`/tmp/dsh_find.js`、`/tmp/dsh_src.js`、`/tmp/dsh_pkg.js`、`/tmp/dsh_cordis.js`（`ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" /tmp/<script> <pkg> <pattern>`）。

> 复现脚本是本次验证用的临时文件，放在系统临时目录里，**没有入库**；下面的记录保留它们的名字，便于对照当次运行。重新复现时按同样的思路自己搭即可。

---

## 四、发布建议

1. **必须修**：P0-1（一行改动，风险最高、后果最严重）、P0-2（README 一行）。
2. **发 Windows 版前建议修**：P1-2（否则白白挂载 SenseVoice 依赖）、P1-3。
3. **可排期**：P1-1 文案、P2 全部。
4. 修完 P0-1 后建议补一条回归测试：注入 `{type:'finish', reason:{kind:'error', failure:{...}}}`，断言译文为空、`status !== 'done'`、缓存未写入。

---

## 五、修复记录（2026-12-11）

| 缺陷 | 修复 | 位置 |
| --- | --- | --- |
| P0-1 异常收尾当成成功 | 新增 `assertStreamFinished(chunk)`，按 `chunk.reason.kind === 'stop'` 判定；失败时不置 `done`、不写缓存、不推悬浮层 | `index.js`（模块级导出） |
| P0-2 README 安装命令 | 改为 `dsh plugin --profile <name> add …`，并说明 `--profile` 必须紧跟 `plugin` | `README.md` |
| P1-1 找不到 Python / 报错不可操作 | `findPython()` 增加 POSIX 候选与 `python3`、按 PATH 解析（`resolveExecutable`）、找不到时抛 `PYTHON_MISSING` | `index.js` |
| P1-2 `speechToText` 死代码 | 删除 `prepareSpeech` / `case 'chunk'` / 转写队列 / `cancelPreparation`；`inject` 只留 `webServer`；`cordis.patch.yml` 去掉 SenseVoice 挂载 | `index.js`、`cordis.patch.yml` |
| P1-3 翻译不可取消 | `llm.stream` 传 `signal`（生命周期 `AbortController`），翻译前后检查 `aborted` | `index.js` |
| P2-1 出错后状态残留 | `setError()` 复位 `speaking` / `level` | `index.js` |
| P2-2 输入校验返回 500 | 新增 `HttpError`，语言校验返回 400、请求体过大 413 | `index.js` |
| P2-3 强制打开悬浮层 | `overlayVisible` 仅在显式布尔时覆盖 | `index.js` |
| P2-4 `screenshots.json` 未发布 | 加入 `package.json` 的 `files` | `package.json` |
| P3-1 配置未文档化 | 新增「配置」表与 Python 查找顺序说明 | `README.md` |
| P3-3 system 消息 | 改为顶层 `system:` 字段 | `index.js` |

### 验证过程中新发现并修掉的问题

1. **`run()` 的 kill 定时器从不清理**：探测/安装结束后 30 s～10 min 的定时器仍挂在事件循环上（测试进程与宿主进程都会空转）。现在在 `close` / `error` 时 `clearTimeout`。
2. **插件卸载时未中止在飞翻译**：`ctx.effect` 的 disposer 现在会 `lifetime.abort()`，并清理状态定时器、结束 SSE 连接。
3. **PEP 668 下安装失败信息不可用**：原来直接截取 pip stderr 末尾 800 字符（实测以「ay restore the old behavior…」开头）。新增 `describePipFailure()`：识别 externally-managed-environment 后给出建虚拟环境 + 配置 `pythonPath` 的完整命令；其他失败保留最后一条 `ERROR:` 行。
4. **虚拟环境里 `--user` 会被 pip 拒绝**（`Can not perform a '--user' install. User site-packages are not visible in this virtualenv.`）：安装前探测 `sys.prefix != sys.base_prefix`，在虚拟环境中不再加 `--user`。

### 回归测试

`npm test`（`node --test test/realtime-subtitles.test.js`）：7 项全过，约 3.6 s 正常退出。

- `assertStreamFinished accepts only a normal stop`
- `resolveExecutable finds bare command names on PATH`
- `describePipFailure explains PEP 668 and keeps the pip error line`
- `a final transcript is translated and pushed to the overlay`
- `a failed LLM stream is never shown or cached`
- `an engine crash clears the speaking state and reports the exit code`
- `POST /start validates the language and keeps the current overlay choice`

测试用临时目录里的伪引擎（Node 脚本，说与 `engine/engine.py` 相同的 NDJSON 协议）+ 真实 `node:http` 服务，不需要 Python、音频设备或 Harness 运行时。

真实 Cordis `Context` + 真实 `dsh-host-webserver` 的端到端复测（`/tmp/rt/harness2.mjs` + `/tmp/rt/fakepython`）：happy / noaudio / crash 三种模式行为与修复前一致且符合预期；不指定 Python 时（Homebrew Python、缺依赖）面板现在显示 PEP 668 的可执行提示。

---

## 六、macOS 支持（2026-12-11）

原插件只能在 Windows 上工作：采集依赖 `soundcard` 的 WASAPI loopback，悬浮层依赖 Tk，而 Tk 在 macOS 上既不能置顶穿透、也不能绘制原生外观。本轮把两个后端都换成 macOS 原生实现。

### 新增文件

| 文件 | 作用 |
| --- | --- |
| `engine/mac-tap.swift` | CoreAudio process tap：建 `AudioHardwareCreateProcessTap` → `kAudioHardwarePropertyProcessTapList` → `CATapDescription`（UUID + UID）→ `AudioHardwareCreateAggregateDevice`（把 tap 塞进系统输出的 aggregate device）→ `AudioDeviceCreateIOProcID` + `AudioDeviceStart`。输出 stdout：12 字节头（magic `RSTP`、rate、channels）＋ 48 kHz float32 单声道 PCM |
| `engine/mac-overlay.swift` | AppKit 原生悬浮层：`NSWindow` + `.borderless` + `NSWindow.level = .floating` + `ignoresMouseEvents = true`（点击穿透）+ `collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]`。AppKit 原点在左下，`y = visible.minY + 24` 是屏幕底部、`y = visible.maxY - contentHeight - 24` 是顶部 |
| `test/test_macos_engine.py` | `MonoResampler` / `MacTapCapture` / `MacOverlay` 的单元测试 |

### 改动

- `engine/engine.py`：新增 `MonoResampler`（PyAV `AudioResampler`，48k→16k）、`MacTapCapture`（读 12 字节头 + 吐 `(1600, 1)` 块）、`MacOverlay`（stdin 收 JSON 命令）、`Engine._open_capture()` 与 `_mac_tap_source()`（darwin 走 tap，其余走 `soundcard`）；argparse 新增 `--tap-binary` / `--overlay-binary`；Tk `Overlay.opacity` 改成 property。
- `index.js`：新增 `ensureMacHelpers()`（`xcrun swiftc -O -module-cache-path <dir>/modulecache` 现场编译，源文件比产物新就重编）与 `macHelperDir()`（`engine/.build` 不可写时回落 `$DSH_HOME/realtime-subtitles/build`），启动时把两个二进制路径传给引擎。
- `package.json`：`files` 增加两个 `.swift`；`.gitignore` 增加 `engine/.build/`。

### 实测结论

- `mac-tap` 采到的 PCM 做 FFT，主峰 440.0 Hz（放 440 Hz 测试音）→ 重采样端到端正确；20 块 × 1600 样本正好 2.0 s，无漂移。
- 重采样器输出恒比输入滞后 16 个样本（1 ms），与分块大小无关；flush 后正好 160000 → 不漂移。
- 真实 DSH 内重启插件后，`GET /api/realtime-subtitles/state` 返回 `device: "macOS 系统输出（CoreAudio Tap，48000 Hz）"`，日语音频实时出草稿与终稿，译文正常，屏幕底部出现原生悬浮层（「出价 / ピッド」）。

### 测试规模

`node --test test/` 30 项全过；`python -m unittest discover -s test` 23 项全过。
