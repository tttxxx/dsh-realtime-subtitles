# 实时字幕 / Live Subtitles

一个 [DeepSeek Harness](https://github.com/deepseek-ai) 插件：在电脑本地播放日语或英语视频时，从系统扬声器捕获声音，边说话边识别、边翻译并显示中文字幕，同时提供可穿透点击的桌面悬浮层。

![实时字幕面板](docs/preview.png)

## 安装

要求：Windows 10/11、DeepSeek Harness（含 `translator` 实验性翻译服务；未挂载时回退到当前会话的默认模型）、Python 3.10+，以及已安装 Git（插件安装过程会通过 git 解析 GitHub 依赖）。

### 方式一：插件市场（推荐）

在 DeepSeek Harness 中打开「插件市场」，添加 GitHub 仓库来源：

```
Oreo0614/dsh-realtime-subtitles
```

然后点击安装并重启 Harness。

### 方式二：命令行

```bash
dsh plugin --profile desktop add github:Oreo0614/dsh-realtime-subtitles
```

`--profile` 是必填项，必须写在 `plugin` 之后、`add` 之前（`plugin` 之后的其余参数会原样转给 pnpm）。profile 名换成你实际使用的那个，可用 `ls "$DSH_HOME/profiles"` 查看（常见有 `desktop`、`web`、`tui`）；本插件带 Web 面板，请装进你启动 GUI 所用的 profile。

安装完成后重启 DeepSeek Harness，左侧栏会出现「实时字幕」入口。

> 升级：用同样的命令重新安装一次即可；插件市场里也会提示更新。

## 使用

1. 在电脑上打开并播放日语或英语视频，保持声音外放。
2. 点击左侧栏的「实时字幕」，选择视频语言，然后点击「开始字幕」。
3. 首次启动会准备本地 Whisper 模型（tiny + base，约 220 MB），之后复用缓存。
4. 正在说话时先用 tiny 模型生成滚动草稿并立即翻译；停顿约 270 ms 后用 base 模型给出一句完整、准确的字幕。
5. 桌面悬浮字幕默认开启，可在右侧面板关闭、调整字号和位置；悬浮层鼠标穿透，不挡播放器操作。

## 依赖

- Python 3.10+，以及 `soundcard`、`numpy`、`faster-whisper==1.2.1`、`ctranslate2==4.5.0`；首次启动会尝试自动安装缺失组件。
- Python 解释器按以下顺序查找：插件配置 `pythonPath` → 环境变量 `DSH_REALTIME_PYTHON` → 插件自带的虚拟环境 `$DSH_HOME/realtime-subtitles/venv` → Windows 常见安装位置（Anaconda、Python 3.11/3.12）→ `PATH` 中的 `python` / `python3`。都找不到时面板会给出提示并停止启动。
- Homebrew / Debian 等受 PEP 668 保护的 Python 禁止直接 `pip install`：插件会自动在 `$DSH_HOME/realtime-subtitles/venv` 建一个独立虚拟环境、把识别组件装进去，并把引擎切到那个解释器——不需要手工操作，也不会往系统 Python 里写东西。
- `ctranslate2==4.5.0` 只发布 CPython 3.8–3.12 的 wheel：自动建环境时依次挑 3.12 / 3.11 / 3.10 / 3.9 / 3.8；系统里只剩 3.13+ 时，面板会提示先装 Python 3.11 或 3.12（也可以自己建好 venv 再把 `bin/python` 填进 `pythonPath`）。
- pip 直连 PyPI 太慢或被代理挡住时，安装会自动改用清华镜像重试一次。
- 本地识别模型来自 `Systran/faster-whisper-tiny` 与 `Systran/faster-whisper-base`，通过 HF-Mirror 下载到 `$DSH_HOME/realtime-subtitles/faster-whisper/`。
- Windows 上会为子进程设置 `KMP_DUPLICATE_LIB_OK=TRUE`，以兼容 Anaconda 的 MKL 与 ctranslate2 的 OpenMP 运行时。
- 翻译使用 Harness 自带的翻译服务（`@deepseek-ai/dsh-experimental-translator`，默认 Bing）；服务未挂载时回退到当前会话的默认模型。

### macOS

macOS 没有 WASAPI 回环，`soundcard` 的 loopback 设备也读不到系统输出，所以这里换成了两个随插件附带的 Swift 小工具：

- `engine/mac-tap.swift`：用 CoreAudio 的 process tap 抓系统输出（48 kHz、单声道），系统音照常外放，不会把人声静音。抓到的音频在引擎里用 PyAV 降采样到识别需要的 16 kHz。
- `engine/mac-overlay.swift`：AppKit 写的原生悬浮层，透明圆角卡片、置顶、鼠标穿透，比 Tk 悬浮窗更贴合 macOS。

插件在启动时用 `xcrun swiftc` 把这两个文件编译到 `engine/.build/`，编译产物会被缓存复用；需要本机装有 Xcode 命令行工具（`xcode-select --install`）。编译失败时会退回到非 macOS 路径：Windows/Linux 仍用 `soundcard` + Tk 悬浮窗，macOS 则会明确报错而不是静默地没有声音。

首次运行时 macOS 可能弹出「麦克风」权限询问，允许即可——这是 process tap 读取音频所需的系统授权。

## 配置

插件配置项（`cordis.patch.yml` 中 `realtime-subtitles` 的 `config`，或通过插件设置修改）：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `sourceLanguage` | `en` | 视频语言：`ja` / `en`（手动选择，不做自动检测） |
| `translationEngine` | `auto` | 翻译引擎：`auto`（草稿 Bing、终稿模型优先）/ `bing` / `google` / `llm` / `llm-bing` / `bing-llm`，或引擎 id 数组（自定义链，如 `["google", "llm"]`）；面板工具栏可随时切换 |
| `overlay` | `true` | 是否显示桌面悬浮字幕 |
| `fontSize` | `30` | 悬浮字幕字号（18–52） |
| `position` | `bottom` | 悬浮字幕位置：`top` / `bottom` |
| `pythonPath` | 自动探测 | 指定 Python 解释器路径（也可设环境变量 `DSH_REALTIME_PYTHON`）；留空时插件会优先用自己创建的虚拟环境 |
| `asrDevice` | `cpu` | 识别设备：`cpu`（int8）或 `cuda`（float16） |
| `device` | 系统默认 | 音频采集设备名，透传给引擎的 `--device` |
| `glossaryPath` | `$DSH_HOME/realtime-subtitles/glossary.txt` | 术语表文件路径，可在设置页编辑 |
| `recordAudio` | `false` | 设为 `true` 时把每场会议录成 WAV（原始音频 + 字幕时间标签），见「录音」 |

## 录音

`recordAudio` 设为 `true` 后，每次启动识别都会在 `$DSH_HOME/realtime-subtitles/recordings/` 下写两个文件：`YYYYMMDD-HHMMSS.wav`（采集到的原始音频）和同名的 `.txt`（每条终稿字幕一行的时间标签）。默认不录。

- **录的是什么**：macOS 上是 CoreAudio tap 抓到的 48 kHz 单声道系统输出；Windows / Linux 上是 `soundcard` 回环的 16 kHz 单声道。都是 16-bit PCM，Audacity 可直接打开剪辑。
- **标签**：每行 `开始秒<TAB>结束秒<TAB>文本`，就是 Audacity 的标签格式。在 Audacity 里用「文件 → 导入 → 标签」选中这个 `.txt`，每条字幕会变成时间轴上的一个标记，对着文本挑出要删的段落即可。
- **剪辑后重出字幕**：删掉一段后时间轴会前移，原来的标签就对不上了；用剪好的音频重跑一次识别再生成字幕。
- **文件保护**：录音过程中文件名带 `.part` 后缀，正常结束才改成 `.wav`；进程被强杀时把 `.part` 改名成 `.wav` 仍能打开。已存在的同名文件不会被覆盖。
- **出错不停字幕**：写盘落后超过 5 秒、磁盘写失败或单场超过 4 GB 时，录音会停止并在日志里说明原因，字幕照常进行；标签文件写不了时只丢标签，音频继续录。
- **体积**：48 kHz 约 346 MB/小时，16 kHz 约 115 MB/小时。
- 录音会把会议内容留在本机磁盘上，开始前请先告知参会者。

## 翻译引擎

一行字幕按引擎链依次尝试，第一个返回文本的引擎胜出；全部失败时该行只显示原文。面板工具栏的「翻译引擎」可以随时切换（识别进行中也行，下一行生效），也可以用 `translationEngine` 固定下来。

| 引擎 | 来源 | 特点 |
| --- | --- | --- |
| `bing` | Harness translator 的匿名接口 | 实测中位延迟约 0.3 秒；逐词直译，不认术语表 |
| `google` | Harness translator 的匿名接口 | 与 Bing 同级，单次超时上限 4.5 秒 |
| `llm` | 面板「模型来源」选定的模型（DSH 模型未固定时跟随会话默认，或自定义端点） | 按中文习惯意译，带术语表和前文；比匿名接口慢 |

预设 `auto` 把两件事分开：草稿走 Bing 保住预览速度，终稿先走会话模型（失败再退到 Bing、Google），因为终稿才是留在屏幕上的那一行。`llm-bing`、`bing-llm` 是两档主备组合，草稿和终稿走同一条链。自定义链只能写在配置里，面板会显示为「自定义（配置）」。

模型翻译终稿时会带上最近三行的原文和译文作为前文（只作参考，不翻译），用来保持人名、称呼和术语前后一致。默认提示词按项目会议和软件技术内容来写：准确优先，产品名、代码标识符和 AI 术语保留原文，数字与版本号原样保留，去掉语气词、补全碎句，保留说话人的确定程度。前文也是答案的一部分，所以同一句话换了前文会重新翻译，不会拿旧结果顶替。

### 翻译指令

模型收到的系统提示词可以在右侧面板的「翻译指令」里改：写自己的要求（例如团队内部的叫法、某个产品想用的中文名），点「保存」后下一行生效；「恢复默认」回到内置提示词。指令存在 `$DSH_HOME/realtime-subtitles/instruction.txt`（上限 16 KB），留空等于默认，删掉文件也一样。引擎链里没有 `llm` 时这张卡片不显示，因为 Bing、Google 不读提示词。

### 译文校验

每个引擎返回的文本都会先整理一遍再上屏：去掉 `译文：` 这类前缀和整句的引号；空内容、多行内容（模型顺带解释了）以及和原文一模一样的日语（没翻）都算失败，这一行落到链上后面的引擎。所以模型答得不合格时，字幕会退回 Bing 或 Google，而不是把解释显示出来。

### 翻译模型

工具栏的「模型来源」决定 `llm` 引擎把翻译交给谁：

- **DSH 模型**：可以保持「跟随会话默认」，也可以从 Harness 已配置的模型里挑一个固定下来。列表按提供方分组，只列出能读文本的模型；某个提供方读不到模型（例如没配密钥）时仍会显示，并注明原因。
- **自定义端点**：你自己的 OpenAI 兼容接口，见下一节。

切换立即生效，下一行就用新模型，识别进行中也可以换；换模型之前译好的句子不会拿来顶替。

### 自定义端点

「模型来源」选「自定义端点」后，工具栏下方出现一张表单，填三样东西：

| 字段 | 说明 |
| --- | --- |
| 基础地址 | OpenAI 兼容接口的根地址，形如 `https://api.example.com/v1`；直接粘贴完整的 `…/chat/completions` 也会自动去掉结尾。必须是 `http`/`https`，不能带账号密码、查询串或锚点 |
| 模型名 | 发给端点的 `model`，如 `deepseek-chat`、`qwen-plus`；本地服务（如 Ollama 的 `http://127.0.0.1:11434/v1`）填它自己的模型名 |
| API key | 可留空（本地服务通常不需要）。只有填了 key 才会发 `Authorization: Bearer …` |

「测试并保存」先按当前源语言发一句样例（`こんにちは` 或 `Hello`），确认端点能译再存下来并启用；「保存」不测试直接存。端点失败时只是这一行落到链上后面的引擎，字幕不会停下来。

- 请求是一次非流式的 `POST <基础地址>/chat/completions`，带 `temperature: 0`、`max_tokens: 512`；端点返回 400 且报错里提到这两个参数时（推理模型常见），自动去掉它们重发一次。
- 提示词、术语表和前文与 DSH 模型完全相同。
- 单行超时：终稿 12 秒，草稿 3.5 秒；识别停止时，未完成的请求会被取消。
- 密钥只存在本机 `$DSH_HOME/realtime-subtitles/llm.json`（权限 `0600`）里，不进状态、面板和日志；端点在报错里回显密钥时，日志和面板里也会换成 `***`。
- 同一地址留空 key 会保留已存的 key；换地址时留空不会沿用旧地址的密钥（密钥不会发给没选过的主机）；「清除密钥」可以删掉它。

选择保存在同一个 `$DSH_HOME/realtime-subtitles/llm.json` 里，只影响本插件，不改会话默认模型：

```json
{ "source": "custom", "provider": "…", "model": "…", "endpoint": { "baseUrl": "…", "model": "…", "apiKey": "…" } }
```

`provider`/`model` 是 DSH 那一侧的固定选择，切回「DSH 模型」时还在；`source` 为 `custom` 时用端点。全部清空（跟随会话默认且没存过端点）时删除这个文件。文件里写的 DSH 模型如果之后从 Harness 里移除了，插件会在启动时记一条日志，该行字幕自动落到链上后面的引擎。

三种引擎都会把识别出的文本发给对应的服务（微软、谷歌、模型提供方，或你填的端点）；音频始终只在本机处理。

## 术语表（Glossary）

术语表把「一定要这样译」的词固定下来，在右侧面板的「术语表」里逐行填写，一行一条：

```
# 注释
Hollow Knight=空洞骑士
猫=猫咪
```

它在两个地方生效：

- **输出侧强制替换**：译文出来后再套一遍术语表，机器翻错了也能改成你的写法。长词优先（`Hollow Knight` 赢过 `Hollow`），ASCII 词只在单词边界命中（`AI` 不会命中 `AIGC`），中文与日文按普通子串匹配；整张表一次扫过，两个词不会互相接力，译名里包含原词的（`猫` → `猫咪`）也不会越改越长。
- **翻译提示词注入**：这一行里出现的词条以 JSON 追加到模型提示词后面，模型第一次就按你的术语译；这一行没有的词条不会塞进去，免得模型张冠李戴。如果模型还是没用上（译名和原词都没出现在译文里），插件会点名这些词再让它译一次，仍不用就保留第一次的译文并在日志里记一条 `glossary terms not used`。译文里留着原词的不会重试——输出侧的强制替换会把它改过来。

语法有误的行会被标出行号并拒绝保存，磁盘上原有的术语表继续生效。保存成功会清空翻译缓存，下一句按新表重译。表存在 `glossaryPath`（默认 `$DSH_HOME/realtime-subtitles/glossary.txt`），也可以离线编辑，或者用 `python3 engine/glossary.py <文件>` 检查一遍。

## 低延迟设计

- **边说边出字**：每约 360 ms 提交一次短音频草稿，tiny 模型单次识别约 0.2 秒。
- **草稿即时翻译**：识别到草稿就请求翻译，悬浮层用同一行不断替换/补全，不等整句结束。
- **最终结果优先**：检测到语音结束时，丢弃排队中的旧草稿，final 请求插队，避免「上一句占着队列」。
- **双模型分工**：草稿用 tiny，最终句用 base；兼顾即时性和准确性。
- **短停顿切句**：静音约 270 ms 即结束当前句；连续讲话最长约 3.5 秒强制切分一次。
- **译文防抖**：草稿译文只增长不缩短，避免在多个不完整识别结果之间闪烁；最终译文会覆盖草稿。

## 实现

- `engine/engine.py`：采集（Windows/Linux 用 WASAPI loopback，macOS 用 CoreAudio tap）、WebRTC VAD 分段、faster-whisper tiny/base 识别、Tk 置顶穿透字幕层（macOS 换成 AppKit 原生悬浮层）。
- `engine/mac-tap.swift` / `engine/mac-overlay.swift`：macOS 的系统输出采集与原生悬浮层，启动时用 `xcrun swiftc` 编译到 `engine/.build/`。
- `engine/glossary.py`：术语表规则（解析 + 强制替换），悬浮层用它把术语写进译文。
- `index.js`：Host 插件。启动/停止 Python 引擎，调用 Harness `translator` 翻译草稿和最终稿，通过同源 HTTP + SSE 向 Web 面板推送状态。
- `glossary.js`：与 `engine/glossary.py` 同一套规则的 JavaScript 实现，Web 面板用它改写译文，模型提示词只用它挑出这一行命中的词条；两侧共用 `test/fixtures/glossary-cases.json`，规则跑偏就会有测试失败。
- `translation.js`：整理并校验每个引擎的译文（去前缀与引号，拒收多行和没翻译的原文），不合格的译文交给链上下一级。
- `client.js`：左侧栏图标、主面板页面、实时字幕流、悬浮层设置、术语表与翻译指令编辑框。
- `cordis.patch.yml`：挂载插件使用的匿名翻译服务（`@deepseek-ai/dsh-experimental-translator`）与插件自身。

## 说明与限制

- 目前针对日语和英语优化，目标是简体中文字幕；源语言在面板或插件配置里手动选择，不做自动检测，识别期间切换需要先停止再重新开始。
- 草稿可能包含少量识别误差，停顿后的最终句会纠正；快速对白中请以最终句为准。
- 如果播放器使用 WASAPI 独占模式，系统回环可能采集不到声音，请改为共享模式输出。
- 支持 Windows 与 macOS：Windows 走 WASAPI loopback + Tk 悬浮窗，macOS 走 CoreAudio process tap + AppKit 原生悬浮窗（需要 Xcode 命令行工具）。
- 识别在 CPU 上运行，低配机器上延迟会上升。

## English

A DeepSeek Harness plugin for live Chinese subtitles while playing Japanese or English videos locally: it captures system audio (WASAPI loopback on Windows, a CoreAudio process tap on macOS), transcribes with a local faster-whisper tiny/base pipeline, translates through the Harness translator service, and renders both an in-app panel and a click-through desktop overlay. The translation engine chain (Bing, Google, the model, or a custom order set with `translationEngine`) can be switched from the panel at any time. The model behind the `llm` engine can be pinned to any text model the Harness offers, or pointed at your own OpenAI-compatible endpoint (base URL, model name and an optional key that is stored only on this machine); without a pin it follows the session default. Its system prompt can be rewritten from the panel, and only the glossary terms that occur in a line are put into its prompt.

Install:

```bash
dsh plugin --profile desktop add github:Oreo0614/dsh-realtime-subtitles
```

or add `Oreo0614/dsh-realtime-subtitles` as a GitHub source in the DSH plugin market. `--profile` is required and must come right after `plugin` (everything after it is forwarded to pnpm); use the profile you boot the GUI with (`ls "$DSH_HOME/profiles"`, e.g. `desktop`, `web`, `tui`). Requires Windows or macOS, Python 3.10+, and a DeepSeek Harness build that ships the `translator` capability (translations fall back to the session's default model when it is not mounted). On macOS the plugin compiles two small Swift helpers on first start, so the Xcode command line tools have to be installed (`xcode-select --install`).

## License

[MIT](LICENSE)
